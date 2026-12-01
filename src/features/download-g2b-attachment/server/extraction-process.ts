import { fork } from "node:child_process";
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
 * 추출 자식 프로세스의 종료를 확인한 뒤 결과를 반환해 호출자가 임시 원본을 안전하게 정리할 수 있게 한다.
 * @param extractor 등록된 진입점과 실행 제한. 자식은 원본 경로를 받고 IPC로 구조화 문서 또는 실패 원인을 전달한다.
 * @param path 다운로드가 끝난 임시 원본 경로.
 * @param signal 워커 종료 또는 작업 선점 상실을 알리는 신호.
 * @returns 자식 프로세스가 정상 종료하면 검증된 구조화 문서 결과.
 * @throws 실행·추출 실패, 중단 또는 추출 시간 제한 초과 시 오류를 전달한다.
 */
export function runExtractionProcess(extractor: AttachmentExtractor, path: string, signal: AbortSignal): Promise<AttachmentExtraction> {
  const extraction = AbortSignal.any([signal, AbortSignal.timeout(extractor.timeoutMs)]);
  extraction.throwIfAborted();
  return new Promise((resolveResult, reject) => {
    const child = fork(resolve(extractor.entrypoint), [path], {
      // 파서는 임시 파일만 읽으므로 DB 인증 정보가 들어 있는 부모 환경을 상속하지 않는다.
      env: { NODE_ENV: "production", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        ATTACHMENT_MODEL_CACHE: process.env.ATTACHMENT_MODEL_CACHE },
      // 부모 워커와 함께 컨테이너 메모리를 사용하므로 자식의 V8 힙 상한을 둔다.
      execArgv: [`--max-old-space-size=${extractor.maxOldSpaceMiB}`],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      windowsHide: true,
    });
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
