import { DatabaseError } from "pg";
import { describeCollectionError } from "@/shared/api/g2b/collection-diagnostic";
import { getRelatedNoticeKeys } from "@/entities/notice/model/notice-display";
import type { Notice } from "@/entities/notice/model/types";
import { getNoticeOrderPlanNumber, orderPlanNoticeReferences, orderPlanPriorSpecNumbers, type OrderPlan } from "@/entities/order-plan/model/order-plan";
import { getNoticePriorSpecNumber, getPriorSpecOrderPlanNumber, type PriorSpec } from "@/entities/prior-spec/model/prior-spec";
import type { G2bDatabase } from "./database";
import type { G2bCollectionCounts } from "./types";

// 기존 업무 키를 공통 저장소의 식별자로 전달한다.
export type WorkKey = {
  // 원본 테이블과 화면 경로를 결정하는 업무 구분이다.
  section: keyof G2bCollectionCounts;
  // 나라장터에서 확인한 원본 번호다.
  number: string;
  // 차수 기반 업무의 공고차수 또는 변경차수다.
  revision?: string;
  // 개찰결과 상세를 구분하는 개찰차수다.
  openingRevision?: string;
};

/** 연관 업무를 어느 상세 화면에서 열 수 있는지 판단하는 조회 조건이다. */
export type WorkRelationListOptions = {
  // 사용자 상세에서 모의공고로 이동하는 링크를 제공하지 않는다.
  excludeMockNotices?: boolean;
};

// 관리자와 사용자 상세에서 사용할 관계의 업무 키와 링크 가능 여부를 전달한다.
export type WorkRelation = WorkKey & {
  // 원본에서 확인한 직접 관계와 허용된 경로에서 계산한 간접 관계를 구분한다.
  kind: "direct" | "indirect";
  // 기존 상세 링크를 제공할 수 있는 원본이 있는지 나타낸다.
  available: boolean;
  // 간접 관계 계산에 사용한 대표 공고번호다.
  viaNumber: string | null;
  // 대표 공고의 차수다.
  viaRevision: string | null;
};

/**
 * 공고 원본과 수집 중 이미 확인한 키에서 명시적인 참조만 가져온다.
 * @param notice 저장을 시도하는 공고 원본.
 * @param openingRevisions 개별 상세 성공 여부와 무관하게 확인한 개찰차수.
 * @returns 공고를 직접 참조 근거로 사용하는 업무 키 목록.
 */
export function noticeRelations(notice: Notice, openingRevisions: readonly string[]): WorkKey[] {
  // 계획은 응답으로 확인한 실제 번호를 우선 사용하고 사전규격은 기존 원본 해석을 따른다.
  const plan = notice.orderPlanNumber ?? getNoticeOrderPlanNumber(notice.payload);
  const spec = getNoticePriorSpecNumber(notice.payload);
  // 공고 탐색 큐에서 추가한 주변 공고를 제외하고 원본 참조만 사용한다.
  return [
    ...(plan ? [{ section: "order-plans" as const, number: plan }] : []),
    ...(spec ? [{ section: "prior-specs" as const, number: spec }] : []),
    ...getRelatedNoticeKeys(notice.payload).map((key) => ({ section: "notices" as const, ...key })),
    ...(notice.contractRequests ?? []).map((key) => ({ section: "contract-requests" as const, ...key })),
    ...(notice.contracts ?? []).map((key) => ({ section: "contracts" as const, ...key })),
    ...openingRevisions.map((openingRevision) => ({
      section: "opening-results" as const, number: notice.number, revision: notice.revision, openingRevision,
    })),
  ];
}

/**
 * 계획 원본에 포함된 사전규격과 공고 참조를 확인한다.
 * @param plan 저장할 발주계획 원본.
 * @returns 원본에 명시된 사전규격과 공고의 키.
 */
export function orderPlanRelations(plan: OrderPlan): WorkKey[] {
  // 유효한 사전규격과 원본 공고만 직접 관계 후보로 반환한다.
  return [
    ...orderPlanPriorSpecNumbers(plan).map((number) => ({ section: "prior-specs" as const, number })),
    ...orderPlanNoticeReferences(plan).map(({ number, revision }) => ({ section: "notices" as const, number, revision })),
  ];
}

/**
 * 사전규격이 원본에서 명시한 발주계획을 찾는다.
 * @param spec 저장할 사전규격 원본.
 * @returns 유효한 발주계획 참조 또는 빈 목록.
 */
export function priorSpecRelations(spec: PriorSpec): WorkKey[] {
  // 상세 화면에서 사용하는 발주계획통합번호만 연결에 사용한다.
  const number = getPriorSpecOrderPlanNumber(spec);
  return number ? [{ section: "order-plans", number }] : [];
}

/**
 * 관계 처리 오류를 업무 키와 안전한 원인 요약으로 변환한다.
 * @param key 실패한 원본 또는 조회 기준 업무 키.
 * @param error 관계 처리에서 받은 예외.
 * @returns SQL과 바인딩 값 및 연결 정보를 제외한 로그 필드.
 */
export function workRelationFailure(key: WorkKey, error: unknown) {
  // 기존 수집 진단의 예외 추출과 문자열 정제를 사용하고 연결 URI를 먼저 제거한다.
  const { name, message, code } = describeCollectionError(error, (value) =>
    value.replace(/\bpostgres(?:ql)?:\/\/[^\s]+/gi, "[연결 정보 생략]"));
  // PostgreSQL 기본 메시지에 원본 값이 섞일 수 있으므로 SQLSTATE와 안전한 제약 이름으로 원인을 남긴다.
  const sqlState = error instanceof DatabaseError && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  const constraint = error instanceof DatabaseError && typeof error.constraint === "string" &&
    /^[A-Za-z0-9_]{1,63}$/.test(error.constraint) ? error.constraint : undefined;
  // 자주 발생하는 DB 오류는 원본 값 없는 메시지로 기록한다.
  const postgresMessages: Readonly<Record<string, string>> = {
    "23502": "필수 데이터베이스 열에 값이 없습니다.",
    "23503": "데이터베이스 외래 키 제약을 위반했습니다.",
    "23505": "데이터베이스 고유 제약을 위반했습니다.",
    "23514": "행이 데이터베이스 검사 제약을 위반했습니다.",
    "42P01": "관계 조회에 필요한 데이터베이스 테이블이 없습니다.",
    "42501": "데이터베이스 작업 권한이 없습니다.",
    "40P01": "데이터베이스 교착 상태가 감지되었습니다.",
  };
  // 필요한 업무 키와 추적 정보만 선택하고 예외 객체와 스택은 출력하지 않는다.
  return {
    section: key.section,
    number: key.number,
    revision: key.revision ?? null,
    openingRevision: key.openingRevision ?? null,
    name,
    sqlState,
    constraint,
    message: sqlState ? postgresMessages[sqlState] ?? "PostgreSQL 관계 작업이 실패했습니다." : message,
  };
}

/**
 * PostgreSQL에서 확인된 관계를 저장하고 업무 키별로 조회한다.
 * @param db 업무 원본과 같은 PostgreSQL 연결.
 * @returns 원본 저장을 감싸는 쓰기 명령과 업무별 조회 명령.
 */
export function openWorkRelations(db: G2bDatabase) {
  // 공고 관계 작업의 저장점을 DB 함수 내부에 두어 두 쓰기를 한 번에 호출한다.
  const saveNoticeRelations = db.prepare("SELECT error_code, error_constraint FROM public.g2b_save_notice_relations(?, ?, ?, ?, ?::jsonb, ?::jsonb)");
  // 같은 배치에 포함된 업무 키를 정렬해 여러 작업이 동일한 순서로 고유 키를 확보한다.
  const insertIds = db.prepare(`
    INSERT INTO g2b_work_ids (section, number, revision, opening_revision)
    SELECT DISTINCT k.section, coalesce(a.plan_number, k.number), k.revision, k.opening_revision
    FROM jsonb_to_recordset(?::jsonb) AS k(section text, number text, revision text, opening_revision text, is_source boolean)
    LEFT JOIN g2b_order_plan_aliases a ON NOT coalesce(k.is_source, false)
      AND k.section = 'order-plans' AND a.lookup_number = k.number
    ORDER BY 1, 2, 3, 4
    ON CONFLICT (section, number, revision, opening_revision) DO NOTHING
  `);
  // 기존 계획이 동일 번호로 저장된 경우를 우선하고 확정된 별칭으로만 실제 키를 해석한다.
  const insertRelations = db.prepare(`
    WITH source AS (
      SELECT id FROM g2b_work_ids WHERE section = ? AND number = ? AND revision = ? AND opening_revision = ?
    ), targets AS (
      SELECT DISTINCT w.id FROM jsonb_to_recordset(?::jsonb)
        AS k(section text, number text, revision text, opening_revision text)
      LEFT JOIN g2b_order_plan_aliases a ON k.section = 'order-plans' AND a.lookup_number = k.number
      JOIN g2b_work_ids w ON (w.section, w.number, w.revision, w.opening_revision)
        = (k.section, coalesce(a.plan_number, k.number), k.revision, k.opening_revision)
    )
    INSERT INTO g2b_work_relations (lower_id, upper_id, evidence)
    SELECT least(source.id, targets.id), greatest(source.id, targets.id),
      CASE WHEN source.id < targets.id THEN 1 ELSE 2 END
    FROM source CROSS JOIN targets WHERE source.id <> targets.id
    ORDER BY 1, 2
    ON CONFLICT (lower_id, upper_id) DO UPDATE SET evidence = g2b_work_relations.evidence | excluded.evidence
    WHERE (g2b_work_relations.evidence & excluded.evidence) = 0
  `);
  // 두 방향의 인덱스를 사용해 직접 관계와 공고 한 건을 경유한 허용 경로만 가져온다.
  const select = db.prepare(`
    WITH requested AS (
      SELECT ?::text AS section, ?::text AS number, ?::text AS revision, ?::text AS opening_revision
    ), resolved AS (
      SELECT k.section, coalesce(a.plan_number, k.number) AS number, k.revision, k.opening_revision
      FROM requested k
      LEFT JOIN g2b_order_plan_aliases a ON k.section = 'order-plans' AND a.lookup_number = k.number
    ), source_keys AS (
      -- 실제 번호의 공통 ID가 없어도 역방향 별칭 인덱스로 원래 참조 키를 찾는다.
      SELECT * FROM resolved
      UNION ALL
      SELECT k.section, a.lookup_number, k.revision, k.opening_revision
      FROM resolved k JOIN g2b_order_plan_aliases a ON k.section = 'order-plans' AND a.plan_number = k.number
    ), source AS (
      SELECT w.id, w.section
      FROM source_keys k JOIN g2b_work_ids w USING (section, number, revision)
      WHERE w.opening_revision = coalesce(k.opening_revision, w.opening_revision)
    ), direct AS (
      SELECT r.upper_id AS id FROM source JOIN g2b_work_relations r ON r.lower_id = source.id
      UNION ALL
      SELECT r.lower_id FROM source JOIN g2b_work_relations r ON r.upper_id = source.id
    ), candidates AS (
      SELECT id, 0 AS priority, NULL::text AS via_number, NULL::text AS via_revision FROM direct
      UNION ALL
      SELECT target.id, 1, via.number, via.revision
      FROM source CROSS JOIN direct
      JOIN g2b_work_ids via ON via.id = direct.id AND via.section = 'notices'
      CROSS JOIN LATERAL (
        SELECT upper_id AS id FROM g2b_work_relations WHERE lower_id = via.id
        UNION ALL SELECT lower_id FROM g2b_work_relations WHERE upper_id = via.id
      ) adjacent
      JOIN g2b_work_ids target ON target.id = adjacent.id
      WHERE (source.section IN ('opening-results', 'contract-requests') AND target.section = 'contracts')
         OR (source.section = 'contracts' AND target.section = 'contract-requests')
    ), resolved_targets AS (
      -- 대상도 현재 실제 번호로 해석하되 저장된 ID와 확인 근거는 그대로 둔다.
      SELECT w.section, coalesce(a.plan_number, w.number) AS number, w.revision, w.opening_revision,
        c.priority, c.via_number, c.via_revision
      FROM candidates c JOIN g2b_work_ids w ON w.id = c.id
      LEFT JOIN g2b_order_plan_aliases a ON w.section = 'order-plans' AND a.lookup_number = w.number
    ), selected AS (
      -- 별칭과 실제 번호가 같은 대상이면 직접 관계가 먼저 선택된다.
      SELECT DISTINCT ON (section, number, revision, opening_revision) *
      FROM resolved_targets
      ORDER BY section, number, revision, opening_revision, priority, via_number, via_revision
    )
    SELECT w.section, w.number, w.revision, w.opening_revision AS "openingRevision",
      CASE WHEN w.priority = 0 THEN 'direct' ELSE 'indirect' END AS kind,
      w.via_number AS "viaNumber", w.via_revision AS "viaRevision",
      CASE w.section
        WHEN 'order-plans' THEN EXISTS (SELECT 1 FROM order_plans WHERE number = w.number)
        WHEN 'prior-specs' THEN EXISTS (SELECT 1 FROM prior_specs WHERE number = w.number)
        WHEN 'notices' THEN EXISTS (SELECT 1 FROM notices WHERE number = w.number AND revision = w.revision
          AND public.g2b_search_json(query_data)->>'usable' IN ('1', 'true')
          -- 사용자 상세에서 열 수 없는 모의공고는 같은 대상 행에서 판별한다.
          AND (NOT ?::boolean OR NOT COALESCE((public.g2b_search_json(query_data)->>'mock') IN ('1', 'true'), false)))
        WHEN 'contract-requests' THEN EXISTS (SELECT 1 FROM contract_requests WHERE number = w.number AND revision = w.revision)
        WHEN 'contracts' THEN EXISTS (SELECT 1 FROM contracts WHERE number = w.number AND revision = w.revision)
        WHEN 'opening-results' THEN EXISTS (SELECT 1 FROM opening_results WHERE number = w.number AND revision = w.revision
          AND opening_revision = w.opening_revision)
      END AS available
    FROM selected w
    ORDER BY w.section, w.number, w.revision, w.opening_revision
  `);

  return {
    /**
     * 승인된 원본 쓰기 뒤에 관계를 저장하며 관계 오류만 되돌린다.
     * @param source 관계를 확인한 원본 업무 키.
     * @param write 원본을 쓰고 실제 변경 건수를 반환하는 작업.
     * @param targets 원본 또는 검증된 수집 결과에서 확인한 대상 키를 계산하는 작업.
     * @returns 원본이 반영되면 true, 최신성 조건 등으로 쓰기가 생략되면 false.
     * @throws 원본 저장 또는 트랜잭션 복구에 실패한 경우.
     */
    async save(source: WorkKey, write: () => Promise<{ rowsAffected: number }>, targets: () => WorkKey[]) {
      // 원본과 관계 처리에 동일한 연결과 워커 실행권을 적용한다.
      return db.transaction(async () => {
        // 기존 원본의 최신성 조건으로 저장이 생략되면 관계 근거도 변경하지 않는다.
        if (!(await write()).rowsAffected) return false;
        // 다른 업무는 기존 저장점을 사용하고, 공고만 서버의 예외 블록으로 관계를 기록한다.
        if (source.section === "notices") {
          // 업무 키 계산 실패는 기존처럼 원본 저장의 성공 여부를 바꾸지 않는다.
          let keys;
          try {
            keys = targets().map(({ section, number, revision, openingRevision }) => ({
              section, number, revision: revision ?? "", opening_revision: openingRevision ?? "",
            }));
          } catch (error) {
            console.error("[나라장터 관계 저장]", workRelationFailure(source, error));
            return true;
          }
          // 관계 대상이 없으면 저장점이나 관계 SQL 없이 원본만 커밋한다.
          if (!keys.length) return true;
          const revision = source.revision ?? "";
          const openingRevision = source.openingRevision ?? "";
          const ids = JSON.stringify([...keys, { ...source, revision, opening_revision: openingRevision, is_source: true }]);
          // DB 함수가 관계만 롤백한 경우 원문 대신 SQLSTATE와 제약 이름으로 실패를 기록한다.
          const failure = await saveNoticeRelations.get(source.section, source.number, revision, openingRevision, ids, JSON.stringify(keys));
          if (failure) {
            const error = new DatabaseError("PostgreSQL 관계 작업이 실패했습니다.", 0, "error");
            error.code = String(failure.error_code);
            error.constraint = String(failure.error_constraint ?? "");
            console.error("[나라장터 관계 저장]", workRelationFailure(source, error));
          }
          return true;
        }
        // 관계 처리 중 실패하면 원본을 유지할 위치를 확보한다.
        await db.execute("SAVEPOINT g2b_work_relation_save");
        try {
          // 조회용과 저장용 업무 키의 차수 표현을 통일한다.
          const keys = targets().map(({ section, number, revision, openingRevision }) => ({
            section, number, revision: revision ?? "", opening_revision: openingRevision ?? "",
          }));
          // 대상이 있을 때에만 공통 ID와 직접 관계를 만든다.
          if (keys.length) {
            // 별칭 해석에 사용하는 실제 발주계획 키도 같은 배치에서 확보한다.
            const records = JSON.stringify(keys);
            await insertIds.run(JSON.stringify([...keys, {
              ...source, revision: source.revision ?? "", opening_revision: source.openingRevision ?? "", is_source: true,
            }]));
            await insertRelations.run(source.section, source.number, source.revision ?? "", source.openingRevision ?? "", records);
          }
        } catch (error) {
          // PostgreSQL의 실패 상태를 해제하고 해당 관계 배치만 제거한다.
          await db.execute("ROLLBACK TO SAVEPOINT g2b_work_relation_save");
          // 원본 수집 결과에 영향을 주지 않고 오류 종류를 서버에 남긴다.
          console.error("[나라장터 관계 저장]", workRelationFailure(source, error));
        }
        // 다음 원본 쓰기도 같은 트랜잭션에서 실행할 수 있게 저장점을 해제한다.
        await db.execute("RELEASE SAVEPOINT g2b_work_relation_save");
        // 관계 처리에 실패했더라도 실제 원본이 유지되었음을 전달한다.
        return true;
      });
    },
    /**
     * 업무의 직접 관계와 허용된 간접 경로를 일괄 조회한다.
     * @param key 조회 기준 업무의 기존 키. 개찰차수가 없으면 상세 페이지에 표시하는 모든 개찰차수를 조회한다.
     * @param options 대상 공고의 사용자 상세 표시 조건. 생략하면 관리자 기준으로 확인한다.
     * @returns 관계 키, 경유 공고와 링크 가능 여부.
     * @throws PostgreSQL 관계 조회에 실패한 경우.
     */
    async list(key: WorkKey, options?: WorkRelationListOptions) {
      // 집계된 관계 결과만 반환해 상세 원본 전송을 피한다.
      return await select.all(
        key.section,
        key.number,
        key.revision ?? "",
        key.openingRevision ?? (key.section === "opening-results" ? null : ""),
        options?.excludeMockNotices ?? false,
      ) as unknown as WorkRelation[];
    },
  };
}
