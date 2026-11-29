import { Pool } from "pg";
import { G2bDatabase } from "./database";
import { openG2bRepository } from "./collection-repository";
import { PostgresDatabase } from "./postgres-database";

// 프로세스 안의 요청과 작업에서 공유할 풀과 저장소를 보관한다.
let pool: Pool | undefined;
let database: G2bDatabase | undefined;
let repository: ReturnType<typeof openG2bRepository> | undefined;

/**
 * 첫 요청 때 PostgreSQL 풀을 준비하고 같은 프로세스에서 재사용한다.
 * @returns 웹과 워커가 공유하는 업무 DB 연결.
 * @throws DATABASE_URL이 설정되지 않은 경우.
 */
export function getG2bDatabase() {
  // 이미 연결을 구성한 요청은 동일한 풀을 재사용한다.
  if (database) return database;
  // 앱과 워커는 스키마 적용용 URL이 아닌 실행용 연결만 읽는다.
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("DATABASE_URL 환경변수가 필요합니다.");
  pool = new Pool({ connectionString });
  // 유휴 연결이 끊겼을 때 프로세스가 종료되거나 연결 정보가 로그에 남지 않게 한다.
  pool.on("error", () => console.error("[PostgreSQL] 유휴 연결이 종료되었습니다."));
  database = new G2bDatabase(new PostgresDatabase(pool));
  return database;
}

/**
 * 업무 저장소를 열어 현재 프로세스의 공유 DB에 연결한다.
 * @returns 목록, 원본, 수집 및 큐의 공통 저장소.
 */
export function getG2bRepository() {
  return repository ??= openG2bRepository(getG2bDatabase());
}

/**
 * 명령줄 워커가 작업을 마친 뒤 활성 풀을 종료하고 공유 참조를 비운다.
 * @throws 열린 PostgreSQL 풀을 종료하지 못한 경우.
 */
export async function closeG2bDatabase() {
  // 닫을 풀을 확보하고 다음 호출은 새 연결을 만들도록 한다.
  const current = pool;
  pool = undefined;
  database = undefined;
  repository = undefined;
  await current?.end();
}

/**
 * 회귀 테스트가 외부 DB 대신 격리한 전용 연결을 사용하게 한다.
 * @param connection Node 테스트가 생성하고 종료하는 연결.
 * @throws 테스트 실행기가 없거나 공유 연결을 이미 사용하는 경우.
 */
export function useTestG2bDatabase(connection: G2bDatabase) {
  // 일반 웹 요청과 워커는 이 진입점을 사용할 수 없다.
  if (!process.env.NODE_TEST_CONTEXT || database) throw new Error("격리된 테스트 연결만 설정할 수 있습니다.");
  database = connection;
}
