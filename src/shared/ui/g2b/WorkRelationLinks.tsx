import Link from "next/link";
import type { WorkRelation } from "@/server/g2b/repository/work-relations";
import { G2B_SECTIONS } from "@/shared/config/g2b-sections";
import type { NumberWithRevision } from "@/shared/lib/g2b/revision-route";

/**
 * 화면에서 연관 정보에 표시하기로 한 경로를 업무명과 함께 제공한다.
 * @param props 조회한 관계, 상세 주소 생성기, 기존에 표시하는 경로와 배치 위치.
 * @returns 이동할 관계 링크나 기존 본문에 추가할 항목이 없을 때 null.
 */
export function WorkRelationLinks({ relations, detailPath, existingPaths = [], inline = false }: {
  // 서버에서 가져온 실제 업무 키와 링크 가능 여부다.
  relations: WorkRelation[];
  // 호출한 화면의 권한과 경로에 맞는 상세 주소를 생성한다.
  detailPath: (section: WorkRelation["section"], key: NumberWithRevision) => string;
  // 화면의 원본 필드와 겹치는 링크를 숨길 때 사용하는 경로다.
  existingPaths?: string[];
  // 기존 아코디언 내부에서는 목록만 표시한다.
  inline?: boolean;
}) {
  // 개찰은 여러 차수가 하나의 상세 경로를 공유하므로 경로를 기준으로 중복을 막는다.
  const seen = new Set(existingPaths);
  // 상세로 이동할 수 있는 관계만 현재 화면에 추가한다.
  const links = relations.flatMap(
    /**
     * 열 수 있는 관계를 목록에 한 번만 추가한다.
     * @param relation 저장된 연결 대상과 열람 가능 상태.
     * @returns 표시할 링크 한 건 또는 이미 표시했거나 열 수 없을 때 빈 배열.
     */
    (relation) => {
      // 미수집 참조는 저장소에 보존하고 기존 상세의 표시 정책을 유지한다.
      if (!relation.available) return [];
      // 업무별 기존 상세 경로와 번호 표기를 사용한다.
      const href = detailPath(relation.section, { number: relation.number, revision: relation.revision ?? "" });
      // 원본에서 제외하기로 한 경로와 목록에서 이미 처리한 경로는 건너뛴다.
      if (seen.has(href)) return [];
      // 이후 관계가 같은 상세 주소를 가리켜도 목록에는 한 번만 제공한다.
      seen.add(href);
      // 이동 주소와 링크 이름에 필요한 원본 관계를 함께 전달한다.
      return [{ href, relation }];
    },
  );
  // 이동할 관계가 없으면 제목이나 목록을 표시하지 않는다.
  if (!links.length) return null;
  // 직접·간접 구분 없이 업무명과 번호로 상세 이동을 제공한다.
  const content = (
    <ul aria-label="연관 업무" className="grid gap-4 text-sm">
      {links.map(
        /**
         * 연결된 업무의 이름과 식별자를 클릭 가능한 목록 항목으로 표시한다.
         * @param link 표시할 관계와 해당 상세 주소.
         * @returns 한 업무의 상세 이동 링크를 포함한 목록 항목.
         */
        ({ href, relation }) => (
          <li key={href} className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <span className="text-muted-foreground">
              {G2B_SECTIONS[relation.section]}
            </span>
            <div className="wrap-anywhere">
              <Link
                href={href}
                className="text-primary underline underline-offset-2"
              >
                {relation.number}
                {relation.revision ? `-${relation.revision}` : ""}
              </Link>
            </div>
          </li>
        ),
      )}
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
