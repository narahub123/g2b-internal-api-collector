const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cloneElement } = require('react');
const { renderMarkup } = require('../../helpers/g2b-test-setup.cjs');

/**
 * 일반 공지의 목록 포맷과 유형별 상세 표시 조건을 함께 검증한다.
 * @returns 공지 두 건을 펼친 마크업의 필드와 본문 검증을 마치면 완료된다.
 */
test('일반 공지는 목록 순서와 제목 포맷을 유지하고 빈 상세 필드를 숨긴다', async function verifyNoticePostDisplay() {
  // 목록 순서가 날짜순으로 바뀌지 않도록 첫 항목의 일시를 뒤 항목보다 앞에 둔다.
  const { NoticePostsSection } = require('../../../src/entities/notice/ui/NoticePostsSection');
  const bbsNo = 'R23AB00000204';
  const longTitle = '공'.repeat(40);
  const posts = {
    list: { dlPstL: [
      { bbsNo, pstNo: '1', chgDt: '2026-12-22 13:14', inptDt: '2026-12-19 00:00', pstNm: longTitle + '&amp;끝' },
      { bbsNo: '다른 게시판', pstNo: '2', chgDt: ' ', inptDt: '2026-12-24 11:12', pstNm: '둘째' },
    ] },
    entries: [
      {
        bbsNo, pstNo: '1',
        detail: { dlPstM: { bbsNo, odn1ColCn: 'R26BK01827103', odn2ColCn: '&nbsp;', pstNm: '첫 공지' } },
        body: { dlPstCnM: { bulkPstCn: '첫 줄 &amp; 내용\n둘째 줄' } },
      },
      {
        bbsNo: '다른 게시판', pstNo: '2',
        detail: { dlPstM: { bbsNo: '다른 게시판', odn1ColCn: '숨길 공고번호', odn2ColCn: '001' } },
        body: { dlPstCnM: { bulkPstCn: '<p>&nbsp;</p><script>숨길 내용</script>' } },
      },
    ],
  };
  // 기본 렌더링에서는 두 공지가 모두 닫혀 있고 기존 순서대로 표시된다.
  const section = NoticePostsSection({ number: 'R26BK01827103', revision: '001', posts });
  const list = section.props.children;
  const closed = await renderMarkup(list);
  assert.match(closed, new RegExp(`title="${longTitle}&amp;끝"[^>]*>\\(2026/12/22 13:14\\) ${longTitle}\\.\\.\\.`));
  assert.match(closed, /\(2026\/12\/24 11:12\) 둘째/);
  assert.ok(closed.indexOf('2026/12/22') < closed.indexOf('2026/12/24'));
  assert.equal((closed.match(/aria-expanded="false"/g) ?? []).length, 2);

  // 같은 목록의 두 공지를 펼쳐 상세 표시와 빈 섹션의 제외를 검증한다.
  const opened = await renderMarkup(cloneElement(list, {
    defaultValue: [list.props.children[0].props.value, list.props.children[1].props.value],
  }));
  assert.equal((opened.match(/>공지사항 상세<svg/g) ?? []).length, 1);
  assert.match(opened, /입찰공고번호<\/dt><dd[^>]*>R26BK01827103<\/dd>/);
  assert.match(opened, /첫 줄 &amp; 내용\n둘째 줄/);
  assert.doesNotMatch(opened, /입찰공고차수|게시물분류|최종수정일시|숨길 공고번호|숨길 내용|공지사항 첨부파일/);
});
