import { formatG2bPhone } from "@/shared/lib/g2b-phone";
import { formatG2bDisplayDateTime, formatG2bDisplayNumber } from "@/shared/lib/g2b/g2b-display-format";
import { constructionSpecificationFiles } from "./construction-specifications";
import { originalNoticeHref } from "./notice-detail";
import { agreementNoticeText, inlineRestrictionFields } from "./notice-inline-display";
import type { Notice } from "./types";

// 원본 화면에서 공용 섹션과 공사 전용 섹션을 배치하는 순서다.
export const constructionSectionOrder = [
  "공고안내", "공고일반", "설계서", "투찰제한-일반",
  "입찰참가자격 및 참가자등록안내", "공종별 전체지분율", "입찰진행정보", "입찰진행정보 기타",
  "제출서류", "가격", "기초금액공개", "A 정보", "적격심사", "심사", "부공종",
  "평가대상 주력분야", "지명업체", "공고기관 담당자정보", "수요기관 담당자정보 목록",
  "연관정보", "입찰진행현황", "파일첨부",
] as const;

// 공고 상세에서 사용 중인 필드·표 변환을 공사 표시에도 동일하게 적용한다.
type DisplayHelpers = Pick<typeof import("./notice-display"), "fields" | "table" | "record" | "displayValue">;

/**
 * 원본 그리드에서 병합할 수 있는 두 업종 열의 연속 행을 찾고 병합 범위를 셀에 기록한다.
 * @param rows 원본 순서로 정렬된 표시 행. 앞의 두 셀은 구분과 평가대상 업종이다.
 * @param columns 표시 순서에 맞춘 원본 필드 키와 열 제목.
 * @returns 기존 표시값에 병합 범위와 숫자 정렬을 더한 행.
 */
function getFocusTableRows(
  rows: ReturnType<DisplayHelpers["table"]>["rows"],
  columns: readonly (readonly [string, string])[],
) {
  // 표시값을 복사해 공용 표의 반환값을 보존하고 금액과 평가비율을 오른쪽에 정렬한다.
  const displayRows = rows.map((row) => row.map((cell, index) => ({
    ...cell,
    rowSpan: undefined as number | undefined,
    alignRight: ["prspAmt", "prspPrce", "vatAmt", "evlRt"].includes(columns[index][0]),
  })));

  // 구분과 평가대상 업종만 대상으로 삼고 나머지 열은 각 행의 값을 표시한다.
  for (const column of [0, 1]) {
    // 현재 연속 그룹의 첫 행을 기억해 이후 행이 포함될 때 병합 길이를 갱신한다.
    let start = 0;
    // 첫 행 이후부터 앞 행과 비교해 연속 그룹의 경계를 찾는다.
    for (let index = 1; index < displayRows.length; index += 1) {
      // 병합 후보 셀과 직전 행의 같은 열을 가져온다.
      const row = displayRows[index];
      const previous = displayRows[index - 1];
      const cell = row[column];
      // 같은 업종명도 구분이 바뀌면 다음 그룹에서 다시 표시한다.
      const sameGroup = column === 0 || row[0].value === previous[0].value;
      // 빈 셀이나 다른 값은 독립 셀로 유지하고 이후 병합의 시작점으로 삼는다.
      if (!sameGroup || cell.value === undefined || cell.value !== previous[column].value) {
        // 다음 행이 같은 값을 가지면 이 행부터 병합한다.
        start = index;
        continue;
      }
      // 그룹의 첫 셀이 현재 행까지 차지하도록 늘리고 현재 셀은 렌더링에서 제외한다.
      displayRows[start][column].rowSpan = index - start + 1;
      cell.rowSpan = 0;
    }
  }

  // 순번과 각 행의 나머지 데이터는 공용 테이블이 기존 순서로 표시한다.
  return displayRows;
}

/**
 * 공사 화면에서 일반 공고와 다르게 표시하는 항목을 구성한다.
 * @param payload 나라장터 공사 상세 원본.
 * @param documents 공사 전용 문서 조회 결과.
 * @param helpers 기존 공고 표시값과 표를 구성하는 공통 함수.
 * @returns 기존 상세 렌더러가 사용하는 공사 필드 섹션과 표 섹션.
 */
export function getConstructionNoticeSections(payload: Notice["payload"], documents: Notice["documents"], helpers: DisplayHelpers) {
  // 원본 객체는 그대로 두고 개별 섹션에 필요한 값을 추린다.
  const { fields, table, record, displayValue } = helpers;
  const detail = record(payload.dmItemMap);
  const guide = record(payload.dmItemGuidMap);
  const amount = record(payload.dmAamtMap);
  // 공고문과 입찰 조건에 따라 원본 화면에서 보이는 항목을 결정한다.
  const standard = detail.stdPbancDocAplcnYn === "Y";
  const license = detail.lcnsLmtYn === "Y";
  const capacity = detail.cnscAbltEvlAmtLmtYn === "Y";
  const local = detail.lcrtTyCd === "계040002";
  const national = detail.lcrtTyCd === "계040001";
  const mainFields = detail.intpMfldEvlYn === "Y";
  const showQuality = amount.qualityMacostATrgetBidYn === "Y" && amount.qualityMacostInputSpuseComptYn === "Y";
  const released = amount.bpfaaRlsYn === "Y";
  // 공사 종류, 공고명 표시와 복합 필드에 쓸 문자열을 조합한다.
  const combined = {
    ...detail,
    kind: [detail.pbancKndNm, detail.pbancSttsNm].map(displayValue).filter(Boolean).join(" "),
    agreement: [detail.aagrSbmsnElctHdwrSeNm, detail.jintSyddCmnMthoNm].map(displayValue).filter(Boolean).join(" / "),
    constructionLaw: [detail.faciAplcnYnNm, detail.cbsarSeNm].map(displayValue).filter(Boolean).join(" / "),
    duration: [
      displayValue(detail.prtmBizNody) && `금차: ${detail.prtmBizNody}일`,
      displayValue(detail.totlBizNody) && `총: ${detail.totlBizNody}일`,
    ].filter(Boolean).join(" / "),
    regionGuide: detail.jintSyddCmnMthoCd === "" && typeof detail.rgnLmtGuidCn === "string"
      ? detail.rgnLmtGuidCn.replace("단독으로 입찰", "입찰") : detail.rgnLmtGuidCn,
  };
  // 물량내역서 팝업은 파일을 받기 전에 나라장터 다운로드 이력을 기록하므로 원본 상세로 연결한다.
  const originalHref = originalNoticeHref({
    number: String(detail.bidPbancNo), revision: String(detail.bidPbancOrd).padStart(3, "0"),
  });
  // 규격서 목록에서 접근 가능한 종류별 파일을 선택한다.
  const files = constructionSpecificationFiles(payload, documents);
  const quantities = files.filter(({ kind }) => kind === "첨020213");
  const failed = documents?.unavailable?.includes("construction-specifications");
  // 공개 예정 시각은 다른 공고 일시와 같은 형식으로 표시한다.
  const scheduledRelease = displayValue(detail.smitRlsPrnmntDt);
  // 조회가 실패한 경우 미공개 또는 미첨부 상태로 표시하지 않는다.
  const quantityStatus = failed ? "물량내역서 조회 실패" : detail.lisBidYn === "Y"
    ? detail.isPpsYn === "Y"
      ? scheduledRelease ? `${formatG2bDisplayDateTime(scheduledRelease)} 공개 예정입니다.` : "공개 이전입니다."
      : undefined
    : "해당없음";
  // 세부심사요령과 조사내역서를 원본 순서로 배치하고 링크를 공고와 첨부 순번에 묶는다.
  const specLinks = (failed ? [] : files).filter(({ kind }) => kind !== "첨020213")
    .sort((a, b) => a.kind === b.kind ? 0 : a.kind === "첨020214" ? -1 : 1)
    .map(({ kind, seq, filename }) => ({
    label: kind === "첨020214" ? "세부심사요령" : "조사내역서(관급포함)",
    value: filename,
    href: `/api/notices/${encodeURIComponent(String(detail.bidPbancNo))}/${encodeURIComponent(String(detail.bidPbancOrd).padStart(3, "0"))}/attachments/${seq}?source=construction-specification`,
  }));
  // 원본은 시평액 표와 허용업종 표를 각각 제한 설정에 따라 표시한다.
  const allowed = Array.isArray(payload.dmItemList6) && payload.dmItemList6.length
    ? payload.dmItemList6 : [{ no: "-", lmtIntpNm: standard ? "해당없음" : "공고서참조" }];
  // 허용업종 대체 행과 시평액 제한 행은 기존 유형별 공개 조건을 적용한다.
  const allowedTable = table("투찰가능한업종", license ? allowed : undefined,
    [["lmtIntpNm", "투찰가능한업종"], ["bidPrmsIntpNm", "허용업종"]], undefined, undefined, "no");
  // 시평액 안내와 표를 동일한 펼침 항목으로 전달한다.
  const capacityTable = table("시평액제한", capacity ? payload.dmItemList7 : undefined,
    [["lmtGupSqnoNm", "그룹"], ["licenseNm", "제한업종"], ["cnscAbltEvlAmt", "시평액(원)"]], undefined, undefined, "no");
  // 주공종 행을 제외하고 남은 배열의 순서를 유지한다.
  const subTrades = Array.isArray(payload.dmItemList4) ? payload.dmItemList4.map(record)
    .filter((row) => !detail.mindCd || row.subIntpCd !== detail.mindCd) : [];
  // 주력분야 평가 대상 공고만 원본 행 순서로 업종명과 평가비율을 준비한다.
  const focus = mainFields && Array.isArray(payload.dlEvlMfrcFldL) ? payload.dlEvlMfrcFldL.map((value) => {
    // 공통 변환으로 원본 행에서 공사 분류별 대체 이름에 필요한 필드를 읽는다.
    const row = record(value);
    // 원본 표시명이 비면 종합공사는 두 이름을 연결하고 시설물유지관리는 허용업종을 사용한다.
    const industry = detail.cbsarSeCd === "건060001" ? [row.intpNm, row.mtmkPrmsIntpNm].map(displayValue).filter(Boolean).join(" - ")
      : detail.cbsarSeCd === "건060003" ? row.mtmkPrmsIntpNm : row.intpNm;
    // 비율을 원본 그리드에서 사용하는 최대 소수 한 자리의 표시값으로 바꾼다.
    const rate = displayValue(row.evlRt);
    // 표시용 복사본에만 대체 이름과 서식을 반영한다.
    return { ...row, evlTrgtIntpDisplayNm: displayValue(row.evlTrgtIntpDisplayNm) ?? industry,
      evlRt: rate === undefined ? undefined : formatG2bDisplayNumber(rate, 1) };
  }) : [];
  // 상호시장 진출이 허용된 종합공사는 원본의 별도 업종 머리글을 사용한다.
  const industryLabel = detail.cbsarConmAdncPsbltyYn === "Y" && detail.cbsarSeCd === "건060001"
    ? "당해업종-상호시장허용업종" : "전문업종";
  // 원본 열 순서를 유지하며 추정금액과 부가가치세는 국가계약법에서만 포함한다.
  const focusColumns = [
    ["ctknTyNm", "구분"], ["evlTrgtIntpDisplayNm", industryLabel], ["intpMfldNm", "주력분야"],
    ["prspAmt", "추정금액"], ["prspPrce", "추정가격"], ["vatAmt", "부가가치세"], ["evlRt", "평가비율"],
  ] as const;
  // 계약법에 맞춰 선택한 열은 전체 행에 값이 없어도 머리글과 빈 셀을 표시한다.
  const visibleFocusColumns = focusColumns.filter(([key]) => national || (key !== "prspAmt" && key !== "vatAmt"));
  // 공용 표 변환으로 행과 표시값을 구성하고 기존 순번만 있는 행도 유지한다.
  const focusTable = table("평가대상 주력분야", focus, visibleFocusColumns, undefined, undefined, true, true);
  // 공사 상세의 수요기관 목록은 일반 상세와 다른 배열을 사용한다.
  const contacts = payload.dmItemList3;
  // 공고 담당자 연락처에 기존 전화번호 표시 규칙을 적용한다.
  const officerPhone = formatG2bPhone(displayValue(detail.pbancPicTlphNo) ?? "");
  const officer = [displayValue(detail.pbancPicNm), officerPhone && `( ☎ ${officerPhone} )`].filter(Boolean).join(" ");
  // 지방계약법과 별도 적용 기준을 충족한 국가계약법 공고만 업종평가비율을 표시한다.
  const showTradeRate = local || (documents?.construction?.mainTradeRateApplies === true && detail.scsbdMthdDtlsCrtrNo !== "00805");

  // 공사 상세가 사용하는 필드 순서와 배열별 표를 공용 렌더러에 전달한다.
  return [
    { title: "공고일반", fields: [
      ...fields(combined, [
        ["kind", "공고종류"], ["pbancPstgDt", "게시일시"], ["bidPbancText", "입찰공고번호"], ["usrDocNoVal", "참조번호"],
        ["bidPbancNm", "공고명"], ["bidMthdNm", "입찰방식"], ["scsbdMthdNm", "낙찰방법"],
        ["scsbdMthdDtlsNm", "낙찰방법세부기준", /^[RT]/.test(String(detail.bidPbancNo))],
      ]),
      ...fields(guide, [["bulkPbancScsbdMthdCn", " ", standard, "낙찰방법 안내"]]),
      ...fields(combined, [
        ["stdCtrtMthdNm", "계약방법"], ["ctrtTyNm", "계약구분"], ["dmstcOvrsSeNm", "국제입찰구분"], ["wtoBidRsnNm", "국내/국제입찰사유"],
        ["rbidPrmsYnNm", "재입찰여부"], ["grnteCrdrNm", "채권자명"], ["agreement", "공동수급협정서 제출 및 구성방식"],
        ["pqRqdcRcptElctHdwrSeNm", detail.scsbdMthdCd === "낙030012" ? "적격성심사신청서" : "PQ심사신청서"],
      ]),
      // 공사의 기존 면허 예외 조건에 원문 안내를 적용한다.
      ...fields({ agreementNoticeText }, [["agreementNoticeText", "공동수급협정서 작성시유의사항",
        detail.agrtLcnsLmtExcpYn === "Y", "공동수급협정서 작성시유의사항"]]),
      ...fields(combined, [
        ["prqdcRcptElctHdwrSeNm", "실적심사신청서"], ["samePrceBidAtmtDrawYnNm", "동가입찰낙찰자 자동추첨프로그램"],
        ["pbancBfssPlacNm", "현장설명장소"], ["pbancBfssDt", "현장설명일시"],
      ]),
      ...(!failed && detail.prcmMthoSeCd === "조020001" && quantities.some(({ filename }) => /\.bid$/i.test(filename))
        ? [{ label: "입찰내역작성프로그램", value: "나라장터 자료실에서 다운로드",
          href: "https://www.g2b.go.kr/link/PNPE031_01/single/?bbsNo=R23AB00000128&pstNo=5" }] : []),
      ...(!failed && quantities.length ? [{ label: "물량내역서", value: "나라장터에서 다운로드", href: originalHref, openInNewTab: true }]
        : quantityStatus ? [{ label: "물량내역서", value: quantityStatus }] : []),
      ...specLinks,
      ...fields(combined, [
        ["wtoItmltCdNm", "WTO품목번호", detail.dmstcOvrsSeCd === "국010002"], ["constructionLaw", "건설산업기본법 적용대상여부"],
        ["cbsarConmAdncPsbltyYnNm", "상호시장진출 허용여부"],
        ["cbsarConmAdncLmtRsn", "상호시장진출허용 제한 사유"],
        ["bidLmtUntyNm", "공사현장"], ["duration", "공사기간"], ["sckrAplcnYnNm", "하도급지킴이 적용여부"],
        ["coexStlmTrgtYnNm", "상생결제여부"], ["pbancEtcCn", "공고일반기타", standard, "공고일반기타"],
      ]),
    ] },
    { title: "설계서", fields: detail.dsdsDwnldPsbltyYn === "Y"
      ? [{ label: "설계서", value: "나라장터에서 이용 조건 확인", href: originalHref }] : [] },
    { title: "투찰제한-일반", fields: [...fields(combined, [
      ["rgnLmtYnNm", "지역제한"], ["regionGuide", " "], ["rgnLmtCn", "참가가능지역"], ["lcnsLmtYnNm", "업종제한"],
    ]),
    // 제한 유형마다 해당 안내와 표를 묶고, 표가 없는 유형의 기존 안내는 필드로 유지한다.
    ...inlineRestrictionFields("업종제한사항", license ? displayValue(detail.intpLmtCn) ?? "" : "", [
      { ...allowedTable, note: displayValue(detail.intpLmtGuidCn) },
      { ...capacityTable, note: displayValue(detail.cnscAbltEvlAmtLmtGuidCn) },
    ]),
    ...fields(combined, [
      ["intpLmtGuidCn", " ", license && !allowedTable.rows.length],
      ["cnscAbltEvlAmtLmtGuidCn", " ", capacity && !capacityTable.rows.length],
      ["intpMfldLmtYnNm", "주력분야제한"], ["lisBidYnNm", "내역입찰여부"], ["prfmncLmtYnNm", "실적제한여부"],
      ["bdngAmtRangLmtYnNm", "투찰금액상한액제한"], ["bidPrcpLmtYnNm", "현장설명제한여부"], ["lmtGrdNm", "등급제한"],
      ["rgnDutyJintSyddYnNm", "지역의무공동도급"], ["rgnDutyJintSyddRt", "공동도급비율(%)"],
      ["odnDutyLgdngNm", "공동도급지역"], ["etpsRgnLmtYnNm", "공동수급체구성원 지역제한적용여부"],
      ["etpsCntLmtCn", "공동수급 구성업체수제한"],
    ])] },
    { title: "입찰참가자격 및 참가자등록안내", fields: fields(guide, [["bulkBidPrqfGuidCn", undefined, standard, "입찰참가자격 및 참가자등록안내"]]) },
    table("공종별 전체지분율", payload.dmItemList2, [
      ["subIntpNm", "공종"], ["evlTrgtAmt", "금액(추정가격+부가세)"], ["subIntpEvlRt", "비율(%)"],
    ], undefined, undefined, "subIntpSqno"),
    { title: "입찰진행정보 기타", fields: fields(guide, [["bulkBidPrgrsEtcCn", undefined, standard, "입찰진행정보 기타"]]) },
    { title: "가격", fields: [
      ...fields(detail, [
        ["lotmCtnuCtrtYnNm", "장기계속계약여부"], ["pnprDcsnMthoNm", "예가방법"], ["prspAmt", "예산금액(추정금액)"],
        ["prspPrce", "추정가격(부가가치세 불포함)"], ["vatAmt", "부가가치세"],
        ["gvspAmt", "관급금액(관급자설치관급자재금액)"], ["etcAmt", "관급금액(도급자설치관급자재금액)"],
      ]),
      ...fields(guide, [["bulkPbancEtcCn", "예정가격결정 및 입찰금액정보 기타", standard, "예정가격결정 및 입찰금액정보 기타"]]),
    ] },
    { title: "A 정보", fields: detail.aamtInfoYn === "Y" ? [
      ...fields(amount, [["guidCn", undefined, amount.methodCdIsJdgmnClCdYn === "Y"], ["bpfaaRlsDt", "공개시각", released]]),
      ...(released ? fields(amount, [
        ["mrfnAnntPrem", "국민연금보험료"], ["mrfnHlthPrem", "국민건강보험료"], ["rtrfundCt", "퇴직공제부금비"],
        ["odpsLotmRcprPrem", "노인장기요양보험료"], ["sftyMgcs", "산업안전보건관리비"],
        ["sftyChckMgcs", amount.qualityMacostATrgetBidYn === "Y" && amount.qualityMacostInputSpuseComptYn === "N" ? "안전관리비+품질관리비" : "안전관리비"],
        ["qltyMgcs", "품질관리비", showQuality], ["smkpSumAmt", "표준시장단가", amount.smkpSumAmtTrgetYn === "Y"],
        [showQuality ? "aamtinfosumamt2" : "aamtinfosumamt", "합산금액(A)"],
      ]) : []),
    ] : [] },
    { title: detail.scsbdMthdCd === "낙030001" ? "적격심사" : "심사", fields: fields(detail, [
      ["mindNm", "주공종"], ["mindCstrnPrnmntAmt", "주공종추정금액"], ["mindPrspPrce", "주공종추정가격(부가가치세불포함)"],
      [showTradeRate ? "intpEvlRt" : "mindVatAmt", showTradeRate ? "주공종 업종평가비율(%)" : "주공종 부가가치세(원)"],
      ["adtnRgnCn", "가산지역(지역업체참여도)"],
    ]) },
    table("부공종", subTrades, [["subIntpCd", "부공종코드"], ["subIntpNm", "부공종"], ["subIntpEvlRt", "업종평가비율(%)"], ["subIntpPrspPrce", "추정가격(원)"]], undefined, undefined, true),
    // 해당 표에만 원본의 본문 병합 범위와 숫자 정렬을 전달한다.
    { ...focusTable, rows: getFocusTableRows(focusTable.rows, visibleFocusColumns) },
    { title: "공고기관 담당자정보", fields: fields({ ...detail, officer }, [
      ["pbancInstUntyGrpNm", "공고기관"], ["officer", "공고담당자"], ["bidBlffNm", "집행관"],
    ]) },
    table("수요기관 담당자정보 목록", contacts, [
      ["dmstUntyGrpNm", "수요기관"], ["deptNm", "부서"], ["picNm", "담당자명"], ["tlphNo", "전화번호"], ["faxNo", "팩스번호"],
    ], undefined, undefined, true),
  ];
}
