import type { ReactNode } from "react";
import Link from "next/link";
import {
  attachmentGroup,
  publicAttachmentFiles,
} from "@/shared/model/g2b/g2b-attachments";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { Accordion } from "@/shared/ui/accordion";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import { DetailTitle } from "@/shared/ui/g2b/DetailTitle";
import { DetailInterest } from "@/features/g2b-interest/DetailInterest";
import { resolveG2bBusiness } from "@/shared/lib/g2b/g2b-business";
import type { PriorSpec } from "../model/prior-spec";
import { priorSpecDisplay } from "../model/prior-spec-display";
import type { AttachmentPreviewLookup } from "@/shared/model/g2b/attachment-extraction";
import { AttachmentTable } from "@/shared/ui/g2b/AttachmentTable";

// 상세 화면에서 이동 가능한 링크에 적용할 공통 스타일이다.
const linkStyle = "text-primary underline underline-offset-2";

/**
 * 사전규격의 복합 목록을 상세 아코디언 내부의 테이블로 표시한다.
 * 전체 건수를 표시하고 원본 표시 데이터에 정의된 열과 행의 순서를 유지한다.
 * 조회된 데이터가 없으면 빈 목록 안내를 표시한다.
 * @param props 사전규격 표시 데이터에서 변환한 테이블 정보.
 * @param props.title 테이블과 아코디언의 제목.
 * @param props.columns 테이블의 열 식별자와 표시 이름.
 * @param props.rows 테이블에 표시할 행별 데이터.
 * @returns 전체 건수와 데이터 테이블을 포함하는 상세 아코디언.
 */
function DetailTable({
  title,
  columns,
  rows,
}: ReturnType<typeof priorSpecDisplay>["tables"][number]) {
  // 복합 목록의 제목과 전체 건수, 데이터 테이블을 하나의 상세 영역으로 반환한다.
  return (
    <DetailAccordionSection title={title} heading="h3">
      {/* 조회된 전체 데이터 건수를 표시한다. */}
      <p className="mb-2 text-sm text-muted-foreground">전체 {rows.length}건</p>
      {/* 테이블이 화면 너비를 초과하면 가로 스크롤을 제공한다. */}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-left text-sm" aria-label={title}>
          {/* 원본 표시 데이터에 정의된 열 순서대로 테이블 제목을 표시한다. */}
          <thead className="bg-secondary">
            <tr>
              {columns.map(({ key, label }) => (
                <th
                  key={key}
                  scope="col"
                  className="whitespace-nowrap px-3 py-2"
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {/* 조회된 데이터가 없으면 전체 열을 사용하는 빈 목록 안내를 표시한다. */}
            {rows.length === 0 && (
              <tr className="border-t">
                <td
                  colSpan={columns.length}
                  className="px-3 py-2 text-center text-muted-foreground"
                >
                  조회된 내역이 없습니다.
                </td>
              </tr>
            )}
            {/* 조회된 데이터를 원본 표시 순서대로 반복하여 행을 구성한다. */}
            {rows.map((row, index) => (
              <tr key={index} className="border-t">
                {/* 각 행의 데이터를 정의된 열 순서에 맞춰 표시한다. */}
                {columns.map(({ key }, column) => (
                  <td key={key} className="whitespace-pre-wrap px-3 py-2">
                    {row[column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DetailAccordionSection>
  );
}

/**
 * 사전규격 상세와 복합 목록, 첨부를 원본 순서대로 아코디언에 표시한다.
 * 저장된 원본 응답을 표시 데이터로 변환하고 첨부 목록의 수집 상태를 확인한다.
 * 기본정보, 복합 목록, 첨부파일 및 의견을 기존 순서대로 표시한다.
 * 추가 연관 업무가 전달되면 기존 상세 카드 내부의 연관 정보 영역에 표시한다.
 * @param props 나라장터 상세 응답과 첨부 목록을 담은 저장된 사전규격과 제목 영역의 동작 및 연관 업무 링크.
 * @param props.spec 저장된 사전규격 상세 정보.
 * @param props.previewLookup 첨부파일 미리보기 정보를 조회하는 선택적 함수.
 * @param props.orderPlanPath 발주계획번호에 대응하는 상세 이동 경로를 반환하는 함수.
 * @param props.actions 제목 영역에 표시할 선택적 업무 동작.
 * @param props.supplementalRelations 기존 원본 필드와 중복되지 않는 추가 연관 업무 표시 요소.
 * @returns 페이지에 넣을 사전규격 상세 본문.
 */
export function PriorSpecDetail({
  previewLookup,
  spec,
  orderPlanPath,
  actions,
  supplementalRelations,
}: {
  // 화면에 표시할 저장된 사전규격 원본과 첨부 정보를 전달받는다.
  spec: PriorSpec;
  // 첨부파일 미리보기 정보가 필요한 경우 조회 함수를 전달받는다.
  previewLookup?: AttachmentPreviewLookup;
  // 발주계획번호에 대응하는 상세 이동 경로를 동기 또는 비동기로 제공한다.
  orderPlanPath: (number: string) => string | undefined | Promise<string | undefined>;
  // 제목 영역에 표시할 수집 등의 업무 동작을 전달받는다.
  actions?: ReactNode;
  // 기존 원본 필드 외에 추가로 표시할 연관 업무 요소를 전달받는다.
  supplementalRelations?: ReactNode;
}) {
  // 현재 사전규격의 첨부파일 다운로드에 사용할 API 기본 경로를 구성한다.
  const endpoint = `/api/prior-specs/${encodeURIComponent(spec.number)}`;

  // 저장된 원본 응답을 제목, 기본정보, 복합 목록 및 의견 표시 데이터로 변환한다.
  const { title, rows, tables, opinions } = priorSpecDisplay(spec.payload);

  // 사전규격 원본에 포함된 첨부파일 그룹 식별자를 확인한다.
  const group = attachmentGroup(spec.payload.dlBfSpecM.untyAtchFileNo);

  // 첨부파일 그룹과 저장된 첨부 정보를 이용해 표시할 파일 목록을 구성한다.
  const files = publicAttachmentFiles(group, spec.attachments, "prior-spec");

  // 첨부파일 그룹은 존재하지만 첨부 목록이 아직 수집되지 않았는지 확인한다.
  const pending = Boolean(group && !spec.attachments);

  // 표시할 파일이 있거나 첨부 목록 수집이 필요한 경우 첨부 영역을 표시한다.
  const showFiles = files.length > 0 || pending;

  // 기본정보와 복합 목록을 최초 진입 시 펼쳐진 상태로 표시한다.
  const sections = ["기본정보", ...tables.map(({ title }) => title)];

  // 첨부 영역을 표시하는 경우 최초 진입 시 펼쳐진 상태로 구성한다.
  if (showFiles) sections.push("파일첨부");

  // 의견 데이터가 존재하면 해당 영역도 펼쳐진 상태로 구성한다.
  if (opinions) sections.push(opinions.title);

  // 추가 연관 정보가 존재하면 해당 영역도 펼쳐진 상태로 구성한다.
  if (supplementalRelations) sections.push("연관 정보");

  // 나라장터 사전규격 상세 화면은 사전규격등록번호를 bfSpecRegNo로 전달한다.
  const originalHref = `https://www.g2b.go.kr/link/PRVA004_02/single/?${new URLSearchParams(
    {
      bfSpecRegNo: spec.number,
    },
  )}`;

  // 제목과 상세 정보, 추가 연관 업무를 하나의 상세 카드로 반환한다.
  return (
    <article className="grid min-w-0 gap-6 rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      {/* 동일 업무를 보는 사용자·관리자 상세에서 공통 관심 상태를 표시한다. */}
      <DetailTitle
        interest={<DetailInterest item={{ type: "prior-specs", number: spec.number, revision: "" }} />}
        title={title.trim() ? title : "사전규격 상세"}
        subtitle={spec.number}
        business={resolveG2bBusiness(spec.payload.dlBfSpecM.prcmBsneSeCd, spec.payload.dlBfSpecM.prcmBsneSeCdNm)}
        originalHref={originalHref}
        actions={actions}
      />
      {/* 각 상세 영역을 독립적으로 펼치거나 접을 수 있도록 구성한다. */}
      <Accordion
        type="multiple"
        defaultValue={sections}
        className="min-w-0 border-t"
      >
        {/* 사전규격의 기본정보를 기존 원본 표시 순서대로 제공한다. */}
        <DetailAccordionSection title="기본정보" heading="h3">
          <dl className="grid gap-3 text-sm">
            {/* 기본정보의 각 필드에 원본 값과 연관 업무 이동 경로를 표시한다. */}
            {rows.map(async ({ key, label, value, extra, link, prefix, suffix }) => {
              // 발주계획번호 필드인 경우에만 원본 값을 업무 번호로 정규화한다.
              const orderPlan =
                key === "oderPlanNo" ? g2bNumber(value) : undefined;

              // 유효한 발주계획번호가 존재하면 상세 이동 경로가 준비될 때까지 기다린다.
              const orderPlanHref = orderPlan && await orderPlanPath(orderPlan);

              // 필드 이름과 원본 값, 이동 링크 및 부가 정보를 포함하는 행을 반환한다.
              return (
                <div
                  key={key}
                  className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]"
                >
                  {/* 원본 표시 데이터에서 정의한 필드 이름을 표시한다. */}
                  <dt className="whitespace-pre-line text-muted-foreground">
                    {label}
                  </dt>
                  {/* 필드의 종류에 따라 연결 상세 또는 일반 값을 표시한다. */}
                  <dd className="min-h-5 wrap-anywhere whitespace-pre-wrap">
                    {key === "linkedDetail" ? (
                      <>
                        {/* 연결 상세의 부가 안내 정보를 표시한다. */}
                        <div>{extra}</div>
                        {/* 연결 주소가 존재하면 이동 링크를 제공하고 없으면 원본 값을 표시한다. */}
                        <div>
                          ☞ 클릭 :{" "}
                          {link ? (
                            <a href={link} className={linkStyle}>
                              {value}
                            </a>
                          ) : (
                            value
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        {/* 값 앞에 표시할 부가 문구가 존재하면 함께 표시한다. */}
                        {prefix && <span className="mr-2">{prefix}</span>}
                        {/* 발주계획 상세 경로가 존재하면 이동 링크를 제공하고 없으면 원본 값을 유지한다. */}
                        {orderPlanHref ? (
                          <Link
                            href={orderPlanHref}
                            className={linkStyle}
                          >
                            {value}
                          </Link>
                        ) : (
                          value
                        )}
                        {/* 값 뒤에 표시할 부가 문구가 존재하면 함께 표시한다. */}
                        {suffix && <span className="ml-1">{suffix}</span>}
                        {/* 추가 설명이 존재하면 필드 값 아래에 표시한다. */}
                        {extra && <div>{extra}</div>}
                      </>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </DetailAccordionSection>
        {/* 복합 목록을 원본 표시 순서대로 각각의 상세 아코디언에 표시한다. */}
        {tables.map((table) => (
          <DetailTable key={table.title} {...table} />
        ))}
        {/* 표시할 파일이 있거나 첨부 목록 수집이 필요한 경우 첨부 영역을 제공한다. */}
        {showFiles && (
          <DetailAccordionSection title="파일첨부" heading="h3">
            {/* 첨부 목록의 수집 여부에 따라 수집 안내 또는 파일 테이블을 표시한다. */}
            {pending ? (
              <p className="text-muted-foreground">
                첨부 목록이 아직 수집되지 않았습니다.
                {/* 수집 동작이 제공되는 화면에서는 재수집 안내를 함께 표시한다. */}
                {actions && " 재수집으로 조회할 수 있습니다."}
              </p>
            ) : (
              // 저장된 첨부파일과 미리보기 조회 및 다운로드 경로를 공용 첨부 테이블에 전달한다.
              <AttachmentTable
                files={files}
                getAttachmentPreview={previewLookup && ((seq) => previewLookup("prior-spec", group, seq))}
                getDownloadHref={(file) =>
                  `${endpoint}/attachments/${file.seq}`
                }
              />
            )}
          </DetailAccordionSection>
        )}
        {/* 의견 데이터가 존재하면 기존 복합 목록 컴포넌트로 표시한다. */}
        {opinions && <DetailTable {...opinions} />}
        {/* 추가 연관 업무가 존재하면 기존 상세 카드 내부에 연관 정보 영역을 표시한다. */}
        {supplementalRelations && (
          <DetailAccordionSection title="연관 정보" heading="h3">
            {supplementalRelations}
          </DetailAccordionSection>
        )}
      </Accordion>
    </article>
  );
}
