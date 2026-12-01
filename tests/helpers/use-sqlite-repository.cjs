const { createClient } = require("@libsql/client");
const { G2bDatabase } = require("../../src/server/g2b/repository/database");
const { useTestG2bDatabase } = require("../../src/server/g2b/repository");

/**
 * 기존 SQLite 회귀 테스트가 사용하는 인메모리 연결을 서비스 진입점에 주입한다.
 * 호출한 테스트는 자신의 초기 스키마를 적용하고 종료 시 연결을 닫는다.
 */
function useSqliteRepository() {
  // 외부 연결 정보가 없이도 실행되는 테스트 전용 DB를 만든다.
  const client = createClient({ url: "file::memory:" });
  // 앱과 워커가 같은 픽스처를 사용하도록 주입한다.
  useTestG2bDatabase(new G2bDatabase(client));
}

module.exports = { useSqliteRepository };
