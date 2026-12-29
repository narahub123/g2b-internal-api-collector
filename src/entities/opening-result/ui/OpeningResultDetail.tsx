import type { ReactNode } from "react";
import Link from "next/link";
import type { NoticeKey } from "@/entities/notice/model/types";
import { formatG2bDisplayDateTime } from "@/shared/lib/g2b/g2b-display-format";
import { Accordion } from "@/shared/ui/accordion";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import { DetailTitle } from "@/shared/ui/g2b/DetailTitle";
import { DetailInterest } from "@/features/g2b-interest/DetailInterest";
import { privateNoticeBusinessCodes, type G2bBusiness } from "@/shared/lib/g2b/g2b-business";
import { type OpeningResult } from "../model/opening-result";
import {
  getOpeningResultDisplay,
  getOpeningResultPriceDisplay,
  type DisplayField,
  type OpeningResultDisplay,
} from "../model/opening-result-display";

import { ResultTable, display } from "./ResultTable";
import { PaginatedOpeningResultTable } from "./PaginatedOpeningResultTable";
import { QualificationReviewDetail } from "./QualificationReviewDetail";
import { OpeningResultFieldSection } from "./OpeningResultFieldSection";
import {
  getQualificationReviewDisplay,
  type QualificationReviewDisplay,
} from "../model/qualification-review-display";

// 개찰결과의 공고정보 필드 내부에 표시할 가격 상세 섹션 목록의 타입이다.
type PriceSections = OpeningResultDisplay["sections"];

/**
 * 공고정보의 필드를 정의된 순서대로 출력한다.
 * reservePrice는 일반 텍스트 값이 아니라 같은 개찰차수의 가격 상세 섹션을
 * 해당 필드의 값 영역에 중첩 아코디언으로 표시한다.
 * 적격심사 필드는 해당 차수와 분류의 적격심사 상세를 표시한다.
 * 일반 필드는 이동 경로의 존재 여부에 따라 링크 또는 표시값을 제공한다.
 * @param props 공고정보 필드와 해당 개찰차수의 부가 상세 정보.
 * @param props.fields 표시할 공고정보 필드 목록.
 * @param props.priceSections 해당 개찰차수의 가격 상세 섹션. 없으면 중첩 내용을 표시하지 않는다.
 * @param props.qualificationReview 해당 차수·분류의 적격심사 표시 모델. 없으면 값 영역을 비운다.
 * @returns 공고정보의 필드 이름과 값, 가격 상세 및 적격심사 정보를 포함하는 목록.
 */
function Fields({
  fields,
  priceSections = [],
  qualificationReview,
}: {
  // 원본 표시 순서에 따라 출력할 공고정보 필드 목록이다.
  fields: DisplayField[];
  // 해당 개찰차수의 가격 상세 정보를 구성하는 선택적 섹션 목록이다.
  priceSections?: PriceSections;
  // 해당 개찰차수와 입찰분류에 대응하는 선택적 적격심사 정보이다.
  qualificationReview?: QualificationReviewDisplay;
}) {
  // 각 필드의 이름과 값을 기존 공고정보 레이아웃에 맞춰 반환한다.
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
      {/* 공고정보 필드를 원본 표시 순서대로 반복하여 이름과 값을 구성한다. */}
      {fields.map(({ key, label, value, href }) => (
        <div key={key} className="grid gap-1 sm:contents">
          {/* 원본 표시 데이터에 정의된 필드 이름을 표시한다. */}
          <dt className="text-muted-foreground">{label}</dt>
          {/* 필드의 종류와 이동 경로 존재 여부에 따라 표시 내용을 구분한다. */}
          <dd className="min-w-0 wrap-anywhere whitespace-pre-wrap">
            {/* 가격 상세는 별도 최상위 섹션을 만들지 않고 원래 필드 위치에 삽입한다. */}
            {key === "reservePrice" ? (
              // 가격 상세 섹션이 존재하는 경우에만 중첩 상세 영역을 구성한다.
              priceSections.length > 0 ? (
                <div className="grid min-w-0 gap-2">
                  {/* 동일 개찰차수의 가격 상세 섹션을 정의된 순서대로 표시한다. */}
                  {priceSections.map((section, index) => (
                    <OpeningResultFieldSection
                      key={`${section.title}/${index}`}
                      title={section.title}
                    >
                      {/* 가격 상세의 표시 유형에 따라 필드 목록 또는 결과 테이블을 사용한다. */}
                      {section.kind === "fields" ? (
                        <Fields fields={section.fields} />
                      ) : (
                        <ResultTable table={section.table} />
                      )}
                    </OpeningResultFieldSection>
                  ))}
                </div>
              ) : null
            ) : key === "qualificationReview" ? (
              // 해당 차수와 분류의 적격심사 정보가 존재하는 경우에만 상세를 표시한다.
              qualificationReview ? (
                <QualificationReviewDetail review={qualificationReview} />
              ) : null
            ) : href ? (
              // 이동 경로가 존재하는 일반 필드는 연결된 상세 화면으로 이동할 수 있도록 표시한다.
              <Link
                href={href}
                className="text-primary underline underline-offset-2"
              >
                {display(value)}
              </Link>
            ) : (
              // 이동 경로가 없는 일반 필드는 기존 표시값 변환 결과를 출력한다.
              display(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 개찰결과 응답을 공고정보·목록 등의 화면 섹션으로 구성한다.
 * 가격 상세는 동일 개찰차수의 공고정보 필드에만 연결하며,
 * 적격심사는 같은 개찰차수·입찰분류의 공고정보 필드에만 연결한다.
 * 공지사항은 게시글 식별자로 중복을 제거해 결과 섹션보다 먼저 표시한다.
 * 추가 연관 업무가 전달되면 기존 상세 카드 내부의 마지막 섹션에 표시한다.
 * @param props 개찰결과 상세 화면을 구성하는 공고 식별자, 조회 결과 및 부가 표시 정보.
 * @param props.noticeKey 현재 입찰공고 식별자.
 * @param props.results 개찰차수별 조회 결과.
 * @param props.title 화면 제목. 생략하면 기본 제목을 사용한다.
 * @param props.business 연결 공고나 저장된 조회 조건에서 결정한 업무구분.
 * @param props.originalHref 나라장터 원본 상세 화면으로 이동할 선택적 주소.
 * @param props.noticePath 연결 공고 주소를 만든다. 주소가 없으면 공고번호를 텍스트로 표시한다.
 * @param props.actions 상세 제목 영역에 표시할 동작.
 * @param props.supplementalRelations 기존 원본 필드와 중복되지 않는 추가 연관 업무 표시 요소.
 * @returns 공지사항, 개찰결과 섹션 및 추가 연관 정보를 포함하는 상세 본문.
 */
export function OpeningResultDetail({
  noticeKey,
  results,
  title,
  business,
  originalHref,
  noticePath,
  actions,
  supplementalRelations,
}: {
  // 현재 개찰결과에 대응하는 입찰공고번호와 차수이다.
  noticeKey: NoticeKey;
  // 저장된 개찰차수별 상세 조회 결과이다.
  results: OpeningResult[];
  // 호출 화면에서 제공하는 선택적 상세 제목이다.
  title?: string;
  // 연결 공고 또는 저장된 조회 조건에서 결정한 업무구분이다.
  business?: G2bBusiness;
  // 나라장터 원본 상세 화면으로 이동할 선택적 주소이다.
  originalHref?: string;
  // 입찰공고 식별자에 대응하는 상세 이동 경로를 제공한다.
  noticePath: (key: NoticeKey) => string | undefined;
  // 상세 제목 영역에 표시할 선택적 업무 동작이다.
  actions?: ReactNode;
  // 기존 원본 필드 외에 추가로 표시할 연관 업무 요소이다.
  supplementalRelations?: ReactNode;
}) {
  // 개찰차수와 분류는 데이터 그룹 키일 뿐, 원본 화면에 없는 제목으로 출력하지 않는다.
  const sections = results.flatMap((result) => {
    // 가격 상세가 없는 개찰차수에는 빈 목록을 전달해 중첩 내용을 표시하지 않는다.
    const priceSections = result.price
      ? getOpeningResultPriceDisplay(result.price).sections
      : [];

    // 해당 개찰차수의 분류별 조회 결과를 원본 표시 섹션으로 변환하여 반환한다.
    return result.results.flatMap(({ query, detail, qualificationReview }) =>
      getOpeningResultDisplay(query, detail, noticePath).sections.map(
        (section, index) => ({
          // 개찰차수·업무 분류·섹션 순서로 서로 다른 조회 결과의 렌더링 키를 구분한다.
          key: `${result.openingRevision}/${query.classification}/${index}`,
          // 공고 내 목록에서 해당 분류의 첫 상세 섹션으로 바로 이동하는 주소다.
          anchor: index === 0 ? `opening-${result.openingRevision}-${query.classification}` : undefined,
          // 원본 표시 데이터에서 변환한 개별 상세 섹션을 보존한다.
          section,
          // 동일 개찰차수의 가격 정보는 공고정보 필드에만 연결한다.
          priceSections:
            section.kind === "fields" && section.title === "공고정보"
              ? priceSections
              : [],
          // 적격심사 필드가 존재하는 섹션에만 동일 차수와 분류의 적격심사 정보를 연결한다.
          qualificationReview:
            section.kind === "fields" &&
            qualificationReview &&
            section.fields.some(({ key }) => key === "qualificationReview")
              ? getQualificationReviewDisplay(qualificationReview)
              : undefined,
        }),
      ),
    );
  });

  // 민간 공지는 API가 실제 게시글 번호를 제공할 때만 본문 요약을 표시한다.
  const privateNotices = new Map<string, string>();
  for (const { results: entries } of results) {
    for (const { query, detail } of entries) {
      if (!privateNoticeBusinessCodes.has(query.businessCode)) continue;
      const notice = detail.noceMap;
      if (!notice || typeof notice !== "object" || !("pstNo" in notice)) continue;
      const number = display(notice.pstNo).trim();
      const summary = "bulkPstCn" in notice ? display(notice.bulkPstCn).trim() : "";
      if (!number || !summary) continue;
      // 문자 경계를 유지하며 원본 화면과 같은 UTF-8 100바이트까지 보여준다.
      let excerpt = "";
      for (const character of summary) {
        if (Buffer.byteLength(excerpt + character, "utf8") > 100) break;
        excerpt += character;
      }
      privateNotices.set(number, excerpt === summary ? excerpt : excerpt + "...");
    }
  }
  // 공지사항은 개찰결과 섹션보다 앞에 배치하며, 같은 게시글은 한 번만 표시한다.
  const notices = Array.from(
    new Map(
      results
        .flatMap((result) => (result.notice ? [result.notice] : []))
        .filter((notice) => !privateNotices.has(notice.pstNo))
        .map((notice) => [`${notice.bbsNo}/${notice.pstNo}`, notice] as const),
    ).values(),
  );

  // 제목, 공지사항, 개찰결과 섹션 및 추가 연관 정보를 하나의 상세 카드로 반환한다.
  return (
    <article className="grid min-w-0 gap-6 rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      {/* 동일 업무를 보는 사용자·관리자 상세에서 공통 관심 상태를 표시한다. */}
      <DetailTitle
        interest={
          <DetailInterest item={{ type: "opening-results", ...noticeKey }} />
        }
        title={title ?? "개찰결과 상세"}
        subtitle={`${noticeKey.number} / ${noticeKey.revision}`}
        business={business}
        originalHref={originalHref}
        headingLevel="h2"
        actions={actions}
      />
      {/* 공지사항이 없는 경우에는 제목과 빈 영역도 생성하지 않는다. */}
      {(notices.length > 0 || privateNotices.size > 0) && (
        <dl className="grid gap-2 border-t pt-4  pl-4 -mb-2 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="font-medium">공지사항</dt>
          <dd className="grid min-w-0 gap-2">
            {/* 민간 공지의 공개 요약은 게시글 번호로 중복을 제거해 표시한다. */}
            {Array.from(privateNotices, ([number, summary]) => (
              <p key={number} className="wrap-anywhere whitespace-pre-wrap">{summary}</p>
            ))}
            {/* 중복을 제거한 공지사항의 등록 시각과 게시글 제목을 표시한다. */}
            {notices.map((notice) => (
              <p
                key={`${notice.bbsNo}/${notice.pstNo}`}
                className="wrap-anywhere whitespace-pre-wrap"
              >
                ({formatG2bDisplayDateTime(display(notice.inptDt))}){" "}
                {display(notice.pstNm)}
              </p>
            ))}
          </dd>
        </dl>
      )}
      {/* 개찰결과의 기존 상세 섹션과 추가 연관 정보 영역을 함께 구성한다. */}
      <div className="grid min-w-0 gap-3">
        {/* 개찰결과 섹션을 기존 순서대로 표시하고 각 영역을 독립적으로 펼치거나 접을 수 있도록 구성한다. */}
        {sections.map(
          ({ key, anchor, section, priceSections, qualificationReview }) => (
            <Accordion
              key={key}
              id={anchor}
              type="multiple"
              defaultValue={[section.title]}
              className="min-w-0 border-t"
            >
              <DetailAccordionSection title={section.title} heading="h3">
                {/* 섹션의 표시 유형에 따라 공고정보 필드 또는 결과 테이블을 사용한다. */}
                {section.kind === "fields" ? (
                  <Fields
                    fields={section.fields}
                    priceSections={priceSections}
                    qualificationReview={qualificationReview}
                  />
                ) : section.totalCount !== undefined ? (
                  // 번호형 개찰결과 목록은 브라우저에 있는 전체 행을 나눠 표시한다.
                  <PaginatedOpeningResultTable table={section.table} totalCount={section.totalCount} />
                ) : (
                  <ResultTable table={section.table} />
                )}
              </DetailAccordionSection>
            </Accordion>
          ),
        )}
        {/* 추가 연관 업무가 존재하면 기존 상세 카드 내부에 독립적인 연관 정보 아코디언을 표시한다. */}
        {supplementalRelations && (
          <Accordion
            type="multiple"
            defaultValue={["연관 정보"]}
            className="min-w-0 border-t"
          >
            <DetailAccordionSection title="연관 정보" heading="h3">
              {supplementalRelations}
            </DetailAccordionSection>
          </Accordion>
        )}
      </div>
    </article>
  );
}
