import type { ReactNode } from "react";
import { Accordion } from "@/shared/ui/accordion";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import { DetailTitle } from "@/shared/ui/g2b/DetailTitle";
import { DetailInterest } from "@/features/g2b-interest/DetailInterest";
import { resolveG2bBusiness } from "@/shared/lib/g2b/g2b-business";
import { type ContractRequest } from "../model/contract-request";

import {
  detailValue,
  formatValue,
  getContractRequestDisplay,
} from "../model/contract-request-display";

/**
 * 계약요청 상세의 개별 필드를 정의된 표시 순서대로 출력한다.
 * 원본 상세 데이터에서 각 필드의 표시값을 확인하고,
 * 표시값이 정의되지 않은 필드는 제외하며 나머지 필드의 이름과 값을 표시한다.
 * @param props 계약요청 원본 상세 데이터와 표시할 필드 목록.
 * @param props.detail 필드의 표시값을 가져올 계약요청 원본 상세 데이터.
 * @param props.fields 필드 식별자와 표시 이름으로 구성된 목록.
 * @returns 계약요청 상세 필드의 이름과 값을 포함하는 목록.
 */
function DetailFields({
  detail,
  fields,
}: {
  // 표시값을 가져올 계약요청 원본 상세 데이터이다.
  detail: Record<string, unknown>;
  // 원본 표시 순서에 따라 출력할 필드 식별자와 표시 이름이다.
  fields: readonly (readonly [string, string])[];
}) {
  // 표시 가능한 상세 필드의 이름과 값을 목록으로 반환한다.
  return (
    <dl className="grid gap-3 text-sm">
      {/* 정의된 필드 목록을 순서대로 반복하며 표시값을 확인한다. */}
      {fields.map(([key, label]) => {
        // 원본 상세 데이터에서 현재 필드에 대응하는 표시값을 가져온다.
        const value = detailValue(detail, key);

        // 표시값이 정의되지 않은 필드는 화면에 출력하지 않는다.
        if (value === undefined) return null;

        // 표시 가능한 필드의 이름과 값을 기존 상세 레이아웃에 맞춰 반환한다.
        return (
          <div
            key={`${key}/${label}`}
            className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]"
          >
            {/* 표시 데이터에 정의된 필드 이름을 출력한다. */}
            <dt className="text-muted-foreground">{label}</dt>
            {/* 변환된 필드 값을 줄바꿈을 유지하여 표시한다. */}
            <dd className="wrap-anywhere whitespace-pre-wrap">{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * 계약요청 상세와 품목을 아코디언으로 표시한다.
 * 저장된 계약요청 원본과 품목을 표시 데이터로 변환한다.
 * 상세 섹션과 요청금액정보, 요청물품목록을 기존 표시 조건과 순서에 따라 구성한다.
 * 추가 연관 업무가 전달되면 기존 상세 카드 내부의 마지막 영역에 표시한다.
 * @param props 저장된 계약요청과 품목 및 제목 영역의 동작과 추가 연관 정보.
 * @param props.contractRequest 저장된 계약요청 상세와 품목 정보.
 * @param props.actions 상세 제목 영역에 표시할 선택적 업무 동작.
 * @param props.supplementalRelations 추가로 표시할 연관 업무 요소.
 * @returns 페이지 또는 탭에 넣을 계약요청 상세 본문.
 */
export function ContractRequestDetail({
  contractRequest,
  actions,
  supplementalRelations,
}: {
  // 화면에 표시할 저장된 계약요청 상세와 품목 정보이다.
  contractRequest: ContractRequest;
  // 상세 제목 영역에 표시할 선택적 업무 동작이다.
  actions?: ReactNode;
  // 기존 상세 카드 내부에 추가로 표시할 연관 업무 요소이다.
  supplementalRelations?: ReactNode;
}) {
  // 저장된 계약요청에서 원본 상세, 품목 목록, 계약요청번호 및 차수를 가져온다.
  const { detail, items, number, revision } = contractRequest;

  // 원본 상세와 품목을 화면에 표시할 섹션, 금액 필드 및 품목 테이블 정보로 변환한다.
  const { sections, amountFields, showAmounts, columns, showItemList } =
    getContractRequestDisplay(detail, items);

  // 제목, 상세 섹션, 요청물품정보 및 추가 연관 정보를 하나의 상세 카드로 반환한다.
  return (
    <article className="grid min-w-0 gap-6 rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      {/* 동일 업무를 보는 사용자·관리자 상세에서 공통 관심 상태를 표시한다. */}
      <DetailTitle
        interest={
          <DetailInterest
            item={{ type: "contract-requests", number, revision }}
          />
        }
        title={formatValue(detail.bizNm) ?? "계약요청 상세"}
        subtitle={`${number} / ${revision}`}
        business={resolveG2bBusiness(undefined, detail.prcmBsneAreaNm)}
        headingLevel="h2"
        actions={actions}
      />
      {/* 기존 상세 섹션과 요청물품정보를 펼쳐서 표시하고 추가 연관 정보가 있으면 함께 펼친다. */}
      <Accordion
        type="multiple"
        defaultValue={[
          ...sections.map(({ title }) => title),
          "요청물품정보",
          ...(supplementalRelations ? ["연관 정보"] : []),
        ]}
        className="min-w-0 border-t"
      >
        {/* 계약요청의 상세 섹션을 원본 표시 순서대로 구성한다. */}
        {sections.map(({ title, fields }) => (
          <DetailAccordionSection key={title} title={title} heading="h3">
            {/* 현재 섹션에 해당하는 원본 상세 필드를 표시한다. */}
            <DetailFields detail={detail} fields={fields} />
          </DetailAccordionSection>
        ))}
        {/* 요청금액정보 또는 요청물품목록을 표시할 수 있는 경우 요청물품정보 영역을 제공한다. */}
        {(showAmounts || showItemList) && (
          <DetailAccordionSection title="요청물품정보" heading="h3">
            {/* 요청금액정보의 표시 조건을 충족하고 금액 필드가 존재하면 해당 정보를 표시한다. */}
            {showAmounts && amountFields && (
              <div className="mb-4 grid gap-3">
                <h4 className="font-medium">요청금액정보</h4>
                <DetailFields detail={detail} fields={amountFields} />
              </div>
            )}
            {/* 요청물품목록의 표시 조건을 충족하면 품목 테이블을 제공한다. */}
            {showItemList && (
              <>
                <h4 className="mb-3 font-medium">요청물품목록</h4>
                {/* 품목 테이블이 화면 너비를 초과하면 가로 스크롤을 제공한다. */}
                <div className="overflow-x-auto rounded-md border">
                  <table
                    className="w-full text-left text-sm"
                    aria-label="요청물품목록"
                  >
                    {/* 표시 데이터에 정의된 열 순서대로 품목 테이블의 제목을 구성한다. */}
                    <thead className="bg-secondary">
                      <tr>
                        {columns.map(([key, label]) => (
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
                      {/* 저장된 품목 목록을 기존 순서대로 반복하여 테이블의 행을 구성한다. */}
                      {items.map((item, index) => (
                        <tr key={index} className="border-t">
                          {/* 각 품목의 데이터를 정의된 열 순서에 맞춰 표시값으로 변환한다. */}
                          {columns.map(([key]) => (
                            <td key={key} className="px-3 py-2">
                              {formatValue(item[key], key)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </DetailAccordionSection>
        )}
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
