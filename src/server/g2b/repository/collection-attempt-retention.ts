import type { CollectionDiagnostic } from "@/shared/api/g2b/collection-diagnostic";
import type { G2bDatabase } from "./database";
import type { CollectionSection } from "./collection-attempts";

/** 시도 종료 후에도 해당 시도가 저장한 원본을 확인하는 데 사용하는 값이다. */
export type CollectionSaveEvidence = {
  /** 원본 저장에 실제 사용한 번호이며, 발주계획은 요청 번호와 다를 수 있다. */
  number: string;
  /** 원본 저장 호출에 전달한 수집 시각이다. */
  collectedAt: string;
};

/** 수집 이력 조회와 잠금에 사용하는 업무 및 대상 키다. */
export type AttemptRetentionKey = {
  /** 화면과 원본 저장소를 구분하는 업무다. */
  section: CollectionSection;
  /** 원본 또는 요청 번호다. */
  number: string;
  /** 업무에 없는 차수는 빈 문자열이다. */
  revision: string;
  /** 개찰 이외 업무에서는 빈 문자열이다. */
  opening_revision: string;
};

/** 정리에서 확인하는 업무별 원본 테이블과 차수 조건이다. */
const originals = {
  "order-plans": ["order_plans", "candidate.revision = '' AND candidate.opening_revision = ''"],
  "prior-specs": ["prior_specs", "candidate.revision = '' AND candidate.opening_revision = ''"],
  notices: ["notices", "saved.revision = candidate.revision AND candidate.opening_revision = ''"],
  "contract-requests": ["contract_requests", "saved.revision = candidate.revision AND candidate.opening_revision = ''"],
  contracts: ["contracts", "saved.revision = candidate.revision AND candidate.opening_revision = ''"],
  "opening-results": ["opening_results", "saved.revision = candidate.revision AND saved.opening_revision = candidate.opening_revision"],
} as const;

// 미리보기와 일회성 배치가 실제 원본을 관리하는 업무만 순회한다.
export const attemptRetentionSections = Object.keys(originals) as CollectionSection[];

// 수집 직후 정리는 대상별로 기존 기본 삭제 한도를 적용한다.
const defaultPruneLimit = 9_007_199_254_740_991;

// 트랜잭션 안에서 해시를 계산해 모든 시도 쓰기가 같은 PostgreSQL 잠금 공간을 사용하게 한다.
export const attemptAdvisoryLockSql = "pg_advisory_xact_lock(hashtextextended(CAST(? AS TEXT), 619071))";

/**
 * 시도 생성과 정리에서 공통으로 사용하는 잠금 이름을 만든다.
 * @param key 정리할 대상 키.
 * @returns 업무별 또는 대상별 잠금의 해시 입력.
 */
export function attemptLockName(key: AttemptRetentionKey) {
  // 발주계획 요청 번호는 달라도 같은 원본으로 연결될 수 있어 업무 단위로 잠근다.
  return JSON.stringify(key.section === "order-plans" ? [key.section] :
    [key.section, key.number, key.revision, key.opening_revision]);
}

/**
 * 성공 이력이 남을 때 나중에 원본과 대조할 저장 근거를 직렬화한다.
 * @param evidence 실제 원본을 저장한 수집 경로가 전달한 근거.
 * @param warning 성공 상태를 변경하지 않는 수집 진단.
 * @returns 저장 근거와 경고를 담은 JSON 또는 둘 다 없는 경우 null.
 */
export function serializeRetentionEvidence(evidence?: CollectionSaveEvidence, warning?: CollectionDiagnostic) {
  // 기존 정리 쿼리가 읽는 키를 그대로 유지하면서 필요한 경우 경고를 함께 기록한다.
  return evidence || warning ? JSON.stringify({
    retentionNumber: evidence?.number, retentionCollectedAt: evidence?.collectedAt, warning,
  }) : null;
}

/**
 * 수집 종료가 커밋된 뒤 독립 트랜잭션으로 정리 작업을 시도한다.
 * @param db 수집 저장소가 사용하는 DB 연결.
 * @param retention 배치와 일반 수집이 공유하는 정리 저장소.
 * @param keys 방금 종료를 커밋한 대상 키.
 */
export async function pruneCompletedAttempts(db: G2bDatabase, retention: ReturnType<typeof openAttemptRetention>,
  keys: AttemptRetentionKey[] = []): Promise<void> {
  // 실제로 종료된 대상이 있을 때만 정리 트랜잭션을 연다.
  if (!keys.length) return;
  try {
    // DB가 정리 트랜잭션 전체를 중단해도 이미 커밋된 종료 기록과 이벤트는 유지된다.
    await db.transaction(async () => {
      // 새 시작 및 배치와 같은 잠금을 고정된 순서로 획득한다.
      await retention.lock(keys);
      // 커밋 사이에 바뀌었을 수 있는 최신 시도와 미확정 상태를 잠금 안에서 다시 확인한다.
      await retention.pruneAll(keys);
    });
  } catch {
    // 잠금, 삭제 또는 정리 커밋 실패를 수집 결과에 전달하지 않는다.
  }
}

/**
 * 종료 기록과 삭제를 직렬화하고 원본 확인부터 삭제까지 DB 안에서 처리한다.
 * @param db 수집 이력과 원본을 함께 읽고 쓰는 연결.
 * @returns 정리 대상 조회, 잠금 및 삭제에 사용하는 저장소.
 */
export function openAttemptRetention(db: G2bDatabase) {
  // PostgreSQL에서는 연결이 달라도 같은 대상의 쓰기를 트랜잭션 종료까지 직렬화한다.
  const postgres = db.dialect === "postgres";
  // 발주계획은 별칭을 공통 저장 번호로 해석하고 실제 원본 번호도 같은 대상에 포함한다.
  const canonical = "CASE WHEN a.section = 'order-plans' THEN COALESCE(alias.plan_number, a.number) ELSE a.number END";

  // 성공 근거와 경고를 같은 진단 JSON에서 읽으며 잘못된 JSON은 건너뛴다.
  const evidence = postgres
    ? "CASE WHEN pg_input_is_valid(candidate.diagnostics, 'jsonb') THEN candidate.diagnostics::jsonb END"
    : "CASE WHEN json_valid(candidate.diagnostics) THEN candidate.diagnostics END";
  // 경고가 있으면 이력을 보는 동안 실패 원인을 확인할 수 있게 최신 시도를 보존한다.
  const warning = postgres ? `(${evidence})->>'warning'` : `json_extract((${evidence}), '$.warning')`;

  /**
   * 성공 종료 때 기록한 원본 키와 시각에 일치하는 정상 원본의 존재를 확인한다.
   * @param section 확인할 업무.
   * @returns 최신 성공 행을 검사하는 SQL 조건.
   */
  function savedEvidence(section: CollectionSection) {
    // 실제 저장 번호가 현재 정리 중인 번호와 일치해야 한다.
    const number = postgres ? `(${evidence})->>'retentionNumber'` : `json_extract((${evidence}), '$.retentionNumber')`;
    // 현재 원본의 수집 시각과 해당 시도가 저장한 시각이 일치해야 한다.
    const stamp = postgres ? `(${evidence})->>'retentionCollectedAt'` : `json_extract((${evidence}), '$.retentionCollectedAt')`;
    // 업무별 차수와 JSON 원본 검사를 적용한다.
    const [table, revisions] = originals[section];
    const valid = postgres ? "saved.data IS JSON" : "json_valid(saved.data)";
    // 원본이 대체되었거나 삭제되었으면 최신 성공을 남긴다.
    // 별칭이 아직 등록되지 않은 발주계획도 성공 시도에서 확인한 실제 원본에 대조한다.
    const target = section === "order-plans"
      ? "(candidate.number = candidate.target_number OR saved.number = candidate.target_number)"
      : "saved.number = candidate.target_number";
    return `EXISTS (SELECT 1 FROM ${table} saved
      WHERE ${target} AND saved.number = (${number})
        AND saved.collected_at = (${stamp}) AND ${revisions} AND ${valid})`;
  }

  /**
   * 동일 대상에 속하는 이력과 정리 가능 여부를 계산한다.
   * @param section 정리할 업무.
   * @param single 지정한 복합 키로 조회 범위를 제한할지 여부.
   * @returns 미확정 여부, 최신 상태, 저장 근거를 제공하는 공통 SQL.
   */
  function candidates(section: CollectionSection, single: boolean) {
    // 지정 대상은 기존 복합 인덱스로 조회하고 발주계획 요청 별칭까지 포함한다.
    const filter = !single ? "" : section === "order-plans"
      ? `AND a.number IN (SELECT number FROM target UNION ALL
          SELECT lookup_number FROM g2b_order_plan_aliases WHERE plan_number = (SELECT number FROM target))
         AND a.revision = ? AND a.opening_revision = ?`
      : "AND a.number = ? AND a.revision = ? AND a.opening_revision = ?";
    // 발주계획 이외 업무에는 별칭 조회가 필요 없다.
    const join = section === "order-plans" ? "LEFT JOIN g2b_order_plan_aliases alias ON alias.lookup_number = a.number" : "";
    // 최신 행과 미확정 행 수를 같은 대상 안에서 계산한다.
    return `WITH ${single && section === "order-plans" ? `target AS (
      SELECT COALESCE((SELECT plan_number FROM g2b_order_plan_aliases WHERE lookup_number = ?), ?) AS number),` : ""}
      attempts AS (
        SELECT a.id, a.number, a.revision, a.opening_revision, a.status, a.finished_at, a.diagnostics,
          ${section === "order-plans" ? canonical : "a.number"} AS target_number
        FROM g2b_collection_attempts a ${join} WHERE a.section = ? ${filter}
      ), ranked AS (
        SELECT attempts.*, ROW_NUMBER() OVER (PARTITION BY target_number, revision, opening_revision ORDER BY id DESC) AS position,
          SUM(CASE WHEN status = 'pending' OR NULLIF(finished_at, '') IS NULL THEN 1 ELSE 0 END)
            OVER (PARTITION BY target_number, revision, opening_revision) AS unfinished
        FROM attempts
      ), decisions AS (
        SELECT candidate.*, CASE WHEN status = 'succeeded' AND ${savedEvidence(section)} THEN 1 ELSE 0 END AS confirmed,
          (${warning}) IS NOT NULL AS has_warning
        FROM ranked candidate WHERE position = 1
      )`;
  }

  // 확인된 성공의 이전 이력은 정리하고 최신 성공은 경고가 없을 때만 정리한다.
  const canDelete = `d.unfinished = 0 AND (
      (d.confirmed = 1 AND (a.id <> d.id OR NOT d.has_warning)) OR
      (d.status IN ('failed', 'deferred') AND a.id <> d.id)
    )`;
  // 삭제와 삭제 예정 건수에 같은 조건을 적용한다.
  const deletable = `SELECT a.id FROM attempts a JOIN decisions d USING (target_number, revision, opening_revision)
    WHERE ${canDelete}`;

  const retention = {
    /**
     * 시도 생성과 종료 및 배치가 같은 대상에 대해 동시에 판정하지 않도록 잠근다.
     * @param keys 현재 트랜잭션에서 처리할 대상 키.
     * @throws PostgreSQL 잠금 획득 중 연결 오류가 발생하면 트랜잭션을 실패시킨다.
     */
    async lock(keys: AttemptRetentionKey[]) {
      // SQLite 쓰기 트랜잭션은 이미 다른 쓰기와 직렬화된다.
      if (!postgres || !keys.length) return;
      // 별칭이나 중복 대상에서 같은 잠금을 여러 번 요청하지 않는다.
      const names = [...new Set(keys.map(attemptLockName))].sort();
      // 정렬된 입력 스트림을 먼저 구성한 뒤 호출해 기존 JS 잠금 순서를 유지한다.
      await db.prepare(`SELECT pg_advisory_xact_lock(hashtextextended(name, 619071))
        FROM (SELECT name FROM jsonb_array_elements_text(?::jsonb) WITH ORDINALITY AS item(name, position)
          ORDER BY position OFFSET 0) AS ordered`).all(JSON.stringify(names));
    },

    /**
     * 이미 잠근 대상에서 불필요한 종료 이력을 삭제한다.
     * @param key 영향을 받은 대상 키.
     * @param limit 한 번에 지울 최대 행 수. 일반 수집 종료는 해당 대상 전체를 처리한다.
     * @returns 삭제한 행의 수.
     * @throws SQL 오류가 발생하면 호출한 쓰기 트랜잭션에 전달한다.
     */
    async prune(key: AttemptRetentionKey, limit = defaultPruneLimit) {
      // 삭제 한도를 넘는 대상은 오래된 행부터 제거하여 마지막까지 최신 판정 근거를 보호한다.
      const args = key.section === "order-plans"
        ? [key.number, key.number, key.section, key.revision, key.opening_revision]
        : [key.section, key.number, key.revision, key.opening_revision];
      // 최신 실패·보류 또는 정상 저장이 확인된 성공만 정리하며 삭제 행을 반환하지 않는다.
      const result = await db.prepare(`${candidates(key.section, true)}
        DELETE FROM g2b_collection_attempts WHERE id IN (
          ${deletable} ORDER BY a.id LIMIT ?)`).run(...args, limit);
      // 배치에서 다음 묶음의 처리 여부를 판단할 수 있도록 삭제 건수만 돌려준다.
      return result.rowsAffected;
    },

    /**
     * 대상별 잠금을 확보한 뒤 최신 상태를 기준으로 여러 이력 키를 한 문장으로 삭제한다.
     * @param keys 방금 종료된 시도의 정리 대상.
     * @throws 삭제가 실패하면 정리 트랜잭션에 오류를 전달한다.
     */
    async pruneAll(keys: AttemptRetentionKey[]) {
      // 같은 키의 판정을 반복하지 않되 발주계획 별칭은 기존 순차 경로로 처리한다.
      const unique = [...new Map(keys.map((key) => [JSON.stringify([key.section, key.number, key.revision, key.opening_revision]), key])).values()];
      if (!postgres || unique.length <= 1 || unique.some((key) => key.section === "order-plans")) {
        for (const key of unique) await retention.prune(key);
        return;
      }
      // 대량 복구에서는 문장 크기를 제한하고 일반 공고 완료는 한 번에 삭제한다.
      for (let offset = 0; offset < unique.length; offset += 100) {
        const batch = unique.slice(offset, offset + 100);
        // 각 대상의 오래된 행부터 삭제 한도를 적용하고, 대상별 후보가 확정된 뒤 DELETE를 묶는다.
        const selectors = batch.map(({ section }) => `(${candidates(section, true)} ${deletable} ORDER BY a.id LIMIT ?)`);
        const args = batch.flatMap(({ section, number, revision, opening_revision }) =>
          [section, number, revision, opening_revision, defaultPruneLimit]);
        await db.prepare(`DELETE FROM g2b_collection_attempts WHERE id IN (${selectors.join(" UNION ALL ")})`).run(...args);
      }
    },

    /**
     * 누적 이력의 업무별 삭제 예정 행과 보류 대상 수를 집계한다.
     * @param section 한 번에 집계할 업무.
     * @returns 삭제 및 보류 건수를 담은 집계 행.
     */
    preview(section: CollectionSection) {
      // 미확정, 최신 성공의 원본 증거 부족 및 경고 보존을 보류 대상으로 집계한다.
      return db.prepare(`${candidates(section, false)}
        SELECT COALESCE(SUM(CASE WHEN ${canDelete} THEN 1 ELSE 0 END), 0) AS deletable,
          COALESCE(SUM(CASE WHEN a.id = d.id AND
            (d.unfinished > 0 OR (d.status = 'succeeded' AND (d.confirmed = 0 OR d.has_warning))) THEN 1 ELSE 0 END), 0) AS held
        FROM attempts a JOIN decisions d USING (target_number, revision, opening_revision)`).get(section);
    },

    /**
     * 배치가 읽어야 할 다음 대상 키를 고정 순서로 조회한다.
     * @param section 정리할 업무.
     * @param after 이전에 처리한 마지막 키.
     * @returns 다음 대상 키 묶음.
     */
    async batchKeys(section: CollectionSection, after?: AttemptRetentionKey) {
      // 별칭이 있는 발주계획은 개별 번호에 이력이 하나씩 있어도 같은 계획에 속할 수 있다.
      const eligible = section === "order-plans" ? "" : `HAVING COUNT(*) > 1
        OR MAX(CASE WHEN status = 'succeeded' AND diagnostics IS NOT NULL THEN 1 ELSE 0 END) = 1`;
      // 복합 인덱스로 마지막 대상 키 직후부터 읽고 잠금이 필요한 후보만 가져온다.
      const rows = await db.prepare(`SELECT section, number, revision, opening_revision
        FROM g2b_collection_attempts WHERE section = ?
          AND (number, revision, opening_revision) > (?, ?, ?)
        GROUP BY section, number, revision, opening_revision ${eligible}
        ORDER BY number, revision, opening_revision LIMIT 100`)
        .all(section, after?.number ?? "", after?.revision ?? "", after?.opening_revision ?? "");
      // 원본 필드나 진단 본문 없이 잠금과 삭제에 필요한 키만 돌려준다.
      return rows as AttemptRetentionKey[];
    },
  };
  // 단건 운영 배치와 수집 완료가 동일한 정리 정책을 사용한다.
  return retention;
}
