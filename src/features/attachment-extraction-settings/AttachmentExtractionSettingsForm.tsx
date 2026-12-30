"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  attachmentDocumentKinds, attachmentFileFormats, isNoticeFilePreference, noticeFilePreferenceLabels,
  type AttachmentExtractionSettingsValue,
} from "@/shared/model/g2b/attachment-extraction-settings";
import { Accordion } from "@/shared/ui/accordion";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import { saveAttachmentExtractionSettings } from "./save-settings";
import { Separator } from "@/shared/ui/separator";

// 공용 문서 코드의 정의는 유지하고 설정 화면의 표시 순서만 지정한다.
const documentKindOrder = [
  "공고서",
  "공고서(변환본)",
  "제안요청서",
  "최종제안요청서",
  "최종제안요청서 교부안내서",
  "과업지시서",
  "규격서",
  "설계지침서",
  "내역서",
  "예산산출내역서",
  "영문요약서",
  "긴급발주사유서",
  "대기업참여제한예외사유서",
  "기타문서",
];

// 지정되지 않은 신규 문서 종류는 기존 순서를 유지하며 마지막에 표시한다.
const orderedDocumentKinds = [...attachmentDocumentKinds].sort(([, a], [, b]) => {
  const aIndex = documentKindOrder.indexOf(a);
  const bIndex = documentKindOrder.indexOf(b);
  return (aIndex === -1 ? Infinity : aIndex) - (bIndex === -1 ? Infinity : bIndex);
});

const allDocumentKinds = orderedDocumentKinds.map(([code]) => code);
const allFileFormats = [...attachmentFileFormats];

/**
 * 선택 순서와 무관하게 두 목록의 항목이 동일한지 확인한다.
 * @param current 현재 선택 목록.
 * @param saved 마지막으로 저장된 선택 목록.
 * @returns 두 목록의 항목이 동일하면 참.
 */
function isSameSelection(current: readonly string[], saved: readonly string[]): boolean {
  return current.length === saved.length && current.every((item) => saved.includes(item));
}

/**
 * 첨부파일 추출 설정을 아코디언으로 표시하고 선택 상태와 저장 요청을 관리한다.
 * @param props.settings 설정 카드가 불러온 초기값.
 * @returns 첨부파일 추출 설정 폼.
 */
export function AttachmentExtractionSettingsForm({ settings }: { settings: AttachmentExtractionSettingsValue }) {
  // 같은 페이지에 카드가 여러 개 있어도 각 라벨을 고유한 입력에 연결한다.
  const id = useId();
  // 화면 갱신 전에 들어온 재진입도 같은 제출 지점에서 막는다.
  const running = useRef(false);
  // 요청 중 체크박스와 저장 버튼을 비활성화한다.
  const [pending, setPending] = useState(false);

  // 아코디언을 접었다 펼쳐도 편집 중인 설정값을 유지한다.
  const [enabled, setEnabled] = useState(settings.enabled);
  const [documentKinds, setDocumentKinds] = useState([...settings.documentKinds]);
  const [fileFormats, setFileFormats] = useState([...settings.fileFormats]);
  // 공고서와 변환본이 함께 있을 때 적용할 정책을 보관한다.
  const [noticeFilePreference, setNoticeFilePreference] = useState(settings.noticeFilePreference);

  // 마지막으로 저장된 설정을 변경 여부의 비교 기준으로 사용한다.
  const [savedSettings, setSavedSettings] = useState(settings);

  // 기존 공용 목록을 기준으로 전체 선택 여부를 판단한다.
  const allDocumentKindsSelected = allDocumentKinds.every((code) => documentKinds.includes(code));
  const allFileFormatsSelected = allFileFormats.every((format) => fileFormats.includes(format));

  // 선택 순서가 아닌 실제 설정값의 변경 여부를 확인한다.
  const isDirty = enabled !== savedSettings.enabled
    || !isSameSelection(documentKinds, savedSettings.documentKinds)
    || !isSameSelection(fileFormats, savedSettings.fileFormats)
    || noticeFilePreference !== savedSettings.noticeFilePreference;

  /**
   * 클릭과 Enter가 공유하는 경로에서 폼을 읽고 Server Action 완료까지 다시 제출하지 못하게 한다.
   * @param event 설정 폼의 제출 이벤트.
   */
  async function submit(event: FormEvent<HTMLFormElement>) {
    // 브라우저 페이지 전환 없이 저장하고 실행 중이거나 변경 사항이 없으면 종료한다.
    event.preventDefault();
    if (running.current || !isDirty) return;

    // 입력이 비활성화되기 전 체크된 항목을 모두 수집한다.
    const form = new FormData(event.currentTarget);
    // 공용 Select의 현재 값을 같은 제출 요청에 포함한다.
    form.set("noticeFilePreference", noticeFilePreference);
    running.current = true;
    setPending(true);
    try {
      // 페이지 경로에 의존하지 않는 공용 Action으로 설정 변경을 요청한다.
      const result = await saveAttachmentExtractionSettings(form);
      if (result.error) {
        toast.error(result.error);
      } else {
        // 저장에 성공한 설정을 다음 변경 여부의 비교 기준으로 사용한다.
        setSavedSettings({
          enabled,
          documentKinds: [...documentKinds],
          fileFormats: [...fileFormats],
          noticeFilePreference,
        });
        toast.success("설정을 저장했습니다.");
      }
    } catch {
      // 요청 전송 실패에도 입력과 기존 비교 기준을 그대로 유지한다.
      toast.error("설정을 저장하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      // 성공과 실패 모두 다음 편집과 제출을 허용한다.
      running.current = false;
      setPending(false);
    }
  }

  // 자동 추출 활성 여부와 두 선택 축을 같은 저장 동작에 연결한다.
  return (
    <Accordion type="multiple" defaultValue={["attachment-extraction-settings"]}>
      <DetailAccordionSection title="첨부파일 추출 설정" value="attachment-extraction-settings">
        <form onSubmit={submit} className="space-y-4" aria-busy={pending}>
          {/* 자동 등록 사용 여부는 두 선택 목록과 별도로 관리한다. */}
          <label htmlFor={`${id}-enabled`} className="flex items-center gap-2 text-sm">
            <Checkbox id={`${id}-enabled`} name="enabled" checked={enabled}
              onCheckedChange={(checked) => setEnabled(checked === true)} disabled={pending} />
            자동 추출 사용
          </label>
          <Separator />
          {/* 기존 공고·제안요청 문서 코드만 선택할 수 있다. */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">문서 종류</legend>
            {/* 문서 종류의 전체 선택 및 해제를 처리한다. */}
            <label htmlFor={`${id}-all-document-kinds`} className="flex items-center gap-2 text-sm">
              <Checkbox id={`${id}-all-document-kinds`} checked={allDocumentKindsSelected}
                onCheckedChange={() => setDocumentKinds(allDocumentKindsSelected ? [] : allDocumentKinds)}
                disabled={pending} />
              전체 선택
            </label>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {orderedDocumentKinds.map(([code, label]) => (
                <label key={code} htmlFor={`${id}-${code}`} className="flex items-center gap-2 text-sm">
                  <Checkbox id={`${id}-${code}`} name="documentKinds" value={code}
                    checked={documentKinds.includes(code)}
                    onCheckedChange={(checked) => {
                      setDocumentKinds((previous) =>
                        checked === true
                          ? [...previous.filter((item) => item !== code), code]
                          : previous.filter((item) => item !== code),
                      );
                    }}
                    disabled={pending} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <Separator />
          {/* 한 쌍이 확인된 공고서에 사용할 정책을 기존 설정과 함께 저장한다. */}
          <div className="space-y-2">
            <div className="flex gap-4 items-center">
              <label htmlFor={`${id}-notice-file-preference`} className="text-sm font-medium">공고서 추출 우선순위</label>
              <Select value={noticeFilePreference} disabled={pending} onValueChange={(value) => {
                // 지원되는 값만 편집 상태에 반영한다.
                if (isNoticeFilePreference(value)) setNoticeFilePreference(value);
              }}>
                <SelectTrigger id={`${id}-notice-file-preference`} aria-describedby={`${id}-notice-file-preference-description`}>
                  <SelectValue>{noticeFilePreferenceLabels[noticeFilePreference]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(noticeFilePreferenceLabels).map(([value, label]) =>
                    <SelectItem key={value} value={value}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <p id={`${id}-notice-file-preference-description`} className="text-sm text-muted-foreground">
              같은 이름의 공고서와 PDF 변환본이 함께 있을 때 적용합니다.
            </p>
          </div>
          <Separator />
          {/* 기존 추출기가 지원하는 확장자를 독립적으로 선택한다. */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">파일 형식</legend>
            {/* 파일 형식의 전체 선택 및 해제를 처리한다. */}
            <label htmlFor={`${id}-all-file-formats`} className="flex items-center gap-2 text-sm">
              <Checkbox id={`${id}-all-file-formats`} checked={allFileFormatsSelected}
                onCheckedChange={() => setFileFormats(allFileFormatsSelected ? [] : allFileFormats)}
                disabled={pending} />
              전체 선택
            </label>
            <div className="grid gap-2 grid-cols-3 sm:grid-cols-4 lg:grid-cols-6">
              {attachmentFileFormats.map((format) => (
                <label key={format} htmlFor={`${id}-${format}`} className="flex items-center gap-2 text-sm">
                  <Checkbox id={`${id}-${format}`} name="fileFormats" value={format}
                    checked={fileFormats.includes(format)}
                    onCheckedChange={(checked) => {
                      setFileFormats((previous) =>
                        checked === true
                          ? [...previous.filter((item) => item !== format), format]
                          : previous.filter((item) => item !== format),
                      );
                    }}
                    disabled={pending} />
                  {/* 같은 정책으로 처리하는 HTML 확장자 두 가지를 함께 표시한다. */}
                  {format === "html" ? "HTML (.html, .htm)" : format.toUpperCase()}
                </label>
              ))}
            </div>
          </fieldset>
          {/* 변경 사항이 있을 때만 저장할 수 있으며 제출 중에는 중복 요청을 방지한다. */}
          <div className="flex justify-end">
            <Button type="submit" disabled={pending || !isDirty}>{pending ? "저장 중…" : "저장"}</Button>
          </div>
        </form>
      </DetailAccordionSection>
    </Accordion>
  );
}
