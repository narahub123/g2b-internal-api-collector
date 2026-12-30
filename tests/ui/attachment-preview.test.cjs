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

    assert.match(result.props.className, /\bh-dvh\b/);
    assert.ok(result.props.className.includes("grid-rows-[auto_minmax(0,1fr)]"));

    const view = result.props.children[1].props;

    assert.equal(view.fillHeight, true);
    assert.equal(view.scrollResetKey, page);

    return view;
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
  assert.equal(view.children[1].props.children[0].props.role, "alert");
  assert.match(view.children.at(-1).props.className, /opacity-100/);
});

test("HTML 미리보기는 화면 높이를 채우고 본문에 남은 공간을 사용한다", (t) => {
  const query = require("@tanstack/react-query");

  const file = {
    rowKey: "html-1",
    filename: "안내문.html",
    format: "html",
    resultId: 2,
    signature: "html-signature",
    unitCount: 1,
  };

  // HTML 미리보기가 선택된 상태를 모킹한다.
  t.mock.method(React, "useId", () => "attachment-preview");
  t.mock.method(React, "useState", () => [{ file, page: 1 }, () => {}]);

  t.mock.method(query, "useQuery", () => ({
    isPending: false,
    isError: false,
    data: {
      html: "<p>안내문</p>",
    },
  }));

  const panel = AttachmentPreviewPanel({ children: null });
  const preview = panel.props.children.props.children[1];
  const result = preview.type(preview.props);
  const iframe = result.props.children[1];

  // 미리보기 전체 높이는 현재 뷰포트를 기준으로 설정한다.
  assert.match(result.props.className, /\bh-dvh\b/);
  assert.ok(result.props.className.includes("grid-rows-[auto_minmax(0,1fr)]"));

  // iframe은 파일명과 닫기 버튼을 제외한 공간을 채운다.
  assert.equal(iframe.type, "iframe");
  assert.match(iframe.props.className, /\bh-full\b/);
  assert.match(iframe.props.className, /\bmin-h-0\b/);
  assert.doesNotMatch(iframe.props.className, /\bh-96\b/);
});

test("목록은 높이 채우기 옵션이 설정된 경우에만 본문 내부 스크롤을 적용한다", (t) => {
  const { ListView } = require("../../src/shared/ui/list-controls/ListView");

  t.mock.method(React, "useId", () => "list-view");
  t.mock.method(React, "useState", () => [0, () => {}]);
  t.mock.method(React, "useRef", () => ({ current: null }));
  t.mock.method(React, "useLayoutEffect", () => {});  

  const props = {
    pagination: {
      page: 1,
      totalPages: 3,
      onPageChange: () => {},
    },
    children: "본문",
  };

  // 기본 목록은 기존 레이아웃을 유지한다.
  const defaultView = ListView(props);

  assert.equal(defaultView.props.className, "grid min-w-0 gap-4");
  assert.equal(defaultView.props.children[1].props.className, "min-w-0");

  // 높이 채우기 옵션을 사용하면 본문에만 내부 스크롤을 적용한다.
  const filledView = ListView({ ...props, fillHeight: true });

  assert.match(filledView.props.className, /\bmin-h-0\b/);
  assert.ok(filledView.props.className.includes("grid-rows-[minmax(0,1fr)_auto]"));
  assert.match(filledView.props.children[1].props.className, /\boverflow-auto\b/);
  assert.match(filledView.props.children[1].props.className, /\bmin-h-0\b/);
});

test("목록은 스크롤 초기화 기준값이 변경된 경우에만 본문을 최상단으로 이동한다", (t) => {
  const { ListView } = require("../../src/shared/ui/list-controls/ListView");
  const scrollCalls = [];
  let previousDependencies;

  const contentRef = {
    current: {
      scrollTo: (options) => {
        scrollCalls.push(options);
      },
    },
  };

  t.mock.method(React, "useId", () => "list-view");
  t.mock.method(React, "useState", () => [0, () => {}]);
  t.mock.method(React, "useRef", () => contentRef);

  // 의존성 배열이 변경된 경우에만 Effect를 실행한다.
  t.mock.method(React, "useLayoutEffect", (effect, dependencies) => {
    const changed =
      !previousDependencies ||
      dependencies.some(
        (value, index) => !Object.is(value, previousDependencies[index]),
      );

    previousDependencies = dependencies;

    if (changed) effect();
  });

  const props = {
    children: "본문",
  };

  // 기본 목록에서는 스크롤을 초기화하지 않는다.
  ListView(props);

  assert.equal(scrollCalls.length, 0);

  // 높이 채우기 옵션만 설정해도 스크롤을 초기화하지 않는다.
  ListView({ ...props, fillHeight: true });

  assert.equal(scrollCalls.length, 0);

  // 최초 미리보기는 본문 최상단에서 시작한다.
  const view = ListView({ ...props, fillHeight: true, scrollResetKey: 1 });

  assert.equal(view.props.children[1].props.ref, contentRef);
  assert.equal(scrollCalls.length, 1);
  assert.deepEqual(scrollCalls[0], { top: 0, behavior: "instant" });

  // 표시 페이지가 유지되면 스크롤을 초기화하지 않는다.
  ListView({ ...props, fillHeight: true, scrollResetKey: 1 });

  assert.equal(scrollCalls.length, 1);

  // 표시 페이지가 변경되면 본문 스크롤을 초기화한다.
  ListView({ ...props, fillHeight: true, scrollResetKey: 2 });

  assert.equal(scrollCalls.length, 2);
  assert.deepEqual(scrollCalls[1], { top: 0, behavior: "instant" });

  // 높이 채우기 옵션이 없으면 기준값이 변경되어도 초기화하지 않는다.
  ListView({ ...props, scrollResetKey: 3 });

  assert.equal(scrollCalls.length, 2);
});
