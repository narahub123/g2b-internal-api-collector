"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import {
  attachmentDocumentKinds, attachmentFileFormats, type AttachmentExtractionSettingsValue,
} from "@/shared/model/g2b/attachment-extraction-settings";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { saveAttachmentExtractionSettings } from "./save-settings";

/**
 * 저장 상태를 초기 체크박스에 표시하고 추가 편집과 중복 제출 방지를 처리한다.
 * @param props.settings 설정 카드가 불러온 초기값.
 * @returns 두 조건을 독립적으로 편집할 수 있는 설정 폼.
 */
export function AttachmentExtractionSettingsForm({ settings }: { settings: AttachmentExtractionSettingsValue }) {
  // 같은 페이지에 카드가 여러 개 있어도 각 라벨을 고유한 입력에 연결한다.
  const id = useId();
  // 화면 갱신 전에 들어온 재진입도 같은 제출 지점에서 막는다.
  const running = useRef(false);
  // 요청 중 체크박스와 저장 버튼을 비활성화한다.
  const [pending, setPending] = useState(false);
  // 입력을 유지한 채 최근 제출의 성공 또는 실패를 전달한다.
  const [message, setMessage] = useState("");

  /**
   * 클릭과 Enter가 공유하는 경로에서 폼을 읽고 Server Action 완료까지 다시 제출하지 못하게 한다.
   * @param event 설정 폼의 제출 이벤트.
   */
  async function submit(event: FormEvent<HTMLFormElement>) {
    // 브라우저 페이지 전환 없이 저장하고 이미 실행 중이면 종료한다.
    event.preventDefault();
    if (running.current) return;
    // 입력이 비활성화되기 전 체크된 항목을 모두 수집한다.
    const form = new FormData(event.currentTarget);
    running.current = true;
    setPending(true);
    setMessage("");
    try {
      // 페이지 경로에 의존하지 않는 공용 Action으로 설정 변경을 요청한다.
      const result = await saveAttachmentExtractionSettings(form);
      setMessage(result.error ?? "설정을 저장했습니다.");
    } catch {
      // 요청 전송 실패에도 입력을 그대로 유지한다.
      setMessage("설정을 저장하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      // 성공과 실패 모두 다음 편집과 제출을 허용한다.
      running.current = false;
      setPending(false);
    }
  }

  // 자동 추출 활성 여부와 두 선택 축을 같은 저장 동작에 연결한다.
  return (
    <form onSubmit={submit} className="space-y-4" aria-busy={pending}>
      {/* 자동 등록 사용 여부는 두 선택 목록과 별도로 관리한다. */}
      <label htmlFor={`${id}-enabled`} className="flex items-center gap-2 text-sm">
        <Checkbox id={`${id}-enabled`} name="enabled" defaultChecked={settings.enabled} disabled={pending} />
        자동 추출 사용
      </label>
      {/* 기존 공고·제안요청 문서 코드만 선택할 수 있다. */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">문서 종류</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {[...attachmentDocumentKinds].map(([code, label]) => (
            <label key={code} htmlFor={`${id}-${code}`} className="flex items-center gap-2 text-sm">
              <Checkbox id={`${id}-${code}`} name="documentKinds" value={code}
                defaultChecked={settings.documentKinds.includes(code)} disabled={pending} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {/* 기존 추출기가 지원하는 확장자를 독립적으로 선택한다. */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">파일 형식</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {attachmentFileFormats.map((format) => (
            <label key={format} htmlFor={`${id}-${format}`} className="flex items-center gap-2 text-sm">
              <Checkbox id={`${id}-${format}`} name="fileFormats" value={format}
                defaultChecked={settings.fileFormats.includes(format)} disabled={pending} />
              {format.toUpperCase()}
            </label>
          ))}
        </div>
      </fieldset>
      {/* 제출 진행 중에는 다시 저장할 수 없으며 완료 후에는 결과를 알린다. */}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "저장 중…" : "저장"}</Button>
        <p role="status" className="text-sm">{message}</p>
      </div>
    </form>
  );
}
