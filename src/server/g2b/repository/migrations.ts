import { businessKeySchema, businessSectionSchema } from "./business-filter";
import { businessInformationSchema } from "./business-information-schema";
import { interestSchema } from "./interest-schema";
import type { Client, Transaction } from "@libsql/client";
import {
  attachmentDocumentKinds, attachmentExtractionKey, attachmentFileFormats,
} from "@/shared/model/g2b/attachment-extraction-settings";
import { orderPlanListSchema } from "./order-plan-list-schema";
import { nameSearchSections, numberSearchSections, type NumberSearchSection } from "./number-search-config";
import { nameSearchSectionSql, numberSearchSchema, numberSearchSectionSql } from "./number-search-schema";
import { datePageSchema, datePageSectionSchema, upgradeDatePageSection } from "./date-bucket-page";
import { noticeRegionBackfill, noticeRegionSchema } from "./notice-region-schema";
import { openingResultListSchema } from "./opening-result-list-schema";
import { priorSpecListSchema } from "./prior-spec-list-schema";
import { contractRequestListSchema } from "./contract-request-list-schema";
import { contractListSchema } from "./contract-list-schema";
import { collectionListCountsSchema } from "./collection-list-counts-schema";
import { noticeListSchema } from "./notice-list-schema";
import { priorSpecUnavailableStatus } from "@/shared/config/g2b-prior-spec";
import {
  orderPlanLinkPredicate, orderPlanLookupSql, orderPlanNumberSql, orderPlanUnavailablePredicate,
} from "./order-plan-notice-sql";

const initialSchema = `
    CREATE TABLE IF NOT EXISTS notices (
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL,
      PRIMARY KEY (number, revision)
    );
    CREATE TABLE IF NOT EXISTS order_plans (
      number TEXT NOT NULL PRIMARY KEY,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prior_specs (
      number TEXT NOT NULL PRIMARY KEY,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contract_requests (
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL,
      PRIMARY KEY (number, revision)
    );
    CREATE TABLE IF NOT EXISTS contracts (
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL,
      PRIMARY KEY (number, revision)
    );
    CREATE TABLE IF NOT EXISTS opening_results (
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      opening_revision TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      data TEXT NOT NULL,
      query_data TEXT NOT NULL,
      PRIMARY KEY (number, revision, opening_revision)
    );

    CREATE TABLE IF NOT EXISTS g2b_collection_attempts (
      id INTEGER PRIMARY KEY,
      section TEXT NOT NULL,
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      opening_revision TEXT NOT NULL,
      input TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      diagnostics TEXT,
      job_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS g2b_collection_attempts_target
      ON g2b_collection_attempts (section, number, revision, opening_revision, id DESC);

    CREATE TABLE IF NOT EXISTS g2b_notice_queue (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      manual INTEGER NOT NULL DEFAULT 0,
      maintenance INTEGER NOT NULL DEFAULT 0,
      generation INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO g2b_notice_queue (id) VALUES (1);
    CREATE TABLE IF NOT EXISTS g2b_notice_jobs (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      input TEXT NOT NULL,
      force INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      failures INTEGER NOT NULL DEFAULT 0,
      executions INTEGER NOT NULL DEFAULT 0,
      availableAt INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      result TEXT
    );
    CREATE INDEX IF NOT EXISTS g2b_notice_jobs_target ON g2b_notice_jobs(number, revision, status);
    CREATE INDEX IF NOT EXISTS g2b_notice_jobs_ready ON g2b_notice_jobs(status, force DESC, id);
    CREATE UNIQUE INDEX IF NOT EXISTS g2b_notice_jobs_running ON g2b_notice_jobs(status) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS g2b_notice_walks (id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS g2b_notice_walk_visits (
      walk_id INTEGER NOT NULL,
      number TEXT NOT NULL,
      revision TEXT NOT NULL,
      job_id INTEGER NOT NULL,
      PRIMARY KEY(walk_id, number, revision)
    );
    CREATE INDEX IF NOT EXISTS g2b_notice_walk_jobs ON g2b_notice_walk_visits(job_id);
    CREATE TABLE IF NOT EXISTS g2b_notice_runs (
      id INTEGER PRIMARY KEY,
      startMinute TEXT NOT NULL,
      endMinute TEXT NOT NULL,
      requestKey TEXT UNIQUE,
      phase TEXT NOT NULL DEFAULT 'pending',
      walkId INTEGER REFERENCES g2b_notice_walks(id),
      initialCount INTEGER,
      error TEXT
    );
    CREATE TABLE IF NOT EXISTS g2b_notice_worker_lease (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      token TEXT,
      expires_at INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO g2b_notice_worker_lease (id) VALUES (1);
`;

// 진행 중 작업은 회차를 넘겨 처리하므로 0번에, 종료 결과는 마지막 자동 탐색에 집계한다.
const automaticBucket = (row: string) =>
  `CASE WHEN ${row}.status IN ('succeeded', 'failed') THEN ${row}.automaticWalkId ELSE 0 END`;
const automaticStatus = (row: string) =>
  `CASE WHEN ${row}.status = 'retry_wait' THEN 'pending' ELSE ${row}.status END`;
const addAutomaticCount = `
  INSERT INTO g2b_notice_automatic_counts (bucket, status, count)
  SELECT ${automaticBucket("NEW")}, ${automaticStatus("NEW")}, 1 WHERE NEW.automaticWalkId IS NOT NULL
  ON CONFLICT(bucket, status) DO UPDATE SET count = count + 1;`;
const removeAutomaticCount = `
  UPDATE g2b_notice_automatic_counts SET count = count - 1
    WHERE OLD.automaticWalkId IS NOT NULL AND bucket = ${automaticBucket("OLD")} AND status = ${automaticStatus("OLD")};`;

/**
 * 스키마 변경과 적용 이력을 같은 쓰기 트랜잭션으로 기록한다.
 * @throws 연결 또는 스키마 적용에 실패하면 원래 오류를 전달한다.
 */
export async function migrateG2bDatabase(client: Client): Promise<void> {
  const transaction = await client.transaction("write");
  try {
    await transaction.execute("CREATE TABLE IF NOT EXISTS g2b_schema_migrations (version INTEGER PRIMARY KEY)");
    const applied = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 1");
    if (applied.rows.length === 0) {
      await transaction.executeMultiple(initialSchema);
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (1)");
    }
    const queueUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 2");
    if (queueUpgrade.rows.length === 0) {
      // 자동 수집 도입 이전의 작업은 기존 수동 요청에서 비롯됐다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_notice_runs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
        ALTER TABLE g2b_notice_runs ADD COLUMN coveredThrough TEXT;
        ALTER TABLE g2b_notice_walks ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
        ALTER TABLE g2b_notice_walk_visits ADD COLUMN initialTarget INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE g2b_notice_jobs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
        ALTER TABLE g2b_notice_jobs ADD COLUMN hasFirstResult INTEGER NOT NULL DEFAULT 0;
        UPDATE g2b_notice_jobs SET hasFirstResult = 1
          WHERE failures > 0 OR status IN ('succeeded', 'failed');
        INSERT INTO g2b_schema_migrations (version) VALUES (2);
      `);
    }
    const automaticUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 3");
    if (automaticUpgrade.rows.length === 0) {
      // 재개 전에 접수한 공고는 보존하고 구간 완료 시각만 현재 일정 세대로 한정한다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_notice_runs ADD COLUMN scheduleGeneration INTEGER;
        ALTER TABLE g2b_notice_runs ADD COLUMN scheduleFinishedAt INTEGER;
        CREATE INDEX g2b_notice_runs_schedule ON g2b_notice_runs (scheduleGeneration, phase);
        CREATE TABLE g2b_notice_automatic (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          enabled INTEGER NOT NULL DEFAULT 0,
          interval INTEGER NOT NULL DEFAULT 60 CHECK (interval IN (30, 60, 120)),
          startMinute TEXT,
          nextAt INTEGER,
          generation INTEGER NOT NULL DEFAULT 0,
          immediate INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO g2b_notice_automatic (id) VALUES (1);
        INSERT INTO g2b_schema_migrations (version) VALUES (3);
      `);
    }
    const actionsUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 4");
    if (actionsUpgrade.rows.length === 0) {
      // Actions가 실행권을 얻기 전까지 중복 호출을 제한하고, 러너가 시작하지 않으면 예약을 만료시킨다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_notice_queue ADD COLUMN dispatchToken TEXT;
        ALTER TABLE g2b_notice_queue ADD COLUMN dispatchUntil INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE g2b_notice_automatic ADD COLUMN probeMaintenance INTEGER;
        INSERT INTO g2b_schema_migrations (version) VALUES (4);
      `);
    }
    const overviewUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 5");
    if (overviewUpgrade.rows.length === 0) {
      // 실행 중 작업을 우선하고 최신순으로 50건을 읽는 큐 조회의 정렬식을 인덱스에 맞춘다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_jobs_overview ON g2b_notice_jobs ((status = 'running') DESC, id DESC);
        INSERT INTO g2b_schema_migrations (version) VALUES (5);
      `);
    }
    const automaticListsUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 6");
    if (automaticListsUpgrade.rows.length === 0) {
      await transaction.executeMultiple(`
        ALTER TABLE g2b_notice_jobs ADD COLUMN automaticWalkId INTEGER;
        WITH membership AS MATERIALIZED (
          SELECT v.job_id, MAX(v.walk_id) AS walkId
          FROM g2b_notice_runs r JOIN g2b_notice_walk_visits v ON v.walk_id = r.walkId
          WHERE r.source = 'automatic' GROUP BY v.job_id
        )
        UPDATE g2b_notice_jobs AS j SET automaticWalkId = membership.walkId
          FROM membership WHERE j.id = membership.job_id;
        CREATE TABLE g2b_notice_automatic_counts (
          bucket INTEGER NOT NULL,
          status TEXT NOT NULL,
          count INTEGER NOT NULL CHECK (count >= 0),
          PRIMARY KEY (bucket, status)
        ) WITHOUT ROWID;
        INSERT INTO g2b_notice_automatic_counts
          SELECT ${automaticBucket("j")}, ${automaticStatus("j")}, COUNT(*)
          FROM g2b_notice_jobs j WHERE j.automaticWalkId IS NOT NULL GROUP BY 1, 2;
        CREATE TRIGGER g2b_notice_automatic_count_insert AFTER INSERT ON g2b_notice_jobs
          WHEN NEW.automaticWalkId IS NOT NULL BEGIN ${addAutomaticCount} END;
        CREATE TRIGGER g2b_notice_automatic_count_delete AFTER DELETE ON g2b_notice_jobs
          WHEN OLD.automaticWalkId IS NOT NULL BEGIN ${removeAutomaticCount} END;
        CREATE TRIGGER g2b_notice_automatic_count_update AFTER UPDATE OF status, automaticWalkId ON g2b_notice_jobs
          WHEN (OLD.automaticWalkId IS NOT NULL OR NEW.automaticWalkId IS NOT NULL)
            AND ((OLD.automaticWalkId IS NULL) <> (NEW.automaticWalkId IS NULL)
              OR ${automaticBucket("OLD")} IS NOT ${automaticBucket("NEW")}
              OR ${automaticStatus("OLD")} <> ${automaticStatus("NEW")})
          BEGIN ${removeAutomaticCount} ${addAutomaticCount} END;
        -- 이전 버전의 워커가 회차를 등록하는 동안에도 소속과 집계가 함께 반영되어야 한다.
        CREATE TRIGGER g2b_notice_automatic_membership AFTER INSERT ON g2b_notice_walk_visits
          WHEN EXISTS (SELECT 1 FROM g2b_notice_walks WHERE id = NEW.walk_id AND source = 'automatic')
          BEGIN
            UPDATE g2b_notice_jobs SET automaticWalkId = NEW.walk_id
              WHERE id = NEW.job_id AND (automaticWalkId IS NULL OR automaticWalkId < NEW.walk_id);
          END;
        CREATE INDEX g2b_notice_auto_latest_walk ON g2b_notice_runs (walkId DESC)
          WHERE source = 'automatic' AND walkId IS NOT NULL;
        CREATE INDEX g2b_notice_auto_active ON g2b_notice_jobs (id DESC)
          WHERE automaticWalkId IS NOT NULL AND status IN ('pending', 'retry_wait', 'running');
        CREATE INDEX g2b_notice_auto_terminal ON g2b_notice_jobs (automaticWalkId, id DESC)
          WHERE status IN ('succeeded', 'failed');
        CREATE INDEX g2b_notice_auto_failed ON g2b_notice_jobs (automaticWalkId, id DESC)
          WHERE status = 'failed';
        CREATE INDEX g2b_notice_auto_queue_state ON g2b_notice_jobs (status) WHERE source = 'automatic';
        CREATE INDEX g2b_notice_auto_unfinished_runs ON g2b_notice_runs (scheduleGeneration)
          WHERE phase IN ('pending', 'discovering', 'collecting') AND coveredThrough IS NULL;
        INSERT INTO g2b_schema_migrations (version) VALUES (6);
      `);
    }
    const periodUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 7");
    if (periodUpgrade.rows.length === 0) {
      await transaction.executeMultiple(`
        ALTER TABLE g2b_notice_walk_visits ADD COLUMN periodStatus TEXT;
        CREATE INDEX g2b_notice_manual_runs ON g2b_notice_runs (id DESC) WHERE source = 'manual';
        CREATE UNIQUE INDEX g2b_notice_manual_run_walk ON g2b_notice_runs (walkId)
          WHERE source = 'manual' AND walkId IS NOT NULL;
        CREATE INDEX g2b_notice_period_visits ON g2b_notice_walk_visits (walk_id);
        CREATE TABLE g2b_notice_period_counts (
          walk_id INTEGER PRIMARY KEY,
          total INTEGER NOT NULL,
          completed INTEGER NOT NULL,
          failed INTEGER NOT NULL
        );
        UPDATE g2b_notice_walk_visits AS v
          SET periodStatus = CASE WHEN j.status IN ('succeeded', 'failed') THEN j.status ELSE 'active' END
          FROM g2b_notice_runs r JOIN g2b_notice_jobs j
          WHERE r.source = 'manual' AND r.walkId = v.walk_id AND j.id = v.job_id;
        INSERT INTO g2b_notice_period_counts
          SELECT walk_id, COUNT(*), SUM(periodStatus = 'succeeded'), SUM(periodStatus = 'failed')
          FROM g2b_notice_walk_visits WHERE periodStatus IS NOT NULL GROUP BY walk_id;
        CREATE INDEX g2b_notice_period_failed ON g2b_notice_walk_visits (walk_id) WHERE periodStatus = 'failed';
        CREATE INDEX g2b_notice_period_job ON g2b_notice_walk_visits (job_id) WHERE periodStatus IS NOT NULL;
        -- 초기 방문은 회차에 walkId를 기록할 때 등록하고 연관 공고는 방문을 추가할 때 등록한다.
        CREATE TRIGGER g2b_notice_period_run AFTER UPDATE OF walkId ON g2b_notice_runs
          WHEN NEW.source = 'manual' AND OLD.walkId IS NULL AND NEW.walkId IS NOT NULL
          BEGIN
            UPDATE g2b_notice_walk_visits SET periodStatus = (
              SELECT CASE WHEN status IN ('succeeded', 'failed') THEN status ELSE 'active' END
              FROM g2b_notice_jobs WHERE id = job_id
            ) WHERE walk_id = NEW.walkId;
          END;
        CREATE TRIGGER g2b_notice_period_visit AFTER INSERT ON g2b_notice_walk_visits
          WHEN EXISTS (SELECT 1 FROM g2b_notice_runs WHERE source = 'manual' AND walkId = NEW.walk_id)
          BEGIN
            UPDATE g2b_notice_walk_visits SET periodStatus = (
              SELECT CASE WHEN status IN ('succeeded', 'failed') THEN status ELSE 'active' END
              FROM g2b_notice_jobs WHERE id = NEW.job_id
            ) WHERE rowid = NEW.rowid;
          END;
        CREATE TRIGGER g2b_notice_period_job_status AFTER UPDATE OF status ON g2b_notice_jobs
          WHEN OLD.status <> NEW.status
            AND (OLD.status IN ('succeeded', 'failed') OR NEW.status IN ('succeeded', 'failed'))
          BEGIN
            UPDATE g2b_notice_walk_visits SET periodStatus =
              CASE WHEN NEW.status IN ('succeeded', 'failed') THEN NEW.status ELSE 'active' END
              WHERE job_id = NEW.id AND periodStatus IS NOT NULL;
          END;
        CREATE TRIGGER g2b_notice_period_count AFTER UPDATE OF periodStatus ON g2b_notice_walk_visits
          WHEN OLD.periodStatus IS NOT NEW.periodStatus AND NEW.periodStatus IS NOT NULL
          BEGIN
            INSERT INTO g2b_notice_period_counts (walk_id, total, completed, failed)
              VALUES (NEW.walk_id, 1, NEW.periodStatus = 'succeeded', NEW.periodStatus = 'failed')
              ON CONFLICT(walk_id) DO UPDATE SET
                total = total + (OLD.periodStatus IS NULL),
                completed = completed + excluded.completed - (OLD.periodStatus IS 'succeeded'),
                failed = failed + excluded.failed - (OLD.periodStatus IS 'failed');
          END;
        INSERT INTO g2b_schema_migrations (version) VALUES (7);
      `);
    }
    const queueCountsUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 8");
    if (queueCountsUpgrade.rows.length === 0) {
      // 큐 전체의 건수는 한 행에 저장하고, 표시상 같은 대기 상태 사이의 전환은 건수를 바꾸지 않는다.
      const predicates = {
        pending: "status IN ('pending', 'retry_wait')",
        running: "status = 'running'",
        completed: "status = 'succeeded'",
        failed: "status = 'failed'",
      };
      const columns = Object.entries(predicates);
      const matches = (row: string, predicate: string) => `(${row}.${predicate})`;
      const assignments = (delta: (predicate: string) => string) =>
        columns.map(([column, predicate]) => `${column} = ${column} ${delta(predicate)}`).join(", ");
      await transaction.executeMultiple(`
        CREATE TABLE g2b_notice_queue_counts (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          pending INTEGER NOT NULL CHECK (pending >= 0),
          running INTEGER NOT NULL CHECK (running BETWEEN 0 AND 1),
          completed INTEGER NOT NULL CHECK (completed >= 0),
          failed INTEGER NOT NULL CHECK (failed >= 0)
        );
        INSERT INTO g2b_notice_queue_counts (id, ${Object.keys(predicates).join(", ")})
          SELECT 1, ${columns.map(([, predicate]) => `COALESCE(SUM(${predicate}), 0)`).join(", ")}
          FROM g2b_notice_jobs;
        CREATE TRIGGER g2b_notice_queue_count_insert AFTER INSERT ON g2b_notice_jobs
          BEGIN
            UPDATE g2b_notice_queue_counts SET ${assignments((p) => `+ ${matches("NEW", p)}`)} WHERE id = 1;
          END;
        CREATE TRIGGER g2b_notice_queue_count_delete AFTER DELETE ON g2b_notice_jobs
          BEGIN
            UPDATE g2b_notice_queue_counts SET ${assignments((p) => `- ${matches("OLD", p)}`)} WHERE id = 1;
          END;
        CREATE TRIGGER g2b_notice_queue_count_update AFTER UPDATE OF status ON g2b_notice_jobs
          WHEN OLD.status <> NEW.status
            AND NOT (OLD.status IN ('pending', 'retry_wait') AND NEW.status IN ('pending', 'retry_wait'))
          BEGIN
            UPDATE g2b_notice_queue_counts
              SET ${assignments((p) => `+ ${matches("NEW", p)} - ${matches("OLD", p)}`)} WHERE id = 1;
          END;
        INSERT INTO g2b_schema_migrations (version) VALUES (8);
      `);
    }
    const queueFailuresUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 9");
    if (queueFailuresUpgrade.rows.length === 0) {
      // 자동 회차와 무관하게 최종 실패한 큐 작업을 ID 순으로 탐색한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_queue_failed ON g2b_notice_jobs (id) WHERE status = 'failed';
        INSERT INTO g2b_schema_migrations (version) VALUES (9);
      `);
    }
    const priorSpecUnavailableUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 10");
    if (priorSpecUnavailableUpgrade.rows.length === 0) {
      // 사전규격 집계는 조회 불가 상태인 공고만 읽는다. 조건은 집계 쿼리와 일치해야 한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_prior_spec_unavailable ON notices (number)
          WHERE CASE WHEN json_valid(data)
            THEN json_extract(data, '$.priorSpecStatus') = '${priorSpecUnavailableStatus}'
          END;
        INSERT INTO g2b_schema_migrations (version) VALUES (10);
      `);
    }
    const orderPlanLookupUpgrade = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 11");
    if (orderPlanLookupUpgrade.rows.length === 0) {
      // 기존 공고의 파생 번호로 인덱스를 구성하고, 이후 공고 변경은 SQLite가 인덱스에 반영한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_order_plan_link ON notices (${orderPlanLookupSql}, ${orderPlanNumberSql})
          WHERE ${orderPlanLinkPredicate};
        CREATE INDEX g2b_notice_order_plan_unavailable ON notices (${orderPlanLookupSql})
          WHERE ${orderPlanUnavailablePredicate};
        INSERT INTO g2b_schema_migrations (version) VALUES (11);
      `);
    }
    const attachments = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 12");
    if (!attachments.rows.length) {
      // 성공 상태와 이벤트는 동일 트랜잭션에서 기록해 워커 중단 중에도 인계를 보존한다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_collection_attempts ADD COLUMN attachment_number TEXT;
        CREATE TABLE g2b_attachment_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, section TEXT NOT NULL,
          number TEXT NOT NULL, revision TEXT NOT NULL, completion_id INTEGER NOT NULL
        );
        CREATE TRIGGER g2b_attachment_notice_completed AFTER UPDATE OF status ON g2b_notice_jobs
          WHEN NEW.status = 'succeeded' AND OLD.status <> 'succeeded'
          BEGIN
            INSERT INTO g2b_attachment_events(section, number, revision, completion_id)
              VALUES ('notices', NEW.number, NEW.revision, NEW.id);
          END;
        CREATE TRIGGER g2b_attachment_collection_completed AFTER UPDATE OF status ON g2b_collection_attempts
          WHEN NEW.status = 'succeeded' AND OLD.status <> 'succeeded'
            AND NEW.section IN ('order-plans', 'prior-specs')
          BEGIN
            INSERT INTO g2b_attachment_events(section, number, revision, completion_id)
              VALUES (NEW.section, COALESCE(NEW.attachment_number, NEW.number), '', NEW.id);
          END;
        CREATE TABLE g2b_attachment_jobs (
          position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, file TEXT NOT NULL,
          priority INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          available_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
          token TEXT, expires_at INTEGER, hash TEXT, error TEXT
        );
        CREATE INDEX g2b_attachment_ready ON g2b_attachment_jobs(priority DESC, position)
          WHERE status = 'pending';
        CREATE INDEX g2b_attachment_retry ON g2b_attachment_jobs(available_at)
          WHERE status = 'retry_wait';
        CREATE INDEX g2b_attachment_leases ON g2b_attachment_jobs(expires_at)
          WHERE status = 'running';
        INSERT INTO g2b_schema_migrations (version) VALUES (12);
      `);
    }
    const attachmentRetry = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 13");
    if (!attachmentRetry.rows.length) {
      // 기존 이벤트는 즉시 처리하고, 최종 실패한 이벤트는 반복 조회 인덱스에서 제외한다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_attachment_events ADD COLUMN available_at INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE g2b_attachment_events ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE g2b_attachment_events ADD COLUMN error TEXT;
        ALTER TABLE g2b_attachment_events ADD COLUMN failed_at INTEGER;
        ALTER TABLE g2b_attachment_events ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX g2b_attachment_events_ready ON g2b_attachment_events(available_at, id)
          WHERE failed_at IS NULL;
        INSERT INTO g2b_schema_migrations (version) VALUES (13);
      `);
    }
    const pdfExtraction = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 14");
    if (!pdfExtraction.rows.length) {
      // 기존 작업의 상태와 무관하게 수동 요청 전까지 해시 처리 모드를 보존한다.
      await transaction.executeMultiple(`
        CREATE TABLE g2b_attachment_pdf_results (
          id INTEGER PRIMARY KEY, hash TEXT NOT NULL, version TEXT NOT NULL,
          page_count INTEGER NOT NULL, character_count INTEGER NOT NULL, UNIQUE(hash, version)
        );
        CREATE TABLE g2b_attachment_pdf_pages (
          result_id INTEGER NOT NULL REFERENCES g2b_attachment_pdf_results(id),
          page_number INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(result_id, page_number)
        );
        ALTER TABLE g2b_attachment_jobs ADD COLUMN mode TEXT NOT NULL DEFAULT 'hash_only';
        ALTER TABLE g2b_attachment_jobs ADD COLUMN pdf_result_id INTEGER REFERENCES g2b_attachment_pdf_results(id);
        INSERT INTO g2b_schema_migrations (version) VALUES (14);
      `);
    }
    const attachmentDispatch = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 15");
    if (!attachmentDispatch.rows.length) {
      // 수집 워커와 웹의 자동 호출이 같은 예약을 공유한다.
      await transaction.executeMultiple(`
        CREATE TABLE g2b_attachment_dispatch (
          id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT, expires_at INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO g2b_attachment_dispatch (id) VALUES (1);
        INSERT INTO g2b_schema_migrations (version) VALUES (15);
      `);
    }
    const attachmentWorkerLease = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 16");
    if (!attachmentWorkerLease.rows.length) {
      // 작업별 선점과 별도로 러너 시작 대기 및 워커 전체의 소유권을 관리한다.
      await transaction.executeMultiple(`
        ALTER TABLE g2b_attachment_dispatch ADD COLUMN worker_token TEXT;
        ALTER TABLE g2b_attachment_dispatch ADD COLUMN worker_expires_at INTEGER NOT NULL DEFAULT 0;
        UPDATE g2b_attachment_dispatch SET token = NULL, expires_at = 0 WHERE id = 1;
        INSERT INTO g2b_schema_migrations (version) VALUES (16);
      `);
    }
    const attachmentExtraction = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 17");
    if (!attachmentExtraction.rows.length) {
      // 기존 PDF 미리보기의 서명과 페이지 경로가 같은 결과를 가리키도록 ID와 순번을 보존한다.
      await transaction.executeMultiple(`
        CREATE TABLE g2b_attachment_results (
          id INTEGER PRIMARY KEY, hash TEXT NOT NULL, format TEXT NOT NULL, extractor_version TEXT NOT NULL,
          unit_count INTEGER NOT NULL, character_count INTEGER NOT NULL, UNIQUE(hash, format, extractor_version)
        );
        CREATE TABLE g2b_attachment_result_units (
          result_id INTEGER NOT NULL REFERENCES g2b_attachment_results(id),
          unit_number INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(result_id, unit_number)
        );
        ALTER TABLE g2b_attachment_jobs ADD COLUMN result_id INTEGER REFERENCES g2b_attachment_results(id);
        INSERT INTO g2b_attachment_results
          SELECT id, hash, 'pdf', version, page_count, character_count FROM g2b_attachment_pdf_results;
        INSERT INTO g2b_attachment_result_units
          SELECT result_id, page_number, text FROM g2b_attachment_pdf_pages;
        UPDATE g2b_attachment_jobs SET result_id = pdf_result_id WHERE pdf_result_id IS NOT NULL;
        UPDATE g2b_attachment_jobs SET mode = 'extract' WHERE mode = 'pdf_extract';
        INSERT INTO g2b_schema_migrations (version) VALUES (17);
      `);
    }
    const structuredAttachments = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 18");
    if (!structuredAttachments.rows.length) {
      // 문서 단위별 기본 키로 미리보기에서 필요한 JSON만 읽는다.
      await transaction.executeMultiple(`
        CREATE TABLE g2b_attachment_document_units (
          result_id INTEGER NOT NULL REFERENCES g2b_attachment_results(id),
          unit_number INTEGER NOT NULL,
          payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY(result_id, unit_number)
        );
        INSERT INTO g2b_schema_migrations (version) VALUES (18);
      `);
    }
    const authUsers = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 19");
    if (!authUsers.rows.length) {
      // OAuth 계정의 고유성과 내부 사용자 권한을 분리하고, 동의 이력은 항목별로 보존한다.
      await transaction.executeMultiple(`
        CREATE TABLE auth_users (
          id TEXT PRIMARY KEY NOT NULL,
          email TEXT NOT NULL CHECK (length(trim(email)) > 0),
          nickname TEXT NOT NULL CHECK (length(trim(nickname)) > 0),
          image TEXT,
          role TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN'))
        );
        CREATE INDEX auth_users_email ON auth_users (email COLLATE NOCASE, id);
        CREATE TABLE auth_oauth_accounts (
          provider TEXT NOT NULL,
          provider_user_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          PRIMARY KEY (provider, provider_user_id)
        );
        CREATE INDEX auth_oauth_accounts_user ON auth_oauth_accounts (user_id);
        CREATE TABLE auth_consent_records (
          id INTEGER PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          item_id TEXT NOT NULL,
          version TEXT NOT NULL,
          agreed INTEGER NOT NULL CHECK (agreed IN (0, 1)),
          agreed_at INTEGER,
          created_at INTEGER NOT NULL,
          CHECK ((agreed = 1 AND agreed_at IS NOT NULL) OR (agreed = 0 AND agreed_at IS NULL))
        );
        CREATE INDEX auth_consent_latest
          ON auth_consent_records (user_id, item_id, created_at DESC, id DESC);
        INSERT INTO g2b_schema_migrations (version) VALUES (19);
      `);
    }
    // 조회 경로를 전환하기 전에 기존 공고와 이력으로 목록과 선택지를 초기화한다.
    const noticeList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 20");
    if (!noticeList.rows.length) {
      await transaction.executeMultiple(`${noticeListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (20);
      `);
    }
    // 공통 집계 초기화와 호환 뷰 전환을 트리거 교체와 함께 커밋한다.
    const collectionListCounts = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 21");
    if (!collectionListCounts.rows.length) {
      // 현재 목록을 기준으로 초기화한 뒤 완료 버전을 같은 트랜잭션에 기록한다.
      await transaction.executeMultiple(`${collectionListCountsSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (21);
      `);
    }
    // 계약현황 조회 전환에 필요한 목록, 공통 건수, 선택지를 원본과 같은 스냅샷에서 초기화한다.
    const contractList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 22");
    if (!contractList.rows.length) {
      // 초기화와 원본 동기화 트리거 설치가 모두 성공하면 완료 버전을 남긴다.
      await transaction.executeMultiple(`${contractListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (22);
      `);
    }
    // 기존 계약요청의 목록, 기본 건수와 선택지를 초기화한 뒤 원본 변경과 동기화한다.
    const contractRequestList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 23");
    if (!contractRequestList.rows.length) {
      // 초기화와 트리거 설치가 모두 성공하면 완료 버전을 같은 트랜잭션에 기록한다.
      await transaction.executeMultiple(`${contractRequestListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (23);
      `);
    }
    // 사전규격의 공고 연결과 목록·건수를 하나의 마이그레이션으로 초기화한다.
    const priorSpecList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 24");
    if (!priorSpecList.rows.length) {
      // 조회 불가 상태와 초기 데이터를 반영한 후 완료 버전을 같은 트랜잭션에 기록한다.
      await transaction.executeMultiple(`${priorSpecListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (24);
      `);
    }
    // 개찰결과 목록·선택지·건수의 초기화와 동기화 트리거를 함께 설치한다.
    const openingResultList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 25");
    if (!openingResultList.rows.length) {
      // 기존 연결 공고를 초기 목록에 반영한 뒤 완료 버전을 기록한다.
      await transaction.executeMultiple(`${openingResultListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (25);
      `);
    }
    // 발주계획 연결과 목록·선택지·공통 건수를 한 스냅샷에서 초기화한다.
    const orderPlanList = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 26");
    if (!orderPlanList.rows.length) {
      // 초기화와 동기화 트리거 설치 후 같은 트랜잭션에서 완료 버전을 기록한다.
      await transaction.executeMultiple(`${orderPlanListSchema}
        INSERT INTO g2b_schema_migrations (version) VALUES (26);
      `);
    }
    // 각 업무의 날짜 오름차순이 빈 날짜와 동일 날짜의 업무 키 순서까지 인덱스로 읽도록 한다.
    const dateAscending = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 27");
    // 아직 적용하지 않은 DB에서만 인덱스를 생성하고 같은 트랜잭션에 완료를 기록한다.
    if (!dateAscending.rows.length) {
      // 사전규격과 발주계획은 노출 가능한 키만 인덱싱한 뒤 완료 버전을 함께 기록한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_list_posted_asc
          ON g2b_notice_list((posted IS NULL), posted, number, revision, opening_revision);
        CREATE INDEX g2b_contract_list_date_asc
          ON g2b_contract_list((sortDate IS NULL), sortDate, number, revision, opening_revision);
        CREATE INDEX g2b_contract_request_list_written_asc
          ON g2b_contract_request_list((written IS NULL), written, number, revision, opening_revision);
        CREATE INDEX g2b_prior_spec_list_date_asc
          ON g2b_prior_spec_list((sortDate IS NULL), sortDate, number, revision, opening_revision) WHERE visible = 1;
        CREATE INDEX g2b_opening_result_list_date_asc
          ON g2b_opening_result_list((sortDate IS NULL), sortDate, number, revision, opening_revision);
        CREATE INDEX g2b_order_plan_list_released_asc
          ON g2b_order_plan_list((released IS NULL), released, number, revision, opening_revision) WHERE visible = 1;
        INSERT INTO g2b_schema_migrations (version) VALUES (27);
      `);
    }
    // 제출 시작일 범위에서 파생 일시를 인덱스로 조회할 수 있는지 적용 이력을 확인한다.
    const noticeSubmissionRange = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 28");
    // 아직 적용하지 않은 DB에서 인덱스를 생성하고 같은 트랜잭션에 버전을 기록한다.
    if (!noticeSubmissionRange.rows.length) {
      // 목록 조회가 사용하는 제출 시작일 추출식의 값을 기존 행부터 인덱싱한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_list_submission
          ON g2b_notice_list(json_extract(fields, '$.submission'));
        INSERT INTO g2b_schema_migrations (version) VALUES (28);
      `);
    }
    // 예산과 수집 상태를 함께 저장하는 범위 집계 인덱스의 적용 여부를 확인한다.
    const budgetRange = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 29");
    // 인덱스 생성과 버전 기록을 같은 트랜잭션에서 마친다.
    if (!budgetRange.rows.length) {
      // 입찰공고는 모의공고 여부를 포함하고 발주계획과 사전규격은 노출 가능한 키만 인덱싱한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_list_budget
          ON g2b_notice_list(json_extract(fields, '$.budget'), collected_at, is_mock);
        CREATE INDEX g2b_order_plan_list_budget
          ON g2b_order_plan_list(budget, collected_at) WHERE visible = 1;
        CREATE INDEX g2b_prior_spec_list_budget
          ON g2b_prior_spec_list(json_extract(fields, '$.budget'), collected_at) WHERE visible = 1;
        CREATE INDEX g2b_prior_spec_list_budget_usd
          ON g2b_prior_spec_list(json_extract(fields, '$.budgetUsd'), collected_at) WHERE visible = 1;
        INSERT INTO g2b_schema_migrations (version) VALUES (29);
      `);
    }
    // 입찰공고 전용 버전 30에서도 확장 적용 여부를 판별하도록 실제 테이블을 확인한다.
    const numberGrams = await transaction.execute(`SELECT name FROM sqlite_schema WHERE type = 'table'
      AND name IN ('g2b_notice_number_grams', 'g2b_number_search_grams')`);
    // 공통 테이블을 설치한 뒤에는 기존 조각을 다시 적재하지 않는다.
    if (!numberGrams.rows.some(({ name }) => name === "g2b_number_search_grams")) {
      // 빈 DB와 버전 29는 모든 업무를, 기존 버전 30은 입찰공고를 복사해 초기화한다.
      const legacy = numberGrams.rows.some(({ name }) => name === "g2b_notice_number_grams");
      await transaction.executeMultiple(numberSearchSchema);
      if (legacy) {
        // 기존 기본 키가 유일하고 새 입찰공고 범위는 비어 있으므로 전건 복사 후 건수가 같아야 한다.
        await transaction.execute(`INSERT INTO g2b_number_search_grams
          SELECT 1, 1, gram, number, revision, opening_revision FROM g2b_notice_number_grams`);
        const { rows } = await transaction.execute(`SELECT
          (SELECT COUNT(*) FROM g2b_notice_number_grams) =
          (SELECT COUNT(*) FROM g2b_number_search_grams WHERE section = 1 AND source = 1) AS same`);
        // 복사 검증에 실패하면 기존 테이블과 버전을 보존하도록 롤백한다.
        if (!rows[0].same) throw new Error("입찰공고 번호 조각 복사 건수가 일치하지 않습니다.");
      }
      // 여섯 업무의 조각을 먼저 채우고 이후 목록 변경을 반영할 트리거를 설치한다.
      for (const section of Object.keys(numberSearchSections) as NumberSearchSection[]) {
        const { backfill, triggers } = numberSearchSectionSql(section);
        if (!legacy || section !== "notices") await transaction.execute(backfill);
        await transaction.executeMultiple(triggers);
      }
      // 공통 구조의 초기화가 끝난 뒤 같은 트랜잭션에서 이전 트리거와 전용 테이블을 제거한다.
      if (legacy) {
        await transaction.executeMultiple(`
          DROP TRIGGER g2b_notice_number_grams_insert;
          DROP TRIGGER g2b_notice_number_grams_delete;
          DROP TRIGGER g2b_notice_number_grams_update;
          DROP TABLE g2b_notice_number_grams;
        `);
      }
      // 최초 적용은 버전 30을 기록하고 기존 버전 30은 이력을 유지한다.
      await transaction.execute("INSERT OR IGNORE INTO g2b_schema_migrations (version) VALUES (30)");
    }
    // 이름 출처를 추가한 DB만 검색값을 적재하고 이전 번호 트리거의 삭제 범위를 제한한다.
    const nameGrams = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 31");
    if (!nameGrams.rows.length) {
      // 이름 검색이 활성화된 업무만 확장하고 기존 번호 조각은 다시 적재하지 않는다.
      for (const section of Object.keys(nameSearchSections) as NumberSearchSection[]) {
        const { table } = numberSearchSections[section];
        await transaction.executeMultiple(`
          DROP TRIGGER ${table}_number_grams_insert;
          DROP TRIGGER ${table}_number_grams_delete;
          DROP TRIGGER ${table}_number_grams_update;
          ${numberSearchSectionSql(section).triggers}
        `);
        // 출처별 적재와 동기화 설치를 같은 트랜잭션에서 완료한다.
        for (const { triggers, backfill } of nameSearchSectionSql(section)) {
          await transaction.execute(backfill);
          await transaction.executeMultiple(triggers);
        }
      }
      // 작업을 반복해도 이름 조각을 중복 적재하지 않도록 완료 버전을 남긴다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (31)");
    }
    // 입찰공고의 지역 매핑이 아직 설치되지 않은 DB만 초기화한다.
    const noticeRegions = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 32");
    if (!noticeRegions.rows.length) {
      // 테이블과 트리거를 설치하고 기존 공고를 채운 뒤 같은 트랜잭션에서 버전을 기록한다.
      await transaction.executeMultiple(noticeRegionSchema);
      await transaction.execute(noticeRegionBackfill);
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (32)");
    }
    // 입찰공고 날짜 구간 집계는 기존 목록을 읽어 최초 한 번만 채운다.
    const noticeDateBuckets = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 33");
    // 집계 적재와 변경 트리거가 모두 설치된 경우에만 완료 버전을 남긴다.
    if (!noticeDateBuckets.rows.length) {
      // 빈 DB와 기존 DB에서 같은 구간 집계와 변경 트리거를 설치한다.
      await transaction.executeMultiple(datePageSchema + datePageSectionSchema("notices"));
      // 다음 실행에서는 초기 집계와 트리거를 다시 생성하지 않는다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (33)");
    }
    // 나머지 다섯 업무의 구간 집계를 설치했는지 적용 이력으로 판별한다.
    const collectionDateBuckets = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 34");
    // 기존 DB의 목록을 먼저 집계하고 이후 변경을 반영할 트리거를 업무별로 추가한다.
    if (!collectionDateBuckets.rows.length) {
      // 각 업무의 정렬 열과 노출 조건을 구간 집계에 그대로 사용한다.
      for (const section of ["order-plans", "prior-specs", "opening-results", "contract-requests", "contracts"] as const) {
        // 초기 집계와 트리거를 같은 마이그레이션 트랜잭션으로 적용한다.
        await transaction.executeMultiple(datePageSectionSchema(section));
      }
      // 모든 업무의 구간 집계가 완성되면 다음 실행에서 건너뛸 버전을 기록한다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (34)");
    }
    // 제목 순서에 맞춰 페이지 키를 읽을 수 있도록 양방향 인덱스의 설치 여부를 확인한다.
    const titleOrder = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 35");
    // 인덱스 설치와 버전 기록을 같은 트랜잭션에서 완료한다.
    if (!titleOrder.rows.length) {
      // 기존 제목 표현식과 동률 키를 사용하고 발주계획·사전규격은 노출 행만 인덱싱한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_list_title_asc ON g2b_notice_list(
          (json_extract(fields, '$.sortTitle') IS NULL), json_extract(fields, '$.sortTitle'), number, revision, opening_revision);
        CREATE INDEX g2b_notice_list_title_desc ON g2b_notice_list(
          json_extract(fields, '$.sortTitle') DESC, number, revision, opening_revision);
        CREATE INDEX g2b_order_plan_list_title_asc ON g2b_order_plan_list((sortTitle IS NULL), sortTitle, number, revision, opening_revision) WHERE visible = 1;
        CREATE INDEX g2b_order_plan_list_title_desc ON g2b_order_plan_list(sortTitle DESC, number, revision, opening_revision) WHERE visible = 1;
        CREATE INDEX g2b_prior_spec_list_title_asc ON g2b_prior_spec_list((sortTitle IS NULL), sortTitle, number, revision, opening_revision) WHERE visible = 1;
        CREATE INDEX g2b_prior_spec_list_title_desc ON g2b_prior_spec_list(sortTitle DESC, number, revision, opening_revision) WHERE visible = 1;
        CREATE INDEX g2b_opening_result_list_title_asc ON g2b_opening_result_list((sortTitle IS NULL), sortTitle, number, revision, opening_revision);
        CREATE INDEX g2b_opening_result_list_title_desc ON g2b_opening_result_list(sortTitle DESC, number, revision, opening_revision);
        CREATE INDEX g2b_contract_request_list_title_asc ON g2b_contract_request_list((sortTitle IS NULL), sortTitle, number, revision, opening_revision);
        CREATE INDEX g2b_contract_request_list_title_desc ON g2b_contract_request_list(sortTitle DESC, number, revision, opening_revision);
        CREATE INDEX g2b_contract_list_title_asc ON g2b_contract_list((sortTitle IS NULL), sortTitle, number, revision, opening_revision);
        CREATE INDEX g2b_contract_list_title_desc ON g2b_contract_list(sortTitle DESC, number, revision, opening_revision);
        INSERT INTO g2b_schema_migrations (version) VALUES (35);
      `);
    }
    // 업무구분 후보 인덱스와 매핑이 이미 설치됐는지 확인한다.
    const businessKeys = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 36");
    if (!businessKeys.rows.length) {
      // 매핑 초기화와 동기화 트리거 설치를 같은 트랜잭션에 담는다.
      await transaction.executeMultiple(businessKeySchema);
      for (const section of ["order-plans", "opening-results", "notices", "contract-requests", "prior-specs", "contracts"] as const) {
        // 기존 업무구분 판정 방식에 맞는 후보 구조를 설치한다.
        await transaction.executeMultiple(businessSectionSchema(section));
      }
      // 설치가 끝난 뒤 적용 버전을 기록한다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (36)");
    }
    // 미수집 날짜 오름차순의 후보 인덱스 설치 여부를 읽는다.
    const uncollectedAscending = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 37");
    // 기존 목록의 미수집 키만 색인하고 완료 버전을 같은 트랜잭션에 기록한다.
    if (!uncollectedAscending.rows.length) {
      // 기존 NULL 마지막과 복합 키 순서를 적용한다. TRUE 조건은 무필터 후보 경로에서 명시한다.
      await transaction.executeMultiple(`
        CREATE INDEX g2b_notice_list_uncollected_asc
          ON g2b_notice_list((posted IS NULL), posted, number, revision, opening_revision)
          WHERE collected_at IS NULL AND TRUE;
        CREATE INDEX g2b_order_plan_list_uncollected_asc ON g2b_order_plan_list((released IS NULL), released, number, revision, opening_revision) WHERE collected_at IS NULL AND visible = 1 AND TRUE;
        CREATE INDEX g2b_prior_spec_list_uncollected_asc ON g2b_prior_spec_list((sortDate IS NULL), sortDate, number, revision, opening_revision) WHERE collected_at IS NULL AND visible = 1 AND TRUE;
        CREATE INDEX g2b_opening_result_list_uncollected_asc ON g2b_opening_result_list((sortDate IS NULL), sortDate, number, revision, opening_revision) WHERE collected_at IS NULL AND TRUE;
        CREATE INDEX g2b_contract_request_list_uncollected_asc ON g2b_contract_request_list((written IS NULL), written, number, revision, opening_revision) WHERE collected_at IS NULL AND TRUE;
        CREATE INDEX g2b_contract_list_uncollected_asc ON g2b_contract_list((sortDate IS NULL), sortDate, number, revision, opening_revision) WHERE collected_at IS NULL AND TRUE;
        INSERT INTO g2b_schema_migrations (version) VALUES (37);
      `);
    }
    // 제목·기관명 설치 이력과 별도로 계약요청 세부품명의 조각 설치 이력을 확인한다.
    const requestItemGrams = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 38");
    // 기존 검색 출처를 유지한 채 세부품명 출처만 채운다.
    if (!requestItemGrams.rows.length) {
      // 초기 적재와 목록 변경 트리거를 같은 트랜잭션에 반영한다.
      for (const { backfill, triggers } of nameSearchSectionSql("contract-requests", true)) {
        // 기존 목록에서는 이미 표시 가능한 품명만 들어 있는 파생 배열을 읽는다.
        await transaction.execute(backfill);
        // 이후 목록의 키나 표시 품명이 달라지면 해당 출처를 교체한다.
        await transaction.executeMultiple(triggers);
      }
      // 초기 적재와 동기화 설치가 끝난 후 완료 버전을 기록한다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (38)");
    }
    // 날짜 범위 집계에 필요한 수집 건수가 설치됐는지 확인한다.
    const rangedDateCounts = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 39");
    // 모든 구간 적재와 트리거 변경을 기존 스키마와 같은 트랜잭션에 담는다.
    if (!rangedDateCounts.rows.length) {
      // 이전 버전과 동일한 구간 키에 수집 건수를 추가한다.
      await transaction.execute("ALTER TABLE g2b_list_date_buckets ADD COLUMN collected INTEGER NOT NULL DEFAULT 0");
      for (const section of ["notices", "order-plans", "prior-specs", "opening-results", "contract-requests", "contracts"] as const) {
        // 업무별 날짜 및 노출 조건으로 건수를 채워 기존 DB의 검색 결과를 보존한다.
        await transaction.executeMultiple(upgradeDatePageSection(section));
      }
      // 초기화가 끝나면 적용 버전을 기록한다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (39)");
    }
    // 계정별 이메일과 연결 세대가 설치됐는지 적용 이력으로 확인한다.
    const oauthAccountProfile = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 40");
    // 기존 연결을 보존하면서 새 컬럼과 초기 세대를 한 번만 적용한다.
    if (!oauthAccountProfile.rows.length) {
      // 기존 사용자 이메일은 연결 계정의 인증 근거가 아니므로 미확인 상태로 둔다.
      await transaction.execute("ALTER TABLE auth_oauth_accounts ADD COLUMN email TEXT");
      // 기존 행은 아래에서 채우고 새 연결은 생성 시 세대 값을 명시한다.
      await transaction.execute("ALTER TABLE auth_oauth_accounts ADD COLUMN link_generation TEXT NOT NULL DEFAULT ''");
      // 기존 연결마다 재연결 시 재사용하지 않을 세대를 지정한다.
      await transaction.execute("UPDATE auth_oauth_accounts SET link_generation = lower(hex(randomblob(16)))");
      // 컬럼 생성과 초기화가 완료된 경우에만 버전을 기록한다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (40)");
    }
    // 공유 사업자와 API별 수집 구조를 기존 설치 이력에 한 번만 추가한다.
    const businessInformation = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 41");
    // 설치와 완료 기록을 함께 반영해 실패 시 다시 적용할 수 있게 한다.
    if (!businessInformation.rows.length) {
      // 등록 관계, 업무 테이블, 수집 상태를 같은 트랜잭션에서 설치한다.
      await transaction.executeMultiple(businessInformationSchema);
      // 모든 테이블이 준비된 뒤 마이그레이션 이력을 남긴다.
      await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (41)");
    }
    // 사업자 상세의 업무 캐시를 저장 결과와 함께 교체할 버전이 있는지 확인한다.
    const businessDataVersion = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 42");
    if (!businessDataVersion.rows.length) {
      // 기존 사업자에 버전을 채우고 구버전 앱과 같이 동작하는 동안에도 DB에서 버전을 관리한다.
      await transaction.executeMultiple(`
        ALTER TABLE businesses ADD COLUMN data_version TEXT NOT NULL DEFAULT '';
        UPDATE businesses SET data_version = lower(hex(randomblob(16)));
        CREATE TRIGGER businesses_initialize_data_version AFTER INSERT ON businesses
          WHEN NEW.data_version = ''
        BEGIN
          UPDATE businesses SET data_version = lower(hex(randomblob(16))) WHERE id = NEW.id;
        END;
        -- 성공 전환과 업무 행 교체는 같은 쓰기 트랜잭션이므로 버전도 함께 커밋하거나 롤백한다.
        CREATE TRIGGER businesses_advance_data_version AFTER UPDATE OF status ON business_collection
          WHEN OLD.status = 'running' AND NEW.status = 'succeeded'
        BEGIN
          UPDATE businesses SET data_version = lower(hex(randomblob(16))) WHERE id = NEW.business_id;
        END;
        INSERT INTO g2b_schema_migrations (version) VALUES (42);
      `);
    }
    // 사용자 관심 테이블과 원본 삭제 트리거를 같은 버전으로 적용한다.
    const interestVersion = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 43");
    // 기존 설치에서는 한 번만 적용하고, 중간에 실패하면 버전과 스키마를 함께 되돌린다.
    if (!interestVersion.rows.length) {
      // 관심 저장과 원본 삭제에 필요한 스키마를 적용한 뒤 버전을 기록한다.
      await transaction.executeMultiple(`${interestSchema}\nINSERT INTO g2b_schema_migrations (version) VALUES (43);`);
    }
    // 공고의 설정값만 공유 테이블로 이전하고 실행 상태는 기존 테이블에서 계속 관리한다.
    const dictionaryQueue = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 44");
    if (!dictionaryQueue.rows.length) {
      await transaction.executeMultiple(`
        CREATE TABLE collection_schedule_settings (
          key TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
          interval_seconds INTEGER NOT NULL CHECK (interval_seconds > 0), start_minute TEXT
        );
        INSERT INTO collection_schedule_settings
          SELECT 'notice', enabled, interval * 60, startMinute FROM g2b_notice_automatic WHERE id = 1;
        INSERT INTO collection_schedule_settings VALUES ('industry-law',0,604800,NULL), ('legal-districts',0,604800,NULL);
        CREATE VIEW g2b_notice_automatic_state AS
          SELECT a.id, s.enabled, s.interval_seconds / 60 AS interval, s.start_minute AS startMinute,
            a.nextAt, a.generation, a.immediate, a.probeMaintenance
          FROM g2b_notice_automatic a JOIN collection_schedule_settings s ON s.key = 'notice';
        CREATE TABLE dictionary_schedule_state (
          key TEXT PRIMARY KEY REFERENCES collection_schedule_settings(key),
          last_success_at INTEGER, next_at INTEGER
        );
        INSERT INTO dictionary_schedule_state (key) VALUES ('industry-law'), ('legal-districts');
        CREATE INDEX dictionary_schedule_due ON dictionary_schedule_state(next_at, key) WHERE next_at IS NOT NULL;
        CREATE TABLE dictionary_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL REFERENCES dictionary_schedule_state(key),
          source TEXT NOT NULL CHECK (source IN ('manual','automatic')),
          status TEXT NOT NULL CHECK (status IN ('pending','running','retry_wait','succeeded','failed','cancelled')),
          available_at INTEGER NOT NULL, finished_at INTEGER,
          failures INTEGER NOT NULL DEFAULT 0, had_failure INTEGER NOT NULL DEFAULT 0,
          result TEXT, worker_token TEXT
        );
        CREATE UNIQUE INDEX dictionary_job_active ON dictionary_jobs(key)
          WHERE status IN ('pending','running','retry_wait');
        CREATE INDEX dictionary_job_ready ON dictionary_jobs(source, id, available_at)
          WHERE status IN ('pending','retry_wait');
        CREATE INDEX dictionary_job_running ON dictionary_jobs(worker_token) WHERE status = 'running';
        CREATE INDEX dictionary_job_cleanup ON dictionary_jobs(finished_at)
          WHERE status = 'succeeded' AND had_failure = 0;
        CREATE TABLE dictionary_worker (
          id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT, expires_at INTEGER NOT NULL DEFAULT 0,
          dispatch_token TEXT, dispatch_until INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO dictionary_worker(id) VALUES (1);
        INSERT INTO g2b_schema_migrations(version) VALUES (44);
      `);
    }
    // 첨부 자동 등록 설정은 기존 공유 설정 테이블에만 추가한다.
    const attachmentSettings = await transaction.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 45");
    if (!attachmentSettings.rows.length) await addAttachmentExtractionSettings(transaction);
    // 모든 마이그레이션이 성공한 경우 스키마를 확정한다.
    await transaction.commit();
  } finally {
    transaction.close();
  }
}

/**
 * 설정 테이블을 교체하지 않고 주기 제약을 변경한 뒤 첨부 설정을 초기화한다.
 * @param transaction 기존 마이그레이션의 쓰기 트랜잭션.
 * @throws 예상 스키마나 데이터와 다르거나 무결성 검증에 실패하면 전체 변경을 취소한다.
 */
async function addAttachmentExtractionSettings(transaction: Transaction) {
  // 알려진 버전 44 정의와 일치할 때만 스키마를 직접 편집한다.
  const expected = `CREATE TABLE collection_schedule_settings (
          key TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
          interval_seconds INTEGER NOT NULL CHECK (interval_seconds > 0), start_minute TEXT
        )`;
  // 기존 주기가 새 제약을 만족하는지 스키마 변경 전에 확인한다.
  const { rows: [schema] } = await transaction.execute(`SELECT sql FROM sqlite_schema
    WHERE type = 'table' AND name = 'collection_schedule_settings'`);
  const invalid = await transaction.execute(`SELECT key FROM collection_schedule_settings
    WHERE interval_seconds IS NULL OR typeof(interval_seconds) <> 'integer' OR interval_seconds <= 0 LIMIT 1`);
  // 알 수 없는 스키마나 기존 데이터를 덮어쓰지 않고 마이그레이션을 중단한다.
  if (typeof schema?.sql !== "string" || schema.sql.replace(/\s+/g, " ") !== expected.replace(/\s+/g, " ")
    || invalid.rows.length) {
    throw new Error("공용 설정 테이블의 기존 정의 또는 실행 주기를 확인해 주세요.");
  }
  // 기존 뷰와 참조를 유지하도록 주기 열의 제약 부분만 교체한다.
  const updated = schema.sql.replace("INTEGER NOT NULL CHECK (interval_seconds > 0)",
    "INTEGER CHECK (interval_seconds IS NULL OR (typeof(interval_seconds) = 'integer' AND interval_seconds > 0))");
  const { rows: [version] } = await transaction.execute("PRAGMA schema_version");
  const schemaVersion = Number(version?.schema_version);
  // 스키마 재로딩에 필요한 버전과 교체 가능한 제약을 확보했는지 확인한다.
  if (!Number.isSafeInteger(schemaVersion) || updated === schema.sql) {
    throw new Error("공용 설정 테이블의 실행 주기 제약을 변경할 수 없습니다.");
  }
  // SQLite에 스키마 행 편집을 허용하고 연결 캐시가 새 정의를 읽도록 버전을 갱신한다.
  await transaction.execute("PRAGMA writable_schema = ON");
  try {
    // 다른 스키마 객체는 수정하지 않고 확인한 정의 한 건만 교체한다.
    const change = await transaction.execute({
      sql: "UPDATE sqlite_schema SET sql = ? WHERE type = 'table' AND name = 'collection_schedule_settings' AND sql = ?",
      args: [updated, schema.sql],
    });
    // 권한 문제나 예상치 못한 정의 변경은 커밋하지 않는다.
    if (change.rowsAffected !== 1) throw new Error("공용 설정 테이블 정의를 갱신하지 못했습니다.");
    await transaction.execute(`PRAGMA schema_version = ${schemaVersion + 1}`);
  } finally {
    // 편집을 해제하고 같은 연결에서도 갱신한 스키마를 다시 읽게 한다.
    await transaction.execute("PRAGMA writable_schema = RESET");
  }
  // 앞으로 추가할 설정값을 JSON으로 확장할 수 있도록 기본 객체 열을 추가한다.
  await transaction.execute("ALTER TABLE collection_schedule_settings ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}'");
  // 승인된 초기 정책으로 모든 기존 문서 종류와 지원 형식을 선택한다.
  const options = JSON.stringify({ documentKinds: [...attachmentDocumentKinds.keys()], fileFormats: attachmentFileFormats });
  await transaction.execute({
    sql: `INSERT INTO collection_schedule_settings (key, enabled, interval_seconds, start_minute, options_json)
      VALUES (?, 1, NULL, NULL, ?)`,
    args: [attachmentExtractionKey, options],
  });
  // 기존 뷰가 같은 설정 행을 읽고 DB와 외래 키가 유효한 경우만 완료로 기록한다.
  const notice = await transaction.execute("SELECT interval FROM g2b_notice_automatic_state WHERE id = 1");
  const integrity = await transaction.execute("PRAGMA integrity_check");
  const foreignKeys = await transaction.execute("PRAGMA foreign_key_check");
  if (notice.rows.length !== 1 || integrity.rows.length !== 1 || integrity.rows[0].integrity_check !== "ok"
    || foreignKeys.rows.length) {
    throw new Error("첨부 설정 마이그레이션의 DB 무결성 검증에 실패했습니다.");
  }
  // 이력은 외부 트랜잭션이 다른 변경과 함께 확정한다.
  await transaction.execute("INSERT INTO g2b_schema_migrations (version) VALUES (45)");
}
