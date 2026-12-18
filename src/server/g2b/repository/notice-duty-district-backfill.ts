import { buildOdnDutyLgdngList, type LegalDistrictLookup } from "@/entities/notice/model/duty-legal-districts";
import type { Notice } from "@/entities/notice/model/types";
import type { G2bDatabase } from "./database";

// 신규 저장과 같은 공사 상세 맵에서 업무코드와 지역의무공동도급 여부가 일치하는 공고만 읽는다.
const eligibleNotice = `
  g2b_search_json(data) #> '{payload,dmItemMap,prcmBsneSeCd}' = '"07"'::jsonb
  AND g2b_search_json(data) #> '{payload,dmItemMap,rgnDutyJintSyddYn}' = '"Y"'::jsonb
`;

/**
 * 기존 대상 공고의 미처리 지역 목록을 집계하고 적용 요청에서만 조회용 JSON에 추가한다.
 * @param db 프로젝트 마이그레이션이 적용된 PostgreSQL 연결.
 * @param lookup 실행 시작 전에 확보한 법정동 조회표.
 * @param apply 참이면 한 트랜잭션으로 미처리 행을 가공하고, 거짓이면 읽기만 한다.
 * @returns 대상, 미처리, 빈 배열, 실제 갱신 및 건너뛴 행의 건수.
 * @throws PostgreSQL이 아니거나 조회 또는 쓰기에 실패하면 오류를 전달한다.
 */
export async function backfillNoticeDutyDistricts(db: G2bDatabase, lookup: LegalDistrictLookup, apply: boolean) {
  // 일회성 보완의 잠금과 JSON 갱신은 PostgreSQL에서만 지원한다.
  if (db.dialect !== "postgres") throw new Error("공고 지역 보완에는 PostgreSQL이 필요합니다.");

  /**
   * 같은 연결에서 후보를 읽고 적용 시 잠금 아래 최신 행을 다시 검사한다.
   * @returns 현재 실행에서 읽거나 갱신한 공고 건수.
   * @throws 원본 파싱 또는 SQL 실행 실패 시 적용 트랜잭션을 중단한다.
   */
  async function run() {
    // 기존 키를 가진 행은 집계만 하고 미처리 행의 원본만 가공에 사용한다.
    const { rows } = await db.execute(`
      SELECT number, revision,
        CASE WHEN jsonb_exists(g2b_search_json(query_data), 'odnDutyLgdngList') THEN NULL ELSE data END AS data
      FROM notices
      WHERE ${eligibleNotice}
      ORDER BY number, revision
    `);
    // 미처리 건수는 조회 시점을 기준으로 집계한다.
    const summary = { total: rows.length, missing: 0, empty: 0, updated: 0, skipped: 0 };
    // 모든 대상 잠금을 먼저 확보해 쓰기 트리거의 공용 집계 잠금과 공고 행 잠금이 교차하지 않게 한다.
    const pending: { number: typeof rows[number]["number"]; revision: typeof rows[number]["revision"]; list: string }[] = [];
    // 공고번호와 차수 순서대로 처리해 동시 보완 실행의 잠금 순서를 맞춘다.
    for (const row of rows) {
      // 이미 지역 목록이 저장된 공고는 다시 가공하지 않는다.
      if (row.data === null) continue;
      summary.missing++;
      // 미리보기는 후보 조회의 원본을 쓰고, 적용 시에는 잠긴 최신 원본을 쓴다.
      let data = row.data;
      if (apply) {
        // 대상 키의 행을 잠그고 재수집이나 다른 보완 실행이 반영한 상태를 재검사한다.
        const locked = await db.execute({
          sql: `SELECT data FROM notices
            WHERE number = ? AND revision = ? AND ${eligibleNotice}
              AND NOT jsonb_exists(g2b_search_json(query_data), 'odnDutyLgdngList')
            FOR UPDATE`,
          args: [row.number, row.revision],
        });
        // 삭제되거나 더 이상 대상이 아닌 행은 현재 상태를 보존한다.
        if (!locked.rows.length) {
          summary.skipped++;
          continue;
        }
        // 잠근 행에서 읽은 최신 수집 원본을 가공한다.
        data = locked.rows[0].data;
      }
      // 신규 공고 저장과 같은 함수로 지역 배열을 계산한다.
      const list = buildOdnDutyLgdngList(JSON.parse(String(data)) as Notice, lookup);
      // SQL 후보 조건과 가공 함수의 적용 조건이 달라지면 전체 보완을 중단한다.
      if (list === undefined) throw new Error("공고 지역 보완의 대상 조건이 일치하지 않습니다.");
      // 빈 배열도 처리 결과이며 미리보기에서 건수를 확인할 수 있다.
      if (list.length === 0) summary.empty++;
      // 적용 작업에서만 잠근 대상과 가공 결과를 쓰기 대상으로 모은다.
      if (apply) pending.push({ number: row.number, revision: row.revision, list: JSON.stringify(list) });
    }
    // 필요한 행을 모두 잠근 뒤 조회용 JSON을 변경한다.
    for (const { number, revision, list } of pending) {
      // 잠근 공고의 기존 JSON 객체에 지역 목록 경로만 추가한다.
      const written = await db.execute({
        sql: `UPDATE notices
          SET query_data = jsonb_set(query_data::jsonb, '{odnDutyLgdngList}', ?::jsonb)::text
          WHERE number = ? AND revision = ? AND jsonb_typeof(query_data::jsonb) = 'object'`,
        args: [list, number, revision],
      });
      // 기존 JSON이 객체가 아니면 다른 조회값을 잃지 않도록 전체 적용을 되돌린다.
      if (written.rowsAffected !== 1) throw new Error("공고 조회 데이터에 지역 목록을 추가하지 못했습니다.");
      summary.updated += written.rowsAffected;
    }
    // 집계만 반환하여 명령 출력에 원본 공고나 지역 데이터가 포함되지 않게 한다.
    return summary;
  }

  // 적용 도중 어떤 행에서든 실패하면 앞서 추가한 지역 목록도 함께 롤백한다.
  return apply ? db.transaction(run) : run();
}
