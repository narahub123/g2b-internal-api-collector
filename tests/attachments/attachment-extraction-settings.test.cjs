require("../../scripts/register-project-typescript.cjs");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { createClient } = require("@libsql/client");
const { transformSync } = require("next/dist/build/swc");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { G2bDatabase } = require("../../src/server/g2b/repository/database");
const { migrateG2bDatabase } = require("../../src/server/g2b/repository/migrations");
const { readAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
const { attachmentDocumentKinds, attachmentFileFormats } = require("../../src/shared/model/g2b/attachment-extraction-settings");

/**
 * 버전 44가 커밋된 DB에서 마이그레이션 45의 롤백과 재실행 및 참조 보존을 확인한다.
 * @param {import('node:test').TestContext} context 격리 연결 정리용 테스트 컨텍스트.
 */
async function verifyMigration(context) {
  // 버전 45 검사만 건너뛰어 이전 배포와 같은 스키마를 실제로 생성한다.
  const client = createClient({ url: ":memory:" });
  context.after(() => client.close());
  await migrateG2bDatabase({
    /** 버전 44까지 정상 SQL을 실행하는 트랜잭션을 제공한다. */
    async transaction(mode) {
      const transaction = await client.transaction(mode);
      return {
        /** 이전 배포에서 호출되지 않는 버전 45만 건너뛴다. */
        execute: (statement) => statement === "SELECT 1 FROM g2b_schema_migrations WHERE version = 45"
          ? Promise.resolve({ rows: [1] }) : transaction.execute(statement),
        executeMultiple: transaction.executeMultiple.bind(transaction),
        commit: transaction.commit.bind(transaction),
        close: transaction.close.bind(transaction),
      };
    },
  });
  // 이전 제약이 허용하는 소수 주기가 있으면 마이그레이션을 취소해야 한다.
  await client.execute("UPDATE collection_schedule_settings SET enabled = 1, interval_seconds = 60.5 WHERE key = 'notice'");
  await assert.rejects(migrateG2bDatabase(client), /기존 정의 또는 실행 주기/);
  assert.equal((await client.execute("SELECT interval_seconds FROM collection_schedule_settings WHERE key = 'notice'"))
    .rows[0].interval_seconds, 60.5);
  assert.equal((await client.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 45")).rows.length, 0);
  // 기존 운영 설정을 채운 뒤 뷰, 참조 정의와 설정값을 검증할 기준으로 보관한다.
  await client.executeMultiple(`UPDATE collection_schedule_settings SET interval_seconds = 7200,
      start_minute = '202611270310' WHERE key = 'notice';
    UPDATE collection_schedule_settings SET enabled = 1, interval_seconds = 86400 WHERE key = 'industry-law'`);
  const schemaQuery = "SELECT type, name, sql FROM sqlite_schema WHERE name IN ('g2b_notice_automatic_state','dictionary_schedule_state') ORDER BY name";
  const settingsQuery = "SELECT key, enabled, interval_seconds, start_minute FROM collection_schedule_settings WHERE key <> 'attachment-extraction' ORDER BY key";
  const viewQuery = "SELECT * FROM g2b_notice_automatic_state";
  const before = await Promise.all([schemaQuery, settingsQuery, viewQuery].map((sql) => client.execute(sql)));
  // 마이그레이션 재실행은 기존 설정 및 첨부 초기값을 유지해야 한다.
  await migrateG2bDatabase(client);
  await migrateG2bDatabase(client);
  const after = await Promise.all([schemaQuery, settingsQuery, viewQuery].map((sql) => client.execute(sql)));
  assert.deepEqual(after.map(({ rows }) => rows), before.map(({ rows }) => rows));
  assert.deepEqual((await client.execute("PRAGMA foreign_key_check")).rows, []);
  const { rows: [attachment] } = await client.execute("SELECT interval_seconds, start_minute FROM collection_schedule_settings WHERE key = 'attachment-extraction'");
  assert.equal(attachment.interval_seconds, null);
  assert.equal(attachment.start_minute, null);
  // 워커가 이벤트마다 읽는 설정 쿼리는 기본 키로 한 행만 조회한다.
  const lookup = await client.execute(`EXPLAIN QUERY PLAN SELECT enabled, options_json
    FROM collection_schedule_settings WHERE key = 'attachment-extraction'`);
  assert.match(lookup.rows[0].detail, /SEARCH .* USING INDEX .*\(key=\?\)/);
  const db = new G2bDatabase(client);
  assert.deepEqual(await readAttachmentExtractionSettings(db), {
    enabled: true, documentKinds: [...attachmentDocumentKinds.keys()], fileFormats: attachmentFileFormats.filter((format) => format !== "html"),
    noticeFilePreference: "original",
  });
  // SQL 자체도 양의 정수와 NULL 이외의 주기를 거절한다.
  for (const value of [0, -1, 0.5]) {
    await assert.rejects(client.execute({
      sql: "UPDATE collection_schedule_settings SET interval_seconds = ? WHERE key = 'attachment-extraction'",
      args: [value],
    }), /CHECK constraint/);
  }
}

/**
 * 동일한 카드의 독립 조회, 관리자 저장 권한 및 저장 후 다른 화면에서의 재조회를 확인한다.
 * @param {import('node:test').TestContext} context 모의 인증과 격리 연결 정리용 컨텍스트.
 */
async function verifyReusableSettings(context) {
  // 테스트의 TS 로더에만 JSX 변환을 등록해 실제 카드와 폼을 렌더링한다.
  require.extensions[".tsx"] = (module, filename) => {
    const { code } = transformSync(readFileSync(filename, "utf8"), {
      filename,
      jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
      module: { type: "commonjs" },
    });
    module._compile(code, filename);
  };
  // 관리자 역할과 DB 연결만 대체해 페이지가 전달하는 설정이나 콜백 없이 검증한다.
  const client = createClient({ url: ":memory:" });
  context.after(() => client.close());
  await migrateG2bDatabase(client);
  const db = new G2bDatabase(client);
  let role = "USER";
  // 제출 경합을 만들기 위해 다음 호출에서만 대기할 인증 결과를 보관한다.
  let actionGate;
  let actionCalls = 0;
  require.cache[require.resolve("../../src/server/auth/current-user")] = {
    exports: { verifyCurrentUser: async () => ({ status: "authenticated", state: { role } }) },
  };
  require.cache[require.resolve("../../src/server/auth/business-access")] = {
    exports: {
      /** 요청 수를 기록하고 다음 제출의 권한 결과를 테스트에서 제어한다. */
      async checkAdminAction() {
        actionCalls++;
        return actionGate ?? (role === "ADMIN" ? null : { error: "권한 없음" });
      },
    },
  };
  require.cache[require.resolve("../../src/server/g2b/repository")] = { exports: { getG2bDatabase: () => db } };
  const { AttachmentExtractionSettings } = require("../../src/features/attachment-extraction-settings/AttachmentExtractionSettings.tsx");
  const { saveAttachmentExtractionSettings } = require("../../src/features/attachment-extraction-settings/save-settings");
  const form = new FormData();
  form.append("documentKinds", "첨020196");
  form.append("documentKinds", "첨020196");
  form.append("fileFormats", "docx");
  // 화면 조회와 Action 직접 호출 모두 비관리자에게는 거부된다.
  assert.equal(await AttachmentExtractionSettings(), null);
  assert.deepEqual(await saveAttachmentExtractionSettings(form), { error: "권한 없음" });
  role = "ADMIN";
  const first = await AttachmentExtractionSettings();
  assert.equal(first.props.children[1].props.children.props.settings.enabled, true);
  const html = renderToStaticMarkup(React.createElement("article", null, first));
  assert.match(html, /첨부파일 추출 설정/);
  assert.match(html, /예산산출내역서/);
  assert.match(html, /공고서 추출 우선순위/);
  assert.match(html, /원본 우선/);
  // 원본 저장 형식이 두 확장자를 하나의 선택지로 제공하는지 확인한다.
  assert.match(html, /HTML \(\.html, \.htm\)/);
  // 유효하지 않은 형식을 거절한 뒤 동일 카드의 유효한 설정을 저장한다.
  form.append("fileFormats", "zip");
  assert.ok((await saveAttachmentExtractionSettings(form)).error);
  form.set("fileFormats", "docx");
  assert.deepEqual(await saveAttachmentExtractionSettings(form), { error: null });
  const second = await AttachmentExtractionSettings();
  assert.deepEqual(second.props.children[1].props.children.props.settings, {
    enabled: false, documentKinds: ["첨020196"], fileFormats: ["docx"], noticeFilePreference: "original",
  });
  assert.match(renderToStaticMarkup(React.createElement("aside", null, second)), /자동 추출 사용/);

  // 클릭과 Enter가 공유하는 실제 제출 핸들러를 렌더링 사이의 연속 호출로 검증한다.
  const messages = [];
  const refs = context.mock.method(React, "useRef", (current) => ({ current }));
  const ids = context.mock.method(React, "useId", () => "attachment-test");
  // 저장된 값과 다른 활성 상태를 만들어 실제 제출 조건을 충족한다.
  let stateIndex = 0;
  const states = context.mock.method(React, "useState", (initial) => [stateIndex++ === 1 ? !initial : initial, () => {}]);
  const { toast } = require("sonner");
  context.mock.method(toast, "error", (message) => messages.push(message));
  context.mock.method(toast, "success", (message) => messages.push(message));
  // 브라우저 폼 대신 위에서 만든 유효한 입력을 제출 바디로 전달한다.
  context.mock.method(globalThis, "FormData", function mockFormData() { return form; });
  const formElement = second.props.children[1].props.children;
  // 아코디언으로 감싼 실제 HTML 폼에서 클릭과 Enter의 공통 제출 핸들러를 읽는다.
  const accordion = formElement.type(formElement.props);
  const formNode = accordion.props.children.props.children;
  assert.equal(formNode.type, "form");
  const { onSubmit } = formNode.props;
  refs.mock.restore();
  ids.mock.restore();
  states.mock.restore();
  const event = { preventDefault() {}, currentTarget: undefined };
  const beforeSubmit = actionCalls;
  const failure = Promise.withResolvers();
  actionGate = failure.promise;
  const firstSubmit = onSubmit(event);
  await onSubmit(event);
  assert.equal(actionCalls, beforeSubmit + 1);
  // 전송 실패를 표시한 후 다음 제출이 같은 핸들러를 통해 정상 저장된다.
  failure.reject(new Error("모의 전송 실패"));
  await firstSubmit;
  assert.ok(messages.includes("설정을 저장하지 못했습니다. 다시 시도해 주세요."));
  actionGate = undefined;
  await onSubmit(event);
  assert.equal(actionCalls, beforeSubmit + 2);
  assert.ok(messages.includes("설정을 저장했습니다."));

  // 기존 큐 경로는 가드가 적용된 상태로 새 주소에 반복 쿼리와 빈 값을 전달한다.
  require.cache[require.resolve("../../src/server/auth/page-guard")] = {
    exports: { withPageAccess: (path, page) => {
      assert.equal(path, "/admin");
      return page;
    } },
  };
  const legacyQueue = require("../../app/admin/g2b/notice-queue/page.tsx").default;
  await assert.rejects(legacyQueue({
    searchParams: Promise.resolve({ page: "2", tab: ["pending", "failed"], search: "" }),
  }), (error) => error.digest.includes("/admin/manage/notice-queue?page=2&tab=pending&tab=failed&search="));
}

test("첨부 설정 마이그레이션은 기존 설정·뷰·참조를 유지한다", verifyMigration);
test("첨부 설정 카드는 호스트 입력 없이 조회하고 관리자만 저장한다", verifyReusableSettings);
