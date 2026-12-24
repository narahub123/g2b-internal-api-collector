import { attachmentGroup } from "@/shared/model/g2b/g2b-attachments";
import { decodeHTMLStrict } from "entities";
import { formatG2bDisplayDateTime } from "@/shared/lib/g2b/g2b-display-format";
import type { Notice, NoticeKey } from "./types";

type RawResponse = Record<string, unknown>;

export type NoticePost = {
  bbsNo: string;
  pstNo: string;
  detail?: RawResponse;
  body?: RawResponse;
  attachments?: RawResponse;
};

export type NoticePosts = {
  list: RawResponse;
  entries: NoticePost[];
};

/** 공지 응답의 데이터맵과 목록 행을 읽되 원본 값을 변환하지 않는다. */
export function noticePostRecord(value: unknown): RawResponse {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawResponse)
    : {};
}

/**
 * 원본 응답의 문자열과 숫자를 엔티티가 해석된 표시값으로 바꾼다.
 * @param value 공지 목록 또는 상세에서 읽은 원본 값.
 * @returns 표시 문자열 또는 지원하지 않는 값이면 빈 문자열.
 */
function display(value: unknown) {
  // 필드 값으로 사용하는 원시 자료형만 디코딩한다.
  return typeof value === "string" || typeof value === "number"
    ? decodeHTMLStrict(String(value))
    : "";
}

/**
 * 공지 일시를 선택하고 공통 포맷으로 변환한 뒤 디코딩된 제목을 줄인다.
 * @param row 저장된 목록의 공지 행.
 * @param legacy 기존 기초금액 및 제외 유형의 제목 표시 형식을 유지할지 여부.
 * @returns 표시 가능한 일시와 제목으로 조합한 아코디언 제목.
 */
export function noticePostTitle(row: RawResponse, legacy = false) {
  // 제목은 엔티티를 해석한 길이를 기준으로 줄인다.
  const title = display(row.pstNm);
  // 변경일시가 공백이면 입력일시를 사용하며 기존 호출부의 우선순위는 보존한다.
  const date = formatG2bDisplayDateTime(legacy
    ? display(row.chgDt || row.inptDt)
    : display(row.chgDt).trim() || display(row.inptDt).trim());
  // 기존 화면의 제목 길이 한도와 말줄임 문자를 사용한다.
  const shortTitle = title.length > 40 ? title.slice(0, 40) + "..." : title;
  // 새 표시 정책에서는 값이 있는 부분만 제목에 포함한다.
  return legacy ? `(${date}) ${shortTitle}` : [date && `(${date})`, shortTitle.trim() && shortTitle].filter(Boolean).join(" ");
}

// 민간 공지의 원본 코드별 표시명이며 정의되지 않은 코드는 응답의 표시명을 사용한다.
const privatePostCategories: Record<string, string> = {
  A: "변경공고사유",
  B: "취소공고사유",
  C: "지명경쟁조회",
  D: "입찰서작성전안내",
  E: "개찰결과조회",
};

/**
 * 민간 상세 응답에서 원본 화면에 노출되는 필드만 표시 순서대로 구성한다.
 * @param detail 저장된 민간 공지의 noceMap.
 * @param key 현재 보고 있는 공고의 번호와 차수.
 * @returns 공고번호, 현재 공고차수, 공지유형의 라벨과 표시값.
 */
export function privateNoticePostFields(detail: RawResponse, key: NoticeKey) {
  // 민간 상세에 번호가 비어 있으면 현재 공고번호를 사용하는 기존 규칙을 적용한다.
  return [
    { label: "입찰공고번호", value: display(detail.odn1ColCn).trim() || key.number },
    { label: "입찰공고차수", value: key.revision },
    { label: "공지유형", value: privatePostCategories[display(detail.odn3ColCn)] ?? display(detail.odn3ColCnNm) },
  ];
}

/**
 * 저장된 민간 목록에서 표시 가능한 공지를 원래 순서대로 읽는다.
 * @param posts 민간 공지 목록과 상세가 저장된 응답 묶음.
 * @returns 원본 상세 및 첨부를 찾는 인덱스와 공지 목록 행.
 */
export function privateNoticePostRows(posts: Notice["privatePosts"]) {
  // 민간 목록의 응답 경로를 읽고 목록이 없으면 표시할 공지를 반환하지 않는다.
  const list = noticePostRecord(posts?.list.result).noceList;
  if (!Array.isArray(list)) return [];

  // 필터 뒤에도 상세 저장 배열 및 다운로드 경로의 원본 인덱스를 유지한다.
  return list.flatMap(/** @param value 원본 공지 행. @param index 저장 배열 위치. @returns 표시 가능한 공지 행 배열. */ (value, index) => {
    // 각 응답 행을 읽어 공지 키와 사용자에게 표시할 제목을 확인한다.
    const row = noticePostRecord(value);
    // 유효한 공지 키와 표시할 제목이 있는 행만 아코디언에 전달한다.
    return display(row.pstNo).trim() && noticePostTitle(row).trim() ? [{ row, index }] : [];
  });
}

/**
 * 일반 공지에서 화면에 제목이나 일시로 식별할 수 있는 행만 선택한다.
 * @param list 저장된 일반 공지 목록 응답.
 * @param legacy 기존 화면의 목록 표시 조건을 보존할지 여부.
 * @returns 표시할 공지 행과 게시글 키.
 * @throws 목록 응답의 구조 또는 게시글 키가 올바르지 않으면 오류를 전달한다.
 */
export function visibleNoticePostRows(list: RawResponse, legacy: boolean) {
  // 저장된 목록 순서와 게시글 키를 기존 공지 파서에서 가져온다.
  const rows = noticePostRows(list);
  // 기존 화면은 전체 목록을 유지하고 일반 상세는 빈 제목과 빈 일시만 있는 공지를 숨긴다.
  return legacy ? rows : rows.filter(/** @param entry 목록 행과 게시글 키. @returns 제목 또는 일시가 있으면 참. */ ({ row }) => Boolean(noticePostTitle(row)));
}

/** 게시물 상세의 필드 순서와 공고번호·차수 행 표시 조건을 적용한다. */
export function noticePostFields(detail: RawResponse) {
  const rows = [
    [{ label: "게시물분류", value: display(detail.bbsClsfPritmNm) }],
    [
      {
        label: "최종수정일시",
        value: formatG2bDisplayDateTime(display(detail.chgDt || detail.inptDt)),
      },
    ],
  ];
  // 원본은 입찰공고 게시판에서 번호와 차수 중 하나라도 있으면 두 필드를 함께 표시한다.
  if (
    detail.bbsNo === "R23AB00000204" &&
    (display(detail.odn1ColCn) !== "" || display(detail.odn2ColCn) !== "")
  ) {
    rows.push([
      { label: "입찰공고번호", value: display(detail.odn1ColCn) },
      { label: "입찰공고차수", value: display(detail.odn2ColCn) },
    ]);
  }
  rows.push([{ label: "제목", value: display(detail.pstNm) }]);
  return rows;
}

/** 원본 목록 순서에 맞춰 게시글 키와 목록 표시 데이터를 함께 반환한다. */
export function noticePostRows(list: RawResponse) {
  if (!Array.isArray(list.dlPstL))
    throw new Error("공지사항 목록 응답이 올바르지 않습니다.");
  return list.dlPstL.map((value) => {
    const row = noticePostRecord(value);
    const bbsNo = typeof row.bbsNo === "string" ? row.bbsNo : "";
    const pstNo =
      typeof row.pstNo === "string" || typeof row.pstNo === "number"
        ? String(row.pstNo)
        : "";
    if (!bbsNo || !pstNo) throw new Error("공지사항 게시글 키가 없습니다.");
    return { row, bbsNo, pstNo };
  });
}

/** 공지 목록은 새 응답을 사용하고, 일시적으로 누락된 게시글 자료만 같은 키와 첨부 그룹에서 복구한다. */
export function mergeNoticePosts(current?: NoticePosts, previous?: NoticePosts): NoticePosts | undefined {
  if (!current) return previous;
  if (!previous) return current;
  return {
    ...current,
    entries: current.entries.map((post) => {
      const saved = previous.entries.find(({ bbsNo, pstNo }) => bbsNo === post.bbsNo && pstNo === post.pstNo);
      if (!saved) return post;
      const detail = post.detail ?? saved.detail;
      const group = attachmentGroup(noticePostRecord(detail?.dlPstM).untyAtchFileNo);
      const savedGroup = attachmentGroup(noticePostRecord(saved.detail?.dlPstM).untyAtchFileNo);
      return {
        ...post,
        detail,
        body: post.body ?? saved.body,
        attachments: post.attachments ?? (group && group === savedGroup ? saved.attachments : undefined),
      };
    }),
  };
}
