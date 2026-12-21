import { decodeHTMLStrict } from "entities";
import { openingResultQuery } from "@/entities/opening-result/model/opening-result";
import { formatG2bPhone } from "@/shared/lib/g2b-phone";
import type { Notice } from "./types";
import type { fields, getRelatedNoticeKeys, record, table } from "./notice-display";

/**
 * 비축 공고의 원본 본문과 물품 페이지를 나라장터의 섹션 및 표 순서로 구성한다.
 * @param payload 상세, 후속 물품 페이지 및 입찰진행 정보를 가진 원본 데이터.
 * @param builders 기존 공고 상세의 필드, 표 및 객체 변환 함수.
 * @param relatedNotices 원본 순서대로 확인한 관련공고 목록.
 * @param openingResultPath 저장된 개찰결과를 조회하는 내부 주소를 찾는 함수.
 * @param documents 공통 첨부파일 표 후보.
 * @param attachmentNotice 적용일 이후 비축 공고에 표시할 파일첨부 안내 원본.
 * @returns 비축 공고의 본문과 표를 기존 상세 컴포넌트에 전달할 섹션 목록.
 */
export function getReserveNoticeSections(
  payload: Record<string, unknown>,
  builders: { fields: typeof fields; table: typeof table; record: typeof record },
  relatedNotices: ReturnType<typeof getRelatedNoticeKeys>,
  openingResultPath: (key: { number: string; revision: string }) => string | undefined,
  documents: ReturnType<typeof table>[],
  attachmentNotice: NonNullable<Notice["documents"]>["reserveAttachmentNotice"],
) {
  // 일반공고와 같은 형식으로 값과 표를 표시한다.
  const { fields, table, record } = builders;
  // 비축 전용 응답에 있는 공고 본문을 사용한다.
  const detail = record(payload.dlBidPbancM);
  // 담당자 전화번호는 공통 함수로 표시하고 수집 원본은 그대로 둔다.
  const phone = typeof detail.pbancPicTlphNo === "string" ? formatG2bPhone(detail.pbancPicTlphNo) : undefined;
  // 나라장터는 R·T 공고에서만 낙찰방법세부기준 항목을 표시한다.
  const showMethodDetail = /^[RT]/.test(String(detail.bidPbancNo ?? ""));
  // 공고종류와 담당자 항목에 각각 원본의 상태명과 연락처를 붙인다.
  const display = {
    ...detail,
    kind: [detail.pbancKndNm, detail.pbancSttsNm && `(${detail.pbancSttsNm})`].filter(Boolean).join(" "),
    contact: [detail.pbancPicNm, phone && `(☎ ${phone})`].filter(Boolean).join(" "),
  };
  // 첫 페이지부터 순서대로 표시하고 후속 페이지 응답에서 물품 목록만 가져온다.
  const pages = Array.isArray(payload.reserveItemPages)
    ? [payload, ...payload.reserveItemPages] : [payload];
  // 원본 그리드는 단위명을 표시하고 실수요자의 단체번호가 없으면 미정으로 표시한다.
  const items = pages.flatMap((page) => {
    // 후속 페이지 원본에서도 구매 대상물품 배열을 읽는다.
    const rows = record(page).dlBidPbancItemL;
    // 표시용 값만 변환하고 원본의 물품 순서와 필드는 보존한다.
    return Array.isArray(rows) ? rows.map((value) => {
      // 공통 표에 전달할 물품 행에서 실수요자와 수량 단위를 확인한다.
      const row = record(value);
      // 이름이나 단위가 응답에 없으면 원본의 미정 규칙과 단위 코드로 표시한다.
      return {
        ...row,
        unit: row.prchsDtlItemUntNm || row.prchsDtlItemUntVal,
        etpsUntyGrpNm: row.etpsUntyGrpNo ? row.etpsUntyGrpNm : "미정",
      };
    }) : [];
  });
  // 적용 대상인 경우 메뉴 응답에 있는 안내문만 기존 공고 필드 표시로 전달한다.
  const attachmentHelp = record(attachmentNotice?.notice.dlMenuAtetMatrM).bulkAtetMatr;
  // 아코디언 제목과 중복되는 원본 제목만 표시에서 빼고 도움말에 시행일을 넣는다.
  const help = attachmentNotice && typeof attachmentHelp === "string"
    ? decodeHTMLStrict(attachmentHelp).replace(/<div class="help_title">[^<]*<\/div>/, "")
      .replace("aplcnYn1", attachmentNotice.appliesFrom.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1.$2.$3"))
    : undefined;
  // 본문, 구매 대상물품, 첨부, 진행 정보와 개찰 대상 진행현황을 원본 순서대로 전달한다.
  return [
    {
      title: "공고일반",
      fields: fields(display, [
        ["kind", "공고종류"], ["pbancPstgDt", "게시일시"],
        ["bidPbancNoOrd", "입찰공고번호"], ["usrDocNoVal", "참조번호"], ["bidPbancNm", "공고명"],
        ["pbancInstUntyGrpNm", "공고기관"], ["dmstUntyGrpNm", "수요기관"],
        ["lcrtTyNm", "계약구분"], ["rsrvCtrtFormNm", "계약형태"],
        ["bidMthdNm", "입찰방식"], ["rsrvSeNm", "비축구분"],
        ["bidCtrtMthdNm", "계약방법"], ["scsbdMthdNm", "낙찰방법"],
        ["scsbdMthdDtlsNm", "낙찰방법세부기준", showMethodDetail], ["rbidPrmsYn", "재입찰여부"],
      ]),
    },
    {
      title: "입찰집행 및 진행 정보",
      relatedNotices,
      fields: fields(display, [
        ["contact", "공고담당자"], ["slprRcptBgngDt", "입찰개시일시"],
        ["slprRcptDdlnDt", "입찰마감일시"], ["onbsPrnmntDt", "개찰(입찰)일시"],
        ["onbsPlacNm", "개찰장소"], ["bidDepoPayYn", "입찰서보증금 면제여부"],
        ["bidDepoPayTermDt", "보증금 납부일시"],
      ]),
    },
    // 순번은 공통 표에 맡기고 분류부터 실수요자까지 원본 열 순서를 유지한다.
    table("구매 대상물품", items, [
      ["bidClsfNo", "분류"], ["dtlsPrnmNo", "세부품명번호"], ["dtlsPrnmNm", "세부품명"],
      ["itemDtlSpecCn", "규격"], ["prchsDtlItemQty", "중량(수량)"], ["unit", "단위"], ["etpsUntyGrpNm", "실수요자"],
    ], undefined, undefined, true),
    // 파일첨부 안내가 적용되는 공고에만 다운로드 표 앞에 안내 내용을 표시한다.
    ...(help ? [{ title: "파일첨부 관련 안내사항", fields: fields({ help }, [["help"]]) }] : []),
    // 원본 파일첨부 영역에 기존 다운로드 표를 배치한다.
    ...documents.filter(({ title }) => title === "파일첨부"),
    // 제출 등 일정의 시작·종료를 보여 주는 표와 실제 개찰 진행현황 표를 각각 구성한다.
    table("입찰진행정보", payload.dlBidPgstL, [
      ["subject", "진행명"], ["prgNm", "진행방법"], ["startDt", "시작일시"],
      ["endDt", "종료일시"], ["placNm", "장소"],
    ], undefined, undefined, true),
    table("입찰진행현황", payload.dlBidBasePgstL, [
      ["bidPbancNoOrd", "입찰공고번호"], ["bidPrgrsOrd", "재입찰번호"],
      ["bidPbancNm", "공고명"], ["onbsPrnmntDt", "개찰일시"], ["bidPgstNm", "진행현황"],
    ], (row) => {
      // 개찰 조회가 가능한 행에 기존 결과 보기 주소를 연결한다.
      const query = openingResultQuery(row, detail);
      // 저장된 결과를 찾을 수 없는 경우 진행현황 원문만 표시한다.
      return query ? openingResultPath(query) : undefined;
    }, "bidPgstNm", true),
  ];
}
