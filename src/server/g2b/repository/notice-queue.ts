import { registerAutomaticAttachments, type AttachmentRegistrationCandidate } from "./attachment-auto-registration";
import { randomUUID } from "node:crypto";
import { noticeRetryDelayMs } from "./notice-queue-types";
import type { G2bDatabase } from "./database";
import { openNoticeAutomatic } from "./notice-automatic";
import { noticePageWindow } from "./notice-page-window";
import { openAttemptRetention, pruneCompletedAttempts, serializeRetentionEvidence, type AttemptRetentionKey } from "./collection-attempt-retention";
import type { NoticeAttemptCompletion, NoticeJob, NoticeQueue, NoticeQueueInput, NoticeRun, NoticeRunNoticePage, NoticeRunPeriod, NoticeSource } from "./notice-queue-types";

type JobRow = Omit<NoticeJob, "input" | "result" | "force"> & { input: string; result: string | null; force: number; availableat?: string };

/**
 * 저장된 공고 작업의 정수와 직렬화된 본문을 큐 인터페이스에 맞춘다.
 * @param row 공고 작업 저장 행.
 * @returns 숫자, 수집 입력 및 결과를 복원한 공고 작업.
 */
function job(row: JobRow): NoticeJob {
  const { availableat, ...fields } = row;
  return { ...fields, id: Number(row.id), failures: Number(row.failures), executions: Number(row.executions),
    availableAt: Number(row.availableAt ?? availableat), force: Number(row.force) === 1,
    input: JSON.parse(row.input), result: row.result ? JSON.parse(row.result) : null };
}

/**
 * 공고 큐와 탐색 방문 기록을 업무 데이터와 같은 DB에서 관리한다.
 * 외부 호출 전에 선점 트랜잭션을 끝내고 결과와 후속 등록을 한 번에 커밋한다.
 * @param db 공고 큐와 수집 원본이 사용하는 공유 DB.
 * @returns 공고 접수, 선점, 갱신과 조회를 제공하는 큐.
 */
export function openNoticeQueue(db: G2bDatabase): NoticeQueue {
  // 공고 및 부가 수집의 종료 결과에 일반 수집과 같은 정리 기준을 적용한다.
  const retention = openAttemptRetention(db);
  // PostgreSQL 방문 순서는 DB가 발급하는 명시적 식별자로 유지한다.
  const postgres = db.dialect === "postgres";
  const visitId = postgres ? "visit_id" : "rowid";
  const epoch = postgres ? "floor(extract(epoch FROM statement_timestamp()))::bigint" : "unixepoch()";
  /**
   * 기존 SQLite의 인덱스 지정을 유지하고 PostgreSQL은 플래너에 선택을 맡긴다.
   * @param index SQLite의 해당 조회에 사용할 인덱스 이름.
   * @returns SQLite 인덱스 지정 절 또는 PostgreSQL에서 사용할 빈 문자열.
   */
  const hint = (index: string) => postgres ? "" : `INDEXED BY ${index}`;
  /**
   * 쓰기 트랜잭션에서 큐 제어 행을 잠가 후보 조회와 상태 변경을 직렬화한다.
   * @param work 잠금 안에서 수행할 큐 작업.
   * @param write 쓰기 작업이면 true. 조회 전용 경로에서는 잠금을 생략한다.
   * @returns 작업 결과.
   * @throws DB 잠금 또는 작업 수행 실패를 전달한다.
   */
  function transaction<T>(work: () => Promise<T>, write = true) {
    return db.transaction(async () => {
      if (postgres && write) {
        // 기간 실행과 공고 작업의 중복 선점을 같은 잠금으로 방지한다.
        await db.prepare("SELECT id FROM g2b_notice_queue WHERE id = 1 FOR UPDATE").get();
      }
      return work();
    }, write);
  }

  async function state() {
    const row = await db.prepare(`SELECT q.manual, q.maintenance, CASE WHEN a.generation > 0 AND a.enabled = 0 THEN 1 ELSE 0 END AS "automaticPaused"
      FROM g2b_notice_queue q JOIN g2b_notice_automatic_state a ON a.id = q.id WHERE q.id = 1`).get();
    return { manual: Number(row!.manual), maintenance: Number(row!.maintenance), automaticPaused: Number(row!.automaticPaused) };
  }

  /**
   * 이미 확보한 큐 잠금과 상태를 사용해 우선순위에 맞는 후보 하나를 선점한다.
   * @param source 기간 작업의 수동 또는 자동 출처.
   * @param automaticPaused 자동 작업의 선점 제한 상태.
   * @returns 선점된 작업 또는 후보가 없으면 undefined.
   * @throws DB 선점에 실패하면 호출 트랜잭션에 전달한다.
   */
  async function claimPeriod(source: NoticeSource | undefined, automaticPaused: number) {
    // 실행 중인 상세나 탐색이 없을 때만 후보를 갱신하고 반환한다.
    const claimed = await db.prepare(`UPDATE g2b_notice_runs SET phase = 'discovering', error = NULL WHERE id = (
      SELECT id FROM g2b_notice_runs WHERE phase = 'pending' AND (CAST(? AS TEXT) IS NULL OR source = ?)
      AND (? = 0 OR source = 'manual')
      ORDER BY source = 'manual' DESC, id LIMIT 1
    ) AND NOT EXISTS (SELECT 1 FROM g2b_notice_runs WHERE phase = 'discovering')
      AND NOT EXISTS (SELECT 1 FROM g2b_notice_jobs WHERE status = 'running')
    RETURNING id, startMinute AS "startMinute", endMinute AS "endMinute"`).get(source ?? null, source ?? null, automaticPaused) as
      (NoticeRunPeriod & { id: number }) | undefined;
    // PostgreSQL의 bigint 결과를 큐 응답의 숫자 ID로 바꾼다.
    return claimed && { ...claimed, id: Number(claimed.id) };
  }

  /**
   * 이미 확보한 큐 잠금과 상태를 사용해 우선순위에 맞는 후보 하나를 선점한다.
   * @param now 큐 작업의 실행 가능 시간을 판정할 시각.
   * @param priority 수동·재시도 후보 선택 기준.
   * @param automaticPaused 자동 작업의 선점 제한 상태.
   * @returns 선점된 작업 또는 후보가 없으면 undefined.
   * @throws DB 선점에 실패하면 호출 트랜잭션에 전달한다.
   */
  async function claimJob(now: number, priority: Parameters<NoticeQueue['claim']>[1], automaticPaused: number) {
    // 실행 중인 상세나 탐색이 없을 때만 후보를 갱신하고 반환한다.
    const row = await db.prepare(`
      UPDATE g2b_notice_jobs SET status = 'running', executions = executions + 1 WHERE id = (
        SELECT id FROM g2b_notice_jobs WHERE status IN ('pending', 'retry_wait') AND availableAt <= ?
        AND (? = 0 OR source = 'manual')
        AND NOT EXISTS (SELECT 1 FROM g2b_notice_jobs WHERE status = 'running')
        AND NOT EXISTS (SELECT 1 FROM g2b_notice_runs WHERE phase = 'discovering')
        AND (CAST(? AS TEXT) IS NULL OR (? = 'manual' AND source = 'manual') OR (? = 'retry' AND failures > 0))
        ORDER BY source = 'manual' DESC, (source = 'automatic' AND failures > 0) DESC, id LIMIT 1
      ) RETURNING *
    `).get(now, automaticPaused, priority ?? null, priority ?? null, priority ?? null) as JobRow | undefined;
    return row && job(row);
  }

  /**
   * 강제 수집 입력을 방문 묶음에 연결한다. 다건에서는 먼저 연결한 방문을 재사용한다.
   * 방문이 없으면 대기 작업의 입력을 병합하거나 새 작업을 만든 뒤 방문을 기록한다.
   * @param walk 현재 트랜잭션에서 만든 방문 묶음 ID.
   * @param input 강제 재수집할 공고와 조회 정보.
   * @param single 새 묶음에 입력이 한 건뿐이어서 기존 방문이 없음을 나타낸다.
   * @returns 방문에 연결된 작업 ID.
   * @throws 후보 조회, 작업 저장 또는 방문 기록에 실패하면 트랜잭션에 예외를 전달한다.
   */
  async function attachForced(walk: number, input: NoticeQueueInput, single: boolean) {
    // 같은 공고의 방문과 대기 작업을 찾을 업무 키를 꺼낸다.
    const { number, revision } = input;
    // 다건 입력만 같은 묶음에서 앞선 입력이 연결한 방문을 조회한다.
    if (!single) {
      const visited = await db.prepare("SELECT job_id FROM g2b_notice_walk_visits WHERE walk_id = ? AND number = ? AND revision = ?").get(walk, number, revision);
      // 이미 연결된 방문은 입력을 다시 병합하지 않고 같은 작업 ID를 돌려준다.
      if (visited) return Number(visited.job_id);
    }
    const existing = await db.prepare(`
      SELECT id, input FROM g2b_notice_jobs WHERE number = ? AND revision = ?
      AND status IN ('pending', 'retry_wait')
      ORDER BY id LIMIT 1
    `).get(number, revision);
    // 단건에서는 작업 변경의 반환 ID를 같은 문장의 방문 기록으로 전달한다.
    const visit = `INSERT INTO g2b_notice_walk_visits (walk_id, number, revision, job_id)
      SELECT ?, ?, ?, id FROM changed RETURNING job_id`;
    let id: number;
    if (existing) {
      id = Number(existing.id);
      const prior = JSON.parse(String(existing.input)) as NoticeQueueInput;
      const merged = {
        ...prior, ...input, methodCode: input.methodCode || prior.methodCode,
        opening: prior.opening || input.opening,
      };
      // 대기 중인 작업은 기존 병합 결과와 재시도 초기화 규칙으로 갱신한다.
      const update = `UPDATE g2b_notice_jobs SET source = 'manual', force = 1, status = 'pending', availableAt = 0,
        failures = CASE WHEN status = 'retry_wait' THEN 0 ELSE failures END, input = ? WHERE id = ?`;
      if (postgres && single) {
        // 재사용 작업과 방문을 한 번에 연결하고 기존 작업 ID를 반환한다.
        await db.prepare(`WITH changed AS (${update} RETURNING id) ${visit}`).run(JSON.stringify(merged), id, walk, number, revision);
        return id;
      }
      // 다건과 SQLite는 기존 문장 순서로 진행한다.
      await db.prepare(update).run(JSON.stringify(merged), id);
    } else {
      // 작업 등록과 같은 SQL에서 생성된 작업 ID를 받아 방문 이력에 연결한다.
      const insert = "INSERT INTO g2b_notice_jobs(number, revision, input, force) VALUES (?, ?, ?, ?) RETURNING id";
      if (postgres && single) {
        // 신규 작업 ID를 방문에 직접 연결하고 그 방문의 작업 ID를 반환한다.
        const row = await db.prepare(`WITH changed AS (${insert}) ${visit}`).get(number, revision, JSON.stringify(input), 1, walk, number, revision);
        return Number(row!.job_id);
      }
      // 다건과 SQLite는 작업 ID를 먼저 확보한다.
      const inserted = await db.prepare(insert)
        .get(number, revision, JSON.stringify(input), 1);
      id = Number(inserted!.id);
    }
    await db.prepare("INSERT INTO g2b_notice_walk_visits (walk_id, number, revision, job_id) VALUES (?, ?, ?, ?)").run(walk, number, revision, id);
    return id;
  }

  // 기간 탐색은 여러 페이지를 한꺼번에 등록한다. 각 공고마다 원격 왕복을 반복하면 쓰기 잠금이 길어진다.
  const incomingRows = postgres
    ? "SELECT position, value::text AS input, payload ->> 'number' AS number, payload ->> 'revision' AS revision FROM json_array_elements(?::json) WITH ORDINALITY AS items(value, position) CROSS JOIN LATERAL (SELECT public.g2b_search_json(value::text) AS payload) search"
    : "SELECT CAST(key AS INTEGER) AS position, value AS input, json_extract(value, '$.number') AS number, json_extract(value, '$.revision') AS revision FROM json_each(?)";
  const incoming = `
    WITH incoming AS MATERIALIZED (
      ${incomingRows}
    ),
    first_targets AS MATERIALIZED (
      SELECT item.* FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY number, revision ORDER BY position) AS occurrence
        FROM incoming
      ) AS item
      WHERE occurrence = 1 AND NOT EXISTS (SELECT 1 FROM g2b_notice_walk_visits AS v
          WHERE v.walk_id = ? AND v.number = item.number AND v.revision = item.revision)
    )`;

  async function attachRelated(walk: number, inputs: NoticeQueueInput[]) {
    if (!inputs.length) return;
    const payload = JSON.stringify(inputs);
    await db.prepare(`${incoming}
      INSERT INTO g2b_notice_jobs (number, revision, input, force, source)
      SELECT t.number, t.revision, t.input, 0, w.source
      FROM first_targets AS t CROSS JOIN g2b_notice_walks AS w
      WHERE w.id = ?
      AND NOT EXISTS (SELECT 1 FROM g2b_notice_jobs AS j
        WHERE j.number = t.number AND j.revision = t.revision AND j.status IN ('pending', 'retry_wait', 'running'))
      ORDER BY t.position`).run(payload, walk, walk);

    const chosen = `${incoming},
      chosen AS MATERIALIZED (
        SELECT t.position, t.number, t.revision, t.input,
          (SELECT j.id FROM g2b_notice_jobs AS j
            WHERE j.number = t.number AND j.revision = t.revision AND j.status IN ('pending', 'retry_wait', 'running')
            ORDER BY j.status = 'running' DESC, j.id LIMIT 1) AS job_id
        FROM first_targets AS t
      )`;
    if (postgres) {
      // 저장용 입력은 검색용 변환을 거치지 않고 직렬화된 원본 문자열 그대로 읽는다.
      const selected = await db.prepare(`${chosen}
        SELECT j.id, j.input AS saved, c.input AS incoming
        FROM chosen c JOIN g2b_notice_jobs j ON j.id = c.job_id`).all(payload, walk);
      // 기존 큐 잠금 아래 입력을 병합하고 한 번의 갱신에 사용할 행을 모은다.
      const updates = selected.map(
        /**
         * 부족한 제목·방법 코드를 채우고 새 조회 키가 있으면 교체한다.
         * @param row 선택한 작업의 원본 JSON 문자열과 이번 등록의 원본 JSON 문자열.
         * @returns 저장할 작업 ID와 제어 문자를 보존한 JSON 문자열.
         */
        (row) => {
          // JavaScript JSON 파서에서만 본문을 해석해 NUL과 U+0001을 구분한다.
          const saved = String(row.saved);
          const incoming = JSON.parse(String(row.incoming)) as NoticeQueueInput;
          if (!incoming.title && !incoming.methodCode && incoming.lookup == null) {
            return { id: row.id, input: saved };
          }
          const current = JSON.parse(saved) as NoticeQueueInput;
          const merged = {
            ...current,
            title: (current.title || incoming.title) ?? undefined,
            methodCode: (current.methodCode || incoming.methodCode) ?? undefined,
            lookup: incoming.lookup ?? current.lookup,
          };
          return { id: row.id, input: JSON.stringify(merged) };
        },
      );
      // 행 배열의 input은 JSON 객체로 다시 파싱하지 않고 문자열로 펼쳐 저장한다.
      await db.prepare(`UPDATE g2b_notice_jobs AS j
        SET input = replacement.input, source = CASE WHEN w.source = 'manual' THEN 'manual' ELSE j.source END
        FROM jsonb_to_recordset(?::jsonb) AS replacement(id bigint, input text)
        CROSS JOIN g2b_notice_walks AS w
        WHERE j.id = replacement.id AND w.id = ?`).run(JSON.stringify(updates), walk);
    } else {
      // SQLite는 기존 객체 병합에서 부족한 제목·방법 코드와 새 조회 키만 반영한다.
      const mergedInput = `CASE WHEN
        COALESCE(json_extract(c.input, '$.title'), '') <> ''
        OR COALESCE(json_extract(c.input, '$.methodCode'), '') <> ''
        OR json_extract(c.input, '$.lookup') IS NOT NULL
      THEN json_patch(
        CASE WHEN json_extract(c.input, '$.lookup') IS NULL THEN j.input
          ELSE json_set(j.input, '$.lookup', json_extract(c.input, '$.lookup')) END,
        json_object(
          'title', COALESCE(NULLIF(json_extract(j.input, '$.title'), ''), json_extract(c.input, '$.title')),
          'methodCode', COALESCE(NULLIF(json_extract(j.input, '$.methodCode'), ''), json_extract(c.input, '$.methodCode'))
        )
      ) ELSE j.input END`;
      await db.prepare(`${chosen}
        UPDATE g2b_notice_jobs AS j SET input = ${mergedInput}, source = CASE WHEN w.source = 'manual' THEN 'manual' ELSE j.source END
        FROM chosen AS c CROSS JOIN g2b_notice_walks AS w
        WHERE j.id = c.job_id AND w.id = ?`).run(payload, walk, walk);
    }

    await db.prepare(`${chosen}
      INSERT INTO g2b_notice_walk_visits (walk_id, number, revision, job_id)
      SELECT ?, number, revision, job_id FROM chosen ORDER BY position`).run(payload, walk, walk);
  }

  async function markMaintenance() {
    await db.prepare("UPDATE g2b_notice_queue SET generation = generation + 1, maintenance = generation + 1 WHERE id = 1").run();
  }

  /**
   * 기간 탐색을 저장하고 방문 이력에 연결할 식별자를 받는다.
   * @param source 기간 탐색을 시작한 수동 또는 자동 수집 출처.
   * @returns 탐색을 등록한 문장에서 반환된 식별자.
   * @throws 탐색을 저장하지 못한 경우.
   */
  async function createWalk(source: NoticeSource = "manual") {
    // ID 조회를 별도 연결에 맡기지 않고 삽입 결과에서 읽는다.
    const inserted = await db.prepare("INSERT INTO g2b_notice_walks (source) VALUES (?) RETURNING id").get(source);
    return Number(inserted!.id);
  }

  // 최초 상세 결과가 재시도 대기 상태로 저장되어도 구간 완료 조건을 충족한다.
  /**
   * 최초 대상의 결과가 모두 반영된 자동 기간을 완료 처리한다.
   * @param id 방문 묶음 또는 최초 방문의 작업 ID.
   * @param now 기간 완료 시각.
   * @param byJob 작업 ID로 관련 방문 묶음을 모두 선택할지 여부.
   * @throws 기간 완료 갱신에 실패하면 호출 트랜잭션에 전달한다.
   */
  async function recordCoverage(id: number, now: number, byJob = false) {
    // 작업 완료에서는 최초 대상 방문을 조건에 포함해 전체 묶음을 한 문장으로 처리한다.
    const scope = byJob ? `EXISTS (SELECT 1 FROM g2b_notice_walk_visits initial
      WHERE initial.job_id = ? AND initial.initialTarget = 1 AND initial.walk_id = g2b_notice_runs.walkId)` : "walkId = ?";
    await db.prepare(`UPDATE g2b_notice_runs SET coveredThrough = endMinute, scheduleFinishedAt = ?
      WHERE ${scope} AND source = 'automatic' AND phase = 'collecting' AND coveredThrough IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM g2b_notice_walk_visits v JOIN g2b_notice_jobs j ON j.id = v.job_id
        WHERE v.walk_id = g2b_notice_runs.walkId AND v.initialTarget = 1 AND j.hasFirstResult = 0
      )`).run(now, id);
  }

  function runNotice(row: JobRow): NoticeRun["notices"][number] {
    const { input, result, status, error } = job(row);
    const { number, revision, methodCode, title } = input;
    return { number, revision, methodCode, title: title || result?.title || "", status, error };
  }

  const queue: NoticeQueue = {
    automatic: openNoticeAutomatic(db),
    async reserveWorkerDispatch(now) {
      const token = randomUUID();
      // 예약·실행권 검사는 같은 UPDATE에서 판단해 여러 웹 인스턴스의 호출이 겹치지 않게 한다.
      const result = await db.prepare(`
        UPDATE g2b_notice_queue AS q SET dispatchToken = ?, dispatchUntil = ${epoch} + 180
        WHERE q.id = 1 AND q.dispatchUntil <= ${epoch}
          AND NOT EXISTS (SELECT 1 FROM g2b_notice_worker_lease WHERE token IS NOT NULL AND expires_at > ${epoch})
          AND EXISTS (
            SELECT 1 FROM g2b_notice_automatic_state a WHERE a.id = 1 AND (
              (a.enabled = 1 AND a.nextAt <= ? AND (q.manual = 0 OR q.maintenance <> 0))
              OR (a.enabled = 1 AND q.maintenance <> 0 AND a.probeMaintenance = q.maintenance)
              OR (q.manual = 0 AND (
                (a.enabled = 1 AND a.immediate = 1 AND q.maintenance = 0)
                OR ((q.maintenance = 0 OR a.enabled = 0) AND (
                  EXISTS (SELECT 1 FROM g2b_notice_runs r
                    WHERE r.phase IN ('pending', 'discovering') AND (r.source = 'manual' OR a.enabled = 1))
                  OR EXISTS (SELECT 1 FROM g2b_notice_jobs j
                    WHERE j.status IN ('pending', 'retry_wait', 'running') AND j.availableAt <= ?
                    AND (j.source = 'manual' OR a.enabled = 1))
                ))
              ))
            )
          )
      `).run(token, now, now);
      return result.rowsAffected === 1 ? token : undefined;
    },
    async releaseWorkerDispatch(token) {
      await db.prepare(`UPDATE g2b_notice_queue SET dispatchToken = NULL, dispatchUntil = 0
        WHERE id = 1 AND (CAST(? AS TEXT) IS NULL OR dispatchToken = ?)`).run(token ?? null, token ?? null);
    },
    async nextRetryAt() {
      const row = await db.prepare(`SELECT MIN(j.availableAt) AS "readyAt"
        FROM g2b_notice_jobs j CROSS JOIN g2b_notice_queue q CROSS JOIN g2b_notice_automatic_state a
        WHERE q.id = 1 AND a.id = 1 AND q.manual = 0 AND q.maintenance = 0
          AND j.status = 'retry_wait' AND (j.source = 'manual' OR a.enabled = 1)`).get();
      return row?.readyAt == null ? null : Number(row.readyAt);
    },
    enqueueRun(period, requestKey, source = "manual") {
      return transaction(async () => {
        // 동시 요청의 중복 여부는 조회 결과가 아니라 DB의 요청 키 고유 제약으로 판단한다.
        const inserted = await db.prepare(`INSERT INTO g2b_notice_runs(startMinute, endMinute, requestKey, source)
          VALUES (?, ?, ?, ?) ON CONFLICT (requestKey) DO NOTHING RETURNING id`)
          .get(period.startMinute, period.endMinute, requestKey ?? null, source);
        // 생성된 요청이면 추가 조회 없이 ID를 반환한다.
        if (inserted) return Number(inserted.id);
        // 이미 접수된 키의 기간과 출처가 같은 경우에만 기존 실행을 재사용한다.
        const existing = await db.prepare('SELECT id, startMinute AS "startMinute", endMinute AS "endMinute", source FROM g2b_notice_runs WHERE requestKey = ?')
          .get(requestKey ?? null);
        if (!existing || existing.startMinute !== period.startMinute || existing.endMinute !== period.endMinute || existing.source !== source) {
          throw new RangeError("같은 요청 키로 기간 또는 출처가 다른 수집을 접수할 수 없습니다.");
        }
        return Number(existing.id);
      });
    },
    claimRun(source) {
      return transaction(async () => {
        const { manual, maintenance, automaticPaused } = await state();
        if (manual || maintenance) return;
        // 독립 선점에서는 호출 자체가 잠금과 상태 검사를 수행한다.
        return claimPeriod(source, automaticPaused);
      });
    },
    async getAutomaticCoveredThrough() {
      const row = await db.prepare(`SELECT MAX(coveredThrough) AS "coveredThrough" FROM g2b_notice_runs WHERE source = 'automatic'`).get();
      return (row?.coveredThrough as string | null | undefined) ?? null;
    },
    finishRun(id, outcome, now = Date.now()) {
      return transaction(async () => {
        const run = await db.prepare("SELECT source FROM g2b_notice_runs WHERE id = ? AND phase = 'discovering'").get(id);
        if (!run) return;
        if (outcome.kind === "targets") {
          const walk = await createWalk(run.source as NoticeSource);
          await attachRelated(walk, outcome.targets);
          if (run.source === "automatic") {
            await db.prepare("UPDATE g2b_notice_walk_visits SET initialTarget = 1 WHERE walk_id = ?").run(walk);
          }
          await db.prepare(`UPDATE g2b_notice_runs SET phase = 'collecting', walkId = ?, error = NULL,
            initialCount = (SELECT COUNT(*) FROM g2b_notice_walk_visits WHERE walk_id = ?) WHERE id = ?`)
            .run(walk, walk, id);
          if (run.source === "automatic") await recordCoverage(walk, now);
        } else {
          if (outcome.kind === "maintenance") await markMaintenance();
          await db.prepare("UPDATE g2b_notice_runs SET phase = ?, error = ?, scheduleFinishedAt = ? WHERE id = ?")
            .run(outcome.kind === "maintenance" ? "pending" : "failed", outcome.error, outcome.kind === "failure" ? now : null, id);
        }
      });
    },
    getRun(id) {
      return transaction(async () => {
        const run = await db.prepare(`SELECT id, startMinute AS "startMinute", endMinute AS "endMinute", source, phase, walkId AS "walkId", initialCount AS "initialCount", error
          FROM g2b_notice_runs WHERE id = COALESCE(?, (SELECT MAX(id) FROM g2b_notice_runs WHERE source = 'manual'))`).get(id ?? null) as
          (NoticeRunPeriod & { id: number; source: NoticeSource; phase: NoticeRun["status"]; walkId: number | null; initialCount: number | null; error: string | null }) | undefined;
        if (!run) return;
        const notices = (await db.prepare(`SELECT j.* FROM g2b_notice_walk_visits v JOIN g2b_notice_jobs j ON j.id = v.job_id
          WHERE v.walk_id = ? ORDER BY v.${visitId}`).all(run.walkId) as JobRow[]).map(runNotice);
        const succeededCount = notices.filter(({ status }) => status === "succeeded").length;
        const failedCount = notices.filter(({ status }) => status === "failed").length;
        const status = run.phase === "collecting" && succeededCount + failedCount === notices.length ? "completed" : run.phase;
        const { manual, maintenance, automaticPaused } = await state();
        const pauseReason = status === "completed" || status === "failed" ? null :
          maintenance ? "maintenance" : manual ? "manual" : automaticPaused && run.source === "automatic" ? "automatic" : null;
        return { id: Number(run.id), startMinute: run.startMinute, endMinute: run.endMinute, status, pauseReason,
          initialCount: run.initialCount == null ? null : Number(run.initialCount), totalCount: notices.length, succeededCount, failedCount, error: run.error, notices };
      }, false);
    },
    getRunSummary(id) {
      return transaction(async () => {
        const row = await db.prepare(`
          SELECT r.id, r.startMinute AS "startMinute", r.endMinute AS "endMinute", r.phase, r.initialCount AS "initialCount", r.error,
            COALESCE(c.total, 0) AS "totalCount", COALESCE(c.completed, 0) AS "succeededCount",
            COALESCE(c.failed, 0) AS "failedCount", q.manual, q.maintenance
          FROM g2b_notice_runs r CROSS JOIN g2b_notice_queue q
          LEFT JOIN g2b_notice_period_counts c ON c.walk_id = r.walkId
          WHERE q.id = 1 AND r.source = 'manual' AND r.id = COALESCE(?, (
            SELECT id FROM g2b_notice_runs ${hint("g2b_notice_manual_runs")}
            WHERE source = 'manual' ORDER BY id DESC LIMIT 1
          ))`).get(id ?? null) as (NoticeRunPeriod & {
            id: number; phase: NoticeRun["status"]; initialCount: number | null; error: string | null;
            totalCount: number; succeededCount: number; failedCount: number; manual: number; maintenance: number;
          }) | undefined;
        if (!row) return;
        const { phase, manual, maintenance, ...summary } = row;
        const status = phase === "collecting" && Number(summary.succeededCount) + Number(summary.failedCount) === Number(summary.totalCount)
          ? "completed" : phase;
        const pauseReason = status === "completed" || status === "failed" ? null
          : Number(maintenance) ? "maintenance" : Number(manual) ? "manual" : null;
        return { ...summary, id: Number(summary.id), initialCount: summary.initialCount == null ? null : Number(summary.initialCount),
          totalCount: Number(summary.totalCount), succeededCount: Number(summary.succeededCount), failedCount: Number(summary.failedCount), status, pauseReason };
      }, false);
    },
    listRunNotices(id, kind, cursor) {
      return transaction(async () => {
        const run = await db.prepare(`SELECT walkId AS "walkId" FROM g2b_notice_runs WHERE id = ? AND source = 'manual'`).get(id);
        if (!run) return;
        const walkId = run.walkId;
        async function readPage(boundary?: typeof cursor) {
          const reverse = boundary?.direction === "before";
          const order = reverse ? "DESC" : "ASC";
          const range = boundary ? `AND v.${visitId} ${reverse ? "<" : ">"} ?` : "";
          const index = kind === "failed" ? "g2b_notice_period_failed" : "g2b_notice_period_visits";
          const filter = kind === "failed" ? "AND v.periodStatus = 'failed'" : "";
          // 방문 인덱스에서 21건으로 제한하고, 해당 작업만 기본 키로 읽는다.
          const rows = await db.prepare(`
            SELECT v.${visitId} AS "visitId", j.* FROM g2b_notice_walk_visits v ${hint(index)}
            ${postgres ? "JOIN" : "CROSS JOIN"} g2b_notice_jobs j ON j.id = v.job_id
            WHERE v.walk_id = ? ${filter} ${range} ORDER BY v.${visitId} ${order} LIMIT 21
          `).all(walkId, ...(boundary ? [boundary.visitId] : [])) as (JobRow & { visitId: number })[];
          const items = rows.slice(0, 20).map((row) => ({ ...runNotice(row), id: Number(row.visitId) }));
          if (reverse) items.reverse();
          return { items, more: rows.length > 20 };
        }
        let { items, more } = await readPage(cursor);
        const boundary = items.length ? cursor : undefined;
        if (!items.length && cursor) ({ items, more } = await readPage(undefined));
        const first = items[0];
        const last = items.at(-1);
        const previous: NoticeRunNoticePage["previous"] = first && (boundary?.direction === "before" ? more : boundary)
          ? { direction: "before", visitId: first.id } : null;
        const next: NoticeRunNoticePage["next"] = last && (boundary?.direction === "before" || more)
          ? { direction: "after", visitId: last.id } : null;
        return { items, previous, next, resetCursor: Boolean(cursor && !previous) };
      }, false);
    },
    numberRunNotices(id, kind, requested) {
      return transaction(async () => {
        const run = await db.prepare(`
          SELECT r.walkId AS "walkId", c.total, c.failed FROM g2b_notice_runs r
          LEFT JOIN g2b_notice_period_counts c ON c.walk_id = r.walkId
          WHERE r.id = ? AND r.source = 'manual'
        `).get(id);
        if (!run) return;
        const { page, totalPages, limit, offset, reverse } = noticePageWindow(requested, Number(run[kind === "failed" ? "failed" : "total"] ?? 0));
        if (!limit) return { page, totalPages, items: [] };
        const index = kind === "failed" ? "g2b_notice_period_failed" : "g2b_notice_period_visits";
        const filter = kind === "failed" ? "AND periodStatus = 'failed'" : "";
        // 경계까지는 좁은 방문 인덱스로 이동하고 선택된 방문만 공고 본문과 연결한다.
        const rows = await db.prepare(`
          WITH selected AS MATERIALIZED (
            SELECT ${visitId} FROM g2b_notice_walk_visits ${hint(index)}
            WHERE walk_id = ? ${filter} ORDER BY ${visitId} ${reverse ? "DESC" : "ASC"} LIMIT ? OFFSET ?
          )
          SELECT v.${visitId} AS "visitId", j.* FROM selected
          ${postgres ? "JOIN" : "CROSS JOIN"} g2b_notice_walk_visits v ON v.${visitId} = selected.${visitId}
          ${postgres ? "JOIN" : "CROSS JOIN"} g2b_notice_jobs j ON j.id = v.job_id ORDER BY v.${visitId}
        `).all(run.walkId, limit, offset) as (JobRow & { visitId: number })[];
        return { page, totalPages, items: rows.map((row) => ({ ...runNotice(row), id: Number(row.visitId) })) };
      }, false);
    },
    async findRunNotice(number, revision) {
      const row = await db.prepare(`SELECT j.* FROM g2b_notice_jobs j
        JOIN g2b_notice_walk_visits v ON v.job_id = j.id
        JOIN g2b_notice_runs r ON r.walkId = v.walk_id
        WHERE v.number = ? AND v.revision = ? ORDER BY r.id DESC LIMIT 1`)
        .get(number, revision) as JobRow | undefined;
      return row && runNotice(row);
    },
    async needsManualMaintenanceCheck() {
      return Boolean(await db.prepare(`SELECT 1
        FROM g2b_notice_automatic_state a JOIN g2b_notice_queue q ON q.id = a.id
        WHERE a.id = 1 AND a.enabled = 0 AND q.maintenance <> 0 AND (
          EXISTS (SELECT 1 FROM g2b_notice_runs WHERE source = 'manual' AND phase IN ('pending', 'discovering'))
          OR EXISTS (SELECT 1 FROM g2b_notice_jobs WHERE source = 'manual' AND status IN ('pending', 'retry_wait'))
        )`).get());
    },
    /**
     * 큐 쓰기를 잠근 뒤 재시도 이력을 검증하고 새 방문 묶음에 입력을 연결한다.
     * @param inputs 등록 순서대로 작업 ID를 반환할 공고 입력.
     * @param force 기존 대기 작업을 수동 재수집으로 전환할지 여부.
     * @param retryAttemptId 전달된 경우 첫 공고의 최신 미성공 시도여야 하는 ID.
     * @returns 입력 순서의 작업 ID 배열. 빈 입력이나 오래된 재시도 요청은 빈 배열을 반환한다.
     * @throws 잠금이나 조회·저장에 실패하면 등록을 롤백하고 예외를 전달한다.
     */
    enqueue(inputs, force, retryAttemptId) {
      return transaction(async () => {
        if (!inputs.length) return [];
        if (retryAttemptId !== undefined) {
          const { number, revision } = inputs[0];
          // 이력 검증부터 접수까지 쓰기 잠금 안에서 처리해 워커의 새 시도와 경합하지 않게 한다.
          const latest = await db.prepare(`SELECT id, status FROM g2b_collection_attempts
            WHERE section = 'notices' AND number = ? AND revision = ? ORDER BY id DESC LIMIT 1`).get(number, revision);
          if (!latest || Number(latest.id) !== retryAttemptId || latest.status === "succeeded") return [];
        }
        const walk = await createWalk();
        if (!force) {
          await attachRelated(walk, inputs);
          const rows = await db.prepare("SELECT number, revision, job_id FROM g2b_notice_walk_visits WHERE walk_id = ?").all(walk);
          const ids = new Map(rows.map((row) => [JSON.stringify([row.number, row.revision]), Number(row.job_id)]));
          return inputs.map(({ number, revision }) => ids.get(JSON.stringify([number, revision]))!);
        }
        const ids: number[] = [];
        // 단건은 새 묶음에 앞선 방문이 없고 다건은 중복 방문을 확인한다.
        for (const input of inputs) ids.push(await attachForced(walk, input, inputs.length === 1));
        return ids;
      });
    },
    claim(now, priority) {
      return transaction(async () => {
        const { manual, maintenance, automaticPaused } = await state();
        if (manual || maintenance) return;
        // 독립 선점에서는 호출 자체가 잠금과 상태 검사를 수행한다.
        return claimJob(now, priority, automaticPaused);
      });
    },
    claimNext(now, preferRun) {
      return transaction(async () => {
        // 후보를 순회하는 동안 잠금과 상태 조회를 한 번만 수행한다.
        const { manual, maintenance, automaticPaused } = await state();
        if (manual || maintenance) return;
        const manualJob = await claimJob(now, "manual", automaticPaused);
        if (manualJob) return { kind: "job", job: manualJob };
        const manualRun = await claimPeriod("manual", automaticPaused);
        if (manualRun) return { kind: "run", run: manualRun };
        const retry = await claimJob(now, "retry", automaticPaused);
        if (retry) return { kind: "job", job: retry };

        // 자동 목록 탐색이 연이어 접수되어도 준비된 상세 작업에 실행 기회를 준다.
        if (preferRun) {
          const run = await claimPeriod("automatic", automaticPaused);
          if (run) return { kind: "run", run };
        }
        const job = await claimJob(now, undefined, automaticPaused);
        if (job) return { kind: "job", job };
        if (!preferRun) {
          const run = await claimPeriod("automatic", automaticPaused);
          if (run) return { kind: "run", run };
        }
      });
    },
    /**
     * 실행 중인 작업의 시도와 결과를 반영하고 관련 공고가 있으면 기존 방문에 연결한다.
     * 큐 완료를 커밋한 뒤 실제로 종료된 시도의 이력을 별도 트랜잭션에서 정리한다.
     * @param id 결과를 반영할 작업 ID.
     * @param outcome 성공, 실패, 내부 오류 또는 점검 결과와 후속 공고.
     * @param now 완료 및 재시도 시각 계산에 사용하는 밀리초.
     * @param attempts 이 작업에서 종료할 수집 시도와 저장 근거.
     * @param expectedExecution 작업을 선점한 실행 회차. 지정하면 현재 회차와 일치해야 한다.
     * @returns 현재 작업의 완료가 커밋되었으면 true, 실행 상태나 회차가 바뀌었으면 false.
     * @throws 큐 완료 트랜잭션이 실패하면 예외를 전달한다. 후속 이력 정리 실패는 완료 결과에 영향을 주지 않는다.
     */
    async finish(id, outcome, now, attempts = [], expectedExecution) {
      // 큐 결과와 시도 종료를 먼저 커밋하고 실제 종료된 대상만 받는다.
      const keys = await transaction(async () => {
        const current = await db.prepare("SELECT failures, source, executions FROM g2b_notice_jobs WHERE id = ? AND status = 'running'").get(id);
        // 상태와 실행 회차를 잠금 안에서 검증해 이전 실행의 결과가 새 실행을 덮지 않게 한다.
        if (!current || (expectedExecution !== undefined && Number(current.executions) !== expectedExecution)) return;
        // 종료 갱신에 성공한 공고와 부가 수집만 후속 정리 대상에 넣는다.
        const targets: AttemptRetentionKey[] = [];
        // 같은 완료 트랜잭션에서 처리할 첨부 후보를 모은다.
        const attachmentCandidates: AttachmentRegistrationCandidate[] = [];
        if (postgres && attempts.length) {
          // 같은 시도는 순차 갱신과 같이 먼저 전달된 결과만 채택한다.
          const unique = new Map<number, NoticeAttemptCompletion>();
          for (const attempt of attempts) {
            if (!unique.has(attempt.id)) unique.set(attempt.id, attempt);
          }
          // 진단은 JSON 객체로 재해석하지 않고 직렬화한 문자열을 전달한다.
          const payload = JSON.stringify(Array.from(unique.values(), (attempt) => ({
            id: attempt.id, status: attempt.status, finished_at: attempt.finishedAt, error: attempt.error,
            diagnostics: attempt.status === "succeeded" ? serializeRetentionEvidence(attempt.saved, attempt.diagnostics)
              : attempt.diagnostics ? JSON.stringify(attempt.diagnostics) : null,
            attachment_number: attempt.attachmentNumber ?? null,
          })));
          // 현재 작업의 미종료 시도만 갱신하고 정리에 필요한 키를 받는다.
          const { rows } = await db.prepare(`UPDATE g2b_collection_attempts a
            SET status = v.status, finished_at = v.finished_at, error = v.error,
              diagnostics = v.diagnostics, attachment_number = v.attachment_number
            FROM jsonb_to_recordset(?::jsonb) AS v(id bigint, status text, finished_at text, error text, diagnostics text, attachment_number text)
            WHERE a.id = v.id AND a.job_id = ? AND a.status = 'pending'
            RETURNING a.id, a.status, a.section, a.number, a.revision, a.opening_revision`).run(payload, id);
          targets.push(...rows as AttemptRetentionKey[]);
          // 실제 성공 전환된 시도에 한해 메모리의 첨부 후보를 추가한다.
          for (const row of rows) {
            if (row.status !== "succeeded") continue;
            const candidates = unique.get(Number(row.id))?.attachmentCandidates;
            if (candidates) attachmentCandidates.push(...candidates);
          }
        } else if (attempts.length) {
          const finishAttempt = db.prepare(`UPDATE g2b_collection_attempts
            SET status = ?, finished_at = ?, error = ?, diagnostics = ?, attachment_number = ?
            WHERE id = ? AND job_id = ? AND status = 'pending' RETURNING section, number, revision, opening_revision`);
          for (const attempt of attempts) {
            // 성공 근거와 실패 진단을 상태와 함께 기록해 첨부 이벤트를 먼저 생성한다.
            const { rows } = await finishAttempt.run(attempt.status, attempt.finishedAt, attempt.error,
              attempt.status === "succeeded" ? serializeRetentionEvidence(attempt.saved, attempt.diagnostics)
                : attempt.diagnostics ? JSON.stringify(attempt.diagnostics) : null, attempt.attachmentNumber ?? null, attempt.id, id);
            // 이미 종료된 시도는 반환되지 않으므로 이 작업의 변경 대상에서 제외된다.
            targets.push(...rows as AttemptRetentionKey[]);
          }
        }
        const retryable = outcome.kind === "failure" || (outcome.kind === "internal_error" && current.source === "automatic");
        const failures = Number(current.failures) + Number(retryable);
        let status: NoticeJob["status"];
        switch (outcome.kind) {
          case "success": status = "succeeded"; break;
          case "maintenance": status = "pending"; break;
          case "internal_error": status = retryable && failures < 3 ? "retry_wait" : "failed"; break;
          case "failure": status = failures >= 3 ? "failed" : "retry_wait"; break;
        }
        if (outcome.kind === "maintenance") await markMaintenance();
        if (outcome.kind === "internal_error" || outcome.kind === "maintenance") {
          // 실행기가 종료하지 못한 시도만 정리하고 이전 진단과 완료 이력을 보존한다.
          const { rows } = await db.prepare(`UPDATE g2b_collection_attempts SET status = ?, finished_at = ?, error = ?
            WHERE status = 'pending' AND job_id = ? RETURNING section, number, revision, opening_revision`)
            .run(outcome.kind === "maintenance" ? "deferred" : "failed", new Date(now).toISOString(), outcome.error, id);
          // 실패 또는 보류로 마감한 시도도 정상 종료와 같은 정리 정책을 적용한다.
          targets.push(...rows as AttemptRetentionKey[]);
        }
        // 등록할 관련 공고가 있을 때만 현재 작업이 속한 방문 묶음을 조회한다.
        if ((outcome.kind === "success" || outcome.kind === "failure") && outcome.related?.length) {
          const walks = await db.prepare("SELECT walk_id FROM g2b_notice_walk_visits WHERE job_id = ?").all(id);
          // 각 방문 묶음에 관련 공고를 같은 트랜잭션으로 연결한다.
          for (const { walk_id } of walks) {
            await attachRelated(Number(walk_id), outcome.related);
          }
        }
        // 종료 시 이미 예약된 강제 작업이 있으면 현재 작업은 일반 재시도 규칙을 그대로 따른다.
        await db.prepare(`UPDATE g2b_notice_jobs SET status = ?, failures = ?, availableAt = ?, error = ?, result = ?,
          hasFirstResult = CASE WHEN CAST(? AS INTEGER) = 1 THEN 1 ELSE hasFirstResult END WHERE id = ?`)
          .run(status, failures, status === "retry_wait" ? now + noticeRetryDelayMs : 0,
            outcome.kind === "success" ? null : outcome.error,
            JSON.stringify(("result" in outcome ? outcome.result : null) ?? null), Number(outcome.kind !== "maintenance"), id);
        // 성공한 공고 본문과 성공한 부가 시도의 후보를 함께 등록한다.
        if (outcome.kind === "success" && outcome.attachmentCandidates) {
          attachmentCandidates.push(...outcome.attachmentCandidates);
        }
        // 후보가 없으면 설정 조회 없이 완료한다. 등록 실패 시 상태도 롤백한다.
        if (attachmentCandidates.length) await registerAutomaticAttachments(db, attachmentCandidates);
        if (outcome.kind !== "maintenance") {
          // 최초 대상이 들어 있는 기간 전체를 작업의 최신 상태를 기준으로 평가한다.
          await recordCoverage(id, now, true);
        }
        // 후속 등록과 큐 결과까지 성공한 경우에만 정리 대상을 넘긴다.
        return targets;
      });
      // 큐 완료가 커밋된 뒤에만 영향받은 대상의 종료 이력을 정리한다.
      if (!keys) return false;
      await pruneCompletedAttempts(db, retention, keys);
      return true;
    },
    /**
     * 고아 시도를 보류로 종료하고 작업과 기간 실행을 다시 대기 상태에 놓는다.
     * @param releaseDispatch 단발 워커 시작 시 호출 예약도 같은 트랜잭션 안에서 해제한다.
     * @throws 복구 트랜잭션이 실패하면 원래 오류를 전달한다.
     */
    async recover(releaseDispatch = false) {
      // 보류 전환과 큐 재등록을 하나의 복구 트랜잭션에서 완료한다.
      const keys = await transaction(async () => {
        // 단발 워커의 최초 복구에서만 예약을 해제한다.
        if (releaseDispatch) await queue.releaseWorkerDispatch();
        if (postgres) {
          // 작업 상태를 바꾸기 전에 기존 상태로 중단과 미확정을 구분한다.
          const { rows } = await db.prepare(`UPDATE g2b_collection_attempts a
            SET status = 'deferred', finished_at = ?, error = CASE WHEN j.status = 'running' THEN ? ELSE ? END
            FROM g2b_notice_jobs j WHERE a.status = 'pending' AND a.job_id = j.id
            RETURNING a.section, a.number, a.revision, a.opening_revision`).run(
            new Date().toISOString(), "워커 종료로 수집이 중단되었습니다.", "수집 시도의 종료 결과를 확인할 수 없습니다.");
          // 시도 종료가 끝난 뒤 고아 작업을 다시 선점할 수 있게 한다.
          await db.prepare("UPDATE g2b_notice_jobs SET status = 'pending', availableAt = 0 WHERE status = 'running'").run();
          await db.prepare("UPDATE g2b_notice_runs SET phase = 'pending' WHERE phase = 'discovering'").run();
          return rows as AttemptRetentionKey[];
        }
        // SQLite는 실행 중과 종료된 작업을 기존 문장으로 나누어 정리한다.
        const running = await db.prepare(`UPDATE g2b_collection_attempts SET status = 'deferred', finished_at = ?, error = ?
          WHERE status = 'pending' AND job_id IN (SELECT id FROM g2b_notice_jobs WHERE status = 'running')
          RETURNING section, number, revision, opening_revision`)
          .run(new Date().toISOString(), "워커 종료로 수집이 중단되었습니다.");
        // 종료된 작업에 남아 있던 미확정 시도도 보류 대상으로 기록한다.
        const other = await db.prepare(`UPDATE g2b_collection_attempts SET status = 'deferred', finished_at = ?, error = ?
          WHERE status = 'pending' AND job_id IN (SELECT id FROM g2b_notice_jobs WHERE status <> 'running')
          RETURNING section, number, revision, opening_revision`)
          .run(new Date().toISOString(), "수집 시도의 종료 결과를 확인할 수 없습니다.");
        await db.prepare("UPDATE g2b_notice_jobs SET status = 'pending', availableAt = 0 WHERE status = 'running'").run();
        await db.prepare("UPDATE g2b_notice_runs SET phase = 'pending' WHERE phase = 'discovering'").run();
        // 큐 복구가 끝난 뒤 정리할 대상 키를 반환한다.
        return [...running.rows, ...other.rows] as AttemptRetentionKey[];
      });
      // 복구 커밋을 보존한 상태에서만 종료 이력을 정리한다.
      await pruneCompletedAttempts(db, retention, keys);
    },
    async get(id) {
      const row = await db.prepare("SELECT * FROM g2b_notice_jobs WHERE id = ?").get(id) as JobRow | undefined;
      return row && job(row);
    },
    async overview() {
      const { manual, maintenance } = await state();
      const jobs = await db.prepare("SELECT * FROM g2b_notice_jobs ORDER BY status = 'running' DESC, id DESC LIMIT 50").all() as JobRow[];
      return { manual: Boolean(manual), maintenance, active: Number(jobs.find(({ status }) => status === "running")?.id) || null, jobs: jobs.map(job) };
    },
    getQueueSummary() {
      return transaction(async () => {
        const row = await db.prepare(`
          SELECT q.manual, q.maintenance, c.pending, c.running, c.completed, c.failed
          FROM g2b_notice_queue q JOIN g2b_notice_queue_counts c ON c.id = q.id WHERE q.id = 1
        `).get() as { manual: number; maintenance: number; pending: number; running: number; completed: number; failed: number };
        const [manual, maintenance, pending, running, completed, failed] =
          [row.manual, row.maintenance, row.pending, row.running, row.completed, row.failed].map(Number);
        const current = running ? await db.prepare(`
          SELECT * FROM g2b_notice_jobs ${hint("g2b_notice_jobs_running")} WHERE status = 'running' LIMIT 1
        `).get() as JobRow | undefined : undefined;
        return { manual: Boolean(manual), maintenance, currentJob: current ? job(current) : null,
          totalPages: noticePageWindow(1, pending + completed + failed).totalPages,
          failedTotalPages: noticePageWindow(1, failed).totalPages,
          counts: { pending, running, completed, failed, total: pending + running + completed + failed } };
      }, false);
    },
    getQueuePage(requested, kind = "all") {
      return transaction(async () => {
        const failedOnly = kind === "failed";
        const count = await db.prepare(`SELECT ${failedOnly ? "failed" : "pending + completed + failed"} AS count
          FROM g2b_notice_queue_counts WHERE id = 1`).get();
        const { page, totalPages, limit, offset, reverse } = noticePageWindow(requested, Number(count?.count ?? 0));
        if (!limit) return { page, totalPages, jobs: [] };
        // 인덱스로 페이지 경계까지 이동한 뒤 해당 작업만 읽어 깊은 페이지의 본문 조회를 제한한다.
        const range = failedOnly
          ? `${hint("g2b_notice_queue_failed")} WHERE status = 'failed'`
          : `${hint("g2b_notice_jobs_overview")} WHERE ${postgres ? "status <> 'running'" : "(status = 'running') = 0"}`;
        const rows = await db.prepare(`
          WITH selected AS MATERIALIZED (
            SELECT id FROM g2b_notice_jobs ${range} ORDER BY id ${reverse ? "ASC" : "DESC"} LIMIT ? OFFSET ?
          )
          SELECT j.* FROM selected ${postgres ? "JOIN" : "CROSS JOIN"} g2b_notice_jobs j ON j.id = selected.id ORDER BY j.id DESC
        `).all(limit, offset) as JobRow[];
        return { page, totalPages, jobs: rows.map(job) };
      }, false);
    },
    async maintenanceVersion() {
      return (await state()).maintenance;
    },
    async setManual(paused) {
      await db.prepare("UPDATE g2b_notice_queue SET manual = ? WHERE id = 1").run(Number(paused));
    },
    markMaintenance,
    async clearMaintenance(version, scheduleGeneration) {
      await db.prepare(`UPDATE g2b_notice_queue SET maintenance = 0 WHERE id = 1 AND maintenance = ?
        AND EXISTS (SELECT 1 FROM g2b_notice_automatic_state
          WHERE (CAST(? AS BIGINT) IS NULL AND enabled = 0) OR (enabled = 1 AND generation = ?))`)
        .run(version, scheduleGeneration ?? null, scheduleGeneration ?? null);
    },
  };
  return queue;
}
