import { randomUUID } from "node:crypto";
import {
  ATTACHMENT_EVENT_RETRY_SECONDS,
  ATTACHMENT_LEASE_SECONDS,
  ATTACHMENT_MAX_ATTEMPTS,
  ATTACHMENT_RETRY_BASE_SECONDS,
} from "@/shared/config/g2b-attachment-worker";
import { findAttachmentExtractor, htmlAttachment, isHtmlAttachment, type AttachmentExtraction, type AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { countDocumentCharacters } from "@/shared/model/g2b/attachment-document";
import type { G2bDatabase } from "./database";
import { readAttachmentExtractionSettings } from "./attachment-extraction-settings";

/** 수집 자료를 다시 읽을 때 사용하는 업무별 식별자다. */
export type AttachmentOwner = { section: "notices" | "order-plans" | "prior-specs"; number: string; revision: string };

/** 공개 목록의 행과 기존 다운로드 경로를 재현하는 데 필요한 정보다. */
export type AttachmentDownload =
  // 일반·기타 공고의 기존 링크 생성기가 반환한 다운로드 주소다.
  | { kind: "direct"; href: string }
  // 공통 메타데이터를 재조회할 때 사용할 공개 목록의 해당 행과 출처다.
  | { kind: "public"; scope: "order-plan" | "prior-spec" | "notice-post" | "private-notice" |
      "base-amount-adjustment" | "construction-specification" | "mas-notice" | "mas-specification"; row: Record<string, unknown> }
  // 제안요청서의 다운로드 해석에는 파일 작업의 그룹·순번·이름·경로를 사용한다.
  | { kind: "proposal" };

/** 파일 식별자와 원본이 저장되기 전에 사용할 수 있는 선택 다운로드 정보다. */
export type AttachmentJobFile = {
  /** 공고서 쌍의 우선순위를 등록 시 확정했으면 워커에서 다시 비교하지 않는다. */
  noticePreferenceResolved?: true;
  id: string; filename: string; owner: AttachmentOwner; source: string;
  group: string; seq: string; path?: string; bytes?: number;
  /** 조기 등록 시 저장하며 구형 작업은 수집 원본에서 다시 조회한다. */
  download?: AttachmentDownload;
};

// 해시 확인, 구조화 문서 추출과 HTML 원본 보관을 구분한다.
type Mode = "hash_only" | "extract" | "store_original";
type Claim = { file: AttachmentJobFile; token: string; attempts: number; mode: Mode };
/** 신규 문서 또는 재사용할 결과 ID와 함께 추출 결과의 캐시 키를 전달한다. */
type ExtractionOutcome = {
  /** 문서를 해석한 추출 형식이다. */
  format: string;
  /** 결과 재사용 가능 여부를 결정하는 추출기 버전이다. */
  version: string;
} & (
  // 기존 결과를 그대로 연결할 때는 정밀도 손실 없이 DB 식별자를 전달한다.
  { resultId: string; result?: never; original?: never } |
  // 저장된 결과가 없을 때는 새로 추출한 문서를 전달한다.
  { result: AttachmentExtraction; resultId?: never; original?: never } |
  // 다운로드 원본과 응답에 명시된 문자 인코딩을 보관한다.
  { original: { body: Buffer; charset?: string }; resultId?: never; result?: never }
);
/** 다운로드 성공의 해시와 선택 추출 결과, 또는 실패의 오류와 재시도 여부다. */
type Outcome = { hash: string; extraction?: ExtractionOutcome } | { error: string; retry: boolean };
type AttachmentEvent = AttachmentOwner & { id: number; failures: number; generation: number };

// 운영자가 실패 횟수를 초기화한 뒤에도 이전 처리 결과를 거부할 수 있도록 세대를 함께 확인한다.
const currentEvent = "id = ? AND failures = ? AND generation = ? AND failed_at IS NULL";

// 본문 저장의 DB 왕복을 줄이면서 배치의 바인딩 크기를 제한한다.
function* unitBatches(units: string[]) {
  let batch: string[] = [];
  let bytes = 2;
  for (const [index, text] of units.entries()) {
    const entry = JSON.stringify([index + 1, text]);
    const entryBytes = Buffer.byteLength(entry) + 1;
    if (batch.length && bytes + entryBytes > 128 * 1024) {
      yield `[${batch.join(",")}]`;
      batch = [];
      bytes = 2;
    }
    batch.push(entry);
    bytes += entryBytes;
  }
  if (batch.length) yield `[${batch.join(",")}]`;
}

/**
 * 첨부 전용 상태와 실행권을 관리한다. 외부 다운로드 중에는 트랜잭션을 열어 두지 않는다.
 * @param db 큐와 결과 테이블에 접근할 DB.
 * @param workerToken dispatch에서 발급한 토큰. 전달되면 큐 변경 시 워커 실행권도 확인한다.
 * @param resolveExtractor 자동·수동 접수에서 작업 모드와 캐시 키를 결정한다.
 * @returns 작업 등록, 선점, 갱신 및 결과 저장을 수행하는 큐 저장소.
 */
export function openAttachmentQueue(db: G2bDatabase, workerToken?: string, resolveExtractor = findAttachmentExtractor) {
  // PostgreSQL에서는 실행권과 대기 행을 명시적으로 잠그고 DB 시각을 사용한다.
  const postgres = db.dialect === "postgres";
  const now = postgres ? "floor(extract(epoch FROM statement_timestamp()))::bigint" : "unixepoch()";
  // 같은 SQL 안에서 잠금 대기와 갱신이 끝난 시점의 만료 여부까지 검사한다.
  const liveNow = "floor(extract(epoch FROM clock_timestamp()))::bigint";
  const lockWorker = postgres ? " FOR UPDATE" : "";
  // 잠금 기반 경로와 단일 SQL 갱신에서 동일한 실행권 상실 오류를 사용한다.
  const workerLeaseLost = "첨부 워커 실행권이 만료되었거나 교체되었습니다.";
  // 바인딩한 JSON 배열에서 번호와 본문을 추출한다.
  const unitRows = postgres ? "SELECT ?, (value ->> 0)::bigint, value ->> 1 FROM jsonb_array_elements(?::jsonb)"
    : "SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)";
  const insert = db.prepare(`INSERT INTO g2b_attachment_jobs(id,file,priority,mode) VALUES (?,?,?,?)
    ON CONFLICT(id) DO NOTHING`);
  const read = db.prepare(`SELECT j.status, j.priority, j.attempts, j.hash, j.error, j.mode,
    j.result_id AS "resultId", r.character_count AS "characterCount", r.unit_count AS "unitCount", r.format
    FROM g2b_attachment_jobs j LEFT JOIN g2b_attachment_results r ON r.id = j.result_id WHERE j.id = ?`);
  const findResult = db.prepare("SELECT id FROM g2b_attachment_results WHERE hash = ? AND format = ? AND extractor_version = ?");
  const ownsJob = `id = ? AND token = ? AND status = 'running' AND expires_at > ${now}`;
  /**
   * dispatch 행에서 현재 워커 실행권을 확인하고 필요하면 트랜잭션 종료까지 행을 잠근다.
   * @param lock 실행권 교체를 막기 위해 행 잠금을 획득할지 여부.
   * @throws 실행권이 교체·만료됐거나 DB 조회가 실패한 경우.
   */
  async function verifyWorker(lock: boolean) {
    // 잠금이 필요한 시작 검사에서만 행 잠금 구문을 추가한다.
    if (!await db.prepare(`SELECT 1 FROM g2b_attachment_dispatch WHERE id = 1 AND worker_token = ?
      AND worker_expires_at > ${now}${lock ? lockWorker : ""}`).get(workerToken!)) {
      // 실행권 없는 쓰기를 확정하지 않도록 트랜잭션에 실패를 전달한다.
      throw new Error(workerLeaseLost);
    }
  }
  /**
   * 실행권을 잠근 뒤 큐 변경을 실행하고, 종료 시 DB 시각으로 다시 확인한 뒤 커밋한다.
   * @param work 트랜잭션 안에서 실행할 큐 변경.
   * @param relockOnExit 종료 검사에서도 기존 잠금 조회를 사용하는 이벤트 처리 여부.
   * @returns 두 실행권 검사를 통과한 작업의 반환값.
   * @throws 작업이나 종료 검사가 실패하면 변경을 롤백하고 오류를 전달한다.
   */
  function workerTransaction<T>(work: () => Promise<T>, relockOnExit = false) {
    // 실행권 판정과 큐 변경을 같은 쓰기 트랜잭션에 묶는다.
    return db.transaction(async () => {
      // 작업을 시작하기 전에 dispatch 행을 잠가 실행권 교체를 직렬화한다.
      if (workerToken) await verifyWorker(true);
      // 잠금을 보유한 상태에서 작업 결과를 기다린다.
      const result = await work();
      // 이미 잠근 행에서 작업 도중의 실행권 만료를 검사한다.
      if (workerToken) await verifyWorker(relockOnExit);
      // 실행권이 유효할 때만 트랜잭션을 완료하도록 결과를 반환한다.
      return result;
    });
  }
  return {
    /**
     * 수동 추출 요청은 이전 해시 확인 작업도 추출로 승격하며 저장된 결과를 재사용한다.
     * @returns 작업 상태와 신규 등록·승격·재대기로 실행 요청이 필요한지를 반환한다.
     * @throws DB 조회나 저장 실패 시 등록 트랜잭션을 롤백한다.
     */
    enqueue(file: AttachmentJobFile, manual: boolean) {
      return db.transaction(async () => {
        const extractor = resolveExtractor(file.filename);
        // 수동 HTML 요청도 관리자가 HTML 보관을 선택했을 때만 원본을 저장한다.
        const original = manual && postgres && isHtmlAttachment(file.filename)
          && (await readAttachmentExtractionSettings(db)).fileFormats.includes(htmlAttachment.format);
        // 원본 보관과 문서 추출에서 결과 조회 키를 같은 방식으로 사용한다.
        const handler = original ? htmlAttachment : extractor;
        // 지원 대상이 아니면 기존 해시 확인 작업으로 접수한다.
        const mode: Mode = original ? "store_original" : extractor ? "extract" : "hash_only";
        const inserted = await insert.run(file.id, JSON.stringify(file), Number(manual), mode);
        let changed = Boolean(inserted.rowsAffected);
        if (manual && handler) {
          const current = await read.get(file.id);
          if (!current) return;
          if (current.resultId != null) return { job: current, shouldDispatch: false };
          const cached = typeof current.hash === "string" && current.status !== "running"
            ? await findResult.get(current.hash, handler.format, handler.version) : undefined;
          // 이미 수동 추출 대기 중인 작업은 다시 제출해도 새 실행을 예약하지 않는다.
          const alreadyPending = current.status === "pending" && Number(current.priority) === 1 && current.mode === mode;
          if (alreadyPending && !cached) return { job: current, shouldDispatch: changed };
          await db.prepare(`UPDATE g2b_attachment_jobs SET priority = 1, mode = ?,
            status = CASE WHEN status = 'running' THEN status WHEN CAST(? AS BIGINT) IS NOT NULL THEN 'succeeded' ELSE 'pending' END,
            result_id = ?, available_at = 0,
            attempts = CASE WHEN mode = 'hash_only' OR status IN ('failed','succeeded') THEN 0 ELSE attempts END,
            error = NULL WHERE id = ?`).run(mode, cached?.id ?? null, cached?.id ?? null, file.id);
          changed = true;
        } else if (manual) {
          const updated = await db.prepare(`UPDATE g2b_attachment_jobs SET priority = 1, status = 'pending', available_at = 0,
            attempts = CASE WHEN status = 'failed' THEN 0 ELSE attempts END, error = NULL
            WHERE id = ? AND (status IN ('retry_wait', 'failed') OR (status = 'pending' AND priority = 0))`).run(file.id);
          changed ||= Boolean(updated.rowsAffected);
        }
        const current = await read.get(file.id);
        return current && { job: current, shouldDispatch: manual && changed && current.status === "pending" };
      });
    },
    /** 현재 파일의 상태와 해시를 관리자 화면에 반환한다. */
    status(id: string) { return read.get(id); },
    /**
     * 동일한 원본 바이트, 형식, 추출기 버전으로 저장된 결과를 찾아 작업에 연결할 ID를 준비한다.
     * @param hash 다운로드한 원본의 해시.
     * @param extractor 캐시 키에 사용할 추출 형식과 버전.
     * @returns 저장된 결과 ID의 문자열 또는 결과가 없을 때 undefined.
     * @throws DB 조회가 실패한 경우.
     */
    async findExtractionId(hash: string, extractor: Pick<AttachmentExtractor, "format" | "version">) {
      // 기존 고유 키 조회를 재사용해 결과 식별자를 얻는다.
      const saved = await findResult.get(hash, extractor.format, extractor.version);
      // PostgreSQL의 BIGINT를 숫자로 변환하지 않고 정밀도를 유지한다.
      return saved ? String(saved.id) : undefined;
    },
    /** DB 시각에 실행 가능한 가장 이른 수집 이벤트를 반환한다. */
    async event() {
      return await db.prepare(`SELECT id, section, number, revision, failures, generation FROM g2b_attachment_events
        WHERE failed_at IS NULL AND available_at <= ${now} ORDER BY available_at, id LIMIT 1`)
        .get() as AttachmentEvent | undefined;
    },
    /**
     * 현재 이벤트를 삭제하고 첨부 작업 등록을 같은 트랜잭션에서 확정한다.
     * @param event 삭제 조건에 사용할 이벤트와 처리 세대.
     * @param files 해당 이벤트로 등록할 첨부 파일 목록.
     * @returns 등록을 확정하면 true, 해당 시도가 이미 종료됐으면 false.
     * @throws 워커 실행권 상실이나 DB 오류로 이벤트 삭제와 등록이 취소된 경우.
     */
    consume(event: AttachmentEvent, files: AttachmentJobFile[]) {
      return workerTransaction(async () => {
        const deleted = await db.prepare(`DELETE FROM g2b_attachment_events WHERE ${currentEvent}`)
          .run(event.id, event.failures, event.generation);
        if (!deleted.rowsAffected) return false;
        for (const file of files) {
          // 이벤트로 확정된 HTML도 자동 등록과 같은 저장 모드로 접수한다.
          const mode: Mode = postgres && isHtmlAttachment(file.filename) ? "store_original"
            : resolveExtractor(file.filename) ? "extract" : "hash_only";
          await insert.run(file.id, JSON.stringify(file), 0, mode);
        }
        return true;
      }, true);
    },
    /**
     * 최신 이벤트 시도의 다음 실행 시각을 계산하고 재시도 일정이 소진되면 최종 실패로 기록한다.
     * @param event 갱신 조건과 실패 횟수 계산에 사용할 이벤트.
     * @param error 저장할 실패 사유. 앞 300자까지 기록한다.
     * @returns 갱신한 이벤트의 실패 상태 또는 이미 처리된 시도라면 undefined.
     * @throws 워커 실행권 확인이나 DB 갱신에 실패한 경우.
     */
    async failEvent(event: AttachmentEvent, error: string) {
      const retry = ATTACHMENT_EVENT_RETRY_SECONDS[event.failures];
      return workerTransaction(() => db.prepare(`UPDATE g2b_attachment_events SET failures = failures + 1, error = ?,
        available_at = ${now} + ?, failed_at = CASE WHEN CAST(? AS INTEGER) = 1 THEN ${now} END
        WHERE ${currentEvent} RETURNING failures, available_at AS "retryAt", failed_at AS "failedAt"`)
        .get(error.slice(0, 300), retry ?? 0, Number(retry === undefined), event.id, event.failures, event.generation), true);
    },
    /**
     * 실행할 후보가 있을 때만 쓰기 트랜잭션을 열어 만료·재시도 대기를 회수한다.
     * 같은 트랜잭션에서 수동 우선, 등록 순서로 하나의 파일을 선점한다.
     * @returns 선점한 작업과 새 토큰 또는 실행할 작업이 없을 때 undefined.
     * @throws 워커 실행권 확인 또는 DB 조회와 갱신에 실패한 경우.
     */
    async claim(): Promise<Claim | undefined> {
      // 유휴 워커가 수집 저장과 쓰기 잠금을 두고 경쟁하지 않게 먼저 읽기만 한다.
      const ready = await db.prepare(`SELECT 1 WHERE
        EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'pending') OR
        EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'retry_wait' AND available_at <= ${now}) OR
        EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'running' AND expires_at <= ${now})`).get();
      if (!ready) return;
      const token = randomUUID();
      return workerTransaction(async () => {
        // 재시도 시각이 지난 작업은 재시도 부분 인덱스로 찾아 대기 상태로 되돌린다.
        await db.prepare(`UPDATE g2b_attachment_jobs SET status = 'pending'
          WHERE status = 'retry_wait' AND available_at <= ${now}`).run();
        // 만료 부분 인덱스로 기존 선점을 회수하고 시도 한도에 도달한 작업은 실패 처리한다.
        await db.prepare(`UPDATE g2b_attachment_jobs
          SET status = CASE WHEN attempts >= ${ATTACHMENT_MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
          token = NULL, expires_at = NULL, error = '첨부 작업 선점 만료'
          WHERE status = 'running' AND expires_at <= ${now}`).run();
        // 복구한 작업도 같은 호출에서 수동 우선과 등록 순서에 따라 선점할 수 있게 한다.
        const row = await db.prepare(`UPDATE g2b_attachment_jobs
          SET status = 'running', token = ?, expires_at = ${now} + ${ATTACHMENT_LEASE_SECONDS}, attempts = attempts + 1
          WHERE position = (SELECT position FROM g2b_attachment_jobs WHERE status = 'pending'
            ORDER BY priority DESC, position LIMIT 1) RETURNING file, attempts, mode`).get(token);
        if (row) return { file: JSON.parse(String(row.file)), token, attempts: Number(row.attempts), mode: row.mode as Mode };
      });
    },
    /**
     * 워커 실행권과 작업 선점이 모두 유효하면 DB 시각을 기준으로 선점을 연장한다.
     * @param claim 최초 선점 시 반환된 작업 ID와 선점 토큰.
     * @returns 선점이 연장되면 true, 작업 선점만 상실했으면 false.
     * @throws 워커 실행권이 없거나 DB 실행이 실패하면 연장을 롤백하고 오류를 전달한다.
     */
    async renew(claim: Claim) {
      // PostgreSQL 워커는 dispatch 잠금과 조건부 갱신을 같은 SQL에서 수행한다.
      if (postgres && workerToken) {
        // 최종 만료 확인이 실패하면 같은 트랜잭션에서 작업 선점 연장도 취소한다.
        return db.transaction(async () => {
          // 갱신 결과를 집계한 뒤 실행권을 검사해 작업 행 잠금 대기 중 만료도 감지한다.
          const renewed = await db.prepare(`WITH locked_worker AS MATERIALIZED (
            SELECT worker_expires_at FROM g2b_attachment_dispatch
            WHERE id = 1 AND worker_token = ? AND worker_expires_at > ${liveNow} FOR UPDATE
          ), renewed_job AS (
            UPDATE g2b_attachment_jobs SET expires_at = ${liveNow} + ${ATTACHMENT_LEASE_SECONDS}
            FROM locked_worker
            WHERE g2b_attachment_jobs.id = ? AND token = ? AND status = 'running'
              AND expires_at > ${liveNow} AND worker_expires_at > ${liveNow}
            RETURNING 1
          )
          SELECT renewed_job_count > 0 AS renewed, worker_expires_at > ${liveNow} AS valid
          FROM (SELECT COUNT(*) AS renewed_job_count FROM renewed_job) AS completed
          LEFT JOIN locked_worker ON true`).get(workerToken, claim.file.id, claim.token);
          // 워커 실행권 상실은 작업 선점 상실과 구분해 기존 오류로 전파한다.
          if (!renewed?.valid) throw new Error(workerLeaseLost);
          // 워커가 유효한 경우 이 작업에 대한 연장 성공 여부를 반환한다.
          return Boolean(renewed.renewed);
        });
      }
      // 워커 토큰을 받지 않은 경로와 SQLite는 기존 작업 선점 검사를 사용한다.
      return workerTransaction(async () => Boolean((await db.prepare(`UPDATE g2b_attachment_jobs SET expires_at = ${now} + ${ATTACHMENT_LEASE_SECONDS}
        WHERE id = ? AND token = ? AND status = 'running' AND expires_at > ${now}`)
        .run(claim.file.id, claim.token)).rowsAffected));
    },
    /**
     * 현재 실행권을 확인하고 구조화 추출 결과를 저장하거나 기존 결과를 재사용한 뒤 같은 트랜잭션에서 작업 상태를 확정한다.
     * PostgreSQL에서 새 결과를 저장할 때 메타데이터와 첫 본문 배치를 한 문장으로 기록하고 남은 배치를 이어서 저장한다.
     * @param claim 워커가 선점한 작업과 실행권.
     * @param outcome 다운로드 해시와 선택적 구조화 결과 또는 실패 및 재시도 정보.
     * @returns 작업 상태를 확정하면 true, 실행권을 이미 잃었으면 false.
     * @throws 필요한 결과가 없거나 저장 중 실행권을 잃거나 DB 쓰기에 실패한 경우.
     */
    async finish(claim: Claim, outcome: Outcome) {
      return workerTransaction(async () => {
        const key = [claim.file.id, claim.token] as const;
        const job = await db.prepare(`SELECT mode FROM g2b_attachment_jobs WHERE ${ownsJob}`).get(...key);
        if (!job) return false;
        // 해시 확인 실행 중 저장 작업으로 승격되었으면 다음 선점에서 저장한다.
        const promoted = claim.mode === "hash_only" && job.mode !== "hash_only";
        const success = "hash" in outcome;
        if (success && claim.mode !== "hash_only" && !outcome.extraction) {
          throw new Error("첨부 추출 작업에 완료 결과가 없습니다.");
        }
        const retry = !success && outcome.retry && claim.attempts < ATTACHMENT_MAX_ATTEMPTS;
        // 재사용 시 조회한 ID를 갖고 있으면 마지막 작업 갱신에서 키 일치를 검사한다.
        const cached = success && outcome.extraction?.resultId !== undefined ? outcome.extraction : undefined;
        // 작업에 연결할 신규 또는 재사용 결과 ID를 준비한다.
        let resultId = cached?.resultId ?? null;
        // 새 결과는 원본 바이트 또는 구조화 문서 중 작업에 해당하는 본문을 저장한다.
        if (success && outcome.extraction && !cached) {
          const { format, version, result, original } = outcome.extraction;
          let saved = await findResult.get(outcome.hash, format, version);
          // HTML에는 문서 단위가 없으므로 단위 수는 0으로 기록하고 원본을 별도 테이블에 연결한다.
          if (!saved && original) {
            // 고유 해시·형식·버전의 결과를 확보한 뒤 원본 바이트를 같은 완료 트랜잭션에서 삽입한다.
            saved = await db.prepare(`WITH saved_result AS (
              INSERT INTO g2b_attachment_results(hash,format,extractor_version,unit_count,character_count)
              VALUES (?,?,?,0,0) ON CONFLICT(hash,format,extractor_version) DO NOTHING RETURNING id
            )
            INSERT INTO g2b_attachment_html_originals(result_id,body,charset)
            SELECT id, decode(?, 'base64'), ? FROM saved_result RETURNING result_id AS id`)
              .get(outcome.hash, format, version, original.body.toString("base64"), original.charset ?? null);
            // 동시 저장이 먼저 끝났으면 해당 결과를 재사용한다.
            saved ??= await findResult.get(outcome.hash, format, version);
          }
          if (!saved && result) {
            // 검증된 문서 단위의 블록에서 결과 요약에 사용할 전체 글자 수를 계산한다.
            const { document } = result;
            const characterCount = document.units.reduce((count, unit) => count + countDocumentCharacters(unit.blocks), 0);
            // 재사용 키와 문서 요약을 기록하고 본문이 참조할 결과 ID를 반환하는 문장이다.
            const insertResult = `INSERT INTO g2b_attachment_results(hash,format,extractor_version,unit_count,character_count)
              VALUES (?,?,?,?,?) RETURNING id`;
            // 두 DB에서 동일한 추출 키와 문서 요약을 바인딩한다.
            const metadata = [outcome.hash, format, version, document.units.length, characterCount] as const;
            // SQLite는 메타데이터를 먼저 저장해 기존 본문 INSERT에서 사용할 결과 ID를 확보한다.
            if (!postgres) saved = await db.prepare(insertResult).get(...metadata);
            // 저장한 JSON의 전체 크기를 기록하기 위한 바이트 누적값이다.
            let bytes = 0;
            /**
             * 단위마다 스키마 버전을 붙여 개별 미리보기에서 읽을 JSON을 만든다.
             * @param unit 추출 순서대로 전달되는 구조화 문서 단위.
             * @returns 저장할 JSON 문자열과 함께 바이트 합계를 갱신한다.
             */
            const units = document.units.map((unit) => {
              // 단위와 스키마를 한 행의 JSON으로 직렬화한다.
              const payload = JSON.stringify({ schemaVersion: document.schemaVersion, ...unit });
              // 직렬화된 본문의 실제 저장 크기를 합산한다.
              bytes += Buffer.byteLength(payload, "utf8");
              // 배치 저장에 사용할 문자열을 전달한다.
              return payload;
            });
            // 기존 크기 기준과 문서 순서를 유지하면서 배치를 하나씩 생성한다.
            const batches = unitBatches(units);
            // PostgreSQL은 반환된 결과 ID로 첫 배치를 즉시 저장해 SQL 왕복을 줄인다.
            if (postgres) {
              // 첫 배치만 소비하고 본문이 없으면 본문 행을 만들지 않는 빈 배열을 사용한다.
              const firstBatch = batches.next().value;
              const firstPayload = typeof firstBatch === "string" ? firstBatch : "[]";
              // 첫 배치에 메타데이터의 ID를 연결하고 이후 배치와 작업 상태 갱신에 사용할 ID를 반환한다.
              saved = await db.prepare(`WITH saved_result AS (${insertResult}),
                inserted_units AS (
                  INSERT INTO g2b_attachment_document_units(result_id,unit_number,payload)
                  SELECT saved_result.id, (value ->> 0)::bigint, value ->> 1
                  FROM saved_result CROSS JOIN jsonb_array_elements(?::jsonb)
                )
                SELECT id FROM saved_result`).get(...metadata, firstPayload);
            }
            // 같은 결과 ID에 순번과 본문을 추가하는 배치 문장을 준비한다.
            const insertDocument = db.prepare(`INSERT INTO g2b_attachment_document_units(result_id,unit_number,payload)
              ${unitRows}`);
            // PostgreSQL은 남은 배치를, SQLite는 전체 배치를 같은 트랜잭션에서 순서대로 저장한다.
            for (const batch of batches) await insertDocument.run(saved!.id, batch);
            // 문서 형식과 저장량을 기존 운영 로그에 기록한다.
            console.info("[첨부 추출 JSON 크기]", { format, bytes });
          }
          if (!saved) throw new Error("재사용할 첨부 추출 결과가 없습니다.");
          // 이후 작업 상태 갱신에서 같은 결과 ID를 사용한다.
          resultId = String(saved.id);
        }
        // 재사용 ID와 전체 키의 일치 여부를 작업 상태를 바꾸는 문장에서 확인한다.
        const cacheGuard = cached ? ` AND EXISTS (SELECT 1 FROM g2b_attachment_results
          WHERE id = ? AND hash = ? AND format = ? AND extractor_version = ?)` : "";
        // 신규 결과나 실패 경로에는 재사용 키 바인딩을 추가하지 않는다.
        const cacheKey = cached && success ? [cached.resultId!, outcome.hash, cached.format, cached.version] : [];
        // 작업 실행권과 재사용 키가 유효할 때만 상태와 결과 연결을 확정한다.
        const updated = await db.prepare(`UPDATE g2b_attachment_jobs SET status = ?, available_at = ${now} + ?,
          hash = COALESCE(?, hash), error = ?, result_id = ?, token = NULL, expires_at = NULL WHERE ${ownsJob}${cacheGuard}`)
          .run(promoted ? "pending" : success ? "succeeded" : retry ? "retry_wait" : "failed",
            !promoted && retry ? ATTACHMENT_RETRY_BASE_SECONDS * 2 ** (claim.attempts - 1) : 0,
            success ? outcome.hash : null, success || promoted ? null : outcome.error, resultId, ...key, ...cacheKey);
        // 본문 저장 도중 실행권이 만료되면 결과까지 함께 롤백한다.
        if (!updated.rowsAffected) throw new Error(cached
          ? "재사용할 첨부 추출 결과 또는 첨부 작업 실행권이 유효하지 않습니다."
          : "첨부 작업 실행권이 결과 저장 중 만료되었습니다.");
        return true;
      });
    },
  };
}
