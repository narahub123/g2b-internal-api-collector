// 저장소 호출 없이 공고 상세의 공통 서버 렌더링 경로를 검증한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');

/**
 * 표시 모델에 전달하는 공고 유형과 원본 값으로 상세 화면을 구성한다.
 * @param payload 표시할 공고의 원본 응답.
 * @param documents 전용 수집 유형을 구분하는 문서 메타데이터.
 * @returns 서버에서 렌더링한 공고 상세 HTML.
 */
async function renderNotice(payload, documents) {
  // 실제 상세 컴포넌트에 관계 조회가 필요 없는 대표 공고를 전달한다.
  return renderMarkup(await NoticeDetail({
    notice: { number: 'R26BK01863588', revision: '000', title: '인라인 안내 공고', payload, documents },
    links: {},
  }));
}

/**
 * 상위 섹션과 달리 처음에 닫힌 인라인 아코디언 버튼의 제목을 읽는다.
 * @param html 서버에서 렌더링한 공고 상세 HTML.
 * @returns 접힌 인라인 아코디언의 제목 배열.
 */
function inlineTitles(html) {
  // 상태와 h4 제목을 함께 확인해 공고의 상위 아코디언 버튼을 제외한다.
  return [...html.matchAll(/<h4[^>]*><button(?=[^>]*aria-expanded="false")(?=[^>]*data-slot="accordion-trigger")[^>]*>([^<]+)<svg/g)]
    .map(([, title]) => title);
}

/** 입찰진행정보 표의 원문 안내가 대상 공고의 실제 표 바로 아래에만 표시되는지 검증한다. */
test('입찰진행정보 표 아래에 공통 안내 세 문구를 순서와 색상대로 표시한다', async () => {
  // 진행정보 행과 별도로 표시할 세 문구의 원문과 색상을 준비한다.
  const rows = [{ subject: '입찰서 제출' }];
  const guidance = [
    '<p class="text-destructive">입찰진행정보의 순번은 통상적인 업무처리 순서에 따라 설정되어 있으므로 실제 시작 및 종료일시에 따라 입찰업무를 진행하여야 합니다.</p>',
    '<p class="text-blue-600 dark:text-blue-400">보증서 접수마감일시를 입력하지 않은 경우에는, 입찰서 접수마감일 전일 18시까지 제출이 가능합니다. (단, 입찰보증금지급각서로 대체하는 경우 보증금이 면제됩니다.)</p>',
    '<p class="text-destructive">※ 입찰보증금 납부대상자(입찰공고문 참조)는 반드시 납부해야 하며, 미납 시 입찰무효로 처리됩니다.</p>',
  ];
  // 동일한 원본 일정이 네 대상 유형에서 각각 공통 안내와 함께 표시된다.
  for (const [payload, documents] of [
    [{ dmItemMap: {}, dmItemList1: rows }],
    [{ dmItemMap: { prcmBsneSeCd: '07' }, dmItemList1: rows }, { construction: {} }],
    [{ dmItemMap: { prcmBsneSeCd: '05' }, dmItemList1: rows }, { technicalService: true }],
    [{ dlBidPbancM: {}, dlBidPgstL: rows }, { foreignGoods: true }],
  ]) {
    // 기존 표와 그 직후의 안내를 함께 검사하고 다른 위치의 중복을 확인한다.
    const html = await renderNotice(payload, documents);
    const table = /<table[^>]*aria-label="입찰진행정보"[^>]*>[\s\S]*?입찰서 제출[\s\S]*?<\/table><\/div><div class="mt-2 space-y-1 text-sm">/.exec(html);
    assert.ok(table);
    assert.ok(html.slice(table.index + table[0].length).startsWith(guidance.join('')));
    for (const paragraph of guidance) assert.equal(html.split(paragraph).length - 1, 1);
  }
  // 입찰진행현황이나 입찰진행정보 기타만 있는 공고와 적용 제외 유형의 화면을 비교한다.
  for (const [payload, documents] of [
    [{ dmItemMap: { prcmBsneSeCd: '01', stdPbancDocAplcnYn: 'Y' }, dmItemList1: [],
      dmItemGuidMap: { bulkBidPrgrsEtcCn: '기타 안내' }, dlBidBasePgstL: [{ bidPbancNm: '진행현황 공고' }] }],
    [{ dlUntyBidPbancM: { onbsPlacNm: '개찰 장소' }, dmItemList1: rows }],
    [{ dlUntyBidPbancM: { onbsPlacNm: '개찰 장소' }, dmItemList1: rows }, { linkedInstitution: true }],
    [{ result: { bidPbancMap: {}, pbancOrgMap: { onbsPlacNm: '개찰 장소' } }, dmItemList1: rows }],
  ]) {
    // 표가 없거나 대상이 아니면 고정 안내가 나타나지 않는다.
    const html = await renderNotice(payload, documents);
    for (const paragraph of guidance) assert.ok(!html.includes(paragraph));
  }
});

/** 원본 표시 조건을 유지하면서 안내를 길이만으로 제외하지 않는지 확인한다. */
test('공고 안내는 기존 조건을 적용한 후 짧은 내용과 HTML을 접어서 표시한다', async () => {
  // 물품 표준 공고의 안내와 협상 방식에서 사용하는 발표 안내를 준비한다.
  const guide = { bulkPbancScsbdMthdCn: '짧음', bulkBidPrqfGuidCn: '<p><strong>참가 등록 안내</strong></p>',
    bulkBidPrgrsEtcCn: '입찰 진행', bulkPrplPrsntnEtcCn: '발표 안내', bulkPbancEtcCn: '가격 안내' };
  const detail = { prcmBsneSeCd: '01', stdPbancDocAplcnYn: 'Y', scsbdMthdCd: '낙030005', pbancEtcCn: '<p>&nbsp;</p>' };
  // 짧은 안내는 살아 있고 빈 HTML은 제외되며 HTML 서식은 펼침 본문에 유지된다.
  const html = await renderNotice({ dmItemMap: detail, dmItemGuidMap: guide });
  assert.deepEqual(inlineTitles(html), [
    '낙찰방법 안내', '입찰참가자격 및 참가자격등록 안내', '입찰진행정보 기타', '제안서발표순서 기타', '예정가격결정 및 입찰금액정보 기타',
  ]);
  assert.match(html, /<strong>참가 등록 안내<\/strong>/);
  assert.doesNotMatch(html, />공고일반기타</);
  // 표준 공고 조건이 꺼진 경우 안내 데이터가 있어도 표시하지 않는다.
  assert.deepEqual(inlineTitles(await renderNotice({ dmItemMap: { ...detail, stdPbancDocAplcnYn: 'N' }, dmItemGuidMap: guide })), []);
  // 기타 공고의 입찰자격과 비고는 기타 섹션에서 기존 순서대로 펼친다.
  const etc = await renderNotice({ dlUntyBidPbancM: { bulkBidQlfcCn: '자격', rmrkCn: '비고 내용' } });
  assert.deepEqual(inlineTitles(etc), ['입찰자격', '비고']);
});

/** 네 공고 유형의 공동수급 안내는 문구와 색상을 공유하고 조건은 각각 적용한다. */
test('공동수급 안내는 유형별 조건에 따라 같은 원문을 빨간색으로 표시한다', async () => {
  // 표시 모델과 독립적인 원문 기대값으로 문구와 색상을 확인한다.
  const original = '※ 본 건은 나라장터에 등록하지 않은 면허로도 공동이행 방식의 협정이 가능하나, 해당 협정서에 대한 유효성 여부는 공고 담당자가 직접 판정하므로 협정서 작성 시 협정 면허에 대해서 공고 담당자에게 반드시 확인하여 입찰에 불이익을 당하지 않도록 유의하시기 바랍니다.';
  const general = { prcmBsneSeCd: '03', prcmMthoSeCd: '조020002', agrtLcnsLmtExcpYn: 'Y' };
  const competitive = { prcmBsneSeCd: '01', scsbdMthdCd: '낙030008', agrtLcnsLmtExcpYn: 'Y' };

  // 일반·경쟁적대화·공사·기술용역의 유형별 면허 예외 안내 조건을 확인한다.
  for (const [detail, documents, visible] of [
    [general, undefined, true],
    [{ ...general, prcmBsneSeCd: '01' }, undefined, false],
    [{ ...general, prcmMthoSeCd: '조020001' }, undefined, false],
    [{ ...general, agrtLcnsLmtExcpYn: 'N' }, undefined, false],
    [competitive, undefined, true],
    [{ ...competitive, prcmBsneSeCd: '03' }, undefined, true],
    [{ ...competitive, agrtLcnsLmtExcpYn: 'N' }, undefined, false],
    [{ ...competitive, agrtLcnsLmtExcpYn: '' }, undefined, false],
    [{ ...competitive, agrtLcnsLmtExcpYn: undefined }, undefined, false],
    [{ ...competitive, agrtLcnsLmtExcpYn: 'X' }, undefined, true],
    [{ prcmBsneSeCd: '07', agrtLcnsLmtExcpYn: 'Y' }, { construction: {} }, true],
    [{ prcmBsneSeCd: '07', agrtLcnsLmtExcpYn: 'N' }, { construction: {} }, false],
    [{ prcmBsneSeCd: '05', agrtLcnsLmtExcpYn: 'Y' }, { technicalService: true }, true],
    [{ prcmBsneSeCd: '05', agrtLcnsLmtExcpYn: 'N' }, { technicalService: true }, false],
  ]) {
    const html = await renderNotice({ dmItemMap: detail }, documents);

    // 기존 아코디언 표시 조건과 원문 중복 여부를 확인한다.
    assert.equal(inlineTitles(html).includes('공동수급협정서 작성시유의사항'), visible);
    assert.equal(html.split(original).length - 1, Number(visible));

    // 강제 줄바꿈이 제거된 원문 전체가 빨간색 영역에 포함되는지 확인한다.
    const redGuidance = [...html.matchAll(
      /<div class="text-destructive"><div[^>]*>([^<]*)<\/div><\/div>/g,
    )].filter(([, value]) => value === original);

    assert.equal(redGuidance.length, Number(visible));
  }
});

test("일반공고와 경쟁적대화는 국내/국제입찰사유 다음에 공동수급 안내를 표시한다", async () => {
  const scenarios = [
    {
      prcmBsneSeCd: "03",
      prcmMthoSeCd: "조020002",
    },
    {
      prcmBsneSeCd: "01",
      scsbdMthdCd: "낙030008",
    },
    {
      prcmBsneSeCd: "03",
      scsbdMthdCd: "낙030008",
    },
  ];

  for (const detail of scenarios) {
    const html = await renderNotice({
      dmItemMap: {
        ...detail,
        agrtLcnsLmtExcpYn: "Y",
        wtoBidRsnNm: "국내입찰",
      },
    });

    const reason = html.indexOf("국내/국제입찰사유");
    const guidance = html.indexOf("공동수급협정서 작성시유의사항");

    assert.ok(reason >= 0);
    assert.ok(guidance >= 0);
    assert.ok(reason < guidance);
  }
});

/** 제한 유형의 안내와 표를 함께 접되 기존 대체 행 정책을 유지한다. */
test('업종제한사항에 해당하는 표만 유형별로 묶고 대체 행을 유지한다', async () => {
  // 허용업종 대체 행과 시평액 실데이터가 함께 있는 공사 공고를 구성한다.
  const detail = { prcmBsneSeCd: '07', stdPbancDocAplcnYn: 'Y', lcnsLmtYn: 'Y', cnscAbltEvlAmtLmtYn: 'Y',
    intpLmtCn: '공통 안내', intpLmtGuidCn: '허용업종 안내', cnscAbltEvlAmtLmtGuidCn: '시평액 안내' };
  const html = await renderNotice({ dmItemMap: detail, dmItemList7: [{ licenseNm: '토목공사업' }] }, { construction: {} });
  // 두 유형은 개별 버튼을 사용하며 안내가 같은 표 앞에 한 번만 나타난다.
  assert.deepEqual(inlineTitles(html), ['투찰가능한업종', '시평액제한']);
  // 각 버튼은 부모 섹션이나 다른 유형과 공유하지 않는 본문을 제어한다.
  const triggers = [...html.matchAll(/<button[^>]*\sid="([^"]+)"[^>]*>(?:투찰가능한업종|시평액제한)<svg/g)]
    .map(([, id]) => id);
  assert.equal(new Set(triggers).size, 2);
  for (const id of triggers) assert.ok(html.includes(`aria-labelledby="${id}"`));
  assert.match(html, /공통 안내[\s\S]*허용업종 안내[\s\S]*aria-label="투찰가능한업종"[\s\S]*해당없음/);
  assert.match(html, /시평액 안내[\s\S]*aria-label="시평액제한"[\s\S]*토목공사업/);
  assert.equal(html.split('aria-label="시평액제한"').length - 1, 1);
  // 비표준 공사에서 실제 행이 없는 시평액 유형은 생기지 않고 기존 대체 행만 남는다.
  const fallback = await renderNotice({ dmItemMap: { ...detail, stdPbancDocAplcnYn: 'N' } }, { construction: {} });
  assert.deepEqual(inlineTitles(fallback), ['투찰가능한업종']);
  assert.match(fallback, /aria-label="투찰가능한업종"[\s\S]*공고서참조/);
  // 기술용역의 대체 행도 기존 조건대로 같은 허용업종 표에 남는다.
  const technical = await renderNotice({ dmItemMap: { prcmBsneSeCd: '05', lcnsLmtYn: 'Y' } }, { technicalService: true });
  assert.deepEqual(inlineTitles(technical), ['투찰가능한업종']);
  assert.match(technical, /aria-label="투찰가능한업종"[\s\S]*공고서참조/);
  // 제한 조건이 모두 꺼지면 유형별 버튼과 표가 없다.
  const empty = await renderNotice({ dmItemMap: { prcmBsneSeCd: '07' } }, { construction: {} });
  assert.deepEqual(inlineTitles(empty), []);
  assert.doesNotMatch(empty, /aria-label="(?:투찰가능한업종|시평액제한)"/);
});

/** 일반공고의 허용업종 표와 업종별 지분율 표의 배치 및 제한 조건을 검증한다. */
test('일반공고의 업종제한사항에 허용업종 표와 지분율 표를 순서대로 표시한다', async () => {
  // 업종제한이 적용되고 두 목록에 데이터가 있는 물품 내자 공고를 구성한다.
  const detail = { prcmBsneSeCd: '01', lcnsLmtYn: 'Y', intpLmtCn: '업종제한 안내' };
  const payload = {
    dmItemMap: detail,
    dmLcnsLmtPrmsIntpList: [{ lmtIntpNm: '제한업종', bidPrmsIntpNm: '허용업종명' }],
    dmItemLmtList3: [{ lmtGupSqno: '1', bidLmtUntyNm: '지분율업종', prspRt: '100' }],
  };
  const html = await renderNotice(payload);
  // 허용업종과 업종별 지분율은 각각의 아코디언으로 순서대로 표시된다.
  assert.deepEqual(inlineTitles(html), ['투찰가능한업종', '업종별 지분율']);
  assert.match(html, /업종제한 안내[\s\S]*aria-label="투찰가능한업종"[\s\S]*제한업종[\s\S]*허용업종명[\s\S]*aria-label="업종별 지분율"[\s\S]*지분율업종/);
  assert.equal(html.split('aria-label="투찰가능한업종"').length - 1, 1);
  // 업종제한을 적용하지 않으면 목록에 데이터가 있어도 두 표를 표시하지 않는다.
  const unrestricted = await renderNotice({ ...payload, dmItemMap: { ...detail, lcnsLmtYn: 'N' } });
  assert.doesNotMatch(unrestricted, /aria-label="(?:투찰가능한업종|업종별 지분율)"/);
});

/** 일반공고와 경쟁적대화의 빈 허용업종 목록에 표준공고 여부에 따른 대체 행을 표시하는지 검증한다. */
test('빈 허용업종 목록은 업종제한과 표준공고 여부에 따라 대체 행을 표시한다', async () => {
  // 일반공고와 경쟁적대화에 동일한 허용업종 대체 행 조건을 적용한다.
  for (const method of ['낙030005', '낙030008']) {
    const detail = { prcmBsneSeCd: '01', scsbdMthdCd: method, lcnsLmtYn: 'Y' };
    // 빈 배열과 누락된 목록에서 표준공고 여부에 따른 대체 행을 검증한다.
    for (const rows of [[], undefined]) {
      for (const [standard, expected] of [['Y', '해당없음'], ['N', '공고서참조'], [undefined, '공고서참조']]) {
        const html = await renderNotice({
          dmItemMap: { ...detail, stdPbancDocAplcnYn: standard },
          dmLcnsLmtPrmsIntpList: rows,
        });
        assert.ok(inlineTitles(html).includes('투찰가능한업종'));
        assert.match(html, new RegExp(`aria-label="투찰가능한업종"[\\s\\S]*?>투찰가능한업종<[\\s\\S]*?>허용업종<[\\s\\S]*?>-<[\\s\\S]*?>${expected}<`));
        assert.equal(html.split('aria-label="투찰가능한업종"').length - 1, 1);
      }
    }
    // 업종제한이 적용되지 않으면 대체 행과 허용업종 표를 표시하지 않는다.
    const unrestricted = await renderNotice({
      dmItemMap: { ...detail, lcnsLmtYn: 'N', stdPbancDocAplcnYn: 'Y' },
      dmLcnsLmtPrmsIntpList: [],
    });
    assert.doesNotMatch(unrestricted, /aria-label="투찰가능한업종"/);
  }
});

/** 일반공고와 경쟁적대화의 업종제한 안내 문구 및 색상과 표시 조건을 검증한다. */
test('업종제한 안내는 공고 유형과 제한 조건에 따라 원문과 색상을 표시한다', async () => {
  // 표시 모델과 독립적인 원문 기대값 및 색상을 준비한다.
  const law = "업종명을 클릭시 관련 근거법령을 조회하실수 있습니다.";
  const first = '[]안의 업종제한은 시스템상에 입력된 제한사항으로 공고서와 상이할 수도 있습니다. 입찰에 참여하시기 전에 ';
  const second = '반드시 공고서를 숙지하여 정확한 제한 업종을 확인하시기 바랍니다.';
  const allowed = '아래는 제한된 업종에 대해 투찰가능한 허용업종 상황을 보여줍니다. 확인하시기 바랍니다.';
  const shares = '아래는 제한된 업종에 대한 업종별 지분율을 보여줍니다. 확인하시기 바랍니다.';
  const blue = 'text-blue-600 dark:text-blue-400';

  // 일반공고와 경쟁적대화의 실제 목록 및 대체 행에서 공통 안내를 확인한다.
  for (const method of ['낙030005', '낙030008']) {
    const detail = { prcmBsneSeCd: '01', scsbdMthdCd: method, lcnsLmtYn: 'Y', intpLmtCn: '업종제한 안내' };
    const payload = {
      dmItemMap: detail,
      dmItemLmtList3: [{ lmtGupSqno: '1', bidLmtUntyNm: '지분율업종', prspRt: '100' }],
    };

    for (const rows of [[{ lmtIntpNm: '제한업종', bidPrmsIntpNm: '허용업종명' }], []]) {
      const html = await renderNotice({ ...payload, dmLcnsLmtPrmsIntpList: rows });

      // 근거법령 조회, 공고서 숙지와 허용업종 안내는 모두 파란색으로 표 앞에 한 번씩 표시한다.
      for (const text of [law, first, second, allowed]) {
        const paragraph = `<span class="${blue}">${text}</span>`;
        assert.equal(html.split(paragraph).length - 1, 1);
        assert.ok(html.indexOf(paragraph) < html.indexOf('aria-label="투찰가능한업종"'));
      }

      // 지분율 안내는 일반공고에서만 지분율 표 앞에 표시한다.
      const sharesParagraph = `<span class="${blue}">${shares}</span>`;
      assert.equal(html.split(sharesParagraph).length - 1, Number(method !== '낙030008'));
      if (method !== '낙030008') {
        assert.ok(html.indexOf(sharesParagraph) < html.indexOf('aria-label="업종별 지분율"'));
      }
    }

    // 지분율 목록이 비어 있으면 지분율 안내와 표를 모두 표시하지 않는다.
    const emptyShares = await renderNotice({ ...payload, dmItemLmtList3: [] });
    assert.ok(emptyShares.includes(allowed));
    assert.ok(!emptyShares.includes(shares));
    assert.doesNotMatch(emptyShares, /aria-label="업종별 지분율"/);

    // 업종제한이 적용되지 않으면 목록에 데이터가 있어도 고정 안내를 표시하지 않는다.
    const unrestricted = await renderNotice({
      ...payload,
      dmItemMap: { ...detail, lcnsLmtYn: 'N' },
      dmLcnsLmtPrmsIntpList: [{ lmtIntpNm: '제한업종', bidPrmsIntpNm: '허용업종명' }],
    });
    for (const text of [law, first, second, allowed, shares]) {
      assert.ok(!unrestricted.includes(text));
    }
  }
});
