import Link from "next/link";
import { collectionDetailPaths } from "@/_pages/admin/config/routes";
import { getG2bDatabase } from "@/server/g2b/repository";
import { openWorkRelations, workRelationFailure, type WorkKey, type WorkRelation } from "@/server/g2b/repository/work-relations";
import { G2B_SECTIONS } from "@/shared/config/g2b-sections";

/**
 * 현재 관리자 상세에서 쓸 관계를 기존 업무 연결에서 일괄 조회한다.
 * @param work 상세 원본의 업무 키.
 * @returns 저장된 관계 목록. 조회에 실패하면 빈 목록을 반환한다.
 * @throws 공용 DB 연결을 구성할 수 없는 경우.
 */
export async function loadWorkRelations(work: WorkKey) {
  // 앱과 워커가 사용하는 PostgreSQL 풀에서 관계를 조회한다.
  const db = getG2bDatabase();
  // 레거시 SQLite 화면 테스트는 기존 원본 링크만 표시한다.
  if (db.dialect !== "postgres") return [];
  try {
    // 관계 링크에 필요한 데이터만 읽고 원본 상세 조회는 기존 페이지에 맡긴다.
    return await openWorkRelations(db).list(work);
  } catch (error) {
    // 관계 조회 오류가 기존 원본의 상세 렌더링으로 전파되지 않도록 한다.
    console.error("[나라장터 관계 조회]", workRelationFailure(work, error));
    return [];
  }
}

/**
 * 기존 필드에서 제공하지 않는 경로를 업무명과 함께 표시한다.
 * @param props 조회한 관계, 기존에 표시하는 경로와 배치 위치.
 * @returns 이동할 관계 링크나 기존 본문에 추가할 항목이 없을 때 null.
 */
export function WorkRelationLinks({ relations, existingPaths = [], inline = false }: {
  // 서버에서 가져온 실제 업무 키와 링크 가능 여부다.
  relations: WorkRelation[];
  // 화면의 원본 필드와 겹치는 링크를 숨길 때 사용하는 경로다.
  existingPaths?: string[];
  // 기존 아코디언 내부에서는 목록만 표시한다.
  inline?: boolean;
}) {
  // 개찰은 여러 차수가 하나의 상세 경로를 공유하므로 경로를 기준으로 중복을 막는다.
  const seen = new Set(existingPaths);
  // 상세로 이동할 수 있는 관계만 현재 화면에 추가한다.
  const links = relations.flatMap((relation) => {
    // 미수집 참조는 저장소에 보존하고 기존 상세의 표시 정책을 유지한다.
    if (!relation.available) return [];
    // 업무별 기존 상세 경로와 번호 표기를 사용한다.
    const href = collectionDetailPaths[relation.section]({ number: relation.number, revision: relation.revision ?? "" });
    if (seen.has(href)) return [];
    seen.add(href);
    return [{ href, relation }];
  });
  // 이동할 관계가 없으면 제목이나 목록을 표시하지 않는다.
  if (!links.length) return null;
  // 직접·간접 구분 없이 업무명과 번호로 상세 이동을 제공한다.
  const content = (
    <ul aria-label="연관 업무" className="grid gap-2 text-sm">
      {links.map(({ href, relation }) => (
        <li key={href} className="wrap-anywhere">
          <Link href={href} className="text-primary underline underline-offset-2">
            {G2B_SECTIONS[relation.section]} {relation.number}{relation.revision ? `-${relation.revision}` : ""}
          </Link>
        </li>
      ))}
    </ul>
  );
  // 기존 관계 영역이 있는 화면에는 목록을 끼워 넣고 나머지 화면에는 독립 본문을 사용한다.
  return inline ? content : (
    <section aria-label="연관 정보" className="grid gap-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">연관 정보</h2>
      {content}
    </section>
  );
}
