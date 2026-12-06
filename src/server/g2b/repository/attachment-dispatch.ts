import { randomUUID } from "node:crypto";
import { ATTACHMENT_DISPATCH_WINDOW_SECONDS, ATTACHMENT_LEASE_SECONDS } from "@/shared/config/g2b-attachment-worker";
import type { G2bDatabase } from "./database";

/** GitHub 호출 전후에 짧은 예약만 저장하며 네트워크 요청 중 DB 트랜잭션을 유지하지 않는다. */
export function openAttachmentDispatch(db: G2bDatabase) {
  // 조회와 예약의 준비·만료 조건을 동일한 DB 시각 기준으로 계산한다.
  const now = db.dialect === "postgres" ? "floor(extract(epoch FROM statement_timestamp()))::bigint" : "unixepoch()";
  // 기존 SQLite 수집 경로만 이벤트 단독 기동을 지원한다.
  const legacyEvent = db.dialect === "postgres" ? ""
    : `EXISTS (SELECT 1 FROM g2b_attachment_events WHERE failed_at IS NULL AND available_at <= ${now}) OR`;
  // 준비·재시도·만료 인덱스로 실행 가능한 작업만 확인한다.
  const dispatchable = `
    ${legacyEvent}
    EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'pending') OR
    EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'retry_wait' AND available_at <= ${now}) OR
    EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'running' AND expires_at <= ${now})
  `;
  // 실행 중인 워커와 유효한 예약이 모두 없을 때만 새로 호출한다.
  const canDispatch = `id = 1 AND expires_at <= ${now} AND worker_expires_at <= ${now} AND (${dispatchable})`;
  return {
    /**
     * 실행 가능 작업이 있을 때만 다른 워커와 경쟁해 예약 토큰을 발급한다.
     * @param activeCycle GitHub가 대기 또는 실행 중이라고 확인한 공고 연동 추출 실행.
     * @returns 새 워크플로의 예약 토큰 또는 이미 담당자가 있으면 undefined.
     * @throws DB가 예약 조회나 갱신을 처리하지 못한 경우.
     */
    async reserve(activeCycle?: NoticeAttachmentRun) {
      // 확인한 실행의 DB 행이 여전히 열려 있을 때만 별도 복구 호출을 보류한다.
      const cycle = db.dialect === "postgres" ? activeCycle : undefined;
      const available = cycle ? `${canDispatch} AND NOT EXISTS (
        SELECT 1 FROM g2b_notice_attachment_runs WHERE repository = ? AND run_id = ? AND run_attempt = ?
          AND NOT extraction_closed)` : canDispatch;
      // 읽기와 조건부 예약 갱신에서 같은 실행 키를 확인한다.
      const key = cycle ? [cycle.repository, cycle.runId, cycle.attempt] : [];
      const ready = await db.prepare(`SELECT 1 FROM g2b_attachment_dispatch
        WHERE ${available}`).get(...key);
      if (!ready) return;
      const token = randomUUID();
      const reserved = await db.prepare(`UPDATE g2b_attachment_dispatch SET token = ?, expires_at = ${now} + ?
        WHERE ${available} RETURNING token`)
        .get(token, ATTACHMENT_DISPATCH_WINDOW_SECONDS, ...key);
      if (reserved) return token;
    },
    /** 호출에 실패한 요청의 예약만 해제한다. 접수된 예약은 워커 시작 또는 만료까지 남는다. */
    async releaseReservation(token: string) {
      await db.prepare(`UPDATE g2b_attachment_dispatch SET token = NULL, expires_at = 0
        WHERE id = 1 AND token = ? RETURNING id`).get(token);
    },
    /** 호출 토큰을 소비하고 실행권을 얻는다. 직접 실행은 유효한 예약이 없을 때만 허용한다. */
    async acquireWorker(reservation?: string) {
      const token = randomUUID();
      const key = reservation ?? null;
      const acquired = await db.prepare(`UPDATE g2b_attachment_dispatch SET token = NULL, expires_at = 0,
        worker_token = ?, worker_expires_at = ${now} + ?
        WHERE id = 1 AND worker_expires_at <= ${now}
          AND ((CAST(? AS TEXT) IS NULL AND expires_at <= ${now}) OR (token = ? AND expires_at > ${now}))
        RETURNING id`).get(token, ATTACHMENT_LEASE_SECONDS, key, key);
      if (!acquired) return;
      return {
        token,
        /** 기존 실행권이 유효할 때만 연장하며 만료 후에는 false를 반환한다. */
        async renew() {
          return Boolean(await db.prepare(`UPDATE g2b_attachment_dispatch SET worker_expires_at = ${now} + ?
            WHERE id = 1 AND worker_token = ? AND worker_expires_at > ${now} RETURNING id`)
            .get(ATTACHMENT_LEASE_SECONDS, token));
        },
        /** 자신의 실행권만 반환해 이미 교체된 워커의 실행을 보호한다. */
        async release() {
          await db.prepare(`UPDATE g2b_attachment_dispatch SET worker_token = NULL, worker_expires_at = 0
            WHERE id = 1 AND worker_token = ? RETURNING id`).get(token);
        },
      };
    },
  };
}
import type { NoticeAttachmentRun } from "./notice-attachment-runs";
