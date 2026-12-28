import { attachmentGroup } from "@/shared/model/g2b/g2b-attachments";
import { noticeDetail } from "./notice-detail";
import type { Notice } from "./types";

// 나라장터 목록과 공사 상세 요청에 사용하는 업무구분이다.
export const constructionBusinessCode = "07";

// 세부심사요령, 조사내역서, 물량내역서 순서로 규격서 종류를 지정한다.
export const constructionSpecificationKinds = ["첨020214", "첨020341", "첨020213"] as const;

/**
 * 중앙조달 공사에서 원본 규격서의 물량내역서 파일명 두 번째 요소를 검사한다.
 * @param payload 공사 상세 원본.
 * @param documents 규격서 조회 결과와 실패 정보.
 * @returns 입찰내역작성프로그램을 조회할 수 있는지 여부.
 */
export function canLoadBidWritingProgram(payload: Notice["payload"], documents: Notice["documents"]) {
  // 공사 업무, 중앙조달 및 통합첨부 그룹이 확인되어야 원본 목록을 사용한다.
  const detail = noticeDetail(payload);
  const group = attachmentGroup(detail.pbancSpecUntyAtchFileNo);
  const rows = documents?.construction?.specifications?.dlSpecUntyAtchFileL;
  // 실패하거나 대상 공고가 아니면 버튼과 요청 경로에서 모두 제외한다.
  if (detail.prcmBsneSeCd !== constructionBusinessCode || detail.prcmMthoSeCd !== "조020001" ||
      !group || !Array.isArray(rows) || documents?.unavailable?.includes("construction-specifications")) return false;
  // 원본은 첨부 공개 플래그와 별개로 해당 종류의 파일명 두 번째 요소를 비교한다.
  return rows.some((row) => row?.atchFileKndCd === "첨020213" &&
    (row.untyAtchFileNo == null || row.untyAtchFileNo === group) &&
    typeof row.orgnlAtchFileNm === "string" && row.orgnlAtchFileNm.split(".")[1]?.toUpperCase() === "BID");
}

/**
 * 공사 규격서 원본에서 표시할 파일과 출처를 꺼낸다.
 * @param payload 첨부 그룹을 포함하는 공사 상세 원본.
 * @param documents 공사 전용 수집 결과와 규격서 목록.
 * @returns 유효한 그룹과 종류·순번·이름이 확인된 공개 후보 목록.
 */
export function constructionSpecificationFiles(payload: Notice["payload"], documents: Notice["documents"]) {
  // 공사 전용 수집에서만 상세의 규격서 그룹과 응답 목록을 연결한다.
  const detail = noticeDetail(payload);
  const group = detail.prcmBsneSeCd === constructionBusinessCode ? attachmentGroup(detail.pbancSpecUntyAtchFileNo) : undefined;
  const rows = documents?.construction?.specifications?.dlSpecUntyAtchFileL;
  if (!group || !Array.isArray(rows)) return [];

  // 다른 그룹이나 숨김·다운로드 금지 파일은 응답에 있어도 링크 대상으로 사용하지 않는다.
  return rows.flatMap((row) => {
    // 목록에는 그룹·공개 플래그가 생략될 수 있어 명시적으로 제한된 행을 제외한다.
    const kind = constructionSpecificationKinds.find((code) => code === row?.atchFileKndCd);
    const seq = String(row?.atchFileSqno);
    const filename = row?.orgnlAtchFileNm;
    if (!kind || !/^[1-9]\d*$/.test(seq) || typeof filename !== "string" ||
        !filename.trim() || /[\x00-\x1f\x7f]/.test(filename) ||
        (row.untyAtchFileNo != null && row.untyAtchFileNo !== group) ||
        row.scrnIndtYn === "N" || row.dwnldPrmsYn === "N") return [];

    // 순번과 종류는 다운로드 시 서버가 원본 메타데이터를 다시 확인하는 데 사용한다.
    return [{ group, kind, seq, filename, row }];
  });
}
