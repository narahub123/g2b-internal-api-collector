import { collectionQueryData, noticeQueryData, openingQueryData } from "./query-data";
import type { G2bDatabase } from "./database";
import type { ContractRequest } from '@/entities/contract-request/model/contract-request';
import type { Contract } from '@/entities/contract/model/contract';
import type { OpeningResult } from '@/entities/opening-result/model/opening-result';
import type { OrderPlan } from '@/entities/order-plan/model/order-plan';
import type { PriorSpec } from '@/entities/prior-spec/model/prior-spec';
import type { Notice, NoticeKey, NoticeSummary } from '@/entities/notice/model/types';
import { etcNoticeDetail } from '@/entities/notice/model/notice-detail';
import type { G2bCollectionCounts, G2bRepository } from './types';
import { openNoticeQueue } from './notice-queue';
import { openCollectionAttempts } from './collection-attempts';
import { noticeRelations, openWorkRelations, orderPlanRelations, priorSpecRelations, type WorkKey } from "./work-relations";
import { openCollectionDeletion } from './collection-deletion';
import { recommendationChanged, recommendationSnapshot } from "./notice-recommendation";

// 저장 키와 업무별 상세 응답의 번호·차수가 일치해야 재사용할 수 있다.
function usableNotice(notice: Notice | null, { number, revision }: NoticeKey) {
  const payload = notice?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const etc = etcNoticeDetail(payload);
  // 수집 때 검증한 외자 원본도 같은 번호와 차수 조건으로 읽는다.
  const detail = etc ?? payload.dmItemMap ?? payload.dlBidPbancM;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const fields = detail as Record<string, unknown>;
  // 연계기관 전용 원본의 통합번호로 저장한 경우 상세의 통합 차수를 검증한다.
  const linkedUnified = notice.documents?.linkedInstitution === true && fields.untyBidPbancNo === number;
  // 목록의 연계기관 번호로 저장한 경우 수집 시 검증한 별도 원본 차수를 사용한다.
  const detailNumber = linkedUnified ? fields.untyBidPbancNo : etc ? fields.bidPbancUntyNo : fields.bidPbancNo;
  const order = linkedUnified ? fields.untyBidPbancOrd : notice.documents?.linkedInstitution
    ? notice.documents.linkedInstitutionSourceRevision : etc ? fields.bidPbancUntyOrd : fields.bidPbancOrd;
  if (typeof order !== 'string' && typeof order !== 'number') return null;
  const detailRevision = String(order);
  return detailNumber === number && /^\d{1,3}$/.test(detailRevision) &&
    detailRevision.padStart(3, '0') === revision ? notice : null;
}

function parseUsableNotice(data: string, key: NoticeKey) {
  try {
    return usableNotice(JSON.parse(data) as Notice | null, key);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * 업무 원본과 큐를 같은 DB 연결에서 조회하고 갱신한다.
 * @param db 원본 데이터와 수집 상태의 공통 DB 연결.
 * @returns 저장소 인터페이스를 구현한 업무별 조회·저장 명령.
 */
export function openG2bRepository(db: G2bDatabase): G2bRepository {
  // 저장소의 고정된 열과 경로만 각 DB의 JSON 값 조회식에 사용한다.
  const postgres = db.dialect === "postgres";
  /**
   * 내부 SQL에 지정한 JSON 경로에서 표시용 값을 읽는 표현식을 만든다.
   * @param column 원본 또는 조회용 JSON을 담는 고정 열.
   * @param path 점으로 구분한 고정 JSON 키 경로.
   * @returns 해당 DB에 맞는 JSON 값 조회식.
   */
  function jsonValue(column: string, path: string) {
    return postgres ? `(public.g2b_search_json(${column}) #>> '{${path.split(".").join(",")}}')` : `json_extract(${column}, '$.${path}')`;
  }
  // 손상된 원본은 공고 요약 및 계획번호 연결에 사용하지 않는다.
  const validNotice = postgres ? "data IS JSON" : "json_valid(data)";
  // 원본에 정상 상세가 기록되었는지 기존 조회용 JSON 플래그로 확인한다.
  const usableFlag = jsonValue("notices.query_data", "usable");
  const savedNoticeIsUnusable = postgres ? `COALESCE(${usableFlag}, '0') <> '1'` : `COALESCE(${usableFlag}, 0) = 0`;
  // 첨부 목록은 아직 저장하지 않은 동일 버전의 발주계획에만 추가한다.

  const collectionCounts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM order_plans) AS "order-plans",
      (SELECT COUNT(*) FROM prior_specs) AS "prior-specs",
      (SELECT COUNT(*) FROM notices) AS notices,
      (SELECT COUNT(*) FROM contract_requests) AS "contract-requests",
      (SELECT COUNT(*) FROM opening_results) AS "opening-results",
      (SELECT COUNT(*) FROM contracts) AS contracts
  `);
  const list = db.prepare(`
    SELECT number, revision, collected_at AS "collectedAt", ${jsonValue("data", "title")} AS title,
      CAST(COALESCE(${jsonValue("data", "payload.dlUntyBidPbancM.prcmBsneSeCd")},
        ${jsonValue("data", "payload.dmItemMap.prcmBsneSeCd")},
        ${jsonValue("data", "payload.dlBidPbancM.prcmBsneSeCd")}) AS TEXT) AS "businessCode",
      CAST(${jsonValue("data", "payload.dmItemMap.prcmBsneSeNm")} AS TEXT) AS "businessLabel"
    FROM notices WHERE ${validNotice} ORDER BY collected_at DESC, number, revision
  `);
  const find = db.prepare('SELECT data FROM notices WHERE number = ? AND revision = ?');
  // 정상적인 최신 응답은 보존하되 손상된 행의 저장 시각은 복구를 막지 않는다.
  const save = db.prepare(`
    INSERT INTO notices (number, revision, collected_at, data, query_data${postgres ? ", change_version" : ""})
    VALUES (?, ?, ?, ?, ?${postgres ? ", ?" : ""})
    ON CONFLICT (number, revision) DO UPDATE SET
      collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
      ${postgres ? ", change_version = excluded.change_version" : ""}
    WHERE excluded.collected_at >= notices.collected_at
      OR ${savedNoticeIsUnusable}
  `);
  // 신규 공고도 같은 번호·차수의 다른 저장과 겹치지 않도록 공고 저장 전용 잠금을 확보한다.
  const lockNoticeSave = postgres ? db.prepare(`
    SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(?::text, ?::text)::text, 415736))
  `) : undefined;
  // 동일 저장 조건을 먼저 확인하고 기존 행을 잠가 비교 대상이 저장 중에 변경되지 않도록 한다.
  const findNoticeToSave = postgres ? db.prepare(`
    SELECT data, query_data, change_version::text AS change_version,
      (? >= collected_at OR ${savedNoticeIsUnusable}) AS accepted
    FROM notices WHERE number = ? AND revision = ? FOR UPDATE
  `) : undefined;
  // 관리 행의 잠금을 커밋까지 유지해 변경 번호 부여와 커밋 순서를 일치시킨다.
  const issueNoticeVersion = postgres ? db.prepare(`
    UPDATE g2b_notice_change_counter SET last_version = last_version + 1 WHERE singleton
    RETURNING last_version::text AS version
  `) : undefined;
  // 공고번호 인덱스로 같은 공고의 추천 결과만 읽고 숫자로 확인할 수 있는 이전 차수를 삭제한다.
  const deleteEarlierRecommendations = postgres ? db.prepare(`
    DELETE FROM recommendation_results WHERE number = ?
      AND CASE WHEN revision ~ '^[0-9]{1,3}$' THEN revision::integer END < ?::integer
  `) : undefined;
  const findOrderPlan = db.prepare('SELECT data FROM order_plans WHERE number = ?');
  const findOpeningResult = db.prepare('SELECT data FROM opening_results WHERE number = ? AND revision = ? AND opening_revision = ?');
  const listOpeningResults = db.prepare('SELECT data FROM opening_results WHERE number = ? AND revision = ? ORDER BY opening_revision');
  const saveOpeningResult = db.prepare(`
    INSERT INTO opening_results (number, revision, opening_revision, collected_at, data, query_data) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
    WHERE excluded.collected_at >= opening_results.collected_at
  `);
  const findContract = db.prepare('SELECT data FROM contracts WHERE number = ? AND revision = ?');
  const saveContract = db.prepare(`
    INSERT INTO contracts (number, revision, collected_at, data, query_data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (number, revision) DO UPDATE SET
      collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
    WHERE excluded.collected_at >= contracts.collected_at
  `);
  const findContractRequest = db.prepare('SELECT data FROM contract_requests WHERE number = ? AND revision = ?');
  const saveContractRequest = db.prepare(`
    INSERT INTO contract_requests (number, revision, collected_at, data, query_data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (number, revision) DO UPDATE SET collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
    WHERE excluded.collected_at >= contract_requests.collected_at
  `);
  const replaceOrderPlan = db.prepare(`
    INSERT INTO order_plans (number, collected_at, data, query_data) VALUES (?, ?, ?, ?)
    ON CONFLICT (number) DO UPDATE SET collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
    WHERE excluded.collected_at >= order_plans.collected_at
  `);
  const findPriorSpec = db.prepare('SELECT data FROM prior_specs WHERE number = ?');
  const savePriorSpec = db.prepare(`
    INSERT INTO prior_specs (number, collected_at, data, query_data) VALUES (?, ?, ?, ?)
    ON CONFLICT (number) DO UPDATE SET collected_at = excluded.collected_at, data = excluded.data, query_data = excluded.query_data
    WHERE excluded.collected_at >= prior_specs.collected_at
  `);
  const saveOrderPlan = db.prepare(`
    INSERT INTO order_plans (number, collected_at, data, query_data) VALUES (?, ?, ?, ?)
    ON CONFLICT (number) DO NOTHING
  `);
  const saveOrderPlanAttachments = db.prepare(`
    UPDATE order_plans SET data = json_set(data, '$.attachments', json(?))
    WHERE number = ? AND collected_at = ? AND json_type(data, '$.attachments') IS NULL
  `);
  // 실제 저장 번호를 우선 사용하고 기존 공고는 원본 응답에 기록된 계획번호로 연결한다.
  const findNoticesForOrderPlan = db.prepare(`
    SELECT number, revision FROM notices
    WHERE CASE WHEN ${validNotice} THEN coalesce(
      ${jsonValue("data", "orderPlanNumber")},
      nullif(trim(${jsonValue("data", "payload.dmItemMap.oderPlanUntyNo")}), ''),
      nullif(trim(${jsonValue("data", "payload.dmItemMap.oderPlanNo")}), ''),
      trim(${jsonValue("data", "payload.dlBidPbancM.oderPlanUntyNo")})
    ) = ? END
    ORDER BY number, revision
  `);

  // SQLite 회귀 경로에는 PostgreSQL 관계 모듈을 연결하지 않는다.
  const relations = postgres ? openWorkRelations(db) : undefined;
  /**
   * 공통 저장 명령에 PostgreSQL 관계 처리를 연결한다.
   * @param key 저장한 원본의 업무 키.
   * @param write 원본의 조건부 저장 명령.
   * @param targets 원본을 저장한 뒤에 계산할 관계 대상.
   * @returns 원본이 실제로 변경되었는지 여부.
   * @throws 원본 저장 또는 트랜잭션 복구에 실패한 경우.
   */
  async function saveWithRelations(key: WorkKey, write: () => Promise<{ rowsAffected: number }>, targets: () => WorkKey[]) {
    // 관계 저장을 지원하는 연결에서는 원본과 관계를 저장점으로 묶는다.
    if (relations) {
      // 관계 처리 경로에서도 원본 쓰기가 생략되었는지 확인한다.
      return relations.save(key, write, targets);
    }
    // 기존 SQLite 테스트는 원본 명령만 실행한다.
    return Boolean((await write()).rowsAffected);
  }

  const collectionAttempts = openCollectionAttempts(db);
  const noticeQueue = openNoticeQueue(db);
  return {
    collectionAttempts,
    noticeQueue,
    collectionDeletion: openCollectionDeletion(db),
    /**
     * 수집 중에도 업무별 건수가 같은 읽기 시점을 기준으로 집계되도록 한 문장으로 조회한다.
     * @returns 업무별 저장 원본 건수.
     * @throws DB가 집계 쿼리 실행에 실패한 경우.
     */
    async getCollectionCounts() {
      // PostgreSQL bigint를 포함한 건수 결과를 화면 계약의 숫자로 정규화한다.
      const counts = await collectionCounts.get();
      return Object.fromEntries(Object.entries(counts!).map(([section, count]) => [section, Number(count)])) as G2bCollectionCounts;
    },
    async list() {
      return await list.all() as NoticeSummary[];
    },
    async find({ number, revision }) {
      const row = await find.get(number, revision);
      return row ? JSON.parse(String(row.data)) as Notice : null;
    },
    async findUsableNotice({ number, revision }) {
      const row = await find.get(number, revision);
      return row ? parseUsableNotice(String(row.data), { number, revision }) : null;
    },
    /**
     * 공고 원본과 조회값을 가공하고 최신성 조건을 검사한다. 추천 입력이 바뀐 공고에는
     * 변경 번호를 부여하고 수정·취소공고의 이전 차수 추천을 정리한 뒤 직접 관계를 기록한다.
     * @param notice 저장할 업무 원본.
     * @param openingRevisions 개찰 수집에서 확인한 대상 차수.
     * @param legalDistricts 수집 워커가 지역의무공동도급 누락값을 보완할 선택 조회표.
     * @returns 실제 원본 저장 여부.
     * @throws 가공 또는 트랜잭션 처리에 실패한 경우. 공고의 추천 관련 쓰기도 함께 롤백한다.
     */
    async save(notice, openingRevisions = [], legalDistricts) {
      // DB 잠금 전에 원본과 검색·추천 데이터를 가공해 트랜잭션의 잠금 시간을 줄인다.
      const data = JSON.stringify(notice);
      const queryData = noticeQueryData(notice, Boolean(usableNotice(notice, notice)), legalDistricts);
      // 기존 관계 트랜잭션 안에서 공고별 원본과 추천 관련 쓰기를 함께 실행한다.
      return saveWithRelations({ section: "notices", number: notice.number, revision: notice.revision },
        /**
         * 공고의 이전 입력을 읽고 수락된 쓰기에 한해 버전 발급·목록 갱신·추천 삭제를 처리한다.
         * @returns 관계 저장을 진행할지 판단할 실제 원본 변경 건수.
         * @throws 필수 관리 행이 없거나 잠금 중 원본 쓰기 또는 추천 삭제에 실패한 경우.
         */
        async () => {
          // 기존 SQLite 호출자는 원본 및 검색 필드 저장 경로를 계속 사용한다.
          if (!lockNoticeSave || !findNoticeToSave || !issueNoticeVersion || !deleteEarlierRecommendations) {
            return save.run(notice.number, notice.revision, notice.collectedAt, data, queryData);
          }
          // 같은 키의 동시 저장을 직렬화한 뒤 기존 저장값을 읽는다.
          await lockNoticeSave.get(notice.number, notice.revision);
          const previous = await findNoticeToSave.get(notice.collectedAt, notice.number, notice.revision);
          // 최신 정상 원본이 있으면 버전 발급과 추천 삭제를 생략한다.
          if (previous && !previous.accepted) return { rowsAffected: 0 };
          // 신규 키와 최초 추천 적용을 포함해 실제 추천 입력에 변화가 있는지 판정한다.
          const next = recommendationSnapshot(data, queryData);
          const previousSnapshot = previous ? recommendationSnapshot(String(previous.data), String(previous.query_data)) : null;
          const changed = recommendationChanged(previousSnapshot, next);
          // 변경 공고만 관리 행을 갱신하고 그 외에는 기존 번호 또는 미발급 상태를 유지한다.
          const issued = changed ? await issueNoticeVersion.get() : undefined;
          if (changed && !issued) throw new Error("공고 변경 번호 관리 행이 없습니다.");
          const version = issued ? String(issued.version) : previous?.change_version == null ? null : String(previous.change_version);
          // 기존 UPSERT와 연결된 DB 트리거가 원본과 같은 버전·지역코드를 목록에 반영한다.
          const result = await save.run(notice.number, notice.revision, notice.collectedAt, data, queryData, version);
          // 번호 발급 뒤 저장이 생략되는 예외 경로에서는 발급까지 롤백한다.
          if (!result.rowsAffected && changed) throw new Error("변경 번호를 발급한 공고가 저장되지 않았습니다.");
          // 정상 반영된 수정·취소공고의 이전 차수 추천 결과만 일괄 삭제한다.
          const status = next?.status;
          if (result.rowsAffected && (status === "공400002" || status === "공400003") && /^\d{1,3}$/.test(notice.revision)) {
            await deleteEarlierRecommendations.run(notice.number, notice.revision);
          }
          // 원본 저장 결과를 관계 트랜잭션의 다음 처리로 전달한다.
          return result;
        },
        /**
         * 정상 저장된 공고의 직접 관계를 계산한다.
         * @returns 업무 원본과 연결할 공고·개찰 등 업무 키 배열.
         */
        () => noticeRelations(notice, openingRevisions));
    },
    async findOpeningResult({ number, revision, openingRevision }) {
      const row = await findOpeningResult.get(number, revision, openingRevision);
      return row ? JSON.parse(String(row.data)) as OpeningResult : null;
    },
    async listOpeningResults({ number, revision }) {
      return (await listOpeningResults.all(number, revision)).map((row) => JSON.parse(String(row.data)) as OpeningResult);
    },
    /**
     * 업무 원본과 해당 응답에서 확인한 직접 관계를 기록한다.
     * @param result 저장할 업무 원본.
     * @returns 실제 원본 저장 여부.
     * @throws 원본 저장이나 트랜잭션 처리에 실패한 경우.
     */
    async saveOpeningResult(result) {
      // 기존 저장 조건을 통과한 경우에만 확인된 관계를 추가한다.
      return saveWithRelations({ section: "opening-results", number: result.number, revision: result.revision, openingRevision: result.openingRevision },
        () => saveOpeningResult.run(result.number, result.revision, result.openingRevision, result.collectedAt, JSON.stringify(result), openingQueryData(result)),
        () => [{ section: "notices", number: result.number, revision: result.revision }]);
    },
    async findContract({ number, revision }) {
      const row = await findContract.get(number, revision);
      return row ? JSON.parse(String(row.data)) as Contract : null;
    },
    /**
     * 계약 원본을 저장하고 기존 최신 데이터 때문에 쓰기가 생략되었는지 전달한다.
     * @param contract 계약 키, 수집 시각과 원본 데이터.
     * @returns 원본이 쓰였으면 true.
     * @throws DB가 원본을 저장할 수 없는 경우.
     */
    async saveContract(contract) {
      // 변경 건수를 사용해 실제 저장 시도만 성공 정리 근거를 생성하게 한다.
      return Boolean((await saveContract.run(contract.number, contract.revision, contract.collectedAt,
        JSON.stringify(contract), collectionQueryData("contracts", contract))).rowsAffected);
    },
    async findContractRequest({ number, revision }) {
      const row = await findContractRequest.get(number, revision);
      return row ? JSON.parse(String(row.data)) as ContractRequest : null;
    },
    /**
     * 계약요청 원본과 목록 표시 데이터를 함께 저장하고 쓰기 반영 여부를 전달한다.
     * @param contractRequest 계약요청 키, 수집 시각과 원본 데이터.
     * @returns 원본이 쓰였으면 true.
     * @throws DB가 원본을 저장할 수 없는 경우.
     */
    async saveContractRequest({ number, revision, collectedAt, ...data }) {
      // 저장 명령의 변경 건수로 새 원본이 반영되었는지 판단한다.
      return Boolean((await saveContractRequest.run(number, revision, collectedAt,
        JSON.stringify({ number, revision, collectedAt, ...data }), collectionQueryData("contract-requests", data))).rowsAffected);
    },
    async findOrderPlan(number) {
      const row = await findOrderPlan.get(number);
      return row ? JSON.parse(String(row.data)) as OrderPlan : null;
    },
    /**
     * 업무 원본과 해당 응답에서 확인한 직접 관계를 기록한다.
     * @param plan 저장할 업무 원본.
     * @returns 실제 원본 저장 여부.
     * @throws 원본 저장이나 트랜잭션 처리에 실패한 경우.
     */
    async saveOrderPlan(plan) {
      // 기존 저장 조건을 통과한 경우에만 확인된 관계를 추가한다.
      return saveWithRelations({ section: "order-plans", number: plan.number },
        () => saveOrderPlan.run(plan.number, plan.collectedAt, JSON.stringify(plan), collectionQueryData("order-plans", plan)),
        () => orderPlanRelations(plan));
    },
    /**
     * 첨부 그룹을 확인한 원본에 최초 첨부 목록을 추가한다.
     * @param number 첨부를 채울 발주계획 번호.
     * @param collectedAt 첨부 그룹을 확인한 원본 수집 시각.
     * @param attachments 해당 그룹의 원본 첨부 응답.
     * @returns 이번 호출로 첨부 목록을 저장했으면 true.
     * @throws 저장소 조회 또는 갱신 오류를 전달한다.
     */
    async saveOrderPlanAttachments(number, collectedAt, attachments) {
      // PostgreSQL에서는 원본 JSON을 조회용 표현으로 변환하지 않고 원래 값을 그대로 유지한다.
      if (postgres) {
        return db.transaction(async () => {
          // 같은 수집본의 첨부를 두 번 채우거나 새 수집본을 덮어쓰지 않도록 원본을 먼저 잠근다.
          const row = await db.prepare("SELECT data FROM order_plans WHERE number = ? AND collected_at = ? FOR UPDATE")
            .get(number, collectedAt);
          // 다른 응답으로 본문이 바뀌었으면 기존 요청의 첨부를 쓰지 않는다.
          if (!row) return false;
          // JSON 문자열의 제어 문자도 파싱·재직렬화 과정에서 원래 값으로 보존된다.
          const original = JSON.parse(String(row.data)) as OrderPlan;
          // 이미 채운 목록의 중복 쓰기를 건너뛴다.
          if (Object.hasOwn(original, "attachments")) return false;
          // 갱신 결과를 반환해 호출자가 판별에 사용할 원본을 선택하게 한다.
          return Boolean((await db.prepare("UPDATE order_plans SET data = ? WHERE number = ? AND collected_at = ?")
            .run(JSON.stringify({ ...original, attachments }), number, collectedAt)).rowsAffected);
        });
      }
      // 기존 SQLite 저장에서도 갱신한 행이 있는지 같은 계약으로 알려 준다.
      return Boolean((await saveOrderPlanAttachments.run(JSON.stringify(attachments), number, collectedAt)).rowsAffected);
    },
    async findNoticesForOrderPlan(number) {
      return await findNoticesForOrderPlan.all(number) as NoticeKey[];
    },
    /**
     * 업무 원본과 해당 응답에서 확인한 직접 관계를 기록한다.
     * @param plan 저장할 업무 원본.
     * @returns 실제 원본 저장 여부.
     * @throws 원본 저장이나 트랜잭션 처리에 실패한 경우.
     */
    async replaceOrderPlan(plan) {
      // 기존 저장 조건을 통과한 경우에만 확인된 관계를 추가한다.
      return saveWithRelations({ section: "order-plans", number: plan.number },
        () => replaceOrderPlan.run(plan.number, plan.collectedAt, JSON.stringify(plan), collectionQueryData("order-plans", plan)),
        () => orderPlanRelations(plan));
    },
    async findPriorSpec(number) {
      const row = await findPriorSpec.get(number);
      return row ? JSON.parse(String(row.data)) as PriorSpec : null;
    },
    /**
     * 업무 원본과 해당 응답에서 확인한 직접 관계를 기록한다.
     * @param spec 저장할 업무 원본.
     * @returns 실제 원본 저장 여부.
     * @throws 원본 저장이나 트랜잭션 처리에 실패한 경우.
     */
    async savePriorSpec(spec) {
      // 기존 저장 조건을 통과한 경우에만 확인된 관계를 추가한다.
      return saveWithRelations({ section: "prior-specs", number: spec.number },
        () => savePriorSpec.run(spec.number, spec.collectedAt, JSON.stringify(spec), collectionQueryData("prior-specs", spec)),
        () => priorSpecRelations(spec));
    },
  };
}

