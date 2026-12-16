// 서버 렌더링 결과에서 배지 문구와 색상 키를 확인한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createElement } = require('react');
const { renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
const { CollectionListLabel } = require('../../../src/shared/ui/g2b/CollectionListLabel');
const { resolveG2bBusiness } = require('../../../src/shared/lib/g2b/g2b-business');

/** 두 목록이 공유하는 행과 공고 상세 제목에 저장 코드만으로 배지가 나오는지 검증한다. */
test('목록과 상세는 저장된 민간공고 업무구분을 배지로 표시한다', async function verifyPrivateNoticeBadges() {
  // 민간 세 코드, 미등록 민간 코드, 기존 일반 업무 코드의 기대 문구를 비교한다.
  const cases = [['21', '민간물품'], ['22', '민간일반용역'], ['24', '민간공사'], ['23', undefined], ['01', '물품(내자)']];
  for (const [code, label] of cases) {
    // 두 목록이 공유하는 행에 저장 코드와 빈 명칭을 전달한다.
    const list = await renderMarkup(createElement(CollectionListLabel, {
      identifier: 'R26BK01827103',
      title: '배지 확인 공고',
      businessCode: code,
      businessLabel: '',
    }));
    // 공고 상세에는 수집기가 저장하는 데이터 맵의 코드와 빈 명칭을 전달한다.
    const detail = await renderMarkup(await NoticeDetail({
      notice: {
        number: 'R26BK01827103',
        revision: '001',
        title: '배지 확인 공고',
        collectedAt: '2026-01-03',
        payload: { dmItemMap: { prcmBsneSeCd: code, prcmBsneSeNm: '' } },
      },
      links: {},
    }));
    // 배지가 있는 경우 문구와 색상 키를, 없는 경우 배지 생략을 검사한다.
    for (const markup of [list, detail]) {
      if (label) {
        // 같은 배지 요소에 기대 코드와 문구가 있는지 확인한다.
        assert.ok(markup.includes(`data-business-code="${code}">${label}</span>`));
      } else {
        // 빈 명칭을 가진 미등록 민간 코드는 배지를 생성하지 않는다.
        assert.doesNotMatch(markup, /business-badge/);
      }
    }
    // 필터와 파생값에 쓰는 기존 해석에는 민간 배지 매핑이 반영되지 않아야 한다.
    if (code !== '01') {
      // 코드만 전달하면 기존 해석은 업무구분을 생성하지 않는다.
      assert.equal(resolveG2bBusiness(code, ''), undefined);
    }
  }
});
