import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AttachmentExtraction, AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";

// 시작 시 청소 범위를 이 워커가 만든 파일로 한정하고 PID로 소유 프로세스를 확인한다.
const prefix = "g2b-attachment-source-";
const temporaryName = /^g2b-attachment-(?:source-(\d+)-[a-f0-9-]{36}\.tmp|pdf-(\d+)-[a-f0-9-]{36}\.pdf)$/;

/** 파일 크기나 형식 제한 위반을 일시적인 실행 오류와 구분한다. */
export class PermanentExtractionError extends Error {}

/** 현재 워커에서만 사용하는 임시 원본 경로를 만든다. 파일 생성은 호출자가 독점 모드로 수행한다. */
export function temporaryAttachmentPath() {
  return join(tmpdir(), `${prefix}${process.pid}-${randomUUID()}.tmp`);
}

/** 현재 작업의 원본을 폐기한다. 아직 파일을 만들지 않았으면 정상적으로 종료한다. */
export async function removeTemporaryAttachment(path: string) {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** 강제 종료로 남은 파일만 청소한다. 같은 호스트의 살아 있는 워커 파일은 보존한다. */
export async function cleanAbandonedAttachments() {
  for (const entry of await readdir(tmpdir(), { withFileTypes: true })) {
    const match = temporaryName.exec(entry.name);
    if (!match || !entry.isFile()) continue;
    if (Number(match[1] ?? match[2]) === process.pid) {
      // 컨테이너가 같은 PID로 다시 시작해도 이전 실행의 파일은 제거한다.
      await removeTemporaryAttachment(join(tmpdir(), entry.name));
      continue;
    }
    try {
      process.kill(Number(match[1] ?? match[2]), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") await removeTemporaryAttachment(join(tmpdir(), entry.name));
    }
  }
}

/**
 * 단건과 재사용 모드에 동일한 환경 및 V8 힙 제한을 적용해 자식을 생성한다.
 * @param extractor 실행 진입점과 힙 제한을 제공하는 추출기.
 * @param argument 원본 경로 또는 반복 요청을 받는 모드 플래그.
 * @returns IPC로 추출 명령과 응답을 교환할 자식.
 * @throws 자식 실행 옵션이 잘못된 경우.
 */
function forkExtractor(extractor: AttachmentExtractor, argument: string) {
  // 임시 원본만 읽는 파서에 DB 인증 정보가 포함된 환경을 넘기지 않는다.
  return fork(resolve(extractor.entrypoint), [argument], {
    env: { NODE_ENV: "production", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      ATTACHMENT_MODEL_CACHE: process.env.ATTACHMENT_MODEL_CACHE },
    // 컨테이너 메모리를 워커와 공유하므로 자식의 V8 힙 상한을 유지한다.
    execArgv: [`--max-old-space-size=${extractor.maxOldSpaceMiB}`],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    windowsHide: true,
  });
}

/**
 * 추출 자식 프로세스의 종료를 확인한 뒤 결과를 반환해 호출자가 임시 원본을 안전하게 정리할 수 있게 한다.
 * @param extractor 등록된 진입점과 실행 제한. 자식은 원본 경로를 받고 IPC로 구조화 문서 또는 실패 원인을 전달한다.
 * @param path 다운로드가 끝난 임시 원본 경로.
 * @param signal 워커 종료 또는 작업 선점 상실을 알리는 신호.
 * @param timeout 호출자가 이미 시작한 파일별 제한 시간. 단건 직접 호출에서는 실행 시 새로 시작한다.
 * @returns 자식 프로세스가 정상 종료하면 검증된 구조화 문서 결과.
 * @throws 실행·추출 실패, 중단 또는 추출 시간 제한 초과 시 오류를 전달한다.
 */
export function runExtractionProcess(extractor: AttachmentExtractor, path: string, signal: AbortSignal,
  timeout = AbortSignal.timeout(extractor.timeoutMs)): Promise<AttachmentExtraction> {
  // 자식을 생성하기 전에 취소와 만료를 기존 오류 분류로 전달한다.
  signal.throwIfAborted();
  if (timeout.aborted) throw new Error("첨부 추출 시간 제한을 초과했습니다.");
  // 자식 실행 중에는 취소와 만료 모두 강제 종료로 처리한다.
  const extraction = AbortSignal.any([signal, timeout]);
  return new Promise((resolveResult, reject) => {
    // 단건 진입점은 기존대로 원본 경로를 명령행에서 받는다.
    const child = forkExtractor(extractor, path);
    let message: { result?: AttachmentExtraction; error?: string; permanent?: boolean } | undefined;
    let spawnError: Error | undefined;
    const abort = () => { child.kill("SIGKILL"); };
    extraction.addEventListener("abort", abort, { once: true });
    child.once("message", (value) => { message = value as typeof message; });
    child.once("error", (error) => { spawnError = error; });
    child.once("close", (code) => {
      extraction.removeEventListener("abort", abort);
      if (extraction.aborted) reject(signal.aborted ? signal.reason : new Error("첨부 추출 시간 제한을 초과했습니다."));
      else if (spawnError) reject(spawnError);
      else if (code === 0 && message?.result && validExtraction(message.result)) resolveResult(message.result);
      else if (message?.permanent) reject(new PermanentExtractionError(message.error));
      else reject(new Error(message?.error ?? `첨부 추출 프로세스가 종료됐습니다 (${code}).`));
    });
    if (extraction.aborted) abort();
  });
}

/** 재사용 자식의 실행 설정과 종료 대기를 함께 보관한다. */
type ParserProcess = {
  /** 요청 및 응답에 사용하는 IPC 채널을 소유한 자식이다. */
  child: ChildProcess;
  /** 재사용 가능한 실행 설정을 식별하는 키다. */
  key: string;
  /** 자식의 IPC와 입출력 자원이 모두 정리되면 완료된다. */
  closed: Promise<void>;
  /** 현재 자식에 종료 신호를 최대 한 번만 보낸다. */
  terminate: () => void;
};

/**
 * 반복 요청을 받을 자식을 시작하고 IPC 장애 시 자식을 정리한다.
 * @param extractor 자식에 적용할 실행 설정.
 * @param key 진입점과 V8 힙 한도로 계산한 재사용 키.
 * @returns 자식과 종료 대기 상태.
 * @throws 자식의 실행 옵션이 잘못된 경우.
 */
function startParser(extractor: AttachmentExtractor, key: string): ParserProcess {
  // 반복 파싱을 지원하는 진입점으로 자식을 실행한다.
  const child = forkExtractor(extractor, "--worker");
  // kill의 오류 이벤트가 동기적으로 재진입하는 경우에도 한 번만 종료를 요청한다.
  let terminating = false;
  /**
   * IPC를 더 이상 사용할 수 없으면 원본 접근이 끝나도록 자식을 중단한다.
   */
  function terminate() {
    // 이미 종료되었거나 종료 신호를 보낸 자식은 close 이벤트만 기다린다.
    if (terminating || child.exitCode !== null || child.signalCode !== null) return;
    terminating = true;
    child.kill("SIGKILL");
  }
  // 유휴 상태에서도 오류 이벤트를 처리하고 부모와 연결이 끊긴 자식을 폐기한다.
  child.on("error", terminate);
  child.once("disconnect", terminate);
  // 정상 응답 없이 종료된 파일은 close까지 기다려 원본을 안전하게 삭제할 수 있다.
  const closed = new Promise<void>((done) => child.once("close", done));
  return { child, key, closed, terminate };
}

/**
 * 재사용 자식에 한 파일을 전달한 뒤 응답을 검증한다. 실패로 폐기할 때는 파일 접근 종료를 기다린다.
 * @param parser 현재 자식과 종료 대기 상태.
 * @param path 다운로드가 끝난 임시 원본의 경로.
 * @param signal 파일 추출 또는 워커 수명의 중단 신호.
 * @param timeout 파일별 제한 시간의 만료 신호.
 * @returns 요청과 일치하는 구조화 문서.
 * @throws 파싱 오류, 응답 오류, IPC 실패, 취소 또는 제한 시간 초과.
 */
function requestExtraction(parser: ParserProcess, path: string, signal: AbortSignal, timeout: AbortSignal) {
  // 같은 자식의 응답이라도 현재 파일의 응답인지를 식별자로 검사한다.
  const id = randomUUID();
  // 현재 요청의 이벤트 처리기를 등록할 IPC 채널이다.
  const { child } = parser;
  // 워커 중단과 파일별 제한을 같은 중단 경로에서 처리한다.
  const deadline = AbortSignal.any([signal, timeout]);
  return new Promise<AttachmentExtraction>((done, reject) => {
    // 폐기를 시작했으면 이후 메시지를 무시하고 close 이벤트에서 오류를 반환한다.
    let failure: Error | undefined;
    // 이전 요청의 늦은 전송 콜백이 다음 요청에 영향을 주지 않도록 완료 여부를 기록한다.
    let settled = false;
    /** 이번 요청의 이벤트만 제거해 후속 요청과 자식 수명 관리에 영향을 주지 않는다. */
    function cleanup() {
      settled = true;
      deadline.removeEventListener("abort", abort);
      child.off("message", receive);
      child.off("error", discard);
      child.off("close", closed);
    }
    /**
     * 정상 응답을 기다릴 수 없는 자식을 중단한다.
     * @param error 자식을 폐기하게 된 이유. 최초 실패만 보관한다.
     */
    function discard(error: Error) {
      // 전송 콜백이 늦게 실행되어 이미 완료한 요청의 자식을 중단하지 않도록 한다.
      if (settled || failure) return;
      failure = error;
      parser.terminate();
    }
    /** 취소 또는 시간 만료 시 현재 파싱을 강제 중단한다. */
    function abort() {
      discard(new Error("첨부 추출 시간 제한을 초과했습니다."));
    }
    /**
     * 자식 자원 정리 후 파일 실패를 반환한다.
     * @param code 자식 종료 코드. 신호로 종료됐으면 null이다.
     */
    function closed(code: number | null) {
      // 종료 원인에 파일 취소 사유가 있으면 그 사유를 우선 반환한다.
      cleanup();
      reject(signal.aborted ? signal.reason : failure ?? new Error(`첨부 추출 프로세스가 종료됐습니다 (${code}).`));
    }
    /**
     * 현재 요청으로 확인된 응답만 정규화된 문서나 파싱 오류로 전달한다.
     * @param value 자식에서 받은 검증 전 IPC 메시지.
     */
    function receive(value: unknown) {
      // 중단을 시작했으면 종료가 확인되기 전까지 파일 작업을 완료하지 않는다.
      if (failure) return;
      // IPC 메시지의 필드는 아래에서 요청 식별자, 결과와 오류 순으로 검사한다.
      const reply = value as { id?: unknown; result?: AttachmentExtraction; error?: unknown; permanent?: unknown } | null;
      if (reply?.id === id) {
        // 정상 결과와 파싱 오류 모두 파일 처리가 끝났음을 의미한다.
        if (reply.result && reply.error === undefined && validExtraction(reply.result)) {
          cleanup();
          done(reply.result);
          return;
        }
        if (reply.result === undefined && typeof reply.error === "string" &&
            (reply.permanent === undefined || typeof reply.permanent === "boolean")) {
          cleanup();
          reject(reply.permanent ? new PermanentExtractionError(reply.error) : new Error(reply.error));
          return;
        }
      }
      // 형식이 맞지 않는 자식은 정상 결과를 보장할 수 없으므로 폐기한다.
      discard(new Error("첨부 추출 프로세스의 응답이 올바르지 않습니다."));
    }
    /**
     * IPC 요청 전송에 실패한 경우 현재 자식을 폐기한다.
     * @param error 실패 원인. 전송이 성공하면 null이다.
     */
    function sent(error: Error | null) {
      if (error) discard(error);
    }
    // 실행 직후 종료되거나 취소돼도 결과를 놓치지 않도록 전송 전에 등록한다.
    child.on("message", receive);
    child.on("error", discard);
    child.once("close", closed);
    deadline.addEventListener("abort", abort, { once: true });
    if (deadline.aborted) {
      abort();
    } else {
      // IPC 전송의 동기 예외와 콜백 오류 모두 자식 종료 후 반환한다.
      try {
        child.send({ id, path }, sent);
      } catch (error) {
        discard(error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
}

/**
 * 워커 전용 자식 실행기를 만든다. 첫 추출에 자식을 생성하고 작업 완료 또는 장애에 맞춰 재사용한다.
 * @returns 파일을 순차 처리하는 extract와 자식 종료를 기다리는 close.
 */
export function createAttachmentExtractionRunner() {
  // 워커 종료 시 단건 실행과 재사용 실행을 모두 취소한다.
  const lifecycle = new AbortController();
  // 워커에서 동시에 보유하는 재사용 자식과 실행 중인 파일은 각각 하나다.
  let parser: ParserProcess | undefined;
  let active: Promise<AttachmentExtraction> | undefined;

  /**
   * 실행 설정에 맞는 자식을 준비하고 결과 또는 오류를 반환한다.
   * @param extractor 진입점, 모드, 실행 제한을 제공하는 추출기.
   * @param path 다운로드가 완료된 임시 원본 경로.
   * @param signal 파일 선점 상실 또는 워커 중단 신호.
   * @returns 검증된 문서.
   * @throws 추출 오류, 취소 또는 종료된 실행기에 대한 요청.
   */
  async function run(extractor: AttachmentExtractor, path: string, signal: AbortSignal) {
    // 파일의 선점과 실행기 수명이 모두 유효할 때만 작업을 시작한다.
    const stopping = AbortSignal.any([signal, lifecycle.signal]);
    stopping.throwIfAborted();
    // 파일별 제한은 기존 자식 종료를 기다리는 구간부터 적용한다.
    const timeout = AbortSignal.timeout(extractor.timeoutMs);
    // 같은 진입점과 힙 제한인 파일만 현재 자식을 공유한다.
    const key = JSON.stringify([resolve(extractor.entrypoint), extractor.maxOldSpaceMiB]);
    // 호환되지 않거나 종료 중인 자식의 자원 정리를 확인한 뒤 새 자식을 시작한다.
    if (parser && (!extractor.reuseProcess || parser.key !== key || !parser.child.connected ||
        parser.child.killed || parser.child.exitCode !== null || parser.child.signalCode !== null)) {
      await stopParser();
    }
    // 이전 자식을 정리하는 동안 만료되면 새 자식을 시작하지 않는다.
    stopping.throwIfAborted();
    if (timeout.aborted) throw new Error("첨부 추출 시간 제한을 초과했습니다.");
    // 단건 모드에서는 기존 argv 및 응답 프로토콜을 유지한다.
    if (!extractor.reuseProcess) return runExtractionProcess(extractor, path, stopping, timeout);
    // 최초 파일 또는 자식 폐기 다음 파일에서만 프로세스를 생성한다.
    if (!parser) {
      const started = startParser(extractor, key);
      parser = started;
      // 유휴 자식도 종료를 관찰하며 새 자식의 참조를 실수로 지우지 않는다.
      void started.closed.then(clearClosedParser);
      /** 종료한 자식이 아직 현재 자식이면 재사용 대상에서 제거한다. */
      function clearClosedParser() {
        if (parser === started) parser = undefined;
      }
    }
    // 현재 자식에 파일 하나를 보내고 완료 또는 자원 정리를 기다린다.
    return requestExtraction(parser, path, stopping, timeout);
  }

  /** 현재 재사용 자식을 중단하고 운영체제의 자원 회수를 기다린다. */
  async function stopParser() {
    // 종료하는 동안 현재 참조가 정리되어도 같은 자식의 완료를 기다린다.
    const current = parser;
    if (!current) return;
    current.terminate();
    await current.closed;
  }

  return {
    /**
     * 한 파일을 실행한다. 파일 완료 후 다음 호출을 허용한다.
     * @param extractor 파일 형식에 등록된 추출기와 실행 설정.
     * @param path 다운로드가 완료된 임시 원본 경로.
     * @param signal 파일 또는 워커의 중단 신호.
     * @returns 검증된 문서.
     * @throws 중복 요청, 추출 오류, 취소 또는 시간 제한 초과.
     */
    async extract(extractor: AttachmentExtractor, path: string, signal: AbortSignal) {
      // 응답과 원본의 대응을 보장하기 위해 중첩 추출을 받지 않는다.
      if (active) throw new Error("첨부 추출이 이미 진행 중입니다.");
      // close도 진행 중 파일의 정리를 기다릴 수 있도록 완료를 보관한다.
      active = run(extractor, path, signal);
      try {
        return await active;
      } finally {
        // 오류가 발생해도 후속 작업을 받을 수 있게 현재 파일을 비운다.
        active = undefined;
      }
    },
    /** 신규 요청을 막고 진행 중인 파일과 유휴 자식이 자원을 반환할 때까지 대기한다. */
    async close() {
      // 진행 중인 작업을 중단하고 이후 작업의 신규 실행을 차단한다.
      lifecycle.abort();
      try {
        await active;
      } catch {
        // 진행 중 작업의 오류는 extract 호출자가 처리한다.
      } finally {
        await stopParser();
      }
    },
  };
}

/**
 * IPC 결과가 지원하는 문서 스키마이며 단위마다 블록 목록이 있는지 확인한다.
 * @param result 자식 프로세스가 전달한 결과 메시지의 본문.
 * @returns 지원 스키마의 구조화 단위가 하나 이상 있으면 true.
 */
function validExtraction(result: AttachmentExtraction) {
  // 구형 응답 또는 잘못된 단위는 저장 단계에 전달하지 않는다.
  return result.document?.schemaVersion === 1 && Array.isArray(result.document.units)
    && result.document.units.length > 0 && result.document.units.every((unit) => Array.isArray(unit?.blocks));
}
