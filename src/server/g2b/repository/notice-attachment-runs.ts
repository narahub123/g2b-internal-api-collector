import type { G2bDatabase } from "./database";

/** GitHub Actions에서 공고 등록을 담당하는 한 번의 워크플로 시도를 가리킨다. */
export type NoticeAttachmentRun = {
  /** 소유자와 저장소를 합친 GitHub 식별자다. */
  repository: string;
  /** GitHub가 발급한 워크플로 실행 번호다. */
  runId: string;
  /** 같은 실행을 다시 수행할 때 증가하는 시도 번호다. */
  attempt: number;
};

/** DB 시각 기준으로 살아 있는 단일 공고 실행권을 확인하는 조건이다. */
const liveNoticeLease = "id = 1 AND expires_at > floor(extract(epoch FROM clock_timestamp()))";

/**
 * 공고 Job과 추출 Job이 공유하는 PostgreSQL 등록 상태에 접근한다.
 * @param db 애플리케이션 PostgreSQL 연결.
 * @returns 등록 시작·종료·복구와 공용 큐 종료 판단 메서드.
 */
export function openNoticeAttachmentRuns(db: G2bDatabase) {
  return {
    /**
     * Job이 배정되기 전에 해당 실행을 시작 대기로 기록한다.
     * @param run 등록을 시작할 GitHub 실행 식별자.
     * @throws PostgreSQL이 실행을 기록하지 못한 경우.
     */
    async prepare(run: NoticeAttachmentRun) {
      // 같은 초기화 요청을 다시 받아도 이미 연결된 실행권을 보존한다.
      await db.prepare(`INSERT INTO g2b_notice_attachment_runs(repository, run_id, run_attempt)
        VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(run.repository, run.runId, run.attempt);
    },
    /**
     * 현재 공고 실행권을 시작 대기 행에 연결한다.
     * @param run 현재 공고 Job의 실행 식별자.
     * @param token 공고 워커가 얻은 실행권 토큰.
     * @returns 유효한 대기 행을 수집 중으로 전환했는지 여부.
     * @throws PostgreSQL이 상태 전환을 처리하지 못한 경우.
     */
    async start(run: NoticeAttachmentRun, token: string) {
      // 종료 처리된 실행이나 갱신에 실패한 워커는 수집을 시작할 수 없다.
      const result = await db.prepare(`UPDATE g2b_notice_attachment_runs SET worker_token = ?
        WHERE repository = ? AND run_id = ? AND run_attempt = ? AND NOT collection_closed AND worker_token IS NULL
          AND EXISTS (SELECT 1 FROM g2b_notice_worker_lease WHERE ${liveNoticeLease} AND token = ?)`)
        .run(token, run.repository, run.runId, run.attempt, token);
      // 실행권을 연결한 한 건만 수집을 시작하도록 호출자에게 알린다.
      return result.rowsAffected === 1;
    },
    /**
     * 수집이 끝난 실행을 진행 목록에서 제거한다.
     * @param run 종료할 GitHub 실행 식별자.
     * @param job 독립적으로 종료를 기록할 공고 또는 추출 Job.
     * @throws PostgreSQL이 종료를 기록하지 못한 경우.
     */
    async close(run: NoticeAttachmentRun, job: "collect" | "extract") {
      // 고정된 두 컬럼 중 완료된 Job에 해당하는 값만 변경한다.
      const column = job === "collect" ? "collection_closed" : "extraction_closed";
      /** 두 Job이 모두 종료되면 같은 트랜잭션에서 진행 행을 제거한다. */
      await db.transaction(async () => {
        await db.prepare(`UPDATE g2b_notice_attachment_runs SET ${column} = true
          WHERE repository = ? AND run_id = ? AND run_attempt = ?`).run(run.repository, run.runId, run.attempt);
        await db.prepare(`DELETE FROM g2b_notice_attachment_runs
          WHERE repository = ? AND run_id = ? AND run_attempt = ? AND collection_closed AND extraction_closed`)
          .run(run.repository, run.runId, run.attempt);
      });
    },
    /**
     * 복구 대상 대기 실행 하나를 선택하고 조회 차례를 뒤로 보낸다.
     * @param repository GitHub 토큰으로 조회할 저장소.
     * @returns 조회할 실행 식별자 또는 확인할 실행이 없으면 undefined.
     * @throws PostgreSQL이 실행 조회나 만료 정리를 처리하지 못한 경우.
     */
    async nextRecovery(repository: string) {
      // 끝나지 않은 실행도 매번 첫 번째로 선택되지 않도록 확인 순서를 갱신한다.
      return await db.prepare(`WITH candidate AS (
          SELECT repository, run_id, run_attempt FROM g2b_notice_attachment_runs
          WHERE repository = ? ORDER BY checked_at, run_id, run_attempt
          LIMIT 1 FOR UPDATE SKIP LOCKED
        ) UPDATE g2b_notice_attachment_runs r SET checked_at = clock_timestamp()
        FROM candidate c WHERE (r.repository, r.run_id, r.run_attempt) = (c.repository, c.run_id, c.run_attempt)
        RETURNING r.repository, r.run_id AS "runId", r.run_attempt AS attempt`).get(repository) as NoticeAttachmentRun | undefined;
    },
    /**
     * 등록 가능 상태와 공용 첨부 큐의 미완료 상태를 한 스냅샷에서 확인한다.
     * @returns 수집이나 첨부 작업이 남았으면 true.
     * @throws PostgreSQL이 진행 상태를 조회하지 못한 경우.
     */
    async hasWork() {
      // 상태별 기존 부분 인덱스를 활용하고, 다음 실행 시각이 미래인 재시도도 포함한다.
      return Boolean(await db.prepare(`SELECT 1 WHERE
        EXISTS (SELECT 1 FROM g2b_notice_attachment_runs r WHERE NOT r.collection_closed AND
          (r.worker_token IS NULL OR EXISTS (SELECT 1 FROM g2b_notice_worker_lease WHERE ${liveNoticeLease} AND token = r.worker_token)))
        OR EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'pending')
        OR EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'running')
        OR EXISTS (SELECT 1 FROM g2b_attachment_jobs WHERE status = 'retry_wait')`).get());
    },
  };
}
