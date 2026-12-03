import { Pool } from "pg";
import { AsyncLocalStorage } from "node:async_hooks";
import { G2bDatabase } from "./database";
import { openG2bRepository } from "./collection-repository";
import { PostgresDatabase } from "./postgres-database";

// 프로세스 안의 요청과 작업에서 공유할 풀과 저장소를 보관한다.
let pool: Pool | undefined;
let database: G2bDatabase | undefined;
let repository: ReturnType<typeof openG2bRepository> | undefined;
// 실행권을 얻은 공고 워커마다 보조 연결을 한 번만 준비한다.
const noticeConnectionWarmup = new AsyncLocalStorage<{ attempted: boolean; pending?: Promise<void> }>();

/**
 * 공고 워커 실행에만 보조 연결 준비 범위를 부여한다.
 * @param run 실행권 아래 큐를 처리할 함수.
 * @returns 워커의 처리 결과.
 * @throws 워커가 전달한 오류를 그대로 전달한다.
 */
export function withNoticeConnectionWarmup<T>(run: () => Promise<T>): Promise<T> {
  return noticeConnectionWarmup.run({ attempted: false }, run);
}

/**
 * 유휴 연결 하나만 있는 워커 풀에 개찰 조회용 보조 연결을 미리 만든다.
 * 준비 실패 시 일반 DB 호출의 연결 획득 경로에 맡긴다.
 */
export function prepareNoticeLookupConnection(): void {
  // 워커 외부, 다른 대기 요청이 있는 풀, 이미 여유 연결이 있는 풀은 건드리지 않는다.
  const state = noticeConnectionWarmup.getStore();
  const current = pool;
  if (!state || state.attempted || !current || current.totalCount !== 1 ||
      current.idleCount !== 1 || current.waitingCount !== 0 || current.options.max <= 1) return;
  state.attempted = true;
  // 기존 연결이 대여된 짧은 동안에만 두 번째 체크아웃을 요청해 물리 연결 생성을 시작한다.
  state.pending = current.connect().then((first) => {
    try {
      // 다른 요청이 앞서 보조 연결을 만들었다면 중복 준비하지 않는다.
      if (current.totalCount === 1 && current.waitingCount === 0) {
        return current.connect().then((extra) => { extra.release(); });
      }
    } finally {
      // 신규 연결이 열릴 때까지 기존 연결을 점유하지 않는다.
      first.release();
    }
  }).catch(() => {}).finally(() => { state.pending = undefined; });
}

/**
 * 개찰 조회가 필요한 시점에만 진행 중인 보조 연결의 남은 준비 시간을 기다린다.
 * 풀에 즉시 쓸 수 있는 연결이 있거나 준비가 실패한 경우에는 일반 조회 경로를 사용한다.
 */
export async function waitForNoticeLookupConnection(): Promise<void> {
  // 보조 연결 생성 직전에 시작한 별도 조회로 풀이 불필요하게 늘어나는 것을 막는다.
  const state = noticeConnectionWarmup.getStore();
  if (!pool || pool.idleCount !== 0 || pool.totalCount !== 2 || !state?.pending) return;
  // 지연이 길면 기존 풀 획득 경로가 대응할 수 있도록 기다리는 시간에 상한을 둔다.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([state.pending, new Promise<void>((resolve) => { timer = setTimeout(resolve, 100); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
