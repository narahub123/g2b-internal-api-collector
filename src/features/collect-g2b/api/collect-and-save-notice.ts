import { getG2bDatabase, getG2bRepository } from "@/server/g2b/repository";
import { registerEarlyNoticeAttachments, selectAutomaticAttachmentCandidates,
  type AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";
import { readAttachmentExtractionSettings } from "@/server/g2b/repository/attachment-extraction-settings";
import type { AttachmentExtractionSettingsValue } from "@/shared/model/g2b/attachment-extraction-settings";
import { mergeNoticeEvaluation } from "@/entities/notice/model/notice-evaluation";
import { mergeNoticeBaseAmount } from "@/entities/notice/model/base-amount";
import { mergeNoticePosts, noticePostRecord } from "@/entities/notice/model/notice-posts";
import { etcNoticeDetail, finalRfpAttachmentGroup, noticeAttachmentGroup, noticeDetail, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import { assignmentResultKey, proposalRfp } from "@/entities/notice/model/proposal-evaluation";
import { getRelatedNoticeKeys } from "@/entities/notice/model/notice-display";
import type { Notice } from "@/entities/notice/model/types";
import type { LegalDistrictLookup } from "@/entities/notice/model/duty-legal-districts";
import { getNoticeOrderPlanNumber, orderPlanNoticeReferences } from "@/entities/order-plan/model/order-plan";
import { attachmentGroup } from "@/shared/model/g2b/g2b-attachments";
import { buildAttachmentRegistrationCandidates } from "@/features/download-g2b-attachment/server/attachment-catalog";
import { trackCollectionAttempt, trackCollectionLookup } from "./collection-attempt";
import type { NoticeJob, NoticeJobOutcome, NoticeQueueInput } from "@/server/g2b/repository/notice-queue-types";
import { collectNotice, NoticeCollectionDeferred } from "./notices";
import { collectionError, collectionAsyncStep, collectionStep, describeCollectionError } from "@/shared/api/g2b/collection-diagnostic";
import { findMaintenance } from "@/shared/api/g2b/g2b-maintenance";

/**
 * 공고를 수집하면서 확인된 첨부를 전달하고 부분 실패 자료를 기존 원본과 병합해 저장한다.
 * @param input 수집할 공고 식별 정보.
 * @param jobId 수집 이력을 연결할 큐 작업 번호.
 * @param onPartialFailure 재시도 판단에 사용할 부분 실패 기록 함수.
 * @param publishAttachments 공고 원본 저장 전 확정한 첨부를 등록하는 선택 함수.
 * @param legalDistricts 워커에서 초기화한 지역의무공동도급 보완 조회표.
 * @returns 저장한 공고 원본, 개찰 결과 및 원본 갱신 여부.
 * @throws 필수 상세 조회나 공고 저장에 실패한 경우.
 */
function saveCollectedNotice(input: NoticeQueueInput, jobId: number, onPartialFailure: (error: unknown) => void,
  publishAttachments?: (files: readonly AttachmentRegistrationCandidate[]) => Promise<void>, legalDistricts?: LegalDistrictLookup) {
  const { number, revision, methodCode } = input;
  return trackCollectionAttempt({ section: "notices", number, revision, methodCode }, async (recordFailure, recordSave, _recordAttachments, recordWarning) => {
    // 첨부 등록을 수집 과정에 연결하고 원본 병합은 전체 조회가 끝난 뒤 수행한다.
    const { notice, openingReport, assignmentFailed } = await collectNotice({ number, revision }, methodCode, recordFailure, input.lookup, publishAttachments, recordWarning, input.opening);
    const repository = getG2bRepository();
    const documents = notice.documents;
    const isEtc = Boolean(etcNoticeDetail(notice.payload));
    const isPrivate = Boolean(privateNoticeResult(notice.payload));
    const missingPrivatePosts = isPrivate && revision !== "000" && (!notice.privatePosts ||
      notice.privatePosts.details.some((entry) => !entry || (!entry.attachments &&
        attachmentGroup(noticePostRecord(noticePostRecord(entry.raw.result).noceMap).untyAtchFileNo))));
    const missingPrivateCodes = isPrivate && !notice.privateCodeNames;
    const missingPosts = !documents?.mas && !isEtc && !isPrivate && (!notice.posts || notice.posts.entries.some((post) => !post.body ||
      (!post.attachments && attachmentGroup(noticePostRecord(post.detail?.dlPstM).untyAtchFileNo))));
    const missingBaseAmount = notice.baseAmount && (notice.baseAmount.unavailable?.length ||
      notice.baseAmount.posts?.entries.some((post) => !post.body ||
        (!post.attachments && attachmentGroup(noticePostRecord(post.detail?.dlPstM).untyAtchFileNo))));
    // 독립 평가표와 제안요청정보 내부 평가표의 조회 실패를 확인한다.
    const evaluation = documents?.evaluation;
    const evaluationFailed = evaluation?.resultFailed || evaluation?.stages.some(({ sheets }) => sheets.some(({ failed }) => failed));

    const proposalSheets = documents?.proposal?.evaluationSheets;
    const proposalEvaluationFailed = Array.isArray(proposalSheets) &&
      proposalSheets.some((sheet) => sheet?.failed === true);

    if (assignmentFailed || evaluationFailed || proposalEvaluationFailed || documents?.masSpecificationFailed || documents?.openingListFailed || openingReport.listSkipped || documents?.unavailable?.length || missingPosts || missingBaseAmount || missingPrivatePosts || missingPrivateCodes ||
        notice.contractRequests === undefined || notice.contracts === undefined) {
      // 일시적인 문서 조회 실패 때문에 이전에 저장한 원본 목록을 잃지 않도록 한다.
      const previous = await collectionAsyncStep("저장소 이전 공고 조회", () =>
        repository.findUsableNotice(input));

      // 현재 조회 및 공개 조건이 유지된 실패 항목만 동일 공고의 이전 평가 원본으로 보완한다.
      if (evaluation && evaluationFailed) mergeNoticeEvaluation(evaluation, previous?.documents?.evaluation);

      if (documents) {
        // 목록을 조회하지 않았거나 중간에 실패하면 직전 완성본을 보존한다.
        if (documents.openingListFailed || openingReport.listSkipped)
          documents.openingList = previous?.documents?.openingList;
        const savedProposal = previous?.documents?.proposal;

        // 동일한 제안요청의 조회 실패 평가표만 이전 성공 원본으로 보완한다.
        const savedProposalSheets = savedProposal?.evaluationSheets;

        if (
          proposalEvaluationFailed &&
          Array.isArray(proposalSheets) &&
          Array.isArray(savedProposalSheets)
        ) {
          const current = proposalRfp(documents.proposal);
          const saved = proposalRfp(savedProposal);

          // 제안요청 번호와 차수가 모두 일치할 때만 이전 평가표를 재사용한다.
          if (
            current.rfpNo &&
            current.rfpNo === saved.rfpNo &&
            current.rfpOrd != null &&
            /^\d{1,3}$/.test(String(current.rfpOrd)) &&
            /^\d{1,3}$/.test(String(saved.rfpOrd)) &&
            Number(current.rfpOrd) === Number(saved.rfpOrd)
          ) {
            for (const sheet of proposalSheets) {
              if (sheet?.failed !== true) continue;

              const savedSheet = savedProposalSheets.find(
                (entry) =>
                  entry?.code === sheet.code &&
                  Array.isArray(entry?.detail?.dlEvstInfoL),
              );

              if (savedSheet) {
                sheet.detail = savedSheet.detail;
              }
            }
          }
        }

        // 배정요청만 실패하면 같은 제안요청 번호·차수의 이전 성공 배열을 새 원본에 병합한다.
        if (assignmentFailed && documents.proposal && Array.isArray(savedProposal?.[assignmentResultKey])) {
          const current = proposalRfp(documents.proposal);
          const saved = proposalRfp(savedProposal);
          if (current.rfpNo && current.rfpNo === saved.rfpNo && current.rfpOrd != null &&
              /^\d{1,3}$/.test(String(current.rfpOrd)) && /^\d{1,3}$/.test(String(saved.rfpOrd)) &&
              Number(current.rfpOrd) === Number(saved.rfpOrd)) {
            documents.proposal[assignmentResultKey] = savedProposal[assignmentResultKey];
          }
        }
        // MAS 규격 목록의 부분 실패 시 동일한 그룹에 속한 이전 성공 응답만 유지한다.
        if (documents.masSpecificationFailed && previous?.documents?.mas) {
          // 현재 그룹과 저장된 그룹이 같을 때만 이전 첨부를 복구한다.
          const group = attachmentGroup(noticeDetail(notice.payload).pbancSpecUntyAtchFileNo);
          // 정정으로 새 그룹이 발급된 경우 이전 문서를 연결하지 않는다.
          if (group && group === attachmentGroup(noticeDetail(previous.payload).pbancSpecUntyAtchFileNo)) {
            // 실패 표시는 유지하고 확인된 이전 목록을 표시한다.
            documents.masSpecifications = previous.documents.masSpecifications;
          }
        }
        for (const kind of documents.unavailable ?? []) {
          // 교부 변경이나 철회 뒤에는 이전 공고의 첨부 목록을 복구하지 않는다.
          if (kind === "finalRfpAttachments") {
            // 기존 저장본에서도 현재와 같은 교부 그룹이 유효해야 실패한 목록을 보완한다.
            const group = finalRfpAttachmentGroup(notice.payload);
            if (!previous || !group || group !== finalRfpAttachmentGroup(previous.payload)) continue;
          }
          // 같은 규격서 그룹의 원본 목록만 부분 실패 시 유지한다.
          if (kind === "construction-specifications") {
            // 공고 정정 등으로 첨부 그룹이 변경되면 이전 문서를 새 공고에 연결하지 않는다.
            const group = attachmentGroup(noticeDetail(notice.payload).pbancSpecUntyAtchFileNo);
            if (documents.construction && previous && group &&
                group === attachmentGroup(noticeDetail(previous.payload).pbancSpecUntyAtchFileNo)) {
              documents.construction.specifications = previous.documents?.construction?.specifications;
            }
            // 공사 규격서는 문서 목록 속성 아래에 따로 저장한다.
            continue;
          }
          // 전용 카탈로그·비축 등을 다시 수집할 때도 같은 첨부 그룹의 기존 파일만 유지한다.
          if ((isEtc || isPrivate || documents.catalog || documents.reserve || documents.mas) && kind === "attachments") {
            const group = noticeAttachmentGroup(notice.payload);
            if (!previous || !group || group !== noticeAttachmentGroup(previous.payload)) continue;
          }
          documents[kind] = previous?.documents?.[kind];
        }
      }
      notice.contractRequests ??= previous?.contractRequests;
      notice.contracts ??= previous?.contracts;
      if (previous && privateNoticeResult(previous.payload)) {
        notice.privateCodeNames ??= previous.privateCodeNames;
        const savedPosts = previous.privatePosts;
        if (missingPrivatePosts && savedPosts) {
          if (!notice.privatePosts) {
            notice.privatePosts = savedPosts;
          } else {
            const list = noticePostRecord(notice.privatePosts.list.result).noceList;
            const savedList = noticePostRecord(savedPosts.list.result).noceList;
            if (Array.isArray(list) && Array.isArray(savedList)) {
              for (const [index, item] of list.entries()) {
                const row = noticePostRecord(item);
                if (!row.bbsNo || !row.pstNo) continue;
                const match = savedList.findIndex((item) => {
                  const saved = noticePostRecord(item);
                  return saved.bbsNo === row.bbsNo && String(saved.pstNo) === String(row.pstNo) &&
                    saved.odn3ColCn === row.odn3ColCn;
                });
                const entry = notice.privatePosts.details[index];
                const saved = savedPosts.details[match];
                if (!entry) {
                  notice.privatePosts.details[index] = saved;
                } else if (!entry.attachments && saved?.attachments) {
                  const currentMap = noticePostRecord(noticePostRecord(entry.raw.result).noceMap);
                  const savedMap = noticePostRecord(noticePostRecord(saved.raw.result).noceMap);
                  const group = attachmentGroup(currentMap.untyAtchFileNo);
                  if (group && group === savedMap.untyAtchFileNo) entry.attachments = saved.attachments;
                }
              }
            }
          }
        }
      }
      if (!documents?.mas && !isEtc && !isPrivate) notice.posts = mergeNoticePosts(notice.posts, previous?.posts);
      if (missingBaseAmount && notice.baseAmount && previous?.baseAmount) {
        notice.baseAmount = mergeNoticeBaseAmount(notice.baseAmount, previous.baseAmount);
      }
    }
    // 공고 응답에서 확인한 개찰차수와 워커의 지역 보완 조회표를 원본 저장에 전달한다.
    const written = await repository.save(notice, openingReport.targetRevisions, legalDistricts).catch((error: unknown) => {
      throw collectionError(error, { step: "저장소 공고 저장" });
    });
    // 공고 워커 완료 시 이 시도가 저장한 원본과 대조할 정보를 전달한다.
    if (written) recordSave({ number: notice.number, collectedAt: notice.collectedAt });
    // 정상 빈 목록도 조회 완료이며 목록 조회 대상이 아닌 공고만 기존 상세 없음 오류를 유지한다.
    if (input.opening && !openingReport.targetRevisions.length && openingReport.list === undefined) {
      recordFailure(new Error("조회할 개찰결과 상세를 찾을 수 없습니다."));
    }
    // 저장 경합 여부를 전달해 첨부를 실제 저장된 원본 기준으로 고른다.
    return { notice, openingReport, written };
  }, { id: jobId, onPartialFailure });
}

/**
 * 저장된 발주계획의 원본 공고 참조를 일반 탐색 입력으로 변환한다.
 * @throws 저장된 발주계획을 읽지 못한 경우.
 */
export async function relatedPlanInputs(number: string): Promise<NoticeQueueInput[]> {
  const plan = await getG2bRepository().findOrderPlan(number);
  return plan ? orderPlanNoticeReferences(plan).map((key) => ({ ...key, methodCode: "" })) : [];
}

async function relatedInputs(notice: Notice): Promise<NoticeQueueInput[]> {
  const references = getRelatedNoticeKeys(notice.payload).map((key) => ({ ...key, methodCode: "" }));
  if (notice.orderPlanStatus) return references;
  const planNumber = notice.orderPlanNumber ?? getNoticeOrderPlanNumber(notice.payload);
  return planNumber ? [...references, ...await relatedPlanInputs(planNumber)] : references;
}

/**
 * 선점된 공고 하나를 처리한다. 일반 탐색의 첫 시도는 저장된 정상 상세를 재사용한다.
 * 부분 실패에도 저장된 자료와 개찰차수 보고서를 보존하여 같은 작업에서 다시 시도할 수 있게 한다.
 * @param job 선점된 공고 큐 작업.
 * @param attachmentToken 조기 등록 시 검증할 공고 워커 실행권 토큰.
 * @param legalDistricts 새로 수집한 공고의 지역의무공동도급 누락값을 채울 선택 조회표.
 * @returns 수집 성공, 부분 실패 또는 점검에 따른 큐 결과.
 */
export async function executeNoticeJob({ id, input, force, executions }: NoticeJob, attachmentToken?: string,
  legalDistricts?: LegalDistrictLookup): Promise<NoticeJobOutcome> {
  const repository = getG2bRepository();
  let partial: unknown;
  try {
    const target = { section: "notices" as const, number: input.number, revision: input.revision, methodCode: input.methodCode };
    const saved = !force && executions === 1 ? await trackCollectionLookup(target, "관련공고", () => repository.findUsableNotice(input), id) : null;
    // PostgreSQL에서 공고 실행권을 넘긴 경우에만 조기 등록하며 기존 저장본 재사용은 최종 등록을 사용한다.
    const db = attachmentToken && !saved ? getG2bDatabase() : undefined;
    // 이번 수집 시도에서 DB가 실제 삽입하거나 보완한 파일만 기억한다.
    const confirmedAttachmentIds = new Set<string>();
    // 공고서 쌍의 조기·완료 판정에 같은 설정을 사용한다.
    let noticePairSettings: AttachmentExtractionSettingsValue | undefined;
    /**
     * 조기 등록을 마친 파일을 최종 등록 대상에서 제외할 수 있도록 기록한다.
     * @param files 수집 도중 다운로드 조건을 확정한 파일 후보.
     * @throws 등록에 실패하면 조기 수집 오류 처리로 전달한다.
     */
    const publish = db?.dialect === "postgres" && attachmentToken
      ? async (files: readonly AttachmentRegistrationCandidate[]) => {
        // 응답 오류나 미확정 후보는 완료 등록에서 다시 평가된다.
        const hasNoticePair = files.some(({ noticePairId }) => !!noticePairId);
        if (hasNoticePair) noticePairSettings ??= await readAttachmentExtractionSettings(db);
        const ids = await registerEarlyNoticeAttachments(db, attachmentToken, files,
          hasNoticePair ? noticePairSettings : undefined);
        for (const id of ids) confirmedAttachmentIds.add(id);
      }
      : undefined;
    // 새로 수집할 때만 워커 조회표를 사용해 저장하고 기존 원본을 재사용할 때는 다시 쓰지 않는다.
    const collected = saved ? undefined : await saveCollectedNotice(input, id, (error) => { partial = error; }, publish, legalDistricts);
    const notice = saved ?? collected.notice;
    const report = collected?.openingReport;
    const result = {
      noticeSaved: true,
      title: notice.title,
      targetRevisions: report?.targetRevisions ?? [],
      succeededRevisions: report?.succeededRevisions ?? [],
      failedRevisions: report?.failures.map(({ revision }) => revision) ?? [],
    };
    const related = await relatedInputs(notice);
    const openingFailure = report?.failures[0]?.error;
    // 정상적으로 빈 목록을 저장한 수동 수집은 재시도 대상으로 분류하지 않는다.
    if (partial || openingFailure || (input.opening && !result.targetRevisions.length && report?.list === undefined)) {
      const error = partial || openingFailure ? describeCollectionError(partial ?? openingFailure).message : "조회할 개찰결과 상세를 찾을 수 없습니다.";
      return { kind: "failure", error, result, related };
    }
    // 이미 확보한 저장본을 사용하고 최신 저장 경합으로 갱신을 건너뛴 경우에만 다시 읽는다.
    const attachmentSource = saved || collected?.written ? notice : await repository.find(input);
    // 쌍을 먼저 확정해야 이미 등록된 상대를 제외하면서 남은 파일을 단독 후보로 오인하지 않는다.
    const candidates = attachmentSource ? buildAttachmentRegistrationCandidates({ section: "notices", record: attachmentSource }) : [];
    const selected = noticePairSettings ? [
      ...candidates.filter(({ noticePairId }) => !noticePairId),
      ...selectAutomaticAttachmentCandidates(candidates.filter(({ noticePairId }) => !!noticePairId), noticePairSettings),
    ] : candidates;
    const attachmentCandidates = selected.filter(({ file }) => !confirmedAttachmentIds.has(file.id));
    // 후보는 결과 JSON과 별도로 완료 트랜잭션에 전달한다.
    return { kind: "success", result, related, attachmentCandidates };
  } catch (error) {
    const maintenance = findMaintenance(error);
    const report = error instanceof NoticeCollectionDeferred ? error.openingReport : undefined;
    const result = {
      noticeSaved: Boolean(await repository.find(input).catch(() => null)),
      targetRevisions: report?.targetRevisions ?? [],
      succeededRevisions: report?.succeededRevisions ?? [],
      failedRevisions: report?.failures.map(({ revision }) => revision) ?? [],
    };
    return maintenance ? { kind: "maintenance", error: maintenance.message, result } :
      { kind: "failure", error: describeCollectionError(error).message, result };
  }
}
