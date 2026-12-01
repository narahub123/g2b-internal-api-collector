const assert = require('node:assert/strict');
const { mockFetch, session, success, noticeDetail } = require('./g2b-test-fixtures.cjs');
function createRelatedFixtures(postNotice) {
function relatedNoticeRequest(number, revision = '000') {
  return postNotice(new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ number, revision, methodCode: '' }),
  }));
}

function mockRelatedNotices(t, onDetail) {
  return mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    assert.ok(path.endsWith('/selectItemAnncMngV.do'), path);
    const { dmItemMap } = JSON.parse(options.body);
    return onDetail(dmItemMap, (related) => noticeDetail({ ...dmItemMap, relaPbancNo: related }));
  });
}
return { relatedNoticeRequest, mockRelatedNotices };
}

module.exports = { createRelatedFixtures };
