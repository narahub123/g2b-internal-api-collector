const assert = require("node:assert/strict");
const { test } = require("node:test");
const React = require("react");

require("../helpers/g2b-test-setup.cjs");

const {
  AttachmentPreviewPanel,
  AttachmentPreviewButton,
} = require("../../src/shared/ui/g2b/AttachmentPreviewPanel");

test("첨부파일 미리보기는 상단으로 이동하고 접기 완료 또는 파일 전환을 처리한다", (t) => {
  // 패널 렌더링 사이에 선택 상태, 접기 상태, DOM 참조 및 효과를 유지한다.
  let selection;
  let closing = false;
  let context;
  let openEffect;
  let previousFile;
  const scrollCalls = [];
  const animations = [];

  // 패널 상단 이동과 애니메이션의 시작·취소·완료를 브라우저 없이 확인한다.
  const previewRef = { current: {
    firstElementChild: { scrollIntoView: (options) => scrollCalls.push(options) },
    getBoundingClientRect: () => ({ height: 800 }),
    animate: (frames) => {
      // 취소 직후에도 이전 완료 콜백을 호출해 새 선택이 안전한지 확인할 수 있게 한다.
      const animation = { frames, cancelled: false, cancel() { this.cancelled = true; } };
      animations.push(animation);
      return animation;
    },
  } };
  const closeAnimation = { current: null };

  // 미리보기 선택 상태와 Context를 모킹한다.
  t.mock.method(React, "useId", () => "attachment-preview");
  t.mock.method(React, "useState", (initial) => initial === false
    ? [closing, (value) => { closing = value; }]
    : [selection, (value) => { selection = value; }]);
  t.mock.method(React, "useRef", () => React.useRef.mock.callCount() % 2 ? closeAnimation : previewRef);
  t.mock.method(React, "useLayoutEffect", (effect, [file]) => {
    // 선택한 파일이 바뀔 때만 DOM 배치 후 이동을 실행한다.
    if (previousFile !== file) openEffect = effect;
    previousFile = file;
  });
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

  /**
   * 상태 변경을 반영하고 DOM 배치 직후의 이동을 실행한다.
   * @returns 렌더링한 미리보기 래퍼 또는 선택이 없을 때의 빈 값.
   */
  const renderPanel = () => {
    const panel = AttachmentPreviewPanel({ children: null });
    context = panel.props.value;
    openEffect?.();
    openEffect = undefined;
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
  let wrapper = renderPanel();
  let preview = wrapper.props.children;

  // 미리보기가 배치된 뒤 상단으로 이동하고 표면을 클릭하면 다시 이동한다.
  assert.deepEqual(scrollCalls, [{ behavior: "smooth", block: "start", inline: "nearest" }]);
  // 브라우저의 클릭 대상처럼 선택자에 응답하는 요소를 제공한다.
  class PreviewTarget {
    closest() { return null; }
  }
  globalThis.Element = PreviewTarget;
  t.after(() => { delete globalThis.Element; });
  wrapper.props.onClick({ target: new PreviewTarget() });
  assert.equal(scrollCalls.length, 2);
  assert.match(wrapper.props.className, /\bcursor-pointer\b/);
  assert.deepEqual(selection, { file: pdf, page: 1 });
  assert.equal(renderButton(pdf).children, "닫기");
  assert.equal(renderButton(html).children, "보기");
  assert.equal(renderButton(pdf)["aria-expanded"], true);
  assert.equal(renderButton(pdf)["aria-controls"], context.panelId);
  assert.equal(renderButton(pdf)["aria-label"], "공고문.pdf 추출 내용 닫기");

  // 목록의 닫기 버튼은 기존 미리보기와 같은 닫기 로직을 사용한다.
  assert.equal(preview.props.onClose, context.close);

  renderButton(pdf).onClick();
  preview.props.onClose();
  wrapper = renderPanel();

  // 연속 요청에서도 한 번만 접고 완료 전까지 본문을 유지한다.
  assert.equal(animations.length, 1);
  assert.deepEqual(animations[0].frames, [{ height: "800px" }, { height: "0px" }]);
  assert.equal(wrapper.props.inert, true);
  assert.equal(renderButton(pdf).disabled, true);
  assert.equal(selection.file, pdf);
  animations[0].onfinish();
  renderPanel();
  assert.equal(scrollCalls.length, 2);
  assert.equal(selection, undefined);
  assert.equal(renderButton(pdf).children, "보기");
  assert.equal(renderButton(pdf)["aria-expanded"], false);
  assert.equal(renderButton(pdf)["aria-controls"], undefined);

  // 접는 중 다른 파일을 선택하면 이전 완료 이벤트가 새 미리보기를 제거할 수 없다.
  renderButton(pdf).onClick();
  renderPanel();
  renderButton(pdf).onClick();
  renderButton(html).onClick();
  preview = renderPanel().props.children;
  assert.equal(animations[1].cancelled, true);
  animations[1].onfinish();
  assert.equal(scrollCalls.length, 4);

  assert.deepEqual(selection, { file: html, page: 1 });
  assert.equal(renderButton(pdf).children, "보기");
  assert.equal(renderButton(html).children, "닫기");
  assert.equal(renderButton(html)["aria-label"], "안내문.html 닫기");

  // HTML 미리보기의 기존 닫기 버튼도 동일한 로직을 사용한다.
  assert.equal(preview.props.onClose, context.close);

  preview.props.onClose();
  animations[2].onfinish();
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
  // 페이지 버튼과 재시도에서 이동과 요청을 함께 시작하는지 확인한다.
  const operations = [];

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
  t.mock.method(React, "useRef", () => ({ current: null }));
  t.mock.method(React, "useLayoutEffect", () => {});

  const panel = AttachmentPreviewPanel({ children: null });
  const preview = panel.props.children.props.children[1].props.children;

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
    fetchQuery: () => {
      operations.push("조회");
      return new Promise((resolve, reject) => {
        resolvePage = resolve;
        rejectPage = reject;
      });
    },
  }));

  // 현재 페이지와 조회 상태를 반영해 미리보기를 다시 생성한다.
  const renderPreview = () => {
    stateIndex = 0;

    const result = preview.type({
      ...preview.props,
      page,
      onScroll: () => operations.push("이동"),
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
  assert.deepEqual(operations, ["이동", "조회"]);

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

  // 다음 페이지 재시도에서도 조회 성공을 기다리기 전에 화면 이동을 요청한다.
  operations.length = 0;
  view.children[1].props.children[1].props.onClick();
  assert.deepEqual(operations, ["이동", "조회"]);
  resolvePage({ pageNumber: 3, document: { blocks: [] } });
});

test("HTML 미리보기는 격리된 본문을 표시하고 재시도와 화면 이동을 함께 시작한다", (t) => {
  const query = require("@tanstack/react-query");
  // 표시할 본문과 오류 상태를 각각 렌더링하고 클릭 시 시작하는 동작을 기록한다.
  let isError = false;
  const operations = [];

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
  t.mock.method(React, "useRef", () => ({ current: null }));
  t.mock.method(React, "useLayoutEffect", () => {});

  t.mock.method(query, "useQuery", () => ({
    isPending: false,
    isError,
    refetch: () => operations.push("조회"),
    data: {
      html: "<p>안내문</p>",
    },
  }));

  const panel = AttachmentPreviewPanel({ children: null });
  const preview = panel.props.children.props.children[1].props.children;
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
  // 기존 프레임 격리와 외부 리소스 차단 정책을 확인한다.
  assert.equal(iframe.props.sandbox, "");
  assert.equal(iframe.props.referrerPolicy, "no-referrer");
  assert.match(iframe.props.srcDoc, /default-src 'none'; script-src 'none'/);

  // 오류 화면에서 다시 시도를 누르면 이동과 재조회가 두 동작 모두 시작된다.
  isError = true;
  const errorResult = preview.type({ ...preview.props, onScroll: () => operations.push("이동") });
  const retry = errorResult.props.children[1].props.children[1];
  retry.props.onClick();
  assert.deepEqual(operations, ["이동", "조회"]);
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
