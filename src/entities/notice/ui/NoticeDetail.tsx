import type { OpeningResult } from "@/entities/opening-result/model/opening-result";
import { PaginatedOpeningResultTable } from "@/entities/opening-result/ui/PaginatedOpeningResultTable";
import type { ReactNode } from "react";
import { decodeHTMLStrict } from "entities";
import Link from "next/link";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { orderPlanUnavailableMessage, orderPlanUnprocessableStatus } from "@/shared/config/g2b-order-plan";
import { priorSpecUnavailableMessage, priorSpecUnavailableStatus } from "@/shared/config/g2b-prior-spec";
import { Accordion } from "@/shared/ui/accordion";
import { Button } from "@/shared/ui/button";
import { evaluationContent, evaluationFields } from "./NoticeEvaluationFields";
import { competitiveEvaluationEnabled } from "../model/notice-evaluation";
import { InlineAccordion } from "@/shared/ui/inline-accordion";
import { BidWritingProgram } from "@/features/bid-writing-program/BidWritingProgram";
import { NoticePostsSection } from "./NoticePostsSection";
import type { AttachmentPreviewLookup } from "@/shared/model/g2b/attachment-extraction";
import { AttachmentTable } from "@/shared/ui/g2b/AttachmentTable";
import { AttachmentLink } from "@/shared/ui/g2b/AttachmentLink";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import { DetailTitle } from "@/shared/ui/g2b/DetailTitle";
import { LinkedInstitutionBadge } from "./LinkedInstitutionBadge";
import { DetailInterest } from "@/features/g2b-interest/DetailInterest";
import { resolveG2bBusinessBadge } from "@/shared/lib/g2b/g2b-business";
import { NoticeValue } from "./NoticeValue";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { table } from "../model/notice-display";
import { getMasItemTables } from "../model/mas-notice-display";
import { NoticeTable } from "./NoticeTable";
import { OpeningResultDisclosure, OpeningResultDisclosureButton } from "./OpeningResultDisclosure";
import { NoticeConditionalGuidance } from "./NoticeConditionalGuidance";
import { BaseAmountDisclosure, BaseAmountPanel } from "./BaseAmountDisclosure";
import { BaseAmountDetail } from "./BaseAmountDetail";
import {
  displayValue,
  finalRfpAttachmentSectionTitle,
  record,
  getNoticeAttachmentFiles,
  getNoticeProposalFiles,
  getNoticeDisplay,
  getPrivateRelatedNoticeReferences,
  movedNoticeRelationSection,
  relatedNoticeSectionTitle,
} from "../model/notice-display";
import { getPrivateNoticeAttachmentFiles, getPrivateNoticeDisplay } from "../model/private-notice-display";
import { assignmentResultKey, proposalEvaluationVisibility, proposalRfp, usesGeneralProposalDisplay } from "../model/proposal-evaluation";
import type { Notice } from "../model/types";
import { etcNoticeDetail, finalRfpAttachmentGroup, getNoticeOriginalHref, getNoticeTitleHighlights, isMockNotice, noticeAttachmentGroup, noticeDetail, originalNoticeHref, originalPrivateRelatedNoticeHref, privateNoticeResult } from "../model/notice-detail";
import type { NumberWithRevision } from "@/shared/lib/g2b/revision-route";
import { renderNoticeHtml } from "../lib/notice-html";
import { privateNoticePostRows, visibleNoticePostRows } from "../model/notice-posts";
import type { InlineNoticeTable, NoticeGuidanceLine } from "../model/notice-inline-display";
import { NoticeGuidance } from "./NoticeGuidance";

// 입찰진행정보 표 아래에 원본 순서대로 표시하는 공통 안내와 글자색이다.
const bidScheduleGuidance = [
  {
    text: "입찰진행정보의 순번은 통상적인 업무처리 순서에 따라 설정되어 있으므로 실제 시작 및 종료일시에 따라 입찰업무를 진행하여야 합니다.",
    className: "text-destructive",
  },
  {
    text: "보증서 접수마감일시를 입력하지 않은 경우에는, 입찰서 접수마감일 전일 18시까지 제출이 가능합니다. (단, 입찰보증금지급각서로 대체하는 경우 보증금이 면제됩니다.)",
    className: "text-blue-600 dark:text-blue-400",
  },
  {
    text: "※ 입찰보증금 납부대상자(입찰공고문 참조)는 반드시 납부해야 하며, 미납 시 입찰무효로 처리됩니다.",
    className: "text-destructive",
  },
];

/**
 * 공고 본문으로 출력할 문자열에 읽을 수 있는 내용이 있는지 확인한다.
 * HTML은 화면과 같은 정책으로 정제한 뒤 태그와 공백만 남은 경우를 제외한다.
 * @param value 표시 모델이 제공한 필드값, 표 셀 또는 안내 문구.
 * @param plainText 링크 등에서 태그를 문자 그대로 표시하면 참.
 * @returns 화면에서 읽을 수 있는 내용이 있으면 참.
 */
function hasNoticeContent(value: string | undefined, plainText = false) {
  // 값이 없는 셀은 섹션 본문을 구성하지 않는다.
  if (value === undefined) return false;
  // 일반 텍스트와 정제된 HTML의 텍스트를 구분해 원본의 문자 표기를 보존한다.
  const html = plainText ? null : renderNoticeHtml(value);
  // 엔티티를 해석한 뒤 공백과 보이지 않는 구분 문자만 남았는지 확인한다.
  return /[^\s\u200b\u200c\u200d]/u.test(decodeHTMLStrict(html === null ? value : html.replace(/<[^>]*>/g, "")));
}

// 섹션 본문 판정과 렌더링에서 함께 사용하는 필드 데이터다.
type NoticeDetailField = {
  /** 표시값 아래에 빨간색으로 표시하는 안내 문구다. */
  guidanceBelow?: string;
  /** 화면에 표시할 필드 이름이다. */
  label?: string;
  /** 단일 표시값 또는 펼침 상세의 요약이다. */
  value: string;
  /** 표시값 뒤에 빨간색으로 표시하는 안내 문구다. */
  guidance?: string;
  /** 문단과 부분별 서식을 적용하는 안내 문구다. */
  guidanceLines?: NoticeGuidanceLine[];
  /** 최종제안요청서 교부 안내에서 입찰무효 자료 버튼을 함께 표시한다. */
  bidInvalidityGuide?: boolean;
  /** 표시값에 연결할 주소다. */
  href?: string;
  /** 표시값의 주소를 새 탭으로 열어야 하는 필드에만 설정한다. */
  openInNewTab?: boolean;
  /** 공고 유형의 표시 조건에서 필드를 제외할 때 거짓이다. */
  visible?: boolean;
  /** 여러 값을 목록으로 표시할 때 사용하는 항목이다. */
  items?: readonly string[];
  /** 펼쳤을 때 표시하는 하위 항목의 라벨, 값, 선택적 링크다. */
  details?: readonly { label: string; value: string; href?: string }[];
  /** 본문을 펼치는 버튼의 표시명이다. */
  accordionTitle?: string;
  /** 현재 공사 공고에서 자료실 프로그램을 수동으로 조회하는 필드다. */
  bidWritingProgram?: boolean;
  //** 공고일반, 시설대여(리스)공고상세 및 MAS 구매공고에서 상단 제목과 같은 상태 문구를 표시하는 원본 공고명이다. */
  noticeTitle?: boolean;
  /** 참가조회 버튼을 값 옆에 둘 수 있는 원본 현장설명일시 필드다. */
  briefingDateTime?: boolean;
  /** 업종제한사항 한 필드 안에서 독립적으로 펼치는 유형별 표다. */
  inlineTables?: readonly InlineNoticeTable[];
  /** 기존 라벨·값 배치의 값 영역에 출력하는 평가 아코디언이다. */
  content?: ReactNode;
};

/**
 * 최종 본문에 표시할 필드와 하위 항목을 원래 순서대로 준비한다.
 * @param field 공고 유형별 변환을 거친 필드와 선택적 하위 내용.
 * @returns 표시할 필드 배열. 표시할 내용이 없으면 빈 배열.
 */
function visibleNoticeField(field: NoticeDetailField): NoticeDetailField[] {
  // 원본 표시 조건에 따라 숨기는 필드는 하위 내용이 있더라도 제외한다.
  if (field.visible === false) return [];
  // 표, 안내 문구, 다운로드 버튼 또는 별도 본문이 있으면 단일 표시값이 비어 있어도 표시한다.
  if (field.inlineTables?.length || field.guidanceLines?.length || field.bidInvalidityGuide || field.content) return [field];
  // 펼침 상세는 실제 요약이나 하위 항목 중 하나라도 표시할 수 있어야 한다.
  if (field.details) {
    // 빈 하위 항목은 라벨까지 함께 제거할 수 있도록 표시 배열에서 제외한다.
    const details = field.details.filter(({ value, href }) => hasNoticeContent(value, Boolean(href)));
    // 고정 열기 문구는 필드 자체의 값으로 세지 않는다.
    const hasSummary = field.value !== "상세보기" && hasNoticeContent(field.value, true);
    // 상세가 남고 요약이 비어 있으면 펼칠 수 있도록 기존 열기 문구를 사용한다.
    return hasSummary || details.length
      ? [{ ...field, details, value: hasSummary ? field.value : "상세보기" }]
      : [];
  }
  // 링크가 있는 필드는 현재 렌더링 순서에 따라 목록 대신 단일 값을 표시한다.
  if (field.items && !field.href) {
    // 표시값이 없는 목록 항목을 빼고, 목록 전체가 비면 필드도 제외한다.
    const items = field.items.filter((item) => hasNoticeContent(item, true));
    // 렌더링에는 검사를 통과한 항목만 전달한다.
    return items.length ? [{ ...field, items }] : [];
  }
  // 단일 값이나 안내 문구가 실제로 표시될 때만 라벨과 함께 렌더링한다.
    return hasNoticeContent(field.value, Boolean(field.href)) || hasNoticeContent(field.guidance) ? [field] : [];
}

/**
 * 표시 모델이 구성한 행에서 본문으로 읽을 수 있는 셀을 찾는다.
 * @param table 화면에 전달할 행·셀과 기존 순번으로 유지되는 행의 상태.
 * @returns 표시할 셀 값이나 기존 순번으로 유지할 행이 있으면 참.
 */
function hasNoticeTableContent(table: { rows: { value?: string; href?: string }[][]; hasSequenceContent?: boolean }) {
  // 기존 순번만으로 유지하던 행과 실제 셀 값이 있는 표를 표시한다.
  return Boolean(table.hasSequenceContent) ||
    table.rows.some((row) => row.some(({ value, href }) => hasNoticeContent(value, Boolean(href))));
}

/**
 * 같은 업무 목록에 들어갈 번호와 차수를 한 번씩 남긴다.
 * @param entries 한 종류의 업무 식별자 또는 그 식별자를 가진 표시 항목.
 * @returns 첫 항목의 순서와 원본 표시 데이터를 보존한 목록.
 */
function uniqueRelationEntries<T extends NumberWithRevision>(entries: readonly T[]) {
  // 같은 번호의 다른 차수를 구분하고 같은 차수의 자리수 차이는 통합한다.
  const seen = new Set<string>();
  // 원본에서 처음 나타난 값을 표시하고 이후의 같은 식별자는 제외한다.
  return entries.filter(({ number, revision }) => {
    // 숫자 차수만 정규화하고 업무별로 의미가 있는 다른 값은 보존한다.
    const identity = JSON.stringify([number, /^\d{1,3}$/.test(revision) ? revision.padStart(3, "0") : revision]);
    // 이미 확보한 식별자는 렌더링과 상세 조회에서 제외한다.
    if (seen.has(identity)) return false;
    // 다음 항목부터 중복을 판정할 수 있게 현재 식별자를 기록한다.
    seen.add(identity);
    // 처음 나온 항목을 기존 순서에 남긴다.
    return true;
  });
}

/**
 * 연관정보를 화면에 표시되는 기준 섹션 앞에 삽입한다.
 * @param sections 빈 섹션을 제외하고 실제로 표시할 상세 목록.
 * @param applyPlacement 일반용역 외자를 제외한 공고의 공통 배치 적용 여부.
 * @returns 연관정보 위치를 조정한 표시 목록 또는 기존 표시 목록.
 */
function placeNoticeRelations<T extends { title: string }>(sections: T[], applyPlacement: boolean) {
  // 일반용역 외자의 기존 표시 순서를 유지한다.
  if (!applyPlacement) return sections;
  // 기존 상세와 전용 상세에서 실제로 표시하는 연관정보를 같은 제목으로 찾는다.
  const relations = sections.find(({ title }) => title === relatedNoticeSectionTitle);
  // 표시할 연관정보가 없으면 기존 순서로 반환한다.
  if (!relations) return sections;
  // 항목 자체를 분리한 뒤 다른 섹션의 순서를 보존한다.
  const body = sections.filter((section) => section !== relations);
  // 원본의 띄어쓰기와 관계없이 구매대상물품을 첨부파일보다 우선한다.
  const items = body.findIndex(({ title }) => title === "구매대상물품" || title === "구매 대상물품");
  // 구매대상물품이 없을 때만 첨부파일 섹션 이름을 확인한다.
  const anchor = items >= 0 ? items : body.findIndex(({ title }) => title === "파일첨부" || title === "첨부파일" || title === "경쟁적대화-첨부파일");
  // 표시 중인 기준 섹션이 둘 다 없으면 본문의 맨 끝에 배치한다.
  body.splice(anchor < 0 ? body.length : anchor, 0, relations);
  // 아코디언 렌더링과 기본 펼침 상태에서 같은 순서를 사용한다.
  return body;
}

/**
 * 수집한 입찰공고의 상세 정보, 관련 자료 및 원본 페이지 이동 기능을 표시한다.
 * 관련 자료의 주소가 없으면 원래 값을 표시하고, 제목 동작은 호출 화면이 제공할 때만 표시한다.
 * 발주계획번호 항목은 공고 원본의 값을 표시한다. 나라장터에서 미존재를 확인한 경우 번호 아래에 안내한다.
 * 사전규격 상세를 조회할 수 없었던 공고는 등록번호 아래에 조회 불가를 안내한다.
 * 관련공고는 저장된 상세로 연결하며, 미수집 공고는 나라장터 원본 상세로 연결한다.
 * @param props 공고 데이터, 연관 업무 링크, 제목 동작과 현장설명일시 옆의 선택적 참가조회 버튼.
 * @returns 공고 상세 본문과 조건에 따른 관련 정보 및 첨부 목록.
 */
export async function NoticeDetail({
  previewLookup,
  notice,
  orderPlanNumber,
  links,
  renderActions,
  briefingParticipationAction,
  supplementalRelations,
  loadOpeningResults,
}: {
  notice: Notice;
  // 현재 공고에서 실제로 저장한 상세 분류를 한 번에 확인하는 조회 함수다.
  loadOpeningResults?: () => Promise<OpeningResult[]>;
  previewLookup?: AttachmentPreviewLookup;
  orderPlanNumber?: string;
  links: {
    contractPath: (key: { number: string; revision: string }) => string | undefined | Promise<string | undefined>;
    contractRequestPath: (key: { number: string; revision: string }) => string | undefined | Promise<string | undefined>;
    noticePath: (key: NumberWithRevision) => string | undefined | Promise<string | undefined>;
    openingResultPath: (key: { number: string; revision: string }) => string | undefined | Promise<string | undefined>;
    orderPlanPath: (number: string) => string | undefined | Promise<string | undefined>;
    priorSpecPath: (number: string) => string | undefined | Promise<string | undefined>;
  };
  // 관리자와 사용자 상세의 공고 연관정보에 추가하는 업무 링크다.
  supplementalRelations?: ReactNode;
  renderActions?: (input: { number: string; revision: string; methodCode: string }) => ReactNode;
  /** 조회 대상 공고의 현장설명일시 값 옆에 표시하는 참가조회 버튼이다. */
  briefingParticipationAction?: ReactNode;
}) {
  // 원본의 업무구분을 우선 확인하고 누락되면 저장된 업무구분을 사용한다.
  const detail = noticeDetail(notice.payload);
  const businessCode = displayValue(detail.prcmBsneSeCd)?.trim() ?? notice.businessCode?.trim();
  // 일반용역 외자(04)를 제외한 공고에 공통 배치와 내부 중복 제거를 적용한다.
  const applyRelationPolicy = businessCode !== "04";
  // 계약요청은 연관정보에서 계약현황과 별도 업무로 표시한다.
  const contractRequests = notice.contractRequests ?? [];
  // 계약현황 원본도 수집 순서를 유지하며 저장된 목록이 없으면 빈 목록을 사용한다.
  const contracts = notice.contracts ?? [];
  const contractLinks = [
    {
      label: "계약요청",
      links: await Promise.all((applyRelationPolicy ? uniqueRelationEntries(contractRequests) : contractRequests).map(async (key) => ({
        ...key,
        text: `${key.number} / ${key.revision}`,
        href: await links.contractRequestPath(key),
      }))),
    },
    {
      label: "계약현황",
      links: await Promise.all((applyRelationPolicy ? uniqueRelationEntries(contracts) : contracts).map(async (key) => ({
        ...key,
        text: `${key.number} / ${key.revision}`,
        href: await links.contractPath(key),
      }))),
    },
  ].filter(({ links }) => links.length > 0);
  // 전용 민간 응답이 있으면 일반 공고의 표시 모델 대신 민간 본문을 사용한다.
  const privateResult = privateNoticeResult(notice.payload);
  // 민간은 외부 주소와 원래 번호 표기를 유지하면서 정규화한 키로 내부 상세를 찾는다.
  const privateReferences = privateResult ? uniqueRelationEntries(
    (getPrivateRelatedNoticeReferences(notice.payload) ?? []).flatMap(({ key, original }) =>
      original.number.trim() ? [{ ...(key ?? original), key, original }] : []),
  ) : [];
  // 관계 영역과 첨부 표시에서 공통으로 사용하는 기타 공고 여부를 먼저 확인한다.
  const isEtc = Boolean(etcNoticeDetail(notice.payload));
  // 표의 원본 표시 조건에서 실제 개찰 링크에 사용되는 키만 조회한다.
  const openingPaths = new Map<string, string | undefined>();
  if (!privateResult) {
    const keys = new Map<string, NumberWithRevision>();
    getNoticeDisplay(notice.payload, notice.documents, (key) => {
      keys.set(JSON.stringify([key.number, key.revision]), key);
      return undefined;
    }, contractLinks.length > 0);
    await Promise.all(Array.from(keys, async ([id, key]) => {
      openingPaths.set(id, await links.openingResultPath(key));
    }));
  }
  const sections = privateResult ? [
    ...getPrivateNoticeDisplay(privateResult, notice.privateCodeNames),
    { title: "파일첨부", columns: [], rows: [] },
    // 파일 유무와 관계없이 계약이나 민간 관련공고를 표시할 후보를 만든다.
    movedNoticeRelationSection(),
  ] : getNoticeDisplay(
    notice.payload,
    notice.documents,
    (key) => openingPaths.get(JSON.stringify([key.number, key.revision])),
    contractLinks.length > 0,
    // 호출 화면에서 버튼을 전달한 경우에만 과거 저장 공고의 일시 행을 보완한다.
    Boolean(briefingParticipationAction),
  );
  const attachmentFiles = privateResult ? getPrivateNoticeAttachmentFiles(notice) : getNoticeAttachmentFiles(
    notice.payload,
    notice.documents,
  );
  const attachmentHrefBySeq = new Map(
    attachmentFiles.map((file) => [file.seq, file.href] as const),
  );
  const proposalFiles = getNoticeProposalFiles(
    notice.payload,
    notice.documents,
  );

  // 제안요청 파일 앞 두 종류의 뒤에 원본 순서대로 평가 관련 행을 배치한다.
  const proposal = notice.documents?.proposal;
  const evaluation = proposalEvaluationVisibility(proposalRfp(proposal));
  const evaluationRowPosition = proposalFiles.findIndex(({ documentType }) =>
    documentType !== "예산산출내역서" && documentType !== "제안요청서");
  const before = evaluationRowPosition === -1 ? proposalFiles.length : evaluationRowPosition;
  const proposalEvaluationRows: { before: number; label: string; content: ReactNode }[] = [];
  if (usesGeneralProposalDisplay(notice.documents)) {
    if (evaluation.evaluationTable) {
      // 제안요청정보에 저장된 평가표 원본을 공통 평가표 표시 모델로 변환한다.
      const savedSheets = proposal?.evaluationSheets;
      const sheets = Array.isArray(savedSheets) ? savedSheets : [];

      const content = evaluationContent(
        {
          step: "1",
          publicResult: false,
          sheets,
        },
        undefined,
      );

      // 제안요청정보의 원본 평가표 제목과 정성·정량 순서를 적용한다.
      const proposalContent = {
        ...content,
        sheets: ["평010002", "평010001"].flatMap((code) => {
          const sheet = content.sheets.find((item) => item.code === code);
          if (!sheet) return [];

          const saved = sheets.find((item) => item.code === code);
          const name = code === "평010002"
            ? "정성평가표"
            : "정량평가표 및 BMT 결과";

          return [{
            ...sheet,
            title: `${name}(${saved?.count ?? 0})`,
          }];
        }),
      };

      // 독립 평가표와 동일한 표 렌더러를 제안요청정보의 파일명 영역에 사용한다.
      const field = evaluationFields(proposalContent)[0];

      proposalEvaluationRows.push({
        before,
        label: "평가표 (필수제안 포함)",
        content: field?.content ?? (
          <span className="text-muted-foreground">
            수집된 정보가 없습니다.
          </span>
        ),
      });
    }
    if (evaluation.assignment) {
      // 성공한 빈 배열과 이전 결과가 없는 미수집 상태를 구분한다.
      const savedAssignments = proposal?.[assignmentResultKey];
      const assignments = Array.isArray(savedAssignments) ? savedAssignments.map(record) : undefined;
      const total = assignments?.reduce((sum, row) => {
        const count = Number(row.elmbAlotDmndNbpsCnt);
        return sum + (Number.isFinite(count) ? count : 0);
      }, 0);
      proposalEvaluationRows.push({
        before,
        label: "평가위원 배정요청",
        content: assignments ? (
          <InlineAccordion title={`${assignments.length}건 · 총 ${total}명`} defaultOpen>
            <NoticeTable
              title="평가위원 배정요청"
              columns={["대분류", "중분류", "소분류", "인원수"]}
              rows={assignments.map((row) => [
                { value: displayValue(row.lclsfNm) },
                { value: displayValue(row.mclsfNm) },
                { value: displayValue(row.sclsfNm) },
                { value: displayValue(row.elmbAlotDmndNbpsCnt) },
              ])}
            />
          </InlineAccordion>
        ) : <span className="text-muted-foreground">수집된 정보가 없습니다.</span>,
      });
    }
  }

  const proposalHrefBySeq = new Map(
    proposalFiles.map((file) => [file.seq, file.href] as const),
  );
  const { number, revision } = notice;
  const attachmentSource = isEtc ? "etc-notice" : "notice";
  const mainAttachmentGroup = noticeAttachmentGroup(notice.payload);
  const attachmentPdfBySeq = new Map(attachmentFiles.map((file) => [
    file.seq,
    previewLookup?.(attachmentSource, "attachmentGroup" in file && typeof file.attachmentGroup === "string" ? file.attachmentGroup : mainAttachmentGroup, file.seq),
  ]));
  const proposalPdfBySeq = new Map(proposalFiles.map((file) => [file.seq,
    file.attachmentSeq ? previewLookup?.("proposal", file.attachmentGroup, file.attachmentSeq) : undefined,
  ]));
  // 상단 제목과 공고일반, 시설대여(리스)공고상세 및 MAS 구매공고가 상태 순서와 빨간색 표시를 함께 사용하며, 기타 공고는 굵게 표시한다.
  const titleHighlights = getNoticeTitleHighlights(notice);
  // 상태가 없으면 제목에 보조 요소를 넣지 않고 공고명 본문만 표시한다.
  const titleSuffix = titleHighlights.length ? titleHighlights.map((label) => (
    <span key={label} className={isEtc ? "text-destructive font-bold" : "text-destructive"}> {label}</span>
  )) : undefined;
  // 민간은 전용 저장 응답을 사용하고 기타공고는 기존처럼 공지 목록을 표시하지 않는다.
  const posts = isEtc || privateResult ? undefined : notice.posts;
  // 민간 공지는 공고차수와 관계없이 표시할 원본 행이 있는지 확인한다.
  const privateRows = privateResult ? privateNoticePostRows(notice.privatePosts) : undefined;
  // MAS 및 연계기관 화면에 저장된 일반 공지의 기존 표시 방식을 보존한다.
  const preservePostDisplay = Boolean(notice.documents?.mas || notice.documents?.linkedInstitution);
  // 공지 렌더러와 같은 목록으로 최상위 아코디언의 표시 및 기본 펼침 여부를 결정한다.
  const showPosts = Boolean(privateRows?.length || (posts && visibleNoticePostRows(posts.list, preservePostDisplay).length));
  // 계약과 보충 관계가 함께 들어갈 섹션을 한 곳만 선택한다.
  const modeledRelationSection = sections.find(({ title }) => title === relatedNoticeSectionTitle);
  // 보충 링크만 표시하던 화면도 공통 배치가 적용되는 경우에는 본문 후보에 포함한다.
  const supplementalSection = !modeledRelationSection && applyRelationPolicy && supplementalRelations
    ? movedNoticeRelationSection() : undefined;
  // 원본 연관정보 또는 보충 링크 전용 후보에 링크를 한 번만 넣는다.
  const supplementalTarget = modeledRelationSection ?? supplementalSection;
  // 공통 배치에서 제외된 화면의 보충 링크는 기존 위치에 둔다.
  const standaloneRelations = supplementalTarget ? undefined : supplementalRelations;
  // 수집 실패 문구는 파일이 남았는지와 관계없이 기존 상태 정보로 구성한다.
  // 교부 첨부 오류는 교부내용 안에서 해당 목록과 함께 표시한다.
  const documentFailures = notice.documents?.unavailable?.filter((kind) => kind !== "finalRfpAttachments").map((kind) => ({
    kind,
    message: kind === "proposal" && notice.documents?.proposalAccessDenied
      ? "나라장터에서 제안요청정보 조회를 거부했습니다(403)."
      : `${kind === "attachments" ? "파일첨부" : "제안요청정보"}를 가져오지 못했습니다.`,
  })) ?? [];
  // 현재 교부 그룹의 목록만 읽어 공고 첨부와 같은 순번을 가진 파일을 섞지 않는다.
  const finalRfpGroup = finalRfpAttachmentGroup(notice.payload);
  const finalRfpFiles = publicAttachmentFiles(finalRfpGroup, notice.documents?.finalRfpAttachments, "final-rfp");
  // 저장되지 않은 과거 공고와 실제로 조회가 실패한 공고를 구분한다.
  const finalRfpAttachmentsFailed = notice.documents?.unavailable?.includes("finalRfpAttachments");
  // MAS의 품목 탭은 원본 응답 키별로 렌더링한다.
  const masTables = notice.documents?.mas ? getMasItemTables(notice.payload, { record, table }) : undefined;
  // 원본 품목이 있는 첫 탭을 기본값으로 사용하며 둘 다 비었으면 섹션을 숨긴다.
  const defaultMasTab = masTables?.find(({ enabled }) => enabled)?.tab;
  // 같은 파일 순번이 그룹마다 존재할 수 있어 출처별로 공개 목록을 만든다.
  const masFiles = notice.documents?.mas ? {
    "규격서": publicAttachmentFiles(attachmentGroup(detail?.pbancSpecUntyAtchFileNo),
      notice.documents.masSpecifications, "mas-specification"),
    "공고서": publicAttachmentFiles(attachmentGroup(detail?.itemPbancUntyAtchFileNo),
      notice.documents.attachments, "mas-notice"),
  } : undefined;
  // MAS 공고서의 기존 첨부 추출 결과를 파일 순번별로 연결한다.
  const masNoticePdfBySeq = new Map(
    (masFiles?.["공고서"] ?? []).map((file) => [
      file.seq,
      previewLookup?.("notice", mainAttachmentGroup, file.seq),
    ]),
  );
  // MAS 규격서는 수집된 HTML 원본이 있을 때 기존 첨부 표에서 미리보기를 제공한다.
  const masSpecificationGroup = attachmentGroup(detail?.pbancSpecUntyAtchFileNo);
  // 파일 순번별 HTML 결과를 규격서 그룹에서 찾아 공고서의 같은 순번과 구분한다.
  const masSpecificationHtml = new Map<string, NonNullable<ReturnType<AttachmentPreviewLookup>>>();
  for (const file of masFiles?.["규격서"] ?? []) {
    // 규격서에 연결된 HTML 결과만 새 미리보기 대상으로 삼는다.
    const result = previewLookup?.("mas-specification", masSpecificationGroup, file.seq);
    if (result?.format === "html") masSpecificationHtml.set(file.seq, result);
  }
  // 현재 공고 차수에 저장된 평가 원본을 단계별 표시값으로 변환한다.
  const noticeEvaluation = notice.documents?.evaluation;
  // 기술용역의 평가 섹션은 일반·외자와 다른 단계 제목을 기준으로 배치한다.
  const technicalEvaluation = notice.documents?.technicalService === true;
  // 각 기존 정보 섹션 바로 뒤에 표시할 평가 자료가 있는 독립 섹션을 추가한다.
  const sectionCandidates = [
    ...sections.flatMap((section) => {
      // 경쟁적대화에서 기본제안서와 최종 교부 평가표를 각각 대응하는 본문 바로 뒤에 둔다.
      const competitiveStep = detail.scsbdMthdCd === "낙030008"
        ? section.title === "경쟁적대화에 의한 계약" ? "1"
          : section.title === "최종제안요청서 교부내용" ? "2" : undefined
        : undefined;
      // 현재 원본의 공개 조건과 경쟁적대화 평가구분을 모두 충족한 저장 단계만 사용한다.
      if (competitiveStep && noticeEvaluation?.category === "평070011" &&
          competitiveEvaluationEnabled(competitiveStep, record(notice.payload.dmEvlStepMap), record(notice.payload.dmLastRfpDtbn))) {
        // 해당 단계에 표시할 평가표 행이 있는 경우에만 고유 제목의 독립 섹션을 만든다.
        const stage = noticeEvaluation.stages.find((candidate) => candidate.step === competitiveStep);
        const assessment = evaluationContent(stage, undefined);
        if (!assessment.sheets.length) return [section];
        // 제목 자체를 식별자로 사용해 각 단계의 펼침 상태를 분리한다.
        const title = competitiveStep === "1" ? "경쟁적대화에 의한 계약-평가표" : "최종제안요청서교부-평가표";
        return [section, { title, fields: evaluationFields(assessment) }];
      }
      // 기술용역은 기존 설계공모 제목에서 해당 평가단계를 찾는다.
      const step = section.title === "설계공모" || section.title === "설계공모 1단계" ? "1"
        : section.title === "설계공모 2단계" ? "2" : undefined;
      // 일반·외자는 규격가격동시입찰 또는 2단계경쟁입찰 정보 다음에 배치한다.
      const ordinary = !technicalEvaluation && section.title === "규격가격동시/2단계경쟁";
      // 평가 자료가 연결되지 않는 섹션은 기존 순서에 그대로 둔다.
      if (!ordinary && !(technicalEvaluation && step)) return [section];
      // 원본에서 해당 단계의 평가표와 기술용역에 한해 공개 평가결과를 읽는다.
      const stage = ordinary ? noticeEvaluation?.stages[0] : noticeEvaluation?.stages.find((stage) => stage.step === step);
      // 현재 단계에서 실제 표시할 평가 필드만 구성한다.
      const assessment = evaluationContent(stage, technicalEvaluation ? noticeEvaluation?.result : undefined);
      // 필드가 모두 비면 평가 섹션을 만들지 않는다.
      if (!assessment.sheets.length && !assessment.results.length) return [section];
      // 같은 원본 제목을 유지하고 단계별 아코디언 식별자만 구분한다.
      const sectionValue = ordinary ? "평가표" : `평가표-${step}`;
      // 평가 필드도 다른 공고 섹션과 같은 라벨·값 렌더러에 전달한다.
      return [section, { title: "평가표", sectionValue, fields: evaluationFields(assessment) }];
    }),
    ...(supplementalSection ? [supplementalSection] : []),
  ];
  // 실제로 보이는 섹션만 남긴 뒤 연관정보의 기준 위치를 찾는다.
  const visibleSections = placeNoticeRelations(sectionCandidates.map((section) => {
    // 제목은 원본 순서를 유지하면서 관계 및 문서 분기를 찾는 데 사용한다.
    const { title } = section;
    // 보충 링크를 병합한 결과를 판정과 렌더링에서 함께 사용한다.
    const supplemental = section === supplementalTarget ? supplementalRelations : undefined;
    // 계약 링크도 선택된 관계 섹션에 한 번만 표시한다.
    const contracts = section === modeledRelationSection ? contractLinks : [];
    // 관련공고가 실제 본문에 들어가는 경우에만 링크 키를 사용한다.
    const relatedNotices = "fields" in section && "relatedNotices" in section ? section.relatedNotices : undefined;
    // 민간 원본 링크는 전용 연관정보 섹션의 표시 근거로만 사용한다.
    const privateNotices = section === supplementalTarget ? privateReferences : [];
    // 특수 문서 표는 표시 모델의 행 대신 실제 첨부 목록을 렌더링한다.
    const fileKind = title === "제안요청정보" ? "proposal"
      : title === "파일첨부" || title === "경쟁적대화-첨부파일" || (notice.documents?.linkedInstitution && title === "첨부파일") ? "attachments"
      : undefined;
    // 조회 실패 표시는 섹션이 유형별 모델에 존재할 때만 표시 근거가 된다.
    const files = fileKind === "proposal" ? proposalFiles : attachmentFiles;
    // 보존된 파일이 없으면 빈 목록 대신 기존 실패 문구를 섹션 본문에 둔다.
    const fileFailure = fileKind && !files.length && (fileKind !== "proposal" || !proposalEvaluationRows.length)
      ? documentFailures.find(({ kind }) => kind === fileKind)
      : undefined;
    // 필드와 하위 항목을 한 번 거르고 섹션 판정과 렌더링에 모두 전달한다.
    const fields = "fields" in section ? section.fields.flatMap(visibleNoticeField) : [];
    // 제목이 같은 평가 섹션을 구분할 내부 값을 정한다.
    const sectionValue = "sectionValue" in section && typeof section.sectionValue === "string" ? section.sectionValue : title;
    // 최상위 렌더링에 필요한 정보와 표시할 필드를 함께 반환한다.
    return { section, title, supplemental, contracts, relatedNotices, privateNotices, fileKind, fileFailure, files, fields, sectionValue };
  }).filter(({ section, supplemental, contracts, relatedNotices, privateNotices, fileKind, fileFailure, files, fields }) => {
    // 현재 교부 그룹에 저장된 첨부 응답이나 조회 실패가 있을 때만 독립 섹션을 표시한다.
    if (section.title === finalRfpAttachmentSectionTitle)
      return Boolean(finalRfpGroup && (notice.documents?.finalRfpAttachments || finalRfpAttachmentsFailed));
    // 한 탭이라도 원본 품목이 있으면 신청대상물품을 표시한다.
    if (masTables && section.title === "신청대상물품") return Boolean(defaultMasTab);
    // 첨부는 공개 파일 또는 조회 실패가 있을 때 표시한다.
    if (masFiles && section.title === "규격서")
      return masFiles[section.title].length > 0 || Boolean(notice.documents?.masSpecificationFailed);
    if (masFiles && section.title === "공고서")
      return masFiles[section.title].length > 0 || Boolean(notice.documents?.unavailable?.includes("attachments"));
    // 관계 정보가 있는 필드 섹션은 원래 필드값이 없어도 표시한다.
    if ("fields" in section) {
      // 중첩 표의 제목은 제외하고 안내 문구나 셀이 있을 때 본문으로 간주한다.
      const nested = "nestedTable" in section ? section.nestedTable : undefined;
      // 기존 필드와 병합된 관계 및 중첩 표 중 표시할 내용이 있는지 반환한다.
      return fields.length > 0 || Boolean(supplemental || contracts.length || relatedNotices?.length || privateNotices.length || (nested && (
        ("note" in nested && typeof nested.note === "string" && hasNoticeContent(nested.note, true)) ||
        ("guidanceLines" in nested && Array.isArray(nested.guidanceLines) && nested.guidanceLines.length > 0) ||
        hasNoticeTableContent(nested)
      )));
    }
    // 표 안내를 보존하고 문서 표와 일반 표의 실제 데이터에 맞춰 표시 여부를 반환한다.
    return ("note" in section && typeof section.note === "string" && hasNoticeContent(section.note, true)) ||
      (fileKind ? Boolean(files.length || fileFailure || (fileKind === "proposal" && proposalEvaluationRows.length)) :
        hasNoticeTableContent(section));
  }), applyRelationPolicy);
  // 섹션에 표시하지 않는 실패만 아코디언 위에 남겨 같은 안내를 두 번 출력하지 않는다.
  const standaloneFailures = documentFailures.filter((failure) =>
    // MAS 품목공고 첨부 조회 실패는 원본 공고서 영역에 표시한다.
    !(notice.documents?.mas && failure.kind === "attachments") &&
    !visibleSections.some(({ fileFailure }) => fileFailure === failure));
  // 렌더링에 사용하는 항목과 같은 순서로 기본 펼침 대상을 지정한다.
  // 완성 목록의 상태와 상세 분류를 각각 기존 공고 상세 안에서 표시한다.
  const openingList = notice.documents?.openingList;
  // 기존 공고와 제외 유형에는 새로운 목록 영역을 추가하지 않는다.
  const hasOpeningList = Boolean(openingList?.length) || notice.documents?.openingListFailed === true;
  // 입찰진행현황이 보이면 그 위치에 목록을 배치하고 해당 섹션이 없을 때만 별도 항목을 사용한다.
  const hasOpeningPosition = visibleSections.some(({ title }) => title === "입찰진행현황");
  // 공개 표시 열로 한정해 목록 원본 전체를 브라우저에 전달하지 않는다.
  const openingColumns = [
    { key: "rowNum", label: "No" },
    { key: "bidPbancNoPbancOrd", label: "공고번호" },
    { key: "bidPrgrsOrd", label: "재입찰번호" },
    { key: "bidClsfNo", label: "입찰분류" },
    { key: "bidPbancNm", label: "공고명" },
    { key: "dmstGrpNm", label: "수요기관" },
    { key: "onbsPrnmntDt", label: "개찰예정일시" },
    { key: "bidPgstCd", label: "진행상태" },
  ];
  // 목록 행이 있는 공고에만 상세 분류 조회를 수행한다.
  const saved = openingList?.length ? await loadOpeningResults?.() ?? [] : [];
  // 기존 상세 레이아웃을 유지하며 결과별 주소를 만들 수 있도록 저장 키를 색인화한다.
  const savedClassifications = new Set(saved.flatMap((result) => result.results.map(({ query }) =>
    `${result.openingRevision}/${query.classification}`)));
  // 공고 상세의 기존 링크 정책에 따라 이 공고의 개찰결과 주소를 구한다.
  const openingHref = saved.length ? await links.openingResultPath(notice) : undefined;
  // 보정이 끝난 상세 키와 실제 저장된 결과가 일치하는 목록 행에만 링크를 만든다.
  const openingStatusLinks = openingList?.map(({ raw, detailClassification, detailUnavailable }) => {
    // 목록의 원본 분류를 유지하면서 상세로 이동할 때만 보정 값을 사용한다.
    const classification = detailClassification ?? String(raw.bidClsfNo);
    // 원본 차수의 숫자 표현을 상세 저장 키와 동일하게 맞춘다.
    const openingRevision = String(raw.bidPrgrsOrd).padStart(3, "0");
    // 저장된 개찰 상세의 해당 차수와 분류 시작점으로 연결한다.
    return openingHref && !detailUnavailable && savedClassifications.has(`${openingRevision}/${classification}`)
      ? `${openingHref}#opening-${openingRevision}-${classification}` : undefined;
  });
  // 목록 갱신 오류가 있더라도 이전에 수집한 완성본으로 페이지 이동할 수 있게 한다.
  const openingListContent = hasOpeningList && (
    <div className="grid gap-2">
      {/* 목록 갱신 실패를 정상 0건 및 이전 완성본과 구분한다. */}
      {notice.documents?.openingListFailed && (
        <p className="text-sm text-muted-foreground">
          {openingList ? "개찰결과 목록을 갱신하지 못해 이전 목록을 표시합니다." : "개찰결과 목록을 가져오지 못했습니다."}
        </p>
      )}
      {/* 공용 목록의 페이지 상태는 저장된 행만 이동한다. */}
      {openingList && (
        <PaginatedOpeningResultTable key={notice.collectedAt}
          table={{ columns: openingColumns, rows: openingList.map(({ raw }) => Object.fromEntries(
            openingColumns.map(({ key }) => [key, displayValue(raw[key]) ?? ""]),
          )) }}
          totalCount={openingList.length} statusLinks={openingStatusLinks} />
      )}
    </div>
  );
  const openSections = [
    ...(showPosts ? ["공지사항"] : []),
    ...visibleSections.map(({ sectionValue }) => sectionValue),
    ...(standaloneRelations ? [relatedNoticeSectionTitle] : []),
  ];
  const methodCode =
    typeof detail?.scsbdMthdCd === "string" ? detail.scsbdMthdCd : "";

  // 공고 유형에 맞는 원본 주소를 준비하고 주소가 없는 경우 공통 제목에서 버튼을 숨긴다.
  const originalHref = getNoticeOriginalHref(notice);

  return (
    <article className="grid min-w-0 gap-6 rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      {/* 동일 업무를 보는 사용자·관리자 상세에서 공통 관심 상태를 표시한다. */}
      <DetailTitle
        interest={isMockNotice(notice) ? undefined : <DetailInterest item={{ type: "notices", number, revision }} />}
        headingLevel="h1"
        title={notice.title}
        titleSuffix={titleSuffix}
        subtitle={`${number} / ${revision}`}
        business={resolveG2bBusinessBadge(detail?.prcmBsneSeCd, detail?.prcmBsneSeNm)}
        // 전용 상세로 저장된 공고의 제목에 연계기관 배지를 붙인다.
        additionalBadges={notice.documents?.linkedInstitution === true ? <LinkedInstitutionBadge /> : undefined}
        originalHref={originalHref}
        actions={renderActions?.({ number, revision, methodCode })}
      />
      {/* 기존·제외 공고에는 안내가 없으며 이 화면은 수집 시 저장한 판정만 표시한다. */}
      <NoticeConditionalGuidance entries={notice.conditionalGuidance?.entries} />
      {/* 파일을 보존했거나 유형별 섹션이 없는 조회 실패는 기존 위치에 표시한다. */}
      {standaloneFailures.map(({ kind, message }) => (
        <p key={kind} className="text-sm text-muted-foreground">
          {message}
          {notice.documents?.[kind] && " 이전에 수집한 목록을 표시합니다."}
        </p>
      ))}
      <Accordion
        type="multiple"
        defaultValue={openSections}
        className="min-w-0 border-t"
      >
        {/* 저장된 일반 또는 민간 공지가 있을 때 같은 아코디언으로 표시한다. */}
        {showPosts && (
          <NoticePostsSection
            posts={posts}
            privateRows={privateRows}
            privateDetails={notice.privatePosts?.details}
            preserveLegacyDisplay={preservePostDisplay}
            previewLookup={previewLookup}
            number={number}
            revision={revision}
          />
        )}
        {/* 표시가 확정된 섹션만 그리며 관련공고 주소는 기존 방식으로 조회한다. */}
        {visibleSections.map(async ({ section, title, supplemental, contracts, relatedNotices, privateNotices, fileKind, fileFailure, fields, sectionValue }) => {
          // 진행현황 표와 개찰 목록이 함께 보이는 경우에만 셀의 상세 동작을 아코디언에 연결한다.
          if (title === "입찰진행현황" && openingListContent && "rows" in section) {
            // 기존 상세조회 표기가 들어 있는 진행현황 열만 바꾼다.
            const rows = section.rows.map((row) => row.map((cell, column) => {
              // 원본에서 상세조회를 안내한 셀인지 표시값을 기준으로 판정한다.
              const hasDetailAction = /^상세\s*조회$/.test(decodeHTMLStrict(cell.value ?? "").trim());
              // 진행 상태값과 다른 열의 기존 이동 링크는 그대로 표시한다.
              if (section.columns[column] !== "진행현황" || !hasDetailAction) return cell;
              // 이 셀의 상세조회만 같은 화면의 개찰결과를 열도록 연결한다.
              return { ...cell, href: undefined, content: <OpeningResultDisclosureButton /> };
            }));
            // 표와 바로 아래 결과가 같은 열림 상태를 사용하도록 공용 영역에 배치한다.
            return (
              <DetailAccordionSection key={sectionValue} value={sectionValue} title={title}>
                <OpeningResultDisclosure panel={openingListContent}>
                  <NoticeTable {...section} rows={rows} />
                </OpeningResultDisclosure>
              </DetailAccordionSection>
            );
          }
          // 교부 파일은 교부내용과 같은 수준의 아코디언 항목에서 독립적으로 펼친다.
          if (title === finalRfpAttachmentSectionTitle && finalRfpGroup) {
            return (
              <DetailAccordionSection key={sectionValue} value={sectionValue} title={title}>
                <div className="grid gap-2">
                  {/* 이전 목록을 표시하는 경우 현재 조회에 실패했다는 사실도 표시한다. */}
                  {finalRfpAttachmentsFailed && (
                    <p className="text-sm text-muted-foreground">
                      {finalRfpFiles.length ? "교부 첨부 목록을 갱신하지 못해 이전 목록을 표시합니다." : "교부 첨부 목록을 가져오지 못했습니다."}
                    </p>
                  )}
                  {/* 성공 빈 목록은 공용 표에 표시하고, 파일은 보호 다운로드 주소로 연결한다. */}
                  {(!finalRfpAttachmentsFailed || finalRfpFiles.length > 0) && (
                    <AttachmentTable
                      files={finalRfpFiles}
                      showDocumentType
                      getDownloadHref={
                        /**
                         * 다운로드 가능한 교부 파일을 현재 그룹에 한정한 보호 링크로 연결한다.
                         * @param file 현재 교부 그룹의 공개 파일 정보.
                         * @returns 다운로드가 허용된 파일의 주소 또는 undefined.
                         */
                        (file) => file.downloadable
                          ? `/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/attachments/${file.seq}?source=final-rfp&group=${encodeURIComponent(finalRfpGroup)}`
                          : undefined
                      }
                    />
                  )}
                </div>
              </DetailAccordionSection>
            );
          }
          // 관련공고를 앞에 배치할 수 있도록 계약 관계 목록을 복사한다.
          const relatedLinks = [...contracts];
          // 같은 섹션에 표시할 원본 관련공고와 민간 원본의 공개 주소를 공통 링크 목록으로 구성한다.
          const references = privateNotices.length ? privateNotices :
            (applyRelationPolicy && title === relatedNoticeSectionTitle
              ? uniqueRelationEntries(relatedNotices ?? []) : relatedNotices ?? [])
              .map((key) => ({ ...key, key, original: undefined }));
          // 화면별 상세 조회가 주소를 반환하지 못하면 유형에 맞는 공개 원본으로 연결한다.
          if (references.length) {
            relatedLinks.unshift({
              label: "관련공고",
              links: await Promise.all(references.map(async ({ key, original, number, revision }) => ({
                number,
                revision,
                text: original ? `${original.number}-${original.revision}` : `${number}-${revision}`,
                href: (key && await links.noticePath(key)) ??
                  (original ? originalPrivateRelatedNoticeHref(original) : originalNoticeHref({ number, revision })),
              }))),
            });
          }
          return "fields" in section ? (
            <DetailAccordionSection key={sectionValue} value={sectionValue} title={decodeHTMLStrict(title)}>
              <dl className="grid gap-4 text-sm">
                {/* 라벨과 값은 섹션 판정에 사용한 필드 목록에서만 출력한다. */}
                {fields.map(async ({ label, value, href: fieldHref, openInNewTab, details, items, accordionTitle, inlineTables, noticeTitle, briefingDateTime, guidance, guidanceBelow, guidanceLines, bidInvalidityGuide, content, bidWritingProgram }, index) => {
                  const priorSpecNumber = label === "사전규격등록번호" ? g2bNumber(value) : undefined;
                  const orderPlanUnavailable = label === "발주계획번호" && notice.orderPlanStatus === orderPlanUnprocessableStatus; 
                  const priorSpecUnavailable = priorSpecNumber !== undefined && notice.priorSpecStatus === priorSpecUnavailableStatus;
                  // 표시할 필드에 대해서만 기존 링크와 관련 업무 이동 경로를 찾는다.
                  const href = orderPlanUnavailable || priorSpecUnavailable ? undefined : typeof fieldHref === "string" ? fieldHref :
                    label === "발주계획번호" && orderPlanNumber
                      ? await links.orderPlanPath(orderPlanNumber)
                      : priorSpecNumber && await links.priorSpecPath(priorSpecNumber);
                  return (
                    <div
                      key={`${index}-${label ?? ""}`}
                      className={
                        label
                          ? "grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]"
                          : "min-w-0"
                      }
                    >
                      {label && (
                        <dt className="text-muted-foreground">{decodeHTMLStrict(label)}</dt>
                      )}
                      <dd className={content ? "min-w-0" : undefined}>
                        {/* 프로그램은 공사 표시 모델에서 지정한 필드 위치에만 렌더링한다. */}
                        {content ?? (bidWritingProgram ? (
                          <BidWritingProgram
                            key={`${number}-${revision}`}
                            endpoint={`/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/bid-writing-program`}
                          />
                        ) : guidanceLines?.length ? (
                          <NoticeGuidance lines={guidanceLines} />
                        ) : inlineTables?.length ? (
                          <div className="grid gap-1">
                            {/* 유형별 안내와 표를 함께 열고 공통 안내는 첫 유형에서 한 번만 표시한다. */}
                            {inlineTables.map((table, tableIndex) => (
                              <InlineAccordion key={table.title} title={decodeHTMLStrict(table.title)}>
                                <div className="grid gap-2">
                                  {tableIndex === 0 && hasNoticeContent(value) && <NoticeValue value={value} />}
                                  {hasNoticeContent(table.note) && <NoticeValue value={table.note ?? ""} />}
                                  {table.guidanceLines?.length ? <NoticeGuidance lines={table.guidanceLines} /> : null}
                                  <NoticeTable {...table} />
                                </div>
                              </InlineAccordion>
                            ))}
                          </div>
                        ) : accordionTitle ? (
                          <InlineAccordion title={decodeHTMLStrict(accordionTitle)}>
                            {accordionTitle === "공동수급협정서 작성시유의사항" ? (
                              <div className="text-destructive">
                                <NoticeValue value={value} />
                              </div>
                            ) : (
                              <NoticeValue value={value} />
                            )}
                          </InlineAccordion>
                        ) : details ? (
                          <InlineAccordion title={decodeHTMLStrict(value)}>
                            <dl className="grid gap-2">
                              {/* 빈 상세 항목은 앞서 제거해 값이 있는 라벨만 표시한다. */}
                              {details.map((item) => (
                                <div key={item.label}>
                                  <dt className="text-muted-foreground">{decodeHTMLStrict(item.label)}</dt>
                                  <dd>{item.href ? <a className="underline" href={item.href}>{decodeHTMLStrict(item.value)}</a> : <NoticeValue value={item.value} />}</dd>
                                </div>
                              ))}
                            </dl>
                          </InlineAccordion>
                        ) : href ? (
                          // 새 탭을 지정한 필드에는 원본 페이지의 창 접근과 참조 전달을 차단한다.
                          <Link
                            href={href}
                            target={openInNewTab ? "_blank" : undefined}
                            rel={openInNewTab ? "noopener noreferrer" : undefined}
                            className="text-primary underline underline-offset-2"
                          >
                            {decodeHTMLStrict(value)}
                          </Link>
                        ) : (
                          <>
                            {items ? (
                              <ul className="list-disc pl-5">
                                {/* 표시값이 있는 목록 항목을 원래 순서대로 출력한다. */}
                                {items.map((item, index) => (
                                  <li key={index}>{decodeHTMLStrict(item)}</li>
                                ))}
                              </ul>
                            ) : label === "발주계획번호" ? (
                              <span title={orderPlanUnavailable ? orderPlanUnavailableMessage : "아직 수집된 발주계획이 없습니다."}>
                                <NoticeValue value={value} inline />
                              </span>
                            ) : briefingDateTime && briefingParticipationAction ? (
                              // 기존 일시 표시와 독립된 Dialog 버튼을 같은 값 영역에 배치한다.
                              <div className="flex flex-wrap items-center gap-2">
                                <NoticeValue value={value} />
                                {briefingParticipationAction}
                              </div>
                            ) : (
                              <NoticeValue value={value}
                                masGuidance={notice.documents?.mas && (label === "협상성립" || label === "알림사항" ||
                                  label === "적격성평가(사전자격심사) 서류 제출방법")}
                                  suffix={
                                    (title === "공고일반" || title === "시설대여(리스)공고상세" || (notice.documents?.mas && title === "구매공고")) && noticeTitle
                                      ? titleSuffix
                                      : guidance
                                        ? <span className="text-destructive"> {guidance}</span>
                                        : undefined
                                  } />
                            )}
                            {guidanceBelow && (<p className="mt-1 text-destructive">{guidanceBelow}</p>)}
                            {priorSpecUnavailable && <p className="text-muted-foreground">{priorSpecUnavailableMessage}</p>}
                          </>
                        ))}
                        {/* 교부된 경쟁적대화의 기타 안내 아래에서 보호 다운로드를 시작한다. */}
                        {bidInvalidityGuide && (
                          <Button asChild variant="outline" size="sm" className="mt-2 aria-disabled:opacity-50">
                            <AttachmentLink href="/api/g2b/menu-attachments/bid-invalidity-guide" pendingLabel="다운로드 준비 중">
                              주요 입찰무효 사유 및 안내자료
                            </AttachmentLink>
                          </Button>
                        )}
                      </dd>
                    </div>
                  );
                })}
                {relatedLinks.map(({ label, links }) => (
                    <div
                      key={label}
                      className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]"
                    >
                      <dt className="text-muted-foreground">{decodeHTMLStrict(label)}</dt>
                      <dd>
                        <ul className="grid gap-1">
                          {links.map(({ number, revision, text, href }, index) => (
                            <li key={`${number}/${revision}/${index}`}>
                              {href ? (
                                <Link href={href} className="text-primary underline underline-offset-2">
                                  {decodeHTMLStrict(text)}
                                </Link>
                              ) : decodeHTMLStrict(text)}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ))}
                {/* 기존 관계 필드 뒤에 중복 없는 추가 링크를 표시한다. */}
                {supplemental && (
                  <div className="min-w-0">{supplemental}</div>
                )}
              </dl>
              {/* 빈 중첩 표는 별도 안내가 있을 때만 안내를 출력한다. */}
              {"nestedTable" in section && section.nestedTable && (
                section.nestedTable.rows.length > 0 ||
                ("note" in section.nestedTable &&
                  typeof section.nestedTable.note === "string" &&
                  hasNoticeContent(section.nestedTable.note, true)) ||
                ("guidanceLines" in section.nestedTable &&
                  Array.isArray(section.nestedTable.guidanceLines) &&
                  section.nestedTable.guidanceLines.length > 0)
              ) && (
                <div className="mt-4 grid gap-2">
                  {"note" in section.nestedTable &&
                    typeof section.nestedTable.note === "string" &&
                    hasNoticeContent(section.nestedTable.note, true) ? (
                    <p className="text-sm text-muted-foreground">
                      {decodeHTMLStrict(section.nestedTable.note)}
                    </p>
                  ) : section.nestedTable.rows.length > 0 && (
                    <h3 className="text-sm font-semibold">
                      {decodeHTMLStrict(section.nestedTable.title)}
                    </h3>
                  )}
                  {"guidanceLines" in section.nestedTable &&
                    Array.isArray(section.nestedTable.guidanceLines) &&
                    section.nestedTable.guidanceLines.length > 0 && (
                      <NoticeGuidance lines={section.nestedTable.guidanceLines} />
                    )}
                  <NoticeTable {...section.nestedTable} />
                </div>
              )}
            </DetailAccordionSection>
          ) : (
            <DetailAccordionSection key={sectionValue} value={sectionValue} title={decodeHTMLStrict(title)}>
              {"note" in section && typeof section.note === "string" && hasNoticeContent(section.note, true) && (
                <p className="mb-2 text-sm text-muted-foreground">
                  {decodeHTMLStrict(section.note)}
                </p>
              )}
              {/* 연계기관의 첨부파일 섹션에도 기존 공개 문서 표를 표시한다. */}
              {masTables && title === "신청대상물품" ? (
                <Tabs defaultValue={defaultMasTab}>
                  {/* 원본 순서로 두 탭을 표시하고 품목이 비어 있는 탭은 선택을 막는다. */}
                  <TabsList aria-label="신청대상물품 구분">
                    {masTables.map(({ tab, enabled }) => (
                      <TabsTrigger key={tab} value={tab} disabled={!enabled}>{tab}</TabsTrigger>
                    ))}
                  </TabsList>
                  {/* 품목을 받은 탭에만 해당 응답의 표를 연결한다. */}
                  {masTables.filter(({ enabled }) => enabled).map(({ tab, data }) => (
                    <TabsContent key={tab} value={tab}><NoticeTable {...data} /></TabsContent>
                  ))}
                </Tabs>
              ) : masFiles && (title === "규격서" || title === "공고서") ? (
                masFiles[title].length ? (
                  // 그룹 출처를 다운로드 주소에 포함해 같은 순번의 다른 파일과 구별한다.
                  <>
                    {/* 이전 응답을 표시하는 경우 목록 갱신 실패도 같은 첨부 영역에 표시한다. */}
                    {(title === "규격서" ? notice.documents?.masSpecificationFailed :
                      notice.documents?.unavailable?.includes("attachments")) && (
                      <p className="mb-2 text-sm text-muted-foreground">첨부 목록을 갱신하지 못해 이전 목록을 표시합니다.</p>
                    )}
                    <AttachmentTable
                      files={masFiles[title]}
                      getAttachmentPreview={title === "공고서" && previewLookup
                          ? (seq) => masNoticePdfBySeq.get(seq)
                          : title === "규격서" && masSpecificationHtml.size
                            ? (seq) => masSpecificationHtml.get(seq)
                            : undefined
                      }
                      getDownloadHref={(file) => file.downloadable
                        ? `/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/attachments/${file.seq}?source=${title === "규격서" ? "mas-specification" : "mas-notice"}`
                        : undefined}
                    />
                  </>
                ) : (
                  // 목록 수집 실패는 빈 파일 목록과 구분한다.
                  <p className="text-sm text-muted-foreground">첨부 목록을 가져오지 못했습니다.</p>
                )
              ) : fileFailure ? (
                <p className="text-sm text-muted-foreground">{fileFailure.message}</p>
              ) : fileKind === "attachments" ? (
                <AttachmentTable
                  files={attachmentFiles}
                  getAttachmentPreview={previewLookup && ((seq) => attachmentPdfBySeq.get(seq))}
                  showDocumentType={!isEtc}
                  getDownloadHref={(file) => attachmentHrefBySeq.get(file.seq)}
                />
              ) : fileKind === "proposal" ? (
                <AttachmentTable
                  files={proposalFiles}
                  additionalRows={proposalEvaluationRows}
                  getAttachmentPreview={previewLookup && ((seq) => proposalPdfBySeq.get(seq))}
                  showDocumentType
                  showFileSize={false}
                  getDownloadHref={(file) => proposalHrefBySeq.get(file.seq)}
                />
              ) : title === "기초금액공개" && section.rows.length ? (
                <BaseAmountDisclosure key={JSON.stringify([number, revision])}>
                  <NoticeTable {...section} />
                  <BaseAmountPanel>
                    <BaseAmountDetail notice={notice} previewLookup={previewLookup} />
                  </BaseAmountPanel>
                </BaseAmountDisclosure>
              ) : (
                <>
                  <NoticeTable {...section}
                    columnAlignments={title === "입찰진행정보"
                      ? section.columns.map((column) => ({
                          body: ["진행명", "진행방법", "장소"].includes(column) ? "left" : "center",
                        }))
                      : undefined}
                  />
                  {/* 대상 공고의 입찰진행정보 표가 표시될 때만 표 바로 아래에 안내를 붙인다. */}
                  {title === "입찰진행정보" && section.rows.length > 0 &&
                    !isEtc && !privateResult && !notice.documents?.linkedInstitution && (
                      <div className="mt-2 space-y-1 text-sm">
                        {/* 업무 진행 순서와 보증 관련 두 안내를 각각 원본 순서와 색상으로 표시한다. */}
                        {bidScheduleGuidance.map(({ text, className }) => (
                          <p key={text} className={className}>{text}</p>
                        ))}
                      </div>
                    )}
                </>
              )}
            </DetailAccordionSection>
          );
        })}
        {/* 입찰진행현황이 없는 공고도 현재 상세 본문에서 목록을 볼 수 있게 한다. */}
        {openingListContent && !hasOpeningPosition && (
          <OpeningResultDisclosure panel={openingListContent} />
        )}
        {/* 원본에 연관정보 영역이 없으면 제목과 함께 추가 관계를 표시한다. */}
        {standaloneRelations && (
          <DetailAccordionSection title={relatedNoticeSectionTitle}>{standaloneRelations}</DetailAccordionSection>
        )}
      </Accordion>
      {/* 정상 빈 목록은 빈 표를 만들지 않고 조회 완료 상태를 안내한다. */}
      {openingList?.length === 0 && !notice.documents?.openingListFailed && (
        <p className="text-sm text-muted-foreground">조회된 개찰결과가 없습니다.</p>
      )}
    </article>
  );
}
