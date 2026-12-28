"use client";

import { useRef, useState } from "react";
import { businessFetch } from "@/features/service-auth/business-client";
import type { publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { Button } from "@/shared/ui/button";
import { InlineAccordion } from "@/shared/ui/inline-accordion";
import { AttachmentTable } from "@/shared/ui/g2b/AttachmentTable";

/** 본문을 표시하는 데 필요한 안전한 자료와 사용자에게 보여줄 첨부 목록이다. */
type ProgramResult = {
  /** 서버에서 정제한 HTML 본문이다. */
  html: string | null;
  /** 태그가 없는 게시글의 텍스트다. */
  text: string;
  /** 자료실 API 순서대로 구성한 첨부 목록이다. */
  files: ReturnType<typeof publicAttachmentFiles>;
};

/**
 * 공고 상세에서 사용자가 요청할 때만 자료실 정보를 읽고 본문과 다운로드를 표시한다.
 * @param props.endpoint 현재 공고의 인증된 조회 및 다운로드 경로.
 * @returns 초기 다운로드 버튼 또는 접힌 본문과 첨부파일 목록.
 */
export function BidWritingProgram({ endpoint }: { endpoint: string }) {
  // 로딩 표시와 동기 재진입 잠금은 빠른 연속 클릭에도 같은 요청을 중복 실행하지 않게 한다.
  const pending = useRef(false);
  const [loading, setLoading] = useState(false);
  // 성공 결과는 이 필드에만 보관하고 실패 문구는 재시도할 때 지운다.
  const [result, setResult] = useState<ProgramResult>();
  const [error, setError] = useState("");

  /**
   * 버튼 요청을 한 번 실행하고, 성공 시 결과를 보관하거나 실패 시 재시도 상태로 돌아간다.
   */
  async function loadProgram() {
    // 요청이 진행 중이거나 이미 결과가 있는 경우 외부 요청을 반복하지 않는다.
    if (pending.current || result) return;
    // 네트워크 응답을 기다리는 동안 버튼을 잠그고 이전 오류를 제거한다.
    pending.current = true;
    setLoading(true);
    setError("");
    try {
      // 공용 업무 요청으로 인증 만료 처리를 공유하고 캐시된 자료는 사용하지 않는다.
      const response = await businessFetch(endpoint, { cache: "no-store" });
      const data = await response.json();
      // 성공 응답의 본문과 파일 배열이 확인되어야 버튼을 결과로 대체한다.
      if (!response.ok || !Array.isArray(data?.files) || typeof data.text !== "string" ||
          (data.html !== null && typeof data.html !== "string")) {
        setError(typeof data?.error === "string" ? data.error : "자료를 불러오지 못했습니다.");
        return;
      }
      // 조회한 결과를 접기·펼치기와 무관하게 재사용한다.
      setResult(data);
    } catch {
      // 네트워크 및 응답 파싱 오류에는 버튼을 유지해 다시 시도할 수 있게 한다.
      setError("자료를 불러오지 못했습니다. 다시 시도해 주세요.");
    } finally {
      // 성공과 실패 모두 요청 잠금과 진행 표시를 해제한다.
      pending.current = false;
      setLoading(false);
    }
  }

  /**
   * 현재 공고의 보호된 다운로드 주소에 선택한 파일 순번을 전달한다.
   * @param file 첨부 테이블에서 다운로드할 행.
   * @returns 인증을 거치는 첨부 다운로드 주소.
   */
  function getDownloadHref(file: ProgramResult["files"][number]) {
    // 파일 경로와 그룹은 서버가 확인하고 브라우저는 순번만 전달한다.
    return `${endpoint}?file=${encodeURIComponent(file.seq)}`;
  }

  // 조회 전에 버튼만 제공하고 실패한 경우 재시도 안내를 같은 위치에 출력한다.
  if (!result) return (
    <div className="grid justify-items-start gap-2">
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={loadProgram}>
        {loading ? "불러오는 중…" : "다운로드"}
      </Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );

  // 첨부 테이블은 본문 아코디언 밖에 놓여 접힘과 무관하게 표시된다.
  return (
    <div className="grid min-w-0 gap-2">
      <InlineAccordion title="본문">
        {/* HTML은 서버에서 정제하고 일반 문자열은 텍스트로 출력한다. */}
        {result.html === null ? <div className="whitespace-pre-wrap">{result.text}</div>
          : <div className="overflow-x-auto" dangerouslySetInnerHTML={{ __html: result.html }} />}
      </InlineAccordion>
      <AttachmentTable files={result.files} getDownloadHref={getDownloadHref} />
    </div>
  );
}
