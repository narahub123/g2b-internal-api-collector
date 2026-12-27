// 외자 공고의 수집 경로와 상세 표시를 검증하는 도구를 준비한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository, renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { getNoticeDisplay } = require('../../../src/entities/notice/model/notice-display');
const { getG2bRepository } = require('../../../src/server/g2b/repository');
const { executeNoticeJob } = require('../../../src/features/collect-g2b/server');
const { success, session, mockFetch } = require('../../helpers/g2b-test-fixtures.cjs');
// 공고 수집 테스트에서 공유하는 격리 저장소를 초기화한다.
initializeRepository();

// HAR에서 확인한 조달방식, 대표 번호 및 화면에서 사용하는 번호 라벨을 짝지어 검증한다.
for (const [number, method, label, field, criteria] of [
  ['R26BK01865882', '조020002', '참조번호', 'usrDocNoVal', '00013'],
  ['R26BK01845216', '조020001', '구매요청번호', 'ctrtDmndRcptNoOrd', '00013'],
  ['R26BK01868370', '조020002', '참조번호', 'usrDocNoVal', '00120'],
  ['R26BKTEST02', '조020002', '참조번호', 'usrDocNoVal', null],
]) {
  /**
   * 대표 공고의 전용 요청, 원본 저장 및 조달방식별 화면 표시를 확인한다.
   * @param t 외부 조회를 격리하는 테스트 컨텍스트.
   */
  test(`${number} 외자 상세를 전용 API로 한 번만 수집한다`, async (t) => {
    // 개인 연락처와 실제 첨부 식별자는 제외하고 화면에서 확인한 응답 구조를 재현한다.
    const key = { number, revision: '000' };
    const detail = {
      bidPbancNo: number, bidPbancOrd: '000', bidPbancNm: '외자 공고', prcmBsneSeCd: '02',
      prcmMthoSeCd: method, usrDocNoVal: 'REF-01', ctrtDmndRcptNoOrd: 'REQ-01',
      scsbdMthdCd: '낙030002', evlMaagSeNm: '수요기관', evlSysUtztnYnNm: '이용안함',
    };
    const payload = {
      dlBidPbancM: detail,
      dlBidPbancItemL: [{ bidClsfNo: 1, hskCd: '001', dtlsPrnmNm: '구매 물품' }],
      dlBidPgstL: [{ subject: '공고게시', prgNm: '전자' }],
    };
    // 부가 조회를 격리하고 상세 요청이 전용 제출 규격을 따르는지 기록한다.
    let calls = 0;
    // 목록 응답에는 같은 번호의 다른 차수도 포함해 정확한 차수의 기준번호만 전달하는지 확인한다.
    let listCalls = 0;
    mockFetch(t, (path, options) => {
      // 세션·업무진행·공지 조회에는 정상 응답을 제공한다.
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [detail] });
      if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
      // 상세 요청은 전용 경로와 HAR에서 확인한 제출 ID 및 식별값을 사용한다.
      calls += 1;
      assert.equal(path, '/pn/pnp/pnpe/BidPbac/selectFrcpBidPbacDtlInfo.do');
      assert.equal(options.headers.submissionid, 'FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_sbmBidPbacRqdc');
      const { dlBidPbancM: request } = JSON.parse(options.body);
      assert.equal(request.bidPbancNo, number);
      assert.equal(request.bidPbancOrd, '000');
      assert.equal(request.prcmBsneSeCd, '02');
      assert.equal(request.scsbdMthdDtlsCrtrNo, criteria ?? '');
      assert.equal(request.prcmMthoSeCd, '');
      // 전용 응답 형태를 수집기에 전달한다.
      return success(payload);
    }, () => {
      // 첫 페이지에 공고를 제공하고 다음 페이지는 비어 있어 조회를 종료한다.
      listCalls += 1;
      return listCalls === 1 ? [
        { bidPbancUntyNo: number, bidPbancUntyOrd: '001', scsbdMthdDtlsCrtrNo: '00158' },
        {
          bidPbancUntyNo: number, bidPbancUntyOrd: '000', prcmBsneSeCd: '02',
          untyBidPbancRegTyCd: '통050002', scsbdMthdDtlsCrtrNo: criteria,
        },
      ] : [];
    });
    // 저장할 데이터에 전용 응답 원본과 수집 출처가 함께 기록되는지 확인한다.
    // 기존 큐 입력에 기준번호가 없었던 공고도 같은 번호와 차수의 목록에서 값을 복원한다.
    const lookup = criteria === '00120' ? { businessCode: '02', rawRevision: '000', registrationType: '통050002' } : undefined;
    const { notice } = await collectNotice(key, '', undefined, lookup);
    assert.equal(calls, 1);
    assert.deepEqual(notice.payload, { ErrorCode: 0, ...payload });
    assert.equal(notice.documents.foreignGoods, true);
    // 저장소가 전용 맵의 식별자로 공고 원본을 다시 읽을 수 있어야 한다.
    const repository = getG2bRepository();
    await repository.save(notice);
    assert.deepEqual((await repository.findUsableNotice(key))?.payload, notice.payload);
    assert.ok((await repository.collectionAttempts.noticeList.businesses()).some(({ value }) => value === '02'));
    // 외자 모델의 표시값과 실제 화면에 남은 최상위 섹션 순서를 확인한다.
    const sections = getNoticeDisplay(notice.payload, notice.documents, () => undefined);
    const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
    // 공통 상세를 렌더링하고 최상위 아코디언 제목만 원본 순서로 추출한다.
    // 화면 표시 회귀 검증에만 업무 번호를 추가해 수집 요청의 검증 조건을 보존한다.
    const displayNotice = {
      ...notice,
      payload: { ...notice.payload, dlBidPbancM: { ...detail, oderPlanUntyNo: 'PLAN-TEST', bfSpecRegNo: 'SPEC-TEST' } },
    };
    const markup = await renderMarkup(await NoticeDetail({ notice: displayNotice, links: {
      /** @returns 연결된 사전규격이 없음을 뜻하는 undefined. */
      priorSpecPath: () => undefined,
    } }));
    const headings = [...markup.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)</g)].map(([, title]) => title);
    // 빈 후보를 제외한 화면 순서와 유형별 안내 노출 조건을 검증한다.
    assert.deepEqual(headings, [
      '공고일반', '입찰부속서류 제출',
      '연관정보', '구매 대상물품', '규격가격동시/2단계경쟁', '입찰진행정보',
    ]);
    // 입찰부속서류 제출의 원본 문구, 순서, 색상 및 조달방식별 표시 조건을 검증한다.
    const submissionSection = sections.find(
      ({ title }) => title === '입찰부속서류 제출'
    );

    assert.ok(submissionSection);

    assert.deepEqual(submissionSection.fields, [
      {
        value: '',
        guidanceLines: [
          [
            { text: '· ' },
            {
              text: '입찰서 제출 시 상세규격서가 첨부되지 않는 경우 입찰서 작성을 하실 수 없으며, 그 외의 부속서류 역시 입찰서 제출 시 입찰서류제출 현황 팝업화면을 통해 제출하실 수 있습니다.',
              color: 'red',
            },
          ],
          ...(method === '조020001' ? [
            [
              { text: '· ' },
              {
                text: '필수 서류 제출(미제출시 무효 입찰)',
                color: 'red',
              },
            ],
            [
              { text: '   - 입찰품목의 상세규격서(Specification)' },
            ],
            [
              { text: '· ' },
              {
                text: '부속 제출 서류',
                color: 'blue',
              },
            ],
            [{ text: '   - 세부견적서' }],
            [{ text: '   - 제조사증명서(해당될 경우)' }],
            [{ text: '   - A/S계획서(해당될 경우)' }],
            [{ text: '   - 입찰규격 증빙자료(입찰규격 제원이 표시된 카탈로그 등) 또는 기타요구서' }],
            [{ text: "   - 공급자증명서(Supplier's Certificate)" }],
          ] : []),
        ],
      },
    ]);
    // 외자 업무 번호는 공고일반에서 제거하고 구매대상물품 앞 영역에 모은다.
    const [general, relations] = markup.split('>연관정보<');
    assert.doesNotMatch(general, /PLAN-TEST|SPEC-TEST/);
    assert.match(relations, /PLAN-TEST[\s\S]*SPEC-TEST/);
    assert.deepEqual(sections[0].fields.find((item) => item.label === label), { label, value: detail[field] });
    // 모델은 원본 데이터 열을 구성하고 렌더러만 No 열과 순번을 출력한다.
    assert.deepEqual(sections.find(({ title }) => title === '구매 대상물품').columns, ['분류', 'HSK번호', '세부품명']);
    assert.deepEqual(sections.find(({ title }) => title === '입찰진행정보').columns, ['진행명', '진행방법']);
    const itemTable = markup.match(/<table[^>]*aria-label="구매 대상물품"[\s\S]*?<\/table>/)?.[0];
    assert.ok(itemTable);
    assert.match(itemTable, /<tr><th[^>]*>No<\/th><th[^>]*>분류/);
    assert.equal([...itemTable.matchAll(/>No<\/th>/g)].length, 1);
    assert.match(itemTable, /<tbody><tr[^>]*><td[^>]*>1<\/td>/);
  });
}

// 오류 종류마다 별도 저장소와 외부 응답을 사용해 재수집 실패 경계를 확인한다.
for (const [name, mismatch] of [
  ['공고번호 불일치', { bidPbancNo: 'R26BK01845216' }],
  ['공고차수 불일치', { bidPbancOrd: '001' }],
  ['업무구분 불일치', { prcmBsneSeCd: '05' }],
  ['상세 조회 오류', undefined],
]) {
  /**
   * 강제 재수집이 실패하면 기존 일반 상세 구조와 저장 내용이 보존되는지 검사한다.
   * @param t 시나리오의 외부 요청을 격리하는 테스트 컨텍스트.
   */
  test(`외자 재수집에서 ${name} 시 이전 상세를 유지한다`, async (t) => {
    // 기존 일반 상세를 먼저 저장해 원본과 화면 경로를 확인한다.
    const key = { number: 'R26BK01865882', revision: '002' };
    const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '기존 공고', prcmBsneSeCd: '02' };
    const previous = { ...key, title: detail.bidPbancNm, collectedAt: '2026-12-01T00:00:00Z', payload: { dmItemMap: detail } };
    const repository = getG2bRepository();
    await repository.save(previous);
    assert.ok(getNoticeDisplay(previous.payload, undefined, () => undefined)
      .every(({ title }) => title !== '구매 대상물품'));
    // 조회 오류와 잘못된 전용 응답을 각각 재수집 경로에 전달한다.
    mockFetch(t, (path) => {
      // 목록에서 업무구분이 확정되었으므로 업무진행 목록은 비어 있어도 된다.
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
      // 상세 오류 후 일반 상세로 재시도하는 요청이 있으면 실패시킨다.
      assert.ok(path.endsWith('/selectFrcpBidPbacDtlInfo.do'));
      return mismatch ? success({ dlBidPbancM: { ...detail, ...mismatch } }) : new Response('', { status: 500 });
    });
    // 정상 실행 진입점에서 실패를 처리한 뒤 이전 일반 상세를 그대로 읽는다.
    const outcome = await executeNoticeJob({
      id: 1, force: true, executions: 1,
      input: { ...key, methodCode: '', lookup: {
        businessCode: '02', rawRevision: key.revision, registrationType: '', scsbdMthdDtlsCrtrNo: '',
      } },
    });
    assert.equal(outcome.kind, 'failure');
    assert.match(outcome.error, mismatch ? /상세 응답/ : /API 요청에 실패했습니다/);
    assert.deepEqual((await repository.findUsableNotice(key))?.payload, previous.payload);
  });
}
