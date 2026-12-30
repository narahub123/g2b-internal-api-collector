const assert = require("node:assert/strict");
const { test } = require("node:test");
const React = require("react");

require("../helpers/g2b-test-setup.cjs");

const {
  AttachmentPreviewPanel,
  AttachmentPreviewButton,
} = require("../../src/shared/ui/g2b/AttachmentPreviewPanel");

test("첨부파일 미리보기는 선택된 행에서 보기와 닫기를 전환한다", (t) => {
  let selection;
  let context;

  // 미리보기 선택 상태와 Context를 모킹한다.
  t.mock.method(React, "useId", () => "attachment-preview");
  t.mock.method(React, "useState", () => [
    selection,
    (value) => {
      selection = value;
    },
  ]);
  t.mock.method(React, "useContext", () => context);

  const pdf = {
    rowKey: "pdf-1",
    filename: "공고문.pdf",
    format: "pdf",
    resultId: 1,
    signature: "pdf-signature",
    unitCount: 2,
  };

  const html = {
    rowKey: "html-1",
    filename: "안내문.html",
    format: "html",
    resultId: 2,
    signature: "html-signature",
    unitCount: 1,
  };

  // 상태 변경 이후 패널과 Context를 다시 생성한다.
  const renderPanel = () => {
    const panel = AttachmentPreviewPanel({ children: null });
    context = panel.props.value;
    return panel.props.children.props.children[1];
  };

  const renderButton = (file) => AttachmentPreviewButton({ file }).props;

  // 초기 상태에서는 모든 버튼이 보기로 표시된다.
  renderPanel();
  assert.equal(renderButton(pdf).children, "보기");
  assert.equal(renderButton(html).children, "보기");
  assert.equal(renderButton(pdf)["aria-expanded"], false);

  // PDF 미리보기를 열면 선택된 행만 닫기로 전환된다.
  renderButton(pdf).onClick();
  let preview = renderPanel();

  assert.deepEqual(selection, { file: pdf, page: 1 });
  assert.equal(renderButton(pdf).children, "닫기");
  assert.equal(renderButton(html).children, "보기");
  assert.equal(renderButton(pdf)["aria-expanded"], true);
  assert.equal(renderButton(pdf)["aria-controls"], context.panelId);
  assert.equal(renderButton(pdf)["aria-label"], "공고문.pdf 추출 내용 닫기");

  // 목록의 닫기 버튼은 기존 미리보기와 같은 닫기 로직을 사용한다.
  assert.equal(preview.props.onClose, context.close);

  renderButton(pdf).onClick();
  renderPanel();

  assert.equal(selection, undefined);
  assert.equal(renderButton(pdf).children, "보기");
  assert.equal(renderButton(pdf)["aria-expanded"], false);
  assert.equal(renderButton(pdf)["aria-controls"], undefined);

  // 다른 파일을 선택하면 이전 행의 버튼은 보기로 복원된다.
  renderButton(pdf).onClick();
  renderPanel();

  renderButton(html).onClick();
  preview = renderPanel();

  assert.deepEqual(selection, { file: html, page: 1 });
  assert.equal(renderButton(pdf).children, "보기");
  assert.equal(renderButton(html).children, "닫기");
  assert.equal(renderButton(html)["aria-label"], "안내문.html 닫기");

  // HTML 미리보기의 기존 닫기 버튼도 동일한 로직을 사용한다.
  assert.equal(preview.props.onClose, context.close);

  preview.props.onClose();
  renderPanel();

  assert.equal(selection, undefined);
  assert.equal(renderButton(html).children, "보기");
});

test("첨부파일 미리보기는 다음 페이지 조회가 성공할 때까지 기존 본문을 유지한다", async (t) => {
  const query = require("@tanstack/react-query");
  const states = [];
  let stateIndex = 0;
  let page = 1;
  let resolvePage;
  let rejectPage;

  const file = {
    rowKey: "pdf-1",
    filename: "공고문.pdf",
    format: "pdf",
    resultId: 1,
    signature: "pdf-signature",
    unitCount: 3,
  };

  // 미리보기 패널의 상태를 모킹한다.
  t.mock.method(React, "useId", () => "attachment-preview");
  t.mock.method(React, "useState", () => [{ file, page }, () => {}]);

  const panel = AttachmentPreviewPanel({ children: null });
  const preview = panel.props.children.props.children[1];

  // 페이지 조회 상태를 렌더링 사이에 유지한다.
  t.mock.method(React, "useState", () => {
    const index = stateIndex++;

    return [
      states[index],
      (value) => {
        states[index] = value;
      },
    ];
  });

  t.mock.method(query, "useQuery", () => ({
    isPending: false,
    isError: false,
    data: {
      pageNumber: page,
      document: {
        blocks: [],
      },
    },
  }));

  t.mock.method(query, "useQueryClient", () => ({
    fetchQuery: () =>
      new Promise((resolve, reject) => {
        resolvePage = resolve;
        rejectPage = reject;
      }),
  }));

  // 현재 페이지와 조회 상태를 반영해 미리보기를 다시 생성한다.
  const renderPreview = () => {
    stateIndex = 0;

    const result = preview.type({
      ...preview.props,
      page,
      onPageChange: (value) => {
        page = value;
      },
    });

    return result.props.children[1].props;
  };

  // 다음 페이지를 요청해도 기존 페이지와 본문을 유지한다.
  let view = renderPreview();
  const request = view.pagination.onPageChange(2);

  view = renderPreview();

  assert.equal(view.pagination.page, 1);
  assert.match(view.children.at(-1).props.className, /opacity-50/);

  // 조회가 성공하면 다음 페이지로 변경하고 흐림 효과를 해제한다.
  resolvePage({ pageNumber: 2, document: { blocks: [] } });
  await request;

  view = renderPreview();

  assert.equal(view.pagination.page, 2);
  assert.match(view.children.at(-1).props.className, /opacity-100/);

  // 조회에 실패하면 기존 페이지를 유지하고 오류를 표시한다.
  const failedRequest = view.pagination.onPageChange(3);

  rejectPage(new Error("조회 실패"));
  await failedRequest;

  view = renderPreview();

  assert.equal(view.pagination.page, 2);
  assert.equal(view.children[2].props.children[0].props.role, "alert");
  assert.match(view.children.at(-1).props.className, /opacity-100/);
});
