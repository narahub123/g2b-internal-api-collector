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

/** 세 공고 유형의 공동수급 안내는 문구를 공유하고 조건은 각각 적용한다. */
test('공동수급 안내는 유형별 조건에 따라 같은 원문과 줄바꿈을 표시한다', async () => {
  // 표시 모델과 독립적인 원문 기대값으로 문구와 줄바꿈을 확인한다.
  const original = '※ 본 건은 나라장터에 등록하지 않은 면허로도 공동이행 방식의 협정이 가능하나, 해당 협정서에 대한 유효성 여부는 공고 담당자가 직접 판정하므로\n협정서 작성 시 협정 면허에 대해서 공고 담당자에게 반드시 확인하여 입찰에 불이익을 당하지 않도록 유의하시기 바랍니다.';
  const general = { prcmBsneSeCd: '03', prcmMthoSeCd: '조020002', agrtLcnsLmtExcpYn: 'Y' };
  // 일반 공고의 세 조건을 하나씩 끄고 공사·기술용역에는 면허 예외 조건만 적용한다.
  for (const [detail, documents, visible] of [
    [general, undefined, true],
    [{ ...general, prcmBsneSeCd: '01' }, undefined, false],
    [{ ...general, prcmMthoSeCd: '조020001' }, undefined, false],
    [{ ...general, agrtLcnsLmtExcpYn: 'N' }, undefined, false],
    [{ prcmBsneSeCd: '07', agrtLcnsLmtExcpYn: 'Y' }, { construction: {} }, true],
    [{ prcmBsneSeCd: '07', agrtLcnsLmtExcpYn: 'N' }, { construction: {} }, false],
    [{ prcmBsneSeCd: '05', agrtLcnsLmtExcpYn: 'Y' }, { technicalService: true }, true],
    [{ prcmBsneSeCd: '05', agrtLcnsLmtExcpYn: 'N' }, { technicalService: true }, false],
  ]) {
    // 세 유형에서 화면 본문에 같은 원문이 정확히 한 번 표시되는지 확인한다.
    const html = await renderNotice({ dmItemMap: detail }, documents);
    assert.equal(inlineTitles(html).includes('공동수급협정서 작성시유의사항'), visible);
    assert.equal(html.split(original).length - 1, Number(visible));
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
