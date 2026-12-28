import { agreementNoticeText, getAllowedIndustriesGuidance, inlineRestrictionFields } from "./notice-inline-display";

// 기술용역 원본 화면 순서로 공통 표와 전용 섹션을 배치한다.
export const technicalServiceSectionOrder = [
  "공고안내", "공고일반", "입찰자격", "입찰참가자격 및 참가자격등록 안내",
  "입찰진행정보", "입찰진행정보 기타", "제출서류", "종합심사낙찰제",
  "평가(기술적이행능력)", "평가(종합기술제안서)", "평가(TP)", "평가(SOQ)",
  "설계공모 기본정보", "설계공모", "설계공모 1단계", "설계공모 2단계",
  "제안발표순서", "제안요청정보", "협상에의한 계약", "가격", "기초금액공개",
  "지명업체", "담당자정보", "담당자정보 목록", "연관정보", "입찰진행현황", "파일첨부",
];

// 일반 상세와 동일한 값 변환 및 표 렌더링 규칙을 적용하는 도우미다.
type DisplayHelpers = Pick<typeof import("./notice-display"), "fields" | "table" | "record" | "displayValue">;

/**
 * 기술용역 응답의 보조 맵과 업무 조건으로 전용 필드 및 허용업종 표를 구성한다.
 * 공통 일정, 첨부, 담당자 목록과 링크는 호출자가 기존 로직으로 추가한다.
 * @param payload 저장된 기술용역 상세 원본.
 * @param helpers 상세 화면이 공통으로 사용하는 표시 변환 함수.
 * @returns 기술용역 화면의 필드 섹션과 입찰자격에 포함할 허용업종 표.
 */
export function getTechnicalServiceSections(payload: Record<string, unknown>, helpers: DisplayHelpers) {
  // 원본 맵에서 공고 핵심 정보, 안내 문구, 공동수급 및 기술 평가 정보를 꺼낸다.
  const { fields, table, record, displayValue } = helpers;
  const detail = record(payload.dmItemMap);
  const guide = record(payload.dmItemGuidMap);
  const agreement = record(payload.dmItemSubMap1);
  const evaluation = record(payload.dmItemSubMap2);
  // 협상계약은 기술심사 보조 맵과 별도의 평가 단계 정보를 사용한다.
  const negotiatedEvaluation = record(payload.dmEvlStepMap);
  // 표준공고문과 조달 방식은 안내 문구와 입찰 제한의 노출을 결정한다.
  const standard = detail.stdPbancDocAplcnYn === "Y";
  const central = detail.prcmMthoSeCd === "조020001";
  const regionLimited = detail.rgnLmtYn === "Y";
  const licenseLimited = detail.lcnsLmtYn === "Y";
  // 공동수급 구성방식 코드가 비어 있으면 지역제한 안내 문구를 치환한다.
  const rgnLmtGuidCn =
    detail.jintSyddCmnMthoCd === "" &&
    typeof detail.rgnLmtGuidCn === "string"
      ? detail.rgnLmtGuidCn.replace("단독으로 입찰", "입찰")
      : detail.rgnLmtGuidCn;
  // 낙찰방법과 세부기준에 따라 신청서 및 평가 섹션을 선택한다.
  const qualified = detail.scsbdMthdCd === "낙030001";
  const tp = qualified && detail.tpSrngTrgtYn === "Y";
  const soq = qualified && !tp && detail.egnrEvlTrgtYn === "Y";
  const comprehensive = detail.scsbdMthdCd === "낙030026";
  const contest = detail.scsbdMthdCd === "낙030017";
  const negotiated = detail.scsbdMthdCd === "낙030005";
  // 전자 제출, 평가시스템 사용, 발표 대상 조건이 모두 맞으면 발표 유의사항을 표시한다.
  const showPresentationNote = negotiated && negotiatedEvaluation.evlDocSbmsnElctHdwrSeCd === "전010001" &&
    negotiatedEvaluation.evlSysUtztnYn === "Y" && detail.prsntnYn === "Y";
  const criteria = String(detail.scsbdMthdDtlsCrtrNo ?? "");
  const twoStages = ["00115", "00119"].includes(criteria);
  // 함께 표시하는 텍스트는 값이 있는 부분만 슬래시로 연결한다.
  const general = {
    ...detail,
    kind: [displayValue(detail.pbancKndNm), displayValue(detail.pbancSttsNm)].filter(Boolean).map((value, index) =>
      index === 0 ? value : `( ${value} )`).join(" "),
    agreementText: [agreement.aagrSbmsnElctHdwrSeNm, agreement.jintSyddCmnMthoNm].map(displayValue).filter(Boolean).join(" / "),
    performanceText: [detail.prqdcRcptElctHdwrSeNm, detail.prfmncLmtYnNm].map(displayValue).filter(Boolean).join(" / "),
    // 공동이행 면허 예외 안내는 다른 공고 유형과 같은 원문을 사용한다.
    agreementNote: agreementNoticeText,
    pqText: [evaluation.pqRqdcRcptElctHdwrSeNm, detail.pqscTrgtYnNm].map(displayValue).filter(Boolean).join(" / "),
    tpSoqText: [evaluation.evlDocSbmsnElctHdwrSeNm, tp ? detail.tpSrngTrgtYnNm : detail.egnrEvlTrgtYnNm].map(displayValue).filter(Boolean).join(" / "),
  };
  // 업종 제한의 별도 상세 그리드는 원본에서 숨기고 입찰자격 안의 허용업종만 표시한다.
  const allowedLicenses = {
    ...table("투찰가능한업종", licenseLimited
      ? (Array.isArray(payload.dmLcnsLmtPrmsIntpList) && payload.dmLcnsLmtPrmsIntpList.length
        ? payload.dmLcnsLmtPrmsIntpList
        : [{ lmtIntpNm: "-", bidPrmsIntpNm: standard ? "해당없음" : "공고서참조" }])
      : undefined, [["lmtIntpNm", "투찰가능한업종"], ["bidPrmsIntpNm", "허용업종"]]),
    guidanceLines: licenseLimited ? getAllowedIndustriesGuidance() : undefined,
  };
  // 금액 단위와 전화번호 등은 공용 필드 변환을 사용한다. 누락된 부가세는 원본 화면 규칙으로 계산한다.
  const vatAmt = displayValue(detail.vatAmt) === undefined ? (
    displayValue(detail.alotBgtAmt) !== undefined && displayValue(detail.prspPrce) !== undefined
      ? Number(detail.alotBgtAmt) - Number(detail.prspPrce)
      : undefined
  ) : detail.vatAmt;
  // 평가 단계에 공통으로 표시할 기관, 시스템 사용 여부와 장소를 정의한다.
  const firstEvaluation = [
    ["evlMaagSeNm1", "평가기관"], ["evlSysUtztnYnNm1", "평가시스템이용여부"], ["evlPlacNm1", "평가장소"],
  ] as const;
  const secondEvaluation = [
    ["evlMaagSeNm2", "평가기관"], ["evlSysUtztnYnNm2", "평가시스템이용여부"], ["evlPlacNm2", "평가장소"],
  ] as const;

  // 원본 화면의 조건을 충족하는 전용 섹션을 공용 표시 결과와 같은 형식으로 반환한다.
  return [
    { title: "공고일반", fields: [
      ...fields(general, [
        ["kind", "공고종류"], ["pbancPstgDt", "게시일시"], ["bidPbancText", "입찰공고번호"],
        ["usrDocNoVal", "참조번호"], ["bidPbancNm", "공고명"], ["bidMthdNm", "입찰방식"],
        ["scsbdMthdNm", "낙찰방법"], ["scsbdMthdDtlsNm", "낙찰방법세부기준", /^[RT]/.test(String(detail.bidPbancNo))],
        ["scsbdLwlmRat", "낙찰하한율", Number(detail.scsbdLwlmRat) > 0],
      ]),
      ...fields(guide, [["bulkPbancScsbdMthdCn", " ", standard, "낙찰방법 안내"]]),
      ...fields(general, [
        ["stdCtrtMthdNm", "계약방법"], ["ctrtTyNm", "계약구분"], ["dmstcOvrsSeNm", "국제입찰구분"],
        ["wtoBidRsnNm", "국내/국제입찰사유"], ["rbidPrmsYnNm", "재입찰여부"], ["grnteCrdrNm", "채권자명"],
        ["agreementText", "공동수급협정서 제출 및 구성방식"], ["performanceText", "실적심사신청서"],
        ["agreementNote", "공동수급협정서 작성시유의사항", detail.agrtLcnsLmtExcpYn === "Y", "공동수급협정서 작성시유의사항"],
        ["pqText", "PQ심사신청서", qualified && detail.pqscTrgtYn === "Y"],
        ["tpSoqText", soq ? "SOQ심사신청서" : "TP심사신청서", tp || soq],
        ["samePrceBidAtmtDrawYnNm", "동입찰낙찰자 자동추첨프로그램"], ["fildLgdngCd", "공사현장", !central],
        ["cntstNm", "공사현장기타", !central], ["pbancBfssPlacNm", "현장설명회장소"],
        ["pbancBfssDt", "현장설명회일시"], ["pbancEtcCn", "공고일반기타", standard, "공고일반기타"],
      ]),
    ] },
    { title: "입찰자격", fields: [
      ...fields({ ...detail, rgnLmtGuidCn }, [
        ["rgnLmtYnNm", "지역제한여부"], ["rgnLmtCn", "참가가능지역", regionLimited], ["rgnLmtGuidCn", " ", regionLimited],
        ["lcnsLmtYnNm", "업종제한여부"],
      ]),
      // 기존 허용업종 표와 대체 행을 업종사항제한에서 함께 표시한다.
      ...inlineRestrictionFields("업종사항제한", licenseLimited ? displayValue(detail.intpLmtCn) ?? "" : "", [allowedLicenses]),
      ...fields(detail, [
        ["bdngAmtRangLmtYnNm", "투찰금액상한 제한여부", central], ["prfmncLmtYnNm", "실적제한여부"],
      ]),
      ...fields(agreement, [["etpsRgnLmtYnNm", "공동수급체구성원 지역제한적용여부", !central]]),
      ...fields(detail, [["ffdLmtYnNm", "수행분야제한", detail.lcrtTyCd === "계040003" &&
        ["낙030033", "낙030009"].includes(String(detail.scsbdMthdCd)) && detail.untyNmstUtznInstYn === "Y"]]),
    ] },
    { title: "입찰진행정보 기타", fields: fields(guide, [["bulkBidPrgrsEtcCn", undefined, standard, "입찰진행정보 기타"]]) },
    { title: "종합심사낙찰제", fields: comprehensive ? fields(evaluation, [
      ["techAbltEvlRt", "기술능력평가비율(%)"], ["bidPrceEvlRt", "입찰가격평가비율(%)"],
    ]) : [] },
    { title: "평가(기술적이행능력)", fields: comprehensive && criteria === "00002" ? fields(evaluation, firstEvaluation) : [] },
    { title: "평가(종합기술제안서)", fields: comprehensive && ["00001", "00002"].includes(criteria) ? fields(evaluation, secondEvaluation) : [] },
    { title: soq ? "평가(SOQ)" : "평가(TP)", fields: tp || soq ? fields(evaluation, [
      ["evlMaagSeNm", "평가기관"], ["evlSysUtztnYnNm", "평가시스템이용여부"], ["evlPlacNm", "평가장소"],
      ["stbltCrtrScr", "적합기준점수"], ["tpSoqAlptRt", soq ? "배점기준(SOQ)" : "배점기준(TP)"],
    ]) : [] },
    { title: "설계공모 기본정보", fields: contest ? fields({ ...evaluation, compensation: detail.dcctGiveTrgtPbcsYn === "Y" ? "예" : "아니오" }, [
      ["cstrnBldsSqms", "공사규모(대지면적)", standard], ["cstrnGfa", "공사규모(건축연면적)", standard],
      ["dpcsPrcpRegDdlnDt", "참가등록마감일시"], ["dpcsPrcpRegPlacNm", "참가등록장소"], ["sbmsnPlacNm", "제출장소"],
      ["ygmQlatLmtPbcsYnNm", "신진건축사제한여부"], ["prcpRegPicNm", "참가담당자"], ["compensation", "보상비지급의무대상 여부"],
    ]) : [] },
    { title: twoStages ? "설계공모 1단계" : "설계공모", fields: contest ? fields(evaluation, [
      ...firstEvaluation, ["dpcsTechEvlMthdNm1", "심사방식"], ["prsntnYnNm1", "공모안발표여부"], ["gttrCrtrScr1", "통과기준점수"],
    ]) : [] },
    { title: "설계공모 2단계", fields: contest && twoStages ? fields(evaluation, [
      ...secondEvaluation, ["dpcsTechEvlMthdNm2", "심사방식"], ["prsntnYnNm2", "공모안발표여부"],
    ]) : [] },
    { title: "제안발표순서", fields: negotiated ? [
      ...fields(detail, [["evlMaagSeNm", "제안서평가기관"]]),
      { label: "발표순서 확인", value: "", items: [
        "계약담당공무원의 평가일정 안내 이 후 나라장터에서 제안발표 순서를 확인하시기 바랍니다.",
        "자세한 사항은 입찰 집행관에게 문의하시기 바랍니다.",
      ] },
      ...fields(detail, [["prplPrsntn", "제안서발표"]]),
      ...(showPresentationNote ? [{ label: "유의사항", value: "", guidanceLines: [[
        { text: "사업관리자(발표자)는 평가일 이전까지 나라장터 회원 가입을 하여야 하며, 나라장터 회원 가입을 하지 않은 사업관리자(발표자)는 평가에 참여하실 수 없습니다.", color: "red" as const },
      ]] }] : []),
    ] : [] },
    { title: "협상에의한 계약", fields: negotiated ? fields(negotiatedEvaluation, [
      ["evlMaagSeNm", "평가기관"], ["evlSysUtztnYnNm", "평가시스템이용여부"], ["evlPlacNm", "제안서평가장소"],
      ["techAbltEvlRt", "기술능력평가비율(%)"], ["bidPrceEvlRt", "입찰가격평가비율(%)"], ["rfpSbmsnDocTyNm", "제안서필수제출서류설정"],
    ]) : [] },
    { title: "가격", fields: [
      ...fields({ ...detail, vatAmt, drawDisclosure: "비공개", taxExempt: detail.dtfrBizYn === "Y" ? "예" : "아니오" }, [
        ["pnprDcsnMthoNm", "예가방법"], ["drawDisclosure", "추첨번호공개여부"], ["taxExempt", "면세사업여부"],
        ["bizAmt", "사업금액 (추정가격 + 부가가치세)"], ["prspPrce", "추정가격"], ["alotBgtAmt", "배정예산"], ["vatAmt", "부가가치세"],
        ["dscg", "설계비", contest], ["dcct", "보상비", contest && detail.dcctGiveTrgtPbcsYn === "Y"],
      ]),
      ...fields(guide, [["bulkPbancEtcCn", "예정가격결정및입찰금액정보기타", standard, "예정가격결정및입찰금액정보기타"]]),
    ] },
  ];
}
