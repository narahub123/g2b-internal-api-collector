import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient, QueryResultRow } from "pg";

/** PostgreSQL 실행 결과에서 호출자가 사용하는 행과 변경 건수를 제공한다. */
export class PostgresDatabase {
  // 비동기 호출에 트랜잭션 전용 연결을 전달한다.
  private readonly scope = new AsyncLocalStorage<PoolClient>();

  /**
   * 호출자가 관리하는 풀을 사용해 쿼리와 트랜잭션을 실행한다.
   * @param pool 독립 쿼리 실행과 전용 연결 대여를 제공하는 풀.
   */
  constructor(private readonly pool: Pick<Pool, "query" | "connect">) {}

  /**
   * 현재 비동기 작업에 이미 열린 트랜잭션이 있는지 확인한다.
   * @returns 후속 쓰기가 같은 연결에 참여할 수 있으면 true.
   */
  get inTransaction() {
    return this.scope.getStore() !== undefined;
  }

  /**
   * 현재 트랜잭션 연결이나 풀에서 바인딩된 PostgreSQL 문장 하나를 실행한다.
   * @param sql PostgreSQL의 번호가 붙은 자리표시자를 사용하는 SQL.
   * @param values SQL 자리표시자 순서에 맞춘 값.
   * @returns 조회 또는 RETURNING 결과 행과 PostgreSQL이 보고한 처리 건수.
   * @throws 연결을 얻지 못하거나 쿼리 실행이 실패한 경우.
   */
  async execute<Row extends QueryResultRow = QueryResultRow>(sql: string, values: unknown[] = []) {
    // 트랜잭션이 열려 있으면 같은 연결에서 실행한다.
    const executor = this.scope.getStore() ?? this.pool;
    // 값은 SQL 문자열에 삽입하지 않고 드라이버에 별도로 전달한다.
    const result = await executor.query<Row>(sql, values);
    // 초기 스키마처럼 여러 문장을 실행하면 마지막 문장의 결과를 사용한다.
    const last = Array.isArray(result) ? result.at(-1) : result;
    // 결과가 비어 있거나 처리 건수가 없는 명령은 빈 행과 0건으로 반환한다.
    return { rows: last?.rows ?? [], rowsAffected: last?.rowCount ?? 0 };
  }

  /**
   * 연결 하나에서 작업을 시작하고 성공 시 커밋하며 실패 시 롤백한다.
   * 중첩 호출은 바깥 트랜잭션을 공유하고 최종 상태는 바깥 호출에서 결정한다.
   * @param run 커밋되기 전에 완료해야 하는 비동기 DB 작업.
   * @param write 쓰기 작업이면 true. 읽기 전용 작업은 한 반복 읽기 스냅샷을 사용한다.
   * @returns 트랜잭션에 반영된 작업의 결과.
   * @throws 연결, SQL 또는 작업 실패를 전달한다. 롤백 실패 시 연결을 폐기한다.
   */
  async transaction<T>(run: () => Promise<T>, write = true): Promise<T> {
    // 바깥 트랜잭션이 있으면 커밋 책임을 공유한다.
    if (this.scope.getStore()) return run();

    // 이 작업 전용 연결과 폐기 여부를 확보한다.
    const connection = await this.pool.connect();
    let discard = false;
    try {
      // 작업과 그 내부 쿼리를 같은 연결에 묶는다.
      await connection.query(write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result = await this.scope.run(connection, run);
      // 커밋에 성공한 뒤 호출자에게 작업 결과를 전달한다.
      await connection.query("COMMIT");
      return result;
    } catch (error) {
      try {
        // 실패한 트랜잭션의 변경을 폐기한다.
        await connection.query("ROLLBACK");
      } catch {
        // 상태를 확인할 수 없는 연결은 풀에서 재사용하지 않는다.
        discard = true;
      }
      // 최초 실패를 전달해 호출자가 원인을 확인할 수 있게 한다.
      throw error;
    } finally {
      // 작업 종료 시 연결을 반환하거나 손상된 연결을 폐기한다.
      connection.release(discard);
    }
  }
}
