// 실제 공고 상세의 두 제목 위치를 서버 렌더링으로 검증한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');

/** 유형별 원본 상태 조건과 두 제목 영역의 공통 강조를 검증한다. */
test('공고 상태는 지정된 유형의 공고명과 상단 제목에서만 빨간색으로 표시한다', async () => {
  // 원본 제목과 기대 문구를 독립적으로 구성해 엔티티 및 색상 범위를 확인한다.
  const urgent = '(긴급공고)';
  const nonFinal = '(최종 공고가 아닙니다.)';
  const original = { bidPbancNm: '공고명 &#40;원본&#41;', emrgPbancYn: 'Y', lastPbancYn: 'N' };
  // 동일 상태가 있어도 유형에 따라 문구가 달라지고, 빈 상태에서는 최종공고 안내를 숨긴다.
  const cases = [
    [{ dmItemMap: original, dlBidBasePgstL: [{ bidPbancNm: '표의 공고명' }] }, undefined, [urgent, nonFinal]],
    [{ dmItemMap: { ...original, lastPbancYn: 'X' } }, undefined, [urgent]],
    // 긴급공고 필드가 없거나 비어 있어도 독립적인 최종공고 안내는 두 위치에 남긴다.
    [{ dmItemMap: { bidPbancNm: original.bidPbancNm, lastPbancYn: 'N' } }, undefined, [nonFinal]],
    [{ dmItemMap: { ...original, emrgPbancYn: '' } }, undefined, [nonFinal]],
    [{ dmItemMap: { ...original, emrgPbancYn: ' \t' } }, undefined, [nonFinal]],
    [{ dmItemMap: { ...original, prcmBsneSeCd: '07' } }, { construction: {} }, [urgent, nonFinal]],
    [{ dmItemMap: { ...original, prcmBsneSeCd: '05' } }, { technicalService: true }, [urgent, nonFinal]],
    [{ dlBidPbancM: { ...original, lastPbancYn: 'X' } }, { foreignGoods: true }, [urgent, nonFinal]],
    [{ dmItemMap: { ...original, prcmBsneSeCd: '02', lastPbancYn: 'X' } }, undefined, [urgent, nonFinal]],
    [{ dlUntyBidPbancM: { ...original, lastPbancYn: 'X' } }, undefined, [nonFinal]],
    [{ dlUntyBidPbancM: original }, { linkedInstitution: true }, []],
    [{ result: { bidPbancMap: { ...original, emrgPbancYnLtrs: '긴급' } } }, undefined, []],
  ];
  // 외자·기타 원본에 누락, 빈값, 공백 또는 최종 표시가 있는 사례를 추가한다.
  for (const last of [undefined, '', ' ', 'Y']) {
    cases.push([{ dlBidPbancM: { ...original, lastPbancYn: last } }, { foreignGoods: true }, [urgent]]);
    cases.push([{ dlUntyBidPbancM: { ...original, lastPbancYn: last } }, undefined, []]);
  }
  // 원래 공고명과 상단 제목은 각자 엔티티를 해석하고 상태에만 색상을 적용한다.
  for (const [payload, documents, expected] of cases) {
    const html = (await renderMarkup(await NoticeDetail({
      notice: { number: 'R26BK01863588', revision: '000', title: '상단 &#40;원본&#41;', payload, documents },
      links: {},
    }))).replaceAll('<!-- -->', '');
    // 제목과 공고명 영역 각각에서 빨간색 상태 문구의 순서와 횟수를 검사한다.
    const suffix = expected.map((label) => `<span class="text-destructive"> ${label}</span>`).join('');
    assert.ok(html.includes(`>상단 (원본)${suffix}</h1>`));
    assert.ok(html.includes(`>공고명 (원본)${suffix}</div>`));
    for (const label of [urgent, nonFinal]) {
      assert.equal(html.split(label).length - 1, expected.includes(label) ? 2 : 0);
    }
    // 민간 공고의 기존 긴급여부는 제목 강조와 관계없이 보존한다.
    if (payload.result) assert.match(html, />긴급여부<[\s\S]*>긴급</);
    // 목록 표의 공고명에 상태가 덧붙지 않았는지 확인한다.
    if (payload.dlBidBasePgstL) assert.match(html, />표의 공고명<\/div>/);
  }
});
