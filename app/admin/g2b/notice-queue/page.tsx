import { withPageAccess } from "@/server/auth/page-guard";
import { redirect } from "next/navigation";
import { NOTICE_QUEUE_PATH } from "@/_pages/admin/config/routes";

/** 이전 큐 주소에 들어오는 요청의 검색 조건이다. */
type LegacyQueueProps = {
  /** 같은 이름으로 반복된 값과 빈 값도 보존해야 하는 쿼리다. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * 이전 관리 링크를 새 경로로 연결하면서 페이지 번호와 검색 조건을 전달한다.
 * @param props 기존 주소의 검색 조건을 포함하는 페이지 입력.
 * @throws 검색 조건을 보존한 새 경로로 이동하도록 Next.js 리디렉션을 발생시킨다.
 */
async function LegacyNoticeQueueRoute({ searchParams }: LegacyQueueProps): Promise<never> {
  // 기존 값 전체를 새 주소 쿼리에 다시 인코딩한다.
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(await searchParams)) {
    // 지정된 값만 추가하며 배열의 반복 순서와 빈 문자열은 보존한다.
    for (const value of typeof values === "string" ? [values] : values ?? []) query.append(key, value);
  }
  // 쿼리가 없는 진입에서는 기본 큐 경로만 사용한다.
  return redirect(query.size ? `${NOTICE_QUEUE_PATH}?${query}` : NOTICE_QUEUE_PATH);
}

// 이전 주소도 다른 관리 페이지와 동일한 권한을 요구한다.
export default withPageAccess("/admin", LegacyNoticeQueueRoute);
