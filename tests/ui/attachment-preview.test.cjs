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
