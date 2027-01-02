import { getNoticeAttachmentKindName } from "./attachment-kind-codes";

export const attachmentSources = {
  // MAS 공개 파일 제어가 사용하는 품목공고 첨부 원본 경로다.
  "mas-notice": {
    bsnePath: "pnpn",
    tblNm: "PBANC_BID_PBANC",
    colNm: "ITEM_PBANC_UNTY_ATCH_FILE_NO",
  },
  // MAS 공개 파일 제어가 사용하는 공고규격 첨부 원본 경로다.
  "mas-specification": {
    bsnePath: "pnpn",
    tblNm: "PBANC_BID_PBANC",
    colNm: "PBANC_SPEC_UNTY_ATCH_FILE_NO",
  },
  notice: {
    bsnePath: "PNPE",
    tblNm: "PBANC_BID_PBANC",
    colNm: "ITEM_PBANC_UNTY_ATCH_FILE_NO",
  },
  // 경쟁적대화의 교부 첨부는 공고 본문 파일과 다른 테이블의 그룹을 조회한다.
  "final-rfp": {
    bsnePath: "pnpe",
    tblNm: "PBANC_CPCS_PRPS_DMND",
    colNm: "UNTY_ATCH_FILE_NO",
  },
  // 공사 규격서의 단건 다운로드는 일반 공고와 다른 그룹 컬럼을 사용한다.
  "construction-specification": {
    bsnePath: "PNPE",
    tblNm: "PBANC_BID_PBANC",
    colNm: "PBANC_SPEC_UNTY_ATCH_FILE_NO",
  },
  "etc-notice": {
    bsnePath: "PNPE",
    tblNm: "PBANC_UNTY_BID_PBANC",
    colNm: "UNTY_ATCH_FILE_NO",
  },
  // 구나라장터에서 이관된 연계기관 공고의 첨부파일 조회 경로다.
  "legacy-linked-notice": {
    bsnePath: "pnpe",
    tblNm: "VW_입찰_통합입찰공고정보",
    colNm: "저장위치명",
  },
  // 민간공고 파일 UDC가 사용하는 누리장터 첨부 경로다.
  "private-notice": { bsnePath: "a", tblNm: "c", colNm: "d" },
  "notice-post": {
    bsnePath: "ntcbbs",
    tblNm: "PBASP_PST",
    colNm: "UNTY_ATCH_FILE_NO",
  },
  "base-amount-adjustment": {
    bsnePath: "PEXM",
    tblNm: "PBANC_BID_PBANC",
    colNm: "PBANC_SPEC_UNTY_ATCH_FILE_NO",
  },
  "order-plan": {
    bsnePath: "PRPA",
    tblNm: "DMND_ODER_PLAN",
    colNm: "ODER_PLAN_UNTY_ATCH_FILE_NO",
  },
  "prior-spec": {
    bsnePath: "PRVA",
    tblNm: "PBANC_BF_SPEC",
    colNm: "UNTY_ATCH_FILE_NO",
  },
} as const;

/** @param value 상세 응답의 첨부 그룹 값. @returns 유효한 통합첨부파일번호. */
export function attachmentGroup(value: unknown) {
  if (
    typeof value === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.trim())
  ) {
    return value.trim();
  }
}

/**
 * 첨부 응답에서 해당 그룹의 공개 파일과 다운로드 가능 여부를 읽는다.
 * @param group 상세 응답의 통합첨부파일번호.
 * @param attachments 저장된 첨부 목록 응답.
 * @param scope 첨부를 소유한 상세 자료 유형.
 * @returns 공개 첨부 목록. 입찰공고는 문서구분을 추가로 제공한다.
 */
export function publicAttachmentFiles(
  group: string | undefined,
  attachments: Record<string, unknown> | undefined,
  scope: keyof typeof attachmentSources | "bid-writing-program",
) {
  const rows = attachments?.dlUntyAtchFileL;
  if (!group || !Array.isArray(rows)) return [];
  // 자료실 프로그램은 표시 플래그와 무관하게 목록을 보여주되 명시적 다운로드 허용이 필요하다.
  const bidWritingProgram = scope === "bid-writing-program";
  const requiresExplicitPermission = scope === "notice-post" || scope === "base-amount-adjustment" || bidWritingProgram;
  // 원본 화면에서 표시 플래그가 null인 교부 첨부도 공개 목록에 포함한다.
  const finalRfp = scope === "final-rfp";
  return rows.flatMap((row) => {
    const filename = row?.orgnlAtchFileNm;
    const seq = String(row?.atchFileSqno);
    // 사전규격 공개 목록은 일부 기존 첨부에서 표시 플래그를 null로 반환한다.
    // 입찰공고에는 이 예외를 적용하지 않는다.
    const visible =
      bidWritingProgram || row?.scrnIndtYn === "Y" ||
      ((scope === "prior-spec" || finalRfp) && row?.scrnIndtYn === null);
    if (
      row?.untyAtchFileNo !== group ||
      !visible ||
      typeof filename !== "string" ||
      !filename.trim() ||
      !/^[1-9]\d*$/.test(seq)
    )
      return [];
    return [
      {
        filename,
        seq,
        // 입찰공고 본문과 교부 첨부는 같은 문서구분 코드 명칭을 표시한다.
        // 다른 업무의 첨부 유형 코드는 별도의 공통 코드 그룹을 사용할 수 있다.
        documentType:
          (scope === "notice" || finalRfp) && typeof row.atchFileKndCd === "string"
            ? getNoticeAttachmentKindName(row.atchFileKndCd)
            : undefined,
        // 원본 파일 크기(바이트). 화면에서 단위를 변환해 표시한다.
        // API가 숫자/숫자 문자열을 반환할 수 있으므로 원본 값을 유지한다.
        fileSize: row.fileSz ?? undefined,
        downloadable:
          (finalRfp
            ? row.dwnldPrmsYn === "Y" || row.dwnldPrmsYn === null
            : requiresExplicitPermission ? row.dwnldPrmsYn === "Y" : row.dwnldPrmsYn !== "N") &&
          !/[\x00-\x1f\x7f]/.test(filename),
        businessCode:
          finalRfp || bidWritingProgram ? "업130026" : typeof row.bsneClsfCd === "string" ? row.bsneClsfCd : scope === "base-amount-adjustment" ? "업130027" : "업130020",
      },
    ];
  });
}
