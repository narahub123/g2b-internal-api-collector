import { AsyncLocalStorage } from "node:async_hooks";
import type { Client, InStatement, InValue, Transaction, Value } from "@libsql/client";
import { PostgresDatabase } from "./postgres-database";

export type SQLInputValue = InValue;

// SQL 문장과 바인딩 값을 드라이버에 넘기는 공통 조회·변경 계약이다.
export type RepositoryExecutor = {
  /** SQL을 실행해 결과 행과 변경 수를 돌려준다. */
  execute(statement: InStatement): Promise<{ rows: Record<string, Value>[]; rowsAffected: number }>;
  /** PostgreSQL에서 전용 쿼리 형태가 필요한 호출부가 사용하는 드라이버 구분값. */
  readonly dialect?: "postgres" | "sqlite";
};

// 외부 요청으로 이어지는 비동기 호출에도 실행권 검증을 적용한다.
const workerToken = new AsyncLocalStorage<string>();

// 단일 쓰기와 여러 문장의 트랜잭션이 같은 DB 시각과 잠금 조건으로 실행권을 확인한다.
export const noticeWorkerLeaseForUpdateSql = `SELECT 1 FROM g2b_notice_worker_lease WHERE id = 1 AND token = ?
  AND expires_at > floor(extract(epoch FROM clock_timestamp())) FOR UPDATE`;

/** 워커가 시작한 작업의 저장과 큐 갱신에 사용할 실행권 토큰을 전달한다. */
export function withNoticeWorkerToken<T>(token: string, run: () => Promise<T>): Promise<T> {
  return workerToken.run(token, run);
}

/** 실행권이 교체되면 워커의 이전 쓰기를 중단시키는 저장소 오류. */
export class NoticeWorkerLeaseLostError extends Error {
  /** 실행권 상실과 일시적인 연결 오류를 호출자가 구분할 수 있게 한다. */
  constructor() {
    super("공고 수집 워커 실행권이 만료되었거나 변경되었습니다.");
  }
}

/**
 * SQL 바인딩과 트랜잭션을 저장소에 제공한다.
 * 트랜잭션 안의 모든 저장소 조회가 동일한 libSQL 트랜잭션을 사용한다.
 */
export class G2bDatabase {
  private localOperations = Promise.resolve();
  private readonly scope = new AsyncLocalStorage<Transaction>();

  /**
   * 호출자가 관리하는 연결에서 업무 SQL을 실행한다.
   * @param client SQLite 클라이언트 또는 PostgreSQL 트랜잭션 어댑터.
   */
  constructor(readonly client: Client | PostgresDatabase) {}

  /**
   * 전용 SQL이 필요한 조회에서 DB 방언을 선택한다.
   * @returns 현재 연결이 사용하는 SQL 방언.
   */
  get dialect() {
    return this.client instanceof PostgresDatabase ? "postgres" as const : "sqlite" as const;
  }

  // 파일·메모리 클라이언트의 단일 연결은 열린 트랜잭션과 같은 연결의 독립 호출을 허용하지 않는다.
  private schedule<T>(run: () => Promise<T>): Promise<T> {
    if (this.client instanceof PostgresDatabase || this.client.protocol !== "file") return run();
    const result = this.localOperations.then(run);
    this.localOperations = result.then(() => {}, () => {});
    return result;
  }

  /**
   * 이미 열린 트랜잭션 안에서는 같은 연결에서 실행하고, 파일 DB의 독립 쿼리는 순서대로 처리한다.
   * @throws 연결 또는 SQL 실행에 실패하면 저장소 오류를 전달한다.
   * @param statement SQL과 바인딩할 값을 담은 libSQL 실행 입력.
   * @returns 쿼리 결과 행 또는 처리한 변경 내역.
   */
  execute(statement: InStatement): ReturnType<RepositoryExecutor["execute"]> {
    // PostgreSQL에 순서 기반 매개변수를 별도로 전달한다.
    const client = this.client;
    if (client instanceof PostgresDatabase) {
      const sql = typeof statement === "string" ? statement : statement.sql;
      const args = typeof statement === "string" ? [] : statement.args ?? [];
      // 저장소 SQL은 위치 인자를 사용하며 이름 매개변수는 지원하지 않는다.
      if (!Array.isArray(args)) throw new TypeError("PostgreSQL 쿼리에는 위치 인자 배열이 필요합니다.");
      let position = 0;
      // 문자열, 인용 식별자와 주석의 물음표를 보존하고 위치 인자에만 번호를 붙인다.
      const bound = sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*|\/\*[\s\S]*?\*\/|\?/g, (token) =>
        token === "?" ? `$${++position}` : token);
      return client.execute<Record<string, Value>>(bound, args);
    }

    // 현재 비동기 작업이 열어 둔 트랜잭션을 조회한다.
    const transaction = this.scope.getStore();
    // 트랜잭션이 있으면 같은 연결을 사용하고 독립 실행은 파일 DB 직렬화에 맡긴다.
    return transaction
      ? transaction.execute(statement)
      : this.schedule(() => client.execute(statement));
  }

  /**
   * 바인딩된 쿼리를 실행한다. 워커의 쓰기는 실행권을 검사한 트랜잭션에서 처리한다.
   * @param sql 인자를 바인딩해 실행할 SQL 문장.
   * @returns 첫 행 조회, 전체 행 조회, 실행 결과를 제공하는 함수 모음.
   */
  prepare(sql: string) {
    /**
     * 준비된 SQL에 인자를 묶어 공통 실행기로 전달한다.
     * @param args SQL 자리표시자의 순서에 맞춘 값.
     * @returns 실행한 SQL의 결과 또는 실행 실패를 나타내는 거부된 Promise.
     */
    const execute = (args: InValue[]) => this.execute({ sql, args });
    // 동일 SQL의 실행 결과를 호출자가 필요한 형태로 읽을 수 있게 한다.
    return {
      /**
       * 조회 결과의 첫 행을 반환하며 일치하는 행이 없으면 undefined를 반환한다.
       * @param args SQL 자리표시자에 바인딩할 값.
       * @returns 조회 첫 행 또는 행이 없으면 undefined.
       * @throws 연결 또는 SQL 실행에 실패한 경우.
       */
      get: async (...args: InValue[]): Promise<Record<string, Value> | undefined> => (await execute(args)).rows[0],
      /**
       * 바인딩 조건에 맞는 모든 조회 행을 반환한다.
       * @param args SQL 자리표시자에 바인딩할 값.
       * @returns 바인딩 조건에 따라 조회한 전체 행.
       * @throws 연결 또는 SQL 실행에 실패한 경우.
       */
      all: async (...args: InValue[]): Promise<Record<string, Value>[]> => (await execute(args)).rows,
      /**
       * 변경 결과와 새 행 ID를 반환한다. 실행권이 만료된 워커의 쓰기는 거부한다.
       * @param args SQL 자리표시자에 바인딩할 값.
       * @returns SQL 변경 결과와 새 행 ID를 포함한 실행 결과.
       * @throws SQL 실행 또는 워커의 실행권 확인에 실패한 경우.
       */
      run: (...args: InValue[]) => this.scope.getStore()
        || (this.client instanceof PostgresDatabase && this.client.inTransaction) || !workerToken.getStore()
        ? execute(args)
        : this.transaction(() => execute(args)),
    };
  }

  /**
   * 독립 PostgreSQL 워커 쓰기에서 실행권 잠금과 삽입을 한 문장으로 실행한다.
   * @param sql 첫 인자로 실행권 토큰을 받고, 유효한 실행권이 있는 경우에만 한 행을 삽입해 반환하는 문장.
   * @param args 실행권 토큰 뒤에 바인딩할 업무 인자.
   * @param fallback 일반 호출과 기존 트랜잭션 안에서 사용하는 쓰기.
   * @returns 기존 경로 또는 실행권을 검증한 삽입 결과.
   * @throws 실행권이 없어서 삽입되지 않으면 실행권 상실을, SQL 실패 시 원래 오류를 전달한다.
   */
  async insertWithNoticeWorkerLease(
    sql: string,
    args: InValue[],
    fallback: () => ReturnType<RepositoryExecutor["execute"]>,
  ) {
    // 워커 토큰이 없는 호출과 열린 트랜잭션에 참여하는 호출은 기존 경로로 실행한다.
    const token = workerToken.getStore();
    if (!token || !(this.client instanceof PostgresDatabase) || this.client.inTransaction) return fallback();
    // 별도의 BEGIN과 COMMIT 없이 DB 문장 트랜잭션에서 실행권 잠금을 유지한다.
    const result = await this.execute({ sql, args: [token, ...args] });
    // 실행권 조건에 맞는 행이 없으면 삽입을 승인하지 않는다.
    if (!result.rows.length) throw new NoticeWorkerLeaseLostError();
    return result;
  }

  /**
   * 쓰기 작업을 직렬화하고 공고 워커의 실행권을 같은 트랜잭션에서 확인한다.
   * @throws 실행권이 만료되었거나 DB 처리에 실패하면 변경을 폐기하고 오류를 전달한다.
   */
  transaction<T>(run: () => Promise<T>, write = true): Promise<T> {
    // PostgreSQL 워커 쓰기는 실행권 행을 잠가 소유권 교체와 결과 저장을 직렬화한다.
    if (this.client instanceof PostgresDatabase) {
      // 바깥 작업에서 이미 같은 연결과 잠금을 사용하면 그대로 참여한다.
      if (this.client.inTransaction) return run();
      return this.client.transaction(async () => {
        const token = write && workerToken.getStore();
        if (token) {
          const { rows } = await this.execute({
            sql: noticeWorkerLeaseForUpdateSql,
            args: [token],
          });
          if (!rows.length) throw new NoticeWorkerLeaseLostError();
        }
        return run();
      }, write);
    }
    if (this.scope.getStore()) return run();
    return this.schedule(() => this.runTransaction(run, write));
  }

  private async runTransaction<T>(run: () => Promise<T>, write: boolean): Promise<T> {
    // PostgreSQL 연결은 위에서 전용 트랜잭션으로 처리한다.
    const client = this.client;
    if (client instanceof PostgresDatabase) throw new Error("SQLite 트랜잭션 연결이 필요합니다.");
    const transaction = await client.transaction(write ? "write" : "read");
    try {
      const token = write && workerToken.getStore();
      if (token) {
        const { rows } = await transaction.execute({
          sql: "SELECT 1 FROM g2b_notice_worker_lease WHERE id = 1 AND token = ? AND expires_at > unixepoch()",
          args: [token],
        });
        if (!rows.length) throw new NoticeWorkerLeaseLostError();
      }
      const result = await this.scope.run(transaction, run);
      await transaction.commit();
      return result;
    } finally {
      transaction.close();
    }
  }
}
