import { collectionAsyncStep, collectionStep, collectionError } from "@/shared/api/g2b/collection-diagnostic";
import { getG2bRepository, waitForNoticeLookupConnection } from "@/server/g2b/repository";
import {
  groupOpeningResultQueries,
  openingResultQueries,
  hasExcludedOpeningClassification,
  resolveOpeningResultEndpoint,
  type LinkedOpeningIdentity,
  type OpeningResultEntry,
  type OpeningResultNotice,
  type OpeningResultKey,
  type OpeningResultQuery,
} from "@/entities/opening-result/model/opening-result";
import {
  openingResultDetail,
  openingResultListField,
  openingResultRequest,
  privateOpeningEndpoint,
  openingResultNoticeRequests,
  openingResultNoticeFromResponse,
  openingResultPriceRequest,
  openingResultPriceFromResponse,
  selectOpeningResultNotice,
} from "@/entities/opening-result/model/opening-result-api";
import { fetchOpeningResultList, resolveGangwonOpeningClassifications } from "./opening-result-list";
import type { NoticeKey } from "@/entities/notice/model/types";
import type { OpeningListEntry } from "@/entities/opening-result/model/opening-result";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { findMaintenance, throwIfMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { postG2b, type G2bRequest } from "./request";
import { collectOpeningPages, openingResultHasMore } from "./opening-result-pages";
import { privateNoticeBusinessCodes } from "@/shared/lib/g2b/g2b-business";
import { collectOnce } from "./collect-once";
import { trackCollectionAttempt, trackCollectionLookup } from "./collection-attempt";
import { qualificationReviewVisible } from "@/entities/opening-result/model/opening-result-display";
import { fetchQualificationReview } from "./qualification-review";

const openingResultMenu =
  '{"menuNo":"01523","menuCangVal":"PBOC007_01","bsneClsfCd":"%EC%97%85130028","scrnNo":"02128"}';

const openingResultPriceMenu =
  '{"menuNo":"01558","menuCangVal":"PBOC024_01","bsneClsfCd":"%EC%97%85130028","scrnNo":"04255"}';

/** 공고별 연기공고는 개찰차수에 관계없이 동일한 요청이므로 한 번만 조회한다. */
const pendingPostponement = new Map<
  string,
  Promise<OpeningResultNotice | null>
>();

/**
 * 연기공고와 분류별 개찰 공지사항을 조회해 화면에서 사용할 공지 하나를 선택한다.
 * 연기공고는 동일 공고의 동시 조회에서만 공유하고, 이후 요청에서는 다시 조회한다.
 *
 * @param key 공고 및 개찰차수 식별자.
 * @param queries 조회 대상 분류 목록.
 * @param request 세션 요청 함수.
 * @returns 선택된 공지사항 또는 공지가 없을 때 null.
 * @throws 조회가 실패한 경우. 동시에 점검과 일반 오류가 확인되면 점검 오류를 우선 전달한다.
 */
async function collectOpeningNotice(
  key: OpeningResultKey,
  queries: OpeningResultQuery[],
  request: G2bRequest,
): Promise<OpeningResultNotice | null> {
  const configs = openingResultNoticeRequests(
    key,
    queries.map((query) => query.classification),
  );
  const [postponementConfig, ...openingConfigs] = configs;
  const postponeKey = `${key.number}/${key.revision}`;
  let postponementPromise = pendingPostponement.get(postponeKey);
  if (!postponementPromise) {
    postponementPromise = postG2b(
      postponementConfig.path,
      postponementConfig.submission,
      postponementConfig.input,
      request,
      openingResultMenu,
    ).then(openingResultNoticeFromResponse);
    pendingPostponement.set(postponeKey, postponementPromise);
    // 동일 공고의 동시 수집만 공유하며, 이후 수집에서는 다시 조회한다.
    void postponementPromise
      .finally(() => {
        if (pendingPostponement.get(postponeKey) === postponementPromise)
          pendingPostponement.delete(postponeKey);
      })
      .catch(() => undefined);
  }
  const outcomes = await Promise.allSettled([
    postponementPromise,
    ...openingConfigs.map(async (config) =>
      openingResultNoticeFromResponse(
        await postG2b(
          config.path,
          config.submission,
          config.input,
          request,
          openingResultMenu,
        ),
      ),
    ),
  ]);
  throwIfMaintenance(...outcomes);
  const [postponement, ...openingNotices] = outcomes.map((outcome) => {
    if (outcome.status === "rejected") throw new AggregateError(
      outcomes.flatMap((entry) => entry.status === "rejected" ? [entry.reason] : []),
      "개찰결과 공지사항 조회가 실패했습니다.",
    );
    return outcome.value;
  });
  return openingNotices.reduce<OpeningResultNotice | null>(
    (selected, opening) => selectOpeningResultNotice(selected, opening),
    postponement,
  );
}

/**
 * 개찰결과·공지사항과 대상 분류의 적격심사결과를 저장한다.
 * 예정가격은 개찰완료 분류가 있을 때 첫 번째 해당 분류로 차수당 한 번 조회한다.
 * 일반 수집은 이미 확인한 자료를 건너뛰며, 일반 오류가 섞이면 성공 결과를 먼저 저장한다.
 * 점검을 확인하면 성공 결과가 있어도 해당 차수를 갱신하지 않는다.
 *
 * @param key 공고번호·공고차수·개찰차수.
 * @param queries 개찰차수에 속한 분류별 조회 조건.
 * @param force 저장 여부와 무관하게 다시 조회할지 여부.
 * @param sharedRequest 분류 목록에서 이미 발급한 익명 세션.
 * @throws 점검 확인 시 G2bMaintenanceError, 일반 부가 조회 실패 시 AggregateError.
 * 세션 발급이나 저장소 접근이 실패하면 해당 오류를 전달한다.
 */
export async function collectOpeningResult(
  key: OpeningResultKey,
  queries: OpeningResultQuery[],
  force = false,
  sharedRequest?: G2bRequest,
) {
  const repository = getG2bRepository();
  return collectOnce(
    `opening-result:${key.number}/${key.revision}/${key.openingRevision}`,
    force,
    async () => {
      const saved = await trackCollectionLookup({ section: "opening-results", ...key, queries }, "개찰결과", async () => {
        // 이미 준비 중인 연결이 있고 풀에 여유가 없을 때만 그 연결을 잠시 기다린다.
        await waitForNoticeLookupConnection();
        return repository.findOpeningResult(key);
      });
      const previous = saved?.results ?? [];
      const previousByClassification = new Map(previous.map((entry) => [entry.query.classification, entry]));
      const matchingPrevious = (query: OpeningResultQuery) => {
        const entry = previousByClassification.get(query.classification);
        return entry && resolveOpeningResultEndpoint(entry.query) ===
          resolveOpeningResultEndpoint(query) ? entry : undefined;
      };
      const needsReview = ({ query, detail, qualificationReview }: OpeningResultEntry) =>
        (force || qualificationReview === undefined) &&
        qualificationReviewVisible(resolveOpeningResultEndpoint(query), detail);
      // 분류와 API 유형이 모두 같은 저장 결과만 수집 완료로 간주한다.
      const missing = queries.filter(
        /**
         * 미수집 분류와 일부 목록만 저장된 분류를 확인한다.
         * @param query 현재 작업의 분류 조회 조건.
         * @returns 개찰 상세 조회가 필요하면 참.
         */
        function needsDetail(query) {
          // 기존 분류가 없거나 강제 요청이면 조회하며, 번호형 API는 목록 완결도도 확인한다.
          const entry = matchingPrevious(query);
          const field = openingResultListField(privateNoticeBusinessCodes.has(query.businessCode)
            ? privateOpeningEndpoint : resolveOpeningResultEndpoint(query));
          return force || !entry || Boolean(field && openingResultHasMore(entry.detail[field]));
        });
      const savedReviewTargets = force ? [] : queries.flatMap((query) => {
        const entry = matchingPrevious(query);
        return entry && needsReview(entry) ? [entry] : [];
      });
      // null은 조회 완료 후 공지가 없다는 결과이므로 undefined인 경우에만 다시 조회한다.
      const needsNotice = force || saved?.notice === undefined;
      // 유찰·입찰취소·재입찰과 상태 없는 구형 유찰은 예정가격 조회 대상에서 제외한다.
      const priceQuery = queries.find(({ status }) => status === "개찰완료");
      const needsPrice =
        Boolean(priceQuery) && (force || saved?.price === undefined);
      if (!missing.length && !savedReviewTargets.length && !needsNotice && !needsPrice) return;
      return trackCollectionAttempt({ section: "opening-results", ...key, queries }, async (recordFailure, recordSave) => {
        // 공고 목록을 먼저 조회한 경우 동일한 익명 세션으로 상세를 요청한다.
        const request = sharedRequest ?? await createG2bSession();
        // 모든 대상 분류의 조회 결과를 모아 기존 부분 저장 정책에 전달한다.
        const resultPromise = Promise.allSettled(missing.map(
          /**
           * 분류 하나의 실제 경로를 요청하고 검증된 결과에 저장 조건을 붙인다.
           * @param query 조회 및 재수집에 보존할 분류 조건.
           * @returns 응답 검증이 끝난 개찰 분류와 기존 적격심사 자료.
           * @throws 요청이나 응답 검증에 실패할 때.
           */
          async function collectDetail(query) {
            // 현재 작업의 저장 키를 확인한 뒤 실제 조회 유형에 맞는 요청을 구성한다.
            const config = openingResultRequest(key, query);
            // 민간 상세는 HAR와 같은 상세 기본 메뉴를 사용하고 공통 개찰은 기존 메뉴를 전달한다.
            const payload = await postG2b(
              config.path,
              config.submission,
              config.input,
              request,
              config.endpoint === privateOpeningEndpoint ? undefined : openingResultMenu,
            );
            // 외부 조회에 사용한 조건을 보존하고 검증에 성공한 원본을 분류에 넣는다.
            const detail = await collectionStep("개찰결과 응답 검증",
                /**
                 * 요청에 사용한 식별자로 개찰 응답을 검증한다.
                 * @returns 저장할 개찰 상세 자료.
                 * @throws 응답 구조나 공고 식별자가 올바르지 않을 때.
                 */
                function validateDetail() {
                  // 식별자 또는 필수 응답이 다른 자료가 저장되지 않도록 검증한다.
                  return openingResultDetail(config.endpoint, payload, key, query);
                });
            // 번호형 API는 전 페이지가 완료된 뒤에만 기존 분류별 저장 단계에 전달한다.
            const entry: OpeningResultEntry = {
              query,
              detail: await collectOpeningPages(detail, key, query, config.endpoint, request, openingResultMenu),
            };
            // 동일 분류의 이미 확보한 적격심사 자료는 새 결과에도 유지한다.
            const previousReview = matchingPrevious(query)?.qualificationReview;
            if (previousReview !== undefined) entry.qualificationReview = previousReview;
            // 차수별 후속 심사 및 저장 단계에 결과를 전달한다.
            return entry;
          }),
        );
        const reviewPromise = resultPromise.then(async (outcomes) => {
          // 개찰 조회에서 점검을 확인한 뒤에는 후속 심사 요청을 새로 보내지 않는다.
          if (outcomes.some((outcome) => outcome.status === "rejected" && findMaintenance(outcome.reason))) {
            return { targets: [], settled: [] };
          }
          // 새 개찰 상세의 판정 조건을 우선하며 실패한 새 개찰 조회에는 기존 자료를 유지한다.
          const targets = [
            ...savedReviewTargets,
            ...outcomes.flatMap((outcome) => outcome.status === "fulfilled" && needsReview(outcome.value)
              ? [outcome.value] : []),
          ];
          // 심사 대상의 조회 키를 적용하고 기존 방식대로 각 요청의 성공·실패를 수집한다.
          const settled = await Promise.allSettled(targets.map(
            /**
             * 검증된 심사 대상의 원본 공고번호로 적격심사를 조회한다.
             * @param entry 적격심사 조회가 필요한 저장 분류.
             * @returns 적격심사 조회의 완료 또는 실패를 전달하는 작업.
             */
            function collectReview({ query }) {
              // 연계기관은 상세와 같은 자체번호로 조회한다.
              return fetchQualificationReview({ ...query, ...query.linkedSource }, request);
            }));
          return { targets, settled };
        });
        // 공지·가격·심사와 상세 결과의 성공과 실패를 저장 전에 모두 확인한다.
        const [resultOutcome, noticeOutcome, priceOutcome, reviewOutcome] = await Promise.all([
          resultPromise,
          needsNotice
            // 연계기관 공지사항도 상세와 같은 자체번호와 차수로 찾는다.
            ? collectOpeningNotice({ ...key, ...queries[0]?.linkedSource }, queries, request).then(
                (value) => ({ status: "fulfilled" as const, value }),
                (reason: unknown) => ({ status: "rejected" as const, reason }),
              )
            : Promise.resolve({ status: "skipped" as const }),
          needsPrice && priceQuery
            ? (
              /**
               * 개찰완료 분류의 가격을 조회한 뒤 응답을 검증한다.
               * @returns 수집 및 검증이 끝난 예정가격.
               * @throws 예정가격 요청 또는 검증에 실패할 때.
               */
              async function collectPrice() {
                // 기존 요청 형식과 상세의 실제 조회 키로 예정가격을 요청한다.
                const config = openingResultPriceRequest(key, priceQuery);
                // 예정가격 전용 메뉴로 조회하고 정상 응답을 기다린다.
                const payload = await postG2b(
                  config.path,
                  config.submission,
                  config.input,
                  request,
                  openingResultPriceMenu,
                );
                // 검증된 가격만 기존 차수별 저장 흐름으로 전달한다.
                return collectionStep("예정가격 응답 검증",
                  /**
                   * 실제 조회 키로 예정가격 응답을 검증한다.
                   * @returns 기존 저장 흐름에 전달할 예정가격 자료.
                   * @throws 응답의 필수 필드나 공고 식별자가 일치하지 않을 때.
                   */
                  function validatePrice() {
                    // 상세와 같은 공고 차수·분류의 가격만 저장에 사용한다.
                    return openingResultPriceFromResponse(payload, key, priceQuery);
                  });
              })().then(
                (value) => ({ status: "fulfilled" as const, value }),
                (reason: unknown) => ({ status: "rejected" as const, reason }),
              )
            : Promise.resolve({ status: "skipped" as const }),
          reviewPromise,
        ]);
        const failures = resultOutcome.flatMap((outcome, index) => outcome.status === "rejected"
          ? [collectionError(new Error("개찰결과 분류 조회 실패", { cause: outcome.reason }), {
              step: "개찰결과 조회", details: { "개찰 분류": missing[index].classification },
            })]
          : []);
        const reasons = [...failures];
        if (noticeOutcome.status === "rejected")
          reasons.push(new Error("개찰결과 공지사항 조회 실패", { cause: noticeOutcome.reason }));
        if (priceOutcome.status === "rejected")
          reasons.push(new Error("개찰결과 예정가격 조회 실패", { cause: priceOutcome.reason }));
        const reviewUpdates = new Map<string, OpeningResultEntry["qualificationReview"]>();
        reviewOutcome.settled.forEach((outcome, index) => {
          const { query } = reviewOutcome.targets[index];
          if (outcome.status === "fulfilled") {
            reviewUpdates.set(query.classification, outcome.value);
          } else {
            reasons.push(collectionError(new Error("적격심사결과 조회 실패", { cause: outcome.reason }), {
              step: "적격심사결과 조회", details: { "개찰 분류": query.classification },
            }));
          }
        });
        // 점검 중에는 저장을 보류하되 함께 실패한 조회도 보존한다.
        try {
          throwIfMaintenance(...resultOutcome, noticeOutcome, priceOutcome, ...reviewOutcome.settled);
        } catch {
          throw new AggregateError(reasons, "나라장터 점검으로 개찰결과 저장을 보류했습니다.");
        }
        const successes = resultOutcome.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        // 성공한 분류만 새 결과로 교체하고 실패하거나 요청하지 않은 기존 분류는 유지한다.
        const updated = [
          ...previous.filter(
            (entry) =>
              !successes.some(
                ({ query }) =>
                  query.classification === entry.query.classification,
              ),
          ),
          ...successes,
        ].map((entry) => reviewUpdates.has(entry.query.classification)
          ? { ...entry, qualificationReview: reviewUpdates.get(entry.query.classification) }
          : entry);
        // 성공한 자료만 반영하며 실패한 부가 자료는 기존 값을 유지한다.
        if (
          successes.length || reviewUpdates.size ||
          noticeOutcome.status === "fulfilled" ||
          priceOutcome.status === "fulfilled"
        ) {
          try {
            // 저장과 이력 확인에 동일한 수집 시각을 사용한다.
            const collectedAt = new Date().toISOString();
            // 최신성 조건을 통과해 실제로 저장되었는지 확인한다.
            const written = await collectionAsyncStep("저장소 개찰결과 저장", () => repository.saveOpeningResult({
              ...key,
              collectedAt,
              results: updated,
              ...(noticeOutcome.status === "fulfilled"
                ? { notice: noticeOutcome.value }
                : saved?.notice !== undefined
                  ? { notice: saved.notice }
                  : {}),
              ...(priceOutcome.status === "fulfilled"
                ? { price: priceOutcome.value }
                : saved?.price !== undefined
                  ? { price: saved.price }
                  : {}),
            }));
            // 전체 시도가 성공하면 이 개찰차수의 실제 저장을 정리 근거로 사용한다.
            if (written) recordSave({ number: key.number, collectedAt });
          } catch (error) {
            reasons.forEach(recordFailure);
            throw error;
          }
        }
        // 일반 조회 오류는 성공 자료를 저장한 뒤 모아서 전달해 부분 실패를 알린다.
        if (reasons.length) {
          throw new AggregateError(
            reasons,
            `개찰결과 ${failures.length}/${missing.length}개 분류 또는 부가 자료 수집 실패 (성공 결과는 저장됨)`,
          );
        }
      });
    },
  );
}

// 성공과 실패를 보존해 입찰공고와 개찰결과 API가 같은 조회 결과를 사용할 수 있게 한다.
export type OpeningCollectionReport = {
  targetRevisions: string[];
  succeededRevisions: string[];
  failures: { revision: string; error: unknown }[];
  // 전 페이지가 완료된 경우에만 보관할 원본 목록이다.
  list?: OpeningListEntry[];
  // 현재 공고에 제외된 분류가 없어 목록을 조회하지 않은 경우다.
  listSkipped?: true;
  // 실패 시 이전에 저장한 목록을 유지하는 데 사용한다.
  listFailed?: true;
  // 개찰차수와 무관한 공고 단위 목록 조회 오류다.
  listError?: unknown;
};

/**
 * 개찰차수별 작업을 병렬 실행하고 성공과 실패를 차수 단위로 반환한다.
 * @param groups 같은 개찰차수끼리 묶은 상세 요청 조건.
 * @param force true이면 저장된 결과도 다시 조회한다.
 * @param request 목록과 후속 상세에 공유할 익명 세션.
 * @returns 요청한 차수와 성공·실패 결과.
 */
export async function collectOpeningGroups(
  groups: Map<string, OpeningResultQuery[]>,
  force = false,
  request?: G2bRequest,
): Promise<OpeningCollectionReport> {
  const entries = [...groups];
  const settled = await Promise.allSettled(
    entries.map(([openingRevision, queries]) => {
      const { number, revision } = queries[0];
      return collectOpeningResult({ number, revision, openingRevision }, queries, force, request);
    }),
  );
  const targetRevisions = entries.map(([revision]) => revision);
  const succeededRevisions: string[] = [];
  const failures: OpeningCollectionReport["failures"] = [];
  settled.forEach((result, index) => {
    const revision = targetRevisions[index];
    if (result.status === "fulfilled") succeededRevisions.push(revision);
    else failures.push({ revision, error: result.reason });
  });
  return { targetRevisions, succeededRevisions, failures };
}

/**
 * 제외된 진행행이 있는 공고에서만 전체 분류 목록을 확보하여 상세 후보를 보완한다.
 * @param payload 공고 식별과 기본 진행현황을 읽을 상세 응답.
 * @param key 목록을 조회할 검증된 공고번호와 차수.
 * @param workProgress 기존 업무진행 요청으로 확보한 선택 행.
 * @param linkedIdentity 연계기관의 검증된 조회 키와 저장 키.
 * @param force 기존 상세가 있어도 다시 요청하는 수동 개찰 수집 여부.
 * @returns 저장 가능한 목록 원본과 개찰차수별 성공 및 오류.
 */
export async function collectNoticeOpeningResults(
  payload: Record<string, unknown>,
  key: NoticeKey,
  workProgress?: readonly unknown[],
  linkedIdentity?: LinkedOpeningIdentity,
  force = false,
): Promise<OpeningCollectionReport> {
  // 현재 공고의 제외 분류가 없으면 목록용 세션을 발급하지 않고 기존 상세를 바로 조회한다.
  if (!hasExcludedOpeningClassification(payload, workProgress, linkedIdentity)) {
    // 기존 진행현황의 상세 조회 조건과 강제 갱신 여부를 그대로 전달한다.
    const report = await collectOpeningGroups(groupOpeningResultQueries(openingResultQueries(payload, workProgress, linkedIdentity)), force);
    // 저장 단계에 이전 목록을 유지할 수 있도록 이번 요청의 생략을 알린다.
    return { ...report, listSkipped: true };
  }
  // 목록 조회 이후에도 같은 세션을 사용할 수 있도록 참조를 유지한다.
  let request: G2bRequest | undefined;
  // 완료된 페이지 전체만 호출자에게 전달한다.
  let list: OpeningListEntry[];
  try {
    // 공고 식별 검증 이후에 목록과 상세가 공유할 세션을 발급한다.
    request = await createG2bSession();
    // 연계기관은 외부 API에 자체번호와 원본 차수를 전달한다.
    list = await fetchOpeningResultList(linkedIdentity?.source ?? key, request);
  } catch (error) {
    // 목록 조회 중 점검이 확인되면 후속 외부 요청을 시작하지 않는다.
    if (findMaintenance(error)) return { targetRevisions: [], succeededRevisions: [], failures: [], listFailed: true, listError: error };
    // 목록 오류와 독립적인 기존 상세 수집은 계속 진행한다.
    const fallback = await collectOpeningGroups(groupOpeningResultQueries(openingResultQueries(payload, workProgress, linkedIdentity)), force, request);
    // 이전 목록을 유지하고 실패 원인을 기록할 수 있도록 호출자에게 전달한다.
    return { ...fallback, listFailed: true, listError: error };
  }
  // 진행현황과 목록의 개찰차수·분류를 대조할 색인이다.
  const listed = new Map(list.map((entry) => [
    `${String(entry.raw.bidPrgrsOrd).padStart(3, "0")}/${entry.raw.bidClsfNo}`, entry,
  ]));
  // 목록에서 확인한 제외 행과 진행현황에 없던 분류를 상세 대상에 포함한다.
  const queries = openingResultQueries(payload, workProgress, linkedIdentity, listed);
  // 실제 상세 조회 후보로 확인된 목록 행만 강원랜드 예외 판정에 전달한다.
  const matchingEntries = queries.flatMap(({ openingRevision, classification }) => {
    // 상세 요청과 동일한 개찰차수 및 분류가 있는 목록 행을 찾는다.
    const entry = listed.get(`${openingRevision}/${classification}`);
    // 목록에서 확인된 행만 원본 보존 방식의 분류 보정에 사용한다.
    return entry ? [entry] : [];
  });
  // 상세 요청용 보정과 보류 상태만 원본 목록과 별도로 기록한다.
  const failures = await resolveGangwonOpeningClassifications(matchingEntries, request);
  // 예외 조회에서 점검이 확인되면 상세 작업의 추가 요청을 중단한다.
  if (failures.some(({ error }) => findMaintenance(error))) return { targetRevisions: [], succeededRevisions: [], failures, list };
  // 강원랜드 보정 오류가 난 상세만 보류하고 제목과 목록은 저장한다.
  const targets = new Map<string, OpeningResultQuery>();
  for (const query of queries) {
    // 보정은 같은 개찰차수와 원본 분류에서만 가져온다.
    const entry = listed.get(`${query.openingRevision}/${query.classification}`);
    // 보정 실패 요청은 잘못된 분류의 상세로 연결될 수 있어 보류한다.
    if (entry?.detailUnavailable) continue;
    // 보정 후 같은 분류를 가리키는 요청은 한 번만 실행한다.
    const classification = entry?.detailClassification ?? query.classification;
    targets.set(`${query.openingRevision}/${classification}`, { ...query, classification });
  }
  // 기존 상세 수집 규칙으로 차수별 결과를 저장한다.
  const report = await collectOpeningGroups(groupOpeningResultQueries([...targets.values()]), force, request);
  // 목록은 상세의 부분 실패와 관계없이 별도 완성본으로 전달한다.
  return { ...report, list, failures: [...failures, ...report.failures] };
}
