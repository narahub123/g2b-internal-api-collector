"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { formatBusinessNumber } from "@/entities/business/model/business-display";
import type { NoticeKey } from "@/entities/notice";
import { businessFetch } from "@/features/service-auth/business-client";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { briefingStatusLabel, type BriefingBusiness, type BriefingResult } from "./model";

// 등록 업체 번호와 구분되는 직접 입력 선택값이다.
const manual = "manual";

/**
 * 하나의 Dialog에서 등록 업체를 불러오고 선택 또는 입력한 번호의 참가 상태를 표시한다.
 * @param props 현재 상세에 표시한 공고번호와 차수.
 * @returns 상세 제목의 조회 버튼과 현재 대상에 대한 조회 폼 및 결과.
 */
export function NoticeBriefingDialog({ number, revision }: NoticeKey) {
  // 선택지와 참가 결과를 읽는 현재 공고의 인증 API 주소다.
  const endpoint = `/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/briefing-participation`;
  // 선택 및 직접 입력 요소의 접근성 라벨을 연결한다.
  const fieldId = useId();
  // Dialog의 열린 상태를 제어해 닫을 때 진행 중인 요청을 정리한다.
  const [open, setOpen] = useState(false);
  // 현재 열기에서 조회한 업체 목록과 그 진행·실패 상태를 보관한다.
  const [businesses, setBusinesses] = useState<BriefingBusiness[]>([]);
  // 목록 요청 동안 로딩을 표시하고 목록 재시도 버튼을 비활성화한다.
  const [listLoading, setListLoading] = useState(false);
  // 목록 실패는 참가조회 실패와 별개로 복구할 수 있다.
  const [listError, setListError] = useState("");
  // 등록 목록에서 선택한 사업자등록번호이며 선택 전에는 빈 문자열이다.
  const [selected, setSelected] = useState("");
  // 직접 입력 중인 번호는 등록 업체 선택값과 별도로 보관한다.
  const [input, setInput] = useState("");
  // 등록 여부와 별개로 사용자가 직접 입력할 수 있게 한다.
  const [manualMode, setManualMode] = useState(false);
  // 참가조회 진행 중에는 제출 버튼을 비활성화한다.
  const [pending, setPending] = useState(false);
  // 현재 번호에서 발생한 입력 또는 조회 실패를 안내한다.
  const [error, setError] = useState("");
  // 현재 번호의 조회가 완료되면 등록 상태와 표시할 신청정보를 보관한다.
  const [result, setResult] = useState<BriefingResult>();
  // 중복 목록 로딩을 막고 닫힌 Dialog에 응답이 반영되지 않게 한다.
  const listRequest = useRef<AbortController | null>(null);
  // 렌더링 전에 중복 제출을 잠그고 조회 대상을 바꿀 때 요청을 취소한다.
  const lookupRequest = useRef<AbortController | null>(null);

  /** 공고 상세를 떠날 때 진행 중인 목록과 참가 요청을 취소하도록 등록한다. */
  useEffect(() => {
    /** 화면에서 더 이상 사용할 수 없는 두 응답을 중단한다. */
    return () => {
      listRequest.current?.abort();
      lookupRequest.current?.abort();
    };
  }, []);

  /**
   * 현재 요청을 취소하고 이전 조회 대상의 표시 상태를 비운다.
   * 취소된 응답은 새 대상의 진행 상태를 변경할 수 없다.
   */
  function clearLookup() {
    // 이전 조회를 중단하고 진행 표시 및 응답을 함께 초기화한다.
    lookupRequest.current?.abort();
    lookupRequest.current = null;
    setPending(false);
    setResult(undefined);
    setError("");
  }

  /**
   * 현재 사용자에게 등록된 업체를 읽고 처음 열었을 때 입력 모드를 정한다.
   * @param initialize 첫 열기에서 업체 수에 따라 기본 대상을 정할지 여부.
   * 목록 재시도는 사용자가 입력 중인 번호와 모드를 보존한다.
   */
  async function loadBusinesses(initialize: boolean) {
    // 같은 열기에서 목록 요청이 이미 실행 중이면 재진입하지 않는다.
    if (listRequest.current) return;
    // 요청 제어기를 동기적으로 등록한 뒤 진행 표시를 갱신한다.
    const controller = new AbortController();
    listRequest.current = controller;
    setListLoading(true);
    setListError("");
    try {
      // 현재 인증 범위의 선택지만 가져오고 브라우저 캐시를 사용하지 않는다.
      const response = await businessFetch(endpoint, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("등록 업체 목록을 불러오지 못했습니다.");
      // 최신 응답에서만 업체 목록과 첫 화면의 기본 선택을 정한다.
      const { businesses: options }: { businesses: BriefingBusiness[] } = await response.json();
      if (listRequest.current !== controller) return;
      setBusinesses(options);
      if (initialize) {
        setManualMode(options.length === 0);
        setSelected(options.length === 1 ? options[0].number : "");
      }
    } catch {
      // 닫힌 Dialog의 실패는 무시하고 최신 실패는 직접 입력과 재시도를 허용한다.
      if (listRequest.current !== controller) return;
      setListError("등록 업체 목록을 불러오지 못했습니다.");
      if (initialize) setManualMode(true);
    } finally {
      // 현재 목록 요청만 자신의 진행 표시를 해제한다.
      if (listRequest.current === controller) {
        listRequest.current = null;
        setListLoading(false);
      }
    }
  }

  /**
   * Dialog를 열 때 목록을 가져오고 닫을 때 입력과 응답을 초기화한다.
   * @param next 버튼이나 Dialog 조작으로 요청된 열림 상태.
   */
  function changeOpen(next: boolean) {
    // 처음 열 때는 최신 사용자 등록 상태를 가져온다.
    setOpen(next);
    if (next) {
      void loadBusinesses(true);
      return;
    }
    // 닫으면 이전 요청의 결과와 번호가 다음 열기에 섞이지 않도록 제거한다.
    listRequest.current?.abort();
    listRequest.current = null;
    clearLookup();
    setBusinesses([]);
    setListLoading(false);
    setListError("");
    setSelected("");
    setInput("");
    setManualMode(false);
  }

  /**
   * 등록 번호 또는 직접 입력으로 전환하면서 앞선 결과를 무효화한다.
   * @param value Select에서 고른 등록 번호 또는 직접 입력 키.
   */
  function changeSelection(value: string) {
    // 이전 선택의 응답을 취소한 뒤 새 선택만 반영한다.
    clearLookup();
    setManualMode(value === manual);
    setSelected(value === manual ? "" : value);
  }

  /**
   * 폼에서 선택한 한 업체의 참가를 확인한다.
   * @param event 버튼 또는 Enter로 발생한 폼 제출 이벤트.
   * 입력·조회 실패를 화면에 남기고 완료 후 같은 번호의 재조회를 허용한다.
   */
  async function submit(event: FormEvent<HTMLFormElement>) {
    // 기본 브라우저 제출과 렌더링 전 연속 제출을 같이 막는다.
    event.preventDefault();
    if (lookupRequest.current) return;
    // 현재 모드에 맞는 번호를 가져오고 공백만 있는 요청은 실행하지 않는다.
    const businessNumber = manualMode ? input.trim() : selected;
    if (!businessNumber) {
      setError("사업자등록번호를 선택하거나 입력해 주세요.");
      return;
    }

    // 요청이 진행되는 동안 같은 폼 제출을 차단한다.
    const controller = new AbortController();
    lookupRequest.current = controller;
    setPending(true);
    setError("");
    setResult(undefined);
    try {
      // 서버에서 번호와 공고를 다시 검증하도록 조회를 요청한다.
      const response = await businessFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessNumber }),
        signal: controller.signal,
      });
      // 사용자에게 전달할 JSON만 읽고 다른 대상의 응답은 버린다.
      const body = await response.json();
      if (lookupRequest.current !== controller) return;
      if (!response.ok) {
        setError(typeof body?.error === "string" ? body.error : "참가 정보를 불러오지 못했습니다.");
        return;
      }
      // 현재 대상에 대한 정제된 결과만 출력한다.
      setResult(body);
    } catch {
      // 현재 요청의 통신 또는 응답 읽기가 실패한 경우에만 오류를 표시한다.
      if (lookupRequest.current === controller) setError("참가 정보를 불러오지 못했습니다. 다시 시도해 주세요.");
    } finally {
      // 늦게 완료된 이전 요청이 새 요청의 잠금을 해제하지 않게 한다.
      if (lookupRequest.current === controller) {
        lookupRequest.current = null;
        setPending(false);
      }
    }
  }

  // 등록 목록을 처음 기다리는 중에는 폼 제출을 비활성화한다.
  const sourceReady = businesses.length > 0 || manualMode;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {/* 기존 상세 제목 액션에서 조회 Dialog를 연다. */}
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">현장설명참가조회</Button>
      </DialogTrigger>
      {/* 업체 선택과 조회 결과를 같은 Dialog에 제공한다. */}
      <DialogContent className="sm:max-w-3xl">
        <DialogTitle>현장설명참가조회</DialogTitle>
        <DialogDescription>사업자등록번호로 이 공고의 현장설명회 참가 정보를 조회합니다.</DialogDescription>
        {/* 클릭과 Enter가 같은 검증과 진행 상태를 사용하도록 제출 경로를 통합한다. */}
        <form className="grid gap-4" onSubmit={submit}>
          {listLoading && <p role="status">등록 업체 목록을 불러오는 중입니다.</p>}
          {listError && (
            <div className="grid gap-2">
              <p role="alert" className="text-sm text-destructive">{listError}</p>
              <Button type="button" variant="outline" disabled={listLoading} onClick={() => void loadBusinesses(false)}>
                업체 목록 다시 불러오기
              </Button>
            </div>
          )}
          {/* 등록 번호가 있으면 업체 또는 직접 입력을 선택할 수 있다. */}
          {businesses.length > 0 && (
            <div className="grid gap-2">
              <label htmlFor={`${fieldId}-source`}>사업자등록번호 선택</label>
              <Select value={manualMode ? manual : selected} onValueChange={changeSelection}>
                <SelectTrigger id={`${fieldId}-source`}>
                  <SelectValue placeholder="등록 업체를 선택해 주세요" />
                </SelectTrigger>
                <SelectContent>
                  {businesses.map((business) => (
                    <SelectItem key={business.number} value={business.number}>
                      {business.name ? `${business.name} (${formatBusinessNumber(business.number)})` : formatBusinessNumber(business.number)}
                    </SelectItem>
                  ))}
                  <SelectItem value={manual}>직접 입력</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          {/* 번호를 편집하면 직전 입력의 결과를 즉시 지운다. */}
          {manualMode && (
            <div className="grid gap-2">
              <label htmlFor={fieldId}>사업자등록번호</label>
              <Input id={fieldId} inputMode="numeric" autoComplete="off" value={input}
                onChange={/** 입력 변경 시 이전 번호의 상태를 지우고 새 값을 보관한다. */ (event) => {
                  // 변경된 번호에는 기존 결과를 연결하지 않는다.
                  clearLookup();
                  setInput(event.currentTarget.value);
                }}
              />
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {/* 상태를 읽어 주고 실제 값이 있는 신청 항목만 표시한다. */}
          {result && (
            <div className="grid gap-2 text-sm">
              <p role="status">{briefingStatusLabel[result.status]}</p>
              {/* 참가 상태와 별도로 서버에서 해석한 투찰제한 안내를 표시한다. */}
              {result.bidRestrictionNotice && (
                <p className="text-muted-foreground">투찰제한 안내 · {result.bidRestrictionNotice}</p>
              )}
              {result.fields.length > 0 && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                  {result.fields.map(({ label, value }) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="break-words">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
          {/* 조회 진행을 버튼에 표시하고 닫기는 항상 허용한다. */}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="outline">닫기</Button></DialogClose>
            <Button type="submit" disabled={pending || !sourceReady}>{pending ? "조회 중…" : "조회"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
