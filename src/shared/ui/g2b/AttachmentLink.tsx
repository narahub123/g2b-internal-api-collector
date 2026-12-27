"use client";

import { useRef, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { toast } from "sonner";
import { businessFetch } from "@/features/service-auth/business-client";
import { BUSINESS_AUTH_HEADER, DOWNLOAD_DESTINATION_HEADER } from "@/shared/model/business-auth";

// 기존 앵커 속성과 내부 다운로드의 선택적 진행 표시를 함께 받는다.
type AttachmentLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  /** 지정하면 목적지를 조회하는 동안 사용할 문구이며 같은 링크의 재실행을 차단한다. */
  pendingLabel?: string;
};

/**
 * 내부 첨부 요청의 인증 결과를 확인하고 검증된 다운로드 주소를 브라우저에서 연다.
 * @param props.href 내부 다운로드 API 또는 기존 일반 링크 주소.
 * @param props.pendingLabel 진행 중 문구. 제공된 링크는 조회 중 중복 실행을 방지한다.
 * @param props.children 평소 표시하는 링크 내용.
 * @param props 나머지 앵커 속성은 링크에 전달한다.
 * @returns 기본 링크 동작과 보호 다운로드 처리를 제공하는 앵커.
 */
export function AttachmentLink({ href, pendingLabel, children, ...props }: AttachmentLinkProps) {
  // 렌더링이 완료되기 전에 같은 링크를 다시 눌러도 첫 요청만 실행한다.
  const running = useRef(false);
  // 요청 상태를 링크 문구와 접근성 속성에 반영한다.
  const [pending, setPending] = useState(false);

  /**
   * 일반 클릭에서만 서비스의 보호 다운로드를 먼저 요청한다.
   * 진행 표시를 요청한 링크는 완료나 실패 후 다시 사용할 수 있도록 상태를 정리한다.
   * @param event 브라우저의 링크 클릭 및 보조 키 정보.
   */
  async function download(event: MouseEvent<HTMLAnchorElement>) {
    // 진행 중인 링크는 연속 클릭과 키보드 재실행 모두에서 추가 이동을 막는다.
    if (running.current) {
      event.preventDefault();
      return;
    }
    // 일반 링크와 보조 키를 이용한 새 탭 열기는 브라우저 기본 동작을 유지한다.
    if (!href?.startsWith("/api/") || event.button !== 0 || event.metaKey || event.ctrlKey
      || event.shiftKey || event.altKey || props.target) return;
    // 보호 다운로드를 호출할 때는 원래 링크의 탐색을 중단한다.
    event.preventDefault();
    // 진행 표시를 지정한 다운로드에서만 요청 중 상태를 활성화한다.
    if (pendingLabel) {
      running.current = true;
      setPending(true);
    }
    try {
      // 같은 업무를 두 번 수행하지 않도록 302 대신 검증된 목적지만 받는다.
      const response = await businessFetch(href, { headers: { [DOWNLOAD_DESTINATION_HEADER]: "1" } });
      // 인증 실패 처리는 공통 요청 함수가 맡으므로 다운로드 탐색을 시작하지 않는다.
      if (response.headers.has(BUSINESS_AUTH_HEADER)) return;
      // 인증 외 HTTP 실패는 기존 다운로드 오류 안내로 전달한다.
      if (!response.ok) throw new Error("첨부 다운로드 요청 실패");
      // 서버가 검증한 목적지를 받아 안전한 HTTPS 주소인지 확인한다.
      const payload = await response.json();
      const destination = new URL(payload.location);
      if (destination.protocol !== "https:") throw new Error("첨부 다운로드 주소 오류");
      // 원본 첨부 요청은 브라우저가 처리하도록 다운로드 주소로 이동한다.
      window.location.assign(destination.href);
    } catch {
      // 사용자에게 다운로드 실패를 알리고 같은 토스트가 쌓이지 않게 한다.
      toast.error("첨부 다운로드를 시작하지 못했습니다.", { id: "g2b-download-error" });
    } finally {
      // 성공, 인증 거절, 조회 실패 모두에서 진행 상태를 정리해 다시 시도할 수 있게 한다.
      if (pendingLabel) {
        running.current = false;
        setPending(false);
      }
    }
  }

  // 앵커는 기본 다운로드 및 새 탭 동작을 제공하며 조회 중에는 상태를 함께 읽을 수 있다.
  return (
    <a {...props} href={href} onClick={download} aria-busy={pending || props["aria-busy"]} aria-disabled={pending || props["aria-disabled"]}>
      {/* 기존 링크 내용은 다운로드 주소를 확인하는 동안에만 진행 문구로 교체한다. */}
      {pending ? pendingLabel : children}
    </a>
  );
}
