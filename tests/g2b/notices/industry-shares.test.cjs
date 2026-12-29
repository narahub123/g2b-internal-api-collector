const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const {
  NoticeDetail,
} = require("../../../src/entities/notice/ui/NoticeDetail");

// 일반공고와 경쟁적대화의 물품·일반용역을 모두 검증한다.
for (const code of ["01", "03"]) {
  for (const method of ["낙030005", "낙030008"]) {
    const name = method === "낙030008" ? "경쟁적대화" : "일반공고";

    test(`${name} ${code} 업종별 지분율 표시 형식을 적용한다`, async () => {
      const rows = [
        {
          lmtGupSqno: "1",
          bidLmtUntyNm: "업종1",
          prspAmt: "326736000",
          prspRt: "100",
        },
        {
          lmtGupSqno: "20",
          bidLmtUntyNm: "업종2",
          prspAmt: "1234567",
          prspRt: "75.9432",
        },
        {
          lmtGupSqno: 2,
          bidLmtUntyNm: "업종3",
          prspAmt: 0,
          prspRt: 0,
        },
        {
          lmtGupSqno: "3",
          bidLmtUntyNm: "업종4",
          prspAmt: "",
          prspRt: "75.9400",
        },
        {
          lmtGupSqno: "21",
          bidLmtUntyNm: "업종5",
          prspRt: "12.346",
        },
        {
          bidLmtUntyNm: "업종6",
        },
      ];

      const original = structuredClone(rows);

      const html = await renderMarkup(
        await NoticeDetail({
          notice: {
            number: "R26BK01863632",
            revision: "000",
            title: "업종별 지분율 테스트",
            payload: {
              dmItemMap: {
                prcmBsneSeCd: code,
                scsbdMthdCd: method,
                lcnsLmtYn: "Y",
              },
              dmItemLmtList3: rows,
            },
          },
          links: {},
        }),
      );

      // 다른 표의 값과 혼동하지 않도록 지분율 표만 추출한다.
      const table = html.match(
        /<table[^>]*aria-label="업종별 지분율"[^>]*>[\s\S]*?<\/table>/,
      )?.[0];

      assert.ok(table);

      // 각 행에서 그룹명, 업종명, 금액, 비율을 확인한다.
      const expected = [
        ["A그룹", "업종1", "326,736,000 원", "100 %"],
        ["T그룹", "업종2", "1,234,567 원", "75.94 %"],
        ["B그룹", "업종3", "0 원", "0 %"],
        ["C그룹", "업종4", "75.94 %"],
        ["21", "업종5", "12.35 %"],
        ["업종6"],
      ];

      const body = table.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];

      assert.ok(body);

      const renderedRows = [...body.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map(
        ([row]) => row,
      );

      assert.equal(renderedRows.length, expected.length);

      expected.forEach((values, index) => {
        for (const value of values) {
          assert.ok(
            renderedRows[index].includes(`>${value}<`),
            `${index + 1}행에 ${value} 표시 필요`,
          );
        }
      });

      // 빈 값에는 단위만 표시하지 않는다.
      assert.doesNotMatch(renderedRows[3], />(?:\s*원)\s*</);
      assert.doesNotMatch(renderedRows[4], />(?:\s*원)\s*</);
      assert.doesNotMatch(renderedRows[5], />(?:\s*원|\s*%)\s*</);

      // 표시용 변환이 원본 응답을 변경하지 않는지 확인한다.
      assert.deepEqual(rows, original);
    });
  }
}
