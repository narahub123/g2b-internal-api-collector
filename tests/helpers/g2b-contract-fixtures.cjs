const assert = require('node:assert/strict');
const { mockFetch, session, success, noticeDetail, key } = require('./g2b-test-fixtures.cjs');
function mockNoticeContracts(t, rows, respondToContract) {
  const requested = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: rows });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/srchCtrtDtl.do')) {
      const { ctrtNo, ctrtChgOrd } = JSON.parse(options.body).dlSrchParamM;
      requested.push({ number: ctrtNo, revision: ctrtChgOrd });
      return respondToContract(ctrtNo, ctrtChgOrd);
    }
    assert.fail(path);
  });
  return requested;
}

function linkedContract(number, revision = key.revision) {
  return { bidPbancNo: key.number, bidPbancOrd: revision, ctrtNo: number, ctrtChgOrd: 0 };
}

function contractDetail(number, revision) {
  return success({
    dlCtrtMngLstM: { ctrtNo: number, ctrtChgOrd: revision },
    dlCtrtEtpsLstL: [], dlCtrtEtpsSvsLstL: [], dlCtrtItemLstL: [],
  });
}
module.exports = { mockNoticeContracts, linkedContract, contractDetail };
