import { collectionAsyncStep, collectionStep, collectionError } from "@/shared/api/g2b/collection-diagnostic";
import { getG2bRepository, waitForNoticeLookupConnection } from "@/server/g2b/repository";
import {
  groupOpeningResultQueries,
  openingResultQueries,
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
 * @throws 점검 확인 시 G2bMaintenanceError, 일반 부가 조회 실패 시 AggregateError.
 * 세션 발급이나 저장소 접근이 실패하면 해당 오류를 전달한다.
 */
export async function collectOpeningResult(
  key: OpeningResultKey,
  queries: OpeningResultQuery[],
  force = false,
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
        const request = await createG2bSession();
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
};

/**
 * 개찰차수별 작업을 병렬 실행하고 성공과 실패를 차수 단위로 반환한다.
 * @param force true이면 저장된 결과도 다시 조회한다.
 */
export async function collectOpeningGroups(
  groups: Map<string, OpeningResultQuery[]>,
  force = false,
): Promise<OpeningCollectionReport> {
  const entries = [...groups];
  const settled = await Promise.allSettled(
    entries.map(([openingRevision, queries]) => {
      const { number, revision } = queries[0];
      return collectOpeningResult({ number, revision, openingRevision }, queries, force);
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
 * 공고 원본에서 개찰 조회 조건을 생성하고 아직 필요한 결과를 수집한다.
 * @param payload 공고 식별과 기본 진행현황을 읽을 상세 응답.
 * @param workProgress 기존 업무진행 요청으로 확보한 행. 재사용 유형에서 조회 실패 시 빈 배열을 전달한다.
 * @param linkedIdentity 연계기관의 검증된 조회 키와 저장 키.
 * @returns 개찰차수별 결과. 공고 저장 여부는 호출자가 결정한다.
 */
export function collectNoticeOpeningResults(
  payload: Record<string, unknown>,
  workProgress?: readonly unknown[],
  linkedIdentity?: LinkedOpeningIdentity,
) {
  // 기존 조회 조건과 차수별 중복 방지 흐름에 상세 또는 업무진행 행을 넘긴다.
  return collectOpeningGroups(groupOpeningResultQueries(openingResultQueries(payload, workProgress, linkedIdentity)));
}
