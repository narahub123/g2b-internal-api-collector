// 빌드에서 준비된 모델만 읽고 실행 중 외부 요청을 차단한다.
require("./attachment-ocr-models.cjs").configureAttachmentOcr();
const { parse } = require("kordoc");

const permanentCodes = new Set([
  "EMPTY_INPUT", "UNSUPPORTED_FORMAT", "ENCRYPTED", "DRM_PROTECTED", "CORRUPTED",
  "DECOMPRESSION_BOMB", "ZIP_BOMB", "NO_SECTIONS", "OUTPUT_TOO_LARGE",
]);

/** 파서의 순서와 셀 배치를 프로젝트 문서 타입으로 옮긴다. */
function normalize(result) {
  let sequence = 0;
  function convertRows(table) {
    const covered = new Set();
    return table.cells.map((cells, row) => cells.flatMap((cell, column) => {
      if (covered.has(row * table.cols + column) || !cell) return [];
      const rowSpan = Math.max(1, Math.min(cell.rowSpan, table.rows - row));
      const colSpan = Math.max(1, Math.min(cell.colSpan, table.cols - column));
      // 일부 형식은 덮인 칸도 빈 셀 객체로 반환하므로 기준 셀의 범위로 제외한다.
      for (let r = row; r < row + rowSpan; r++) {
        for (let c = column; c < column + colSpan; c++) covered.add(r * table.cols + c);
      }
      return [{
        row, column, rowSpan, colSpan,
        header: cell.isHeader || (table.hasHeader && row === 0) || undefined,
        blocks: cell.blocks?.length ? cell.blocks.map(convert)
          : cell.text ? [convert({ type: "paragraph", text: cell.text })] : [],
      }];
    }));
  }
  function convert(block) {
    const id = String(++sequence);
    const { type: kind, level, pageNumber: page, children, footnoteBlocks, footnoteText, table } = block;
    return {
      id, kind, level, page,
      text: table ? undefined : block.text,
      ordered: kind === "list" ? block.listType === "ordered" : undefined,
      children: children?.map(convert),
      notes: footnoteBlocks?.length ? footnoteBlocks.map(convert)
        : footnoteText ? [convert({ type: "paragraph", text: footnoteText })] : undefined,
      table: table && {
        caption: table.captionBlocks?.length ? table.captionBlocks.map(convert)
          : table.caption ? [convert({ type: "paragraph", text: table.caption })] : undefined,
        captionBelow: table.captionBelow,
        sourceRows: table.sourceRows,
        sourceColumns: table.sourceCols,
        rows: convertRows(table),
      },
    };
  }

  const units = [];
  const locationKind = result.fileType === "xlsx" || result.fileType === "xls" ? "sheet"
    : result.fileType === "pptx" ? "slide"
    : result.metadata?.pageMode === "section" ? "section" : "page";
  let unit;
  for (const block of result.blocks) {
    const number = block.pageNumber ?? unit?.location?.number;
    if (!unit || number !== unit.location?.number ||
        (!number && (block.type === "heading" || unit.blocks.length >= 40))) {
      unit = { blocks: [], location: number ? { kind: locationKind, number } : undefined };
      units.push(unit);
    }
    unit.blocks.push(convert(block));
  }
  // PDF의 빈 페이지도 미리보기 번호를 유지한다.
  if (result.fileType === "pdf" && result.pageCount && units.every((item, index) =>
    item.location && item.location.number <= result.pageCount &&
    (index === 0 || item.location.number > units[index - 1].location.number))) {
    const pages = new Map(units.map((item) => [item.location.number, item]));
    units.length = 0;
    for (let number = 1; number <= result.pageCount; number++) {
      units.push(pages.get(number) ?? { blocks: [], location: { kind: "page", number } });
    }
  }
  if (!units.length) units.push({ blocks: [] });
  if (result.warnings?.length) {
    units[0].warnings = result.warnings.map(({ code, message, page }) => ({ code, message, page }));
  }
  return { schemaVersion: 1, units };
}

/**
 * 오프라인 OCR 옵션으로 파일을 파싱한 뒤 결과를 정규화하거나 기존 오류 분류를 반환한다.
 * @param {string} path 다운로드가 끝난 임시 원본 경로.
 * @returns {Promise<object>} 원본을 읽는 처리가 끝난 뒤 반환하는 문서 또는 추출 오류.
 */
async function extract(path) {
  try {
    // 프로세스에서 로드한 Kordoc으로 원본과 필요한 OCR 페이지를 처리한다.
    const parsed = await parse(path, {
      ocr: true, ocrRec: "printed", images: false, layoutTables: "keep",
      removeHeaderFooter: false, hancomFallback: false,
    });
    // 파서가 거부한 문서는 코드에 따라 영구 실패 여부를 전달한다.
    if (!parsed.success) {
      return { error: parsed.error, permanent: permanentCodes.has(parsed.code) };
    }
    // 필요한 OCR이 완료되지 않은 문서는 결과를 저장하지 않고 재시도한다.
    if (parsed.warnings?.some(({ code }) => code === "OCR_FAILED" || code === "NEEDS_OCR")) {
      // 사용자에게 첫 번째 OCR 실패 원인을 전달한다.
      const warning = parsed.warnings.find(({ code }) => code === "OCR_FAILED" || code === "NEEDS_OCR");
      return { error: `필요한 페이지의 OCR을 완료하지 못했습니다. ${warning.message}` };
    }
    // 기존 저장 스키마에 맞춘 문서를 돌려준다.
    return { result: { document: normalize(parsed) } };
  } catch (error) {
    // 파싱 또는 변환 예외를 재시도 가능한 응답으로 전달한다.
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

// 지속 모드에서 현재 파일을 처리 중인지 기록한다.
let busy = false;

/**
 * 한 파일을 처리하고 요청 식별자를 포함해 응답한 뒤 다음 파일을 받을 수 있게 한다.
 * @param {{ id: string, path: string }} request 부모가 전송한 요청 식별자와 원본 경로.
 * @returns {Promise<void>} 파싱과 응답 전송 예약을 마치면 완료된다. 잘못된 요청은 프로세스를 종료한다.
 */
async function respond(request) {
  // 프로토콜 위반 시 현재 프로세스를 폐기하도록 부모에게 비정상 종료를 알린다.
  if (busy || typeof request?.id !== "string" || typeof request.path !== "string") process.exit(1);
  // 파일 처리가 끝날 때까지 새 요청을 받지 않는다.
  busy = true;
  const message = await extract(request.path);
  // 응답을 받자마자 부모가 다음 파일을 보낼 수 있도록 먼저 상태를 초기화한다.
  busy = false;
  // 부모가 이미 종료됐다면 파서가 단독으로 남지 않게 종료한다.
  if (!process.connected) process.exit(1);
  process.send({ ...message, id: request.id }, exitOnSendError);
}

/**
 * 부모에게 응답할 수 없으면 자식의 엔진과 파일 자원을 운영체제가 회수하도록 종료한다.
 * @param {Error | null} error IPC 전송 실패 원인. 전송이 성공하면 null이다.
 */
function exitOnSendError(error) {
  if (error) process.exit(1);
}

/**
 * 기존 단건 호출을 처리하고 응답 전송 후 IPC 연결을 닫는다.
 * @returns {Promise<void>} 파싱과 응답 전송 예약을 마치면 완료된다.
 */
async function main() {
  // 명령행에서 받은 원본을 한 번 파싱한다.
  const message = await extract(process.argv[2]);
  process.send(message, disconnectAfterSend);
}

/**
 * 단건 호출의 응답이 전송되면 IPC 연결을 닫는다.
 * @param {Error | null} error IPC 전송 실패 원인. 실패 시 자식을 비정상 종료한다.
 */
function disconnectAfterSend(error) {
  exitOnSendError(error);
  process.disconnect();
}

/** 워커가 예기치 않게 종료되어 IPC 연결이 끊기면 파서 자원을 회수한다. */
function exitAfterDisconnect() {
  process.exit(1);
}

// 지속 실행은 워커가 명시적으로 요청하며 기존 원본 경로 인자 호출도 지원한다.
if (process.argv[2] === "--worker") {
  process.on("message", respond);
  process.once("disconnect", exitAfterDisconnect);
} else {
  void main();
}
