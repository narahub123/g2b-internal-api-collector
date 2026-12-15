import { decodeHTMLStrict } from "entities";
import { Accordion } from "@/shared/ui/accordion";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import type { NoticeGuidanceEntry } from "../model/conditional-guidance";

// 나라장터 안내의 제목과 고정 본문을 수집 결과 ID로 찾는다.
const guidanceCopy = {
  "private-tender": {
    title: "수의시담·다자간시담 지정업체 안내",
    paragraphs: [
      "본 입찰공고는 수의시담/다자간수의시담 건입니다.",
      "정보공개 차원에서 공고되는 것으로 계약대상자가 아닌 업체는 참가할 수 없습니다.",
    ],
  },
  "concern-items": {
    title: "우려품목 공급입찰 입찰보증금 징구 안내",
    paragraphs: [
      "해당 공고 건은 무분별입찰 방지를 위해 입찰에 참여하는 모든 업체에게 입찰보증금을 징구하고 있습니다.",
      "입찰자께서는 공고문 내용을 숙지하시고 입찰에 참여하시기 바랍니다.",
    ],
  },
  "paper-company": {
    title: "페이퍼컴퍼니 의심업체 입찰보증금 납부 안내",
    paragraphs: [
      "해당 공고 건은 페이퍼컴퍼니 의심업체가 입찰보증금을 납부해야 하는 공고 건으로,",
      "입찰에 참여하고자 하는 업체는 페이퍼컴퍼니 의심업체 대상 여부 등 관련 유의사항을 숙지하시고 입찰에 참여하시기 바랍니다.",
    ],
  },
  "kangwon-land": {
    title: "강원랜드 식자재입찰 지정업체 안내",
    paragraphs: [
      "본 입찰공고는 강원랜드 식자재입찰 공고입니다.",
      "강원랜드에서 지명한 업체가 아닌 업체는 입찰에 참가할 수 없습니다.",
    ],
  },
  "construction-check": {
    title: "공사업 등록기준 입찰자격 사실조사 안내",
    paragraphs: [
      "해당 공사는 적격심사 대상자에 대하여 공사관계 법령에 따라 공사업 등록기준 충족여부(기술인,자본금,장비·사무실 등)를 사실조사(서류심사 및 현장조사)하는 입찰입니다.",
      "조사 결과 부적격으로 확인된 경우, 적격심사 기준에 따라 적격점수 감점처리하고 관할 기관에 (실태)조사 의뢰할 수 있습니다.",
      "상기 사항을 유의하시고 입찰에 참여하시기 바랍니다.",
    ],
  },
  "construction-forfeiture": {
    title: "공사업 등록기준 입찰자격 사실조사 및 입찰보증금 국고귀속 안내",
    paragraphs: [
      "< 해당 공사 적격심사 대상자에 대한 공사업 등록기준 입찰자격 사실조사 및 입찰보증금 국고귀속 안내 >",
      "1. (입찰자격 사실조사) 공사관계 법령에 따라 공사업 등록기준 충족여부(기술인, 자본금, 장비·사무실 등)를 사실조사(서류심사 및 현장조사)하는 입찰입니다. 조사결과 부적격으로 확인된 경우 적격심사 기준에 따라 적격점수 감점처리하고 관할 기관에 (실태)조사의뢰할 수 있습니다.",
      "2. (입찰보증금 국고귀속) 입찰자격 사실조사 결과 등록기준 미달로 적격심사 부적격 시 입찰보증금은 국고에 귀속됩니다.",
      "상기 사항을 유의하시고 입찰에 참여하시기 바랍니다.",
    ],
  },
  "safety-inspection": { title: "안전점검 수행기관 지정 안내", paragraphs: [] },
} satisfies Record<NoticeGuidanceEntry["id"], { title: string; paragraphs: string[] }>;

/**
 * 수집 시점에 판정된 공고 안내를 처음에 모두 열린 독립 섹션으로 표시한다.
 * @param props 공고에서 저장한 안내 목록. 이전 저장본은 전달하지 않는다.
 * @returns 공통 안내 아코디언. 표시할 안내가 없으면 화면을 구성하지 않는다.
 */
export function NoticeConditionalGuidance({ entries }: { entries?: readonly NoticeGuidanceEntry[] }) {
  // 기존 저장본이나 미대상 공고에는 안내 영역을 추가하지 않는다.
  if (!entries?.length) return null;
  // 별도 아코디언 루트를 사용해 기존 공고 섹션과 열림 상태를 공유하지 않는다.
  return (
    <Accordion aria-label="공고 안내" type="multiple" defaultValue={entries.map(({ id }) => id)} className="min-w-0 border-t">
      {/* 수집 모델의 순서를 유지하고 각 안내에 독립적인 항목을 부여한다. */}
      {entries.map((entry) => {
        // 공고 상태 ID에 맞는 원문과 항목 제목을 읽는다.
        const { title, paragraphs } = guidanceCopy[entry.id];
        // 고정 문단과 유형별 동적 본문을 하나의 안내에 구성한다.
        return (
          <DetailAccordionSection key={entry.id} value={entry.id} title={title}>
            <div className="grid gap-2 text-sm">
              {paragraphs.map((text) => <p key={text}>{text}</p>)}
              {/* 품목명은 전체 목록을 유지하고 엔티티만 해석해 일반 텍스트로 표시한다. */}
              {entry.id === "concern-items" && entry.items.length > 0 && (
                <div>
                  <p className="font-semibold">[대상 품목]</p>
                  <ul className="list-disc pl-5">
                    {entry.items.map((item, index) => <li key={index}>{decodeHTMLStrict(item)}</li>)}
                  </ul>
                </div>
              )}
              {/* 안전점검 수행기관 안내는 원본 명칭만 굵게 표시한다. */}
              {entry.id === "safety-inspection" && (
                <p>
                  본 입찰 공고는 「건설기술 진흥법」 제62조, 같은 법 시행령 제100조 및 제100조의2에 따른 안전점검 수행기관을 지정하는 공고로 조달청이 공고한{" "}
                  <strong>{decodeHTMLStrict(entry.organization)}</strong>에 등록된 자만 투찰 가능합니다
                </p>
              )}
            </div>
          </DetailAccordionSection>
        );
      })}
    </Accordion>
  );
}
