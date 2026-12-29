const assert = require("node:assert/strict");
const { test } = require("node:test");

require("../../../scripts/register-project-typescript.cjs");

const {
  getNoticeDisplay,
} = require("../../../src/entities/notice/model/notice-display");

// 공고 유형별 평가비율의 원본 응답 구조를 재현한다.
const cases = [
  ...["01", "03"].map((code) => ({
    name: `일반공고 ${code}`,
    payload: (ratios) => ({
      dmItemMap: {
        prcmBsneSeCd: code,
        scsbdMthdCd: "낙030005",
      },
      dmEvlStepMap: ratios,
    }),
  })),
  ...["01", "03"].map((code) => ({
    name: `경쟁적대화 ${code}`,
    priceLabel: "입찰자격평가비율(%)",
    payload: (ratios) => ({
      dmItemMap: {
        prcmBsneSeCd: code,
        scsbdMthdCd: "낙030008",
      },
      dmLastRfpDtbn: {
        rfpDtbnDt: "2027/01/10 10:00",
        ...ratios,
      },
    }),
  })),
  {
    name: "외자 협상계약",
    documents: { foreignGoods: true },
    payload: (ratios) => ({
      dlBidPbancM: {
        prcmBsneSeCd: "02",
        scsbdMthdCd: "낙030005",
        ...ratios,
      },
    }),
  },
  {
    name: "기술용역 협상계약",
    documents: { technicalService: true },
    payload: (ratios) => ({
      dmItemMap: {
        prcmBsneSeCd: "05",
        scsbdMthdCd: "낙030005",
      },
      dmEvlStepMap: ratios,
    }),
  },
  {
    name: "기술용역 종합심사낙찰제",
    documents: { technicalService: true },
    payload: (ratios) => ({
      dmItemMap: {
        prcmBsneSeCd: "05",
        scsbdMthdCd: "낙030026",
      },
      dmItemSubMap2: ratios,
    }),
  },
];

// 유형별 기존 항목명과 소수 자릿수를 유지하면서 %를 표시하는지 검증한다.
for (const scenario of cases) {
  test(`${scenario.name} 평가비율 표시 형식을 유지하고 %를 추가한다`, () => {
    const techLabel = "기술능력평가비율(%)";
    const priceLabel = scenario.priceLabel ?? "입찰가격평가비율(%)";

    for (const [tech, price, expectedTech, expectedPrice] of [
      [80, 20, "80 %", "20 %"],
      ["80.50", "19.50", "80.50 %", "19.50 %"],
      [100, 0, "100 %", "0 %"],
      [undefined, undefined, undefined, undefined],
      ["", "", undefined, undefined],
    ]) {
      const sections = getNoticeDisplay(
        scenario.payload({
          techAbltEvlRt: tech,
          bidPrceEvlRt: price,
        }),
        scenario.documents,
      );

      const fields = sections.flatMap((section) => section.fields ?? []);

      assert.equal(
        fields.find(({ label }) => label === techLabel)?.value,
        expectedTech,
      );

      assert.equal(
        fields.find(({ label }) => label === priceLabel)?.value,
        expectedPrice,
      );
    }
  });
}
