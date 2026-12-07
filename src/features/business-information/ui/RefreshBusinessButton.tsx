"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { formatBusinessNumber } from "@/entities/business/model/business-display";
import { withSessionCookieWrite } from "@/features/service-auth/session-writes";
import { Button } from "@/shared/ui/button";
import { refreshMyBusiness } from "../actions";

/**
 * 목록과 상세에서 사업자 정보 갱신을 요청하고 처리 결과를 공용 토스트로 안내한다.
 * @param props 화면에서 선택한 사업자 ID와 원본 사업자등록번호.
 * @returns 요청을 처리하는 동안 비활성화되는 전체 갱신 버튼.
 */
export function RefreshBusinessButton({ id, number }: { id: number; number: string }) {
  // 처리 중에는 요청을 다시 보내지 않고 완료 후 안내를 표시한다.
  const [pending, startTransition] = useTransition();

  /**
   * 진행 중인 요청이 없으면 선택한 사업자의 전체 갱신을 시작한다.
   * 응답을 받으면 서버 안내를 표시하고, 요청 중 예외가 발생하면 재시도를 안내한다.
   */
  function refresh() {
    // 같은 버튼에서 갱신을 처리 중이면 중복 요청 없이 종료한다.
    if (pending) return;

    /**
     * 갱신 요청이 끝날 때까지 진행 상태를 유지하고 결과를 한 번 안내한다.
     * @returns 서버 응답 또는 요청 예외에 대한 안내를 끝내면 완료되는 작업.
     */
    startTransition(async () => {
      try {
        /**
         * 세션 쓰기 순서가 확보되면 화면에서 선택한 사업자의 갱신을 요청한다.
         * @returns 서버가 반환하는 갱신 결과 안내.
         * @throws 요청이 거부되거나 응답을 받지 못하면 요청 오류를 전달한다.
         */
        const message = await withSessionCookieWrite(() => refreshMyBusiness(String(id), number));
        // 서버에서 받은 결과 문구를 행 높이에 영향을 주지 않는 토스트로 표시한다.
        toast(message);
      } catch {
         // 갱신 요청 중 예외가 발생하면 오류 알림을 표시한다.
        toast.error("갱신 결과를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      }
    });
  }

  // 스크린 리더가 갱신 대상을 구분할 수 있게 등록번호를 버튼 이름에 포함한다.
  return (
    <Button type="button" variant="outline" size="sm" className="w-fit" disabled={pending}
      aria-label={`${formatBusinessNumber(number)} 사업자 정보 갱신`} onClick={refresh}>
      {/* 요청에 응답할 때까지 갱신이 진행 중임을 버튼 문구로 표시한다. */}
      {pending ? "갱신 중…" : "사업자 정보 갱신"}
    </Button>
  );
}
