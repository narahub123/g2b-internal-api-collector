import { decodeHTMLStrict } from "entities";
import { formatG2bDisplayNumber } from "@/shared/lib/g2b/g2b-display-format";
import { InlineAccordion } from "@/shared/ui/inline-accordion";
import { noticePostRecord } from "../model/notice-posts";
import { noticeEvaluationKinds, type NoticeEvaluation } from "../model/notice-evaluation";

/**
 * 평가 원본 배열에서 화면에서 사용할 행 맵을 만든다.
 * @param value API의 원본 목록.
 * @returns 표시 후보 행 목록.
 */
function rows(value: unknown) {
  // 이전 저장본과 빈 원본 목록도 같은 표시 경로를 사용한다.
  return Array.isArray(value) ? value.map(noticePostRecord) : [];
}

/**
 * 원본의 표시 가능한 값만 텍스트로 변환한다.
 * @param value 원본 셀에 들어 있는 값.
 * @returns 엔티티를 해석한 값 또는 빈 문자열.
 */
function text(value: unknown) {
  // 표 설명의 줄바꿈은 유지하고 객체는 셀 값으로 출력하지 않는다.
  return typeof value === "string" || typeof value === "number" ? decodeHTMLStrict(String(value)).trim() : "";
}

/**
 * 연속된 항목을 같은 상위 계층 안에서만 병합하기 위해 원본 식별자로 경로를 만든다.
 * @param row 평가표 상세 행.
 * @param depth 병합을 비교할 계층 수준.
 * @returns 평가표 번호와 현재 수준까지의 계층 식별자.
 */
function groupKey(row: ReturnType<typeof noticePostRecord>, depth: number) {
  // 같은 이름의 별도 평가 항목이 하나로 병합되지 않도록 번호를 우선 사용한다.
  const first = row.evlPritmNoDepth1 || row.evlPritmNmDepth1;
  // 2단계 그룹은 해당 1단계 부모 아래에서만 비교한다.
  return JSON.stringify([row.evstNo, first, depth === 2 ? row.evlPritmNoDepth2 || row.evlPritmNmDepth2 : null]);
}

// 공통 평가표 원본에 대응하는 데이터 열이다.
const sheetKeys = ["evlPritmNmDepth1", "evlPritmNmDepth2", "evlPritmNmDepth3", "bulkEvlcrtCn", "alptScr"] as const;
// 공개 결과 표의 원본 열 순서와 제목이다.
const resultColumns = [
  ["lastEvlRnkg", "순위"], ["etpsNm", "업체명"], ["sumScr", "합계점수"],
  ["slctnNm", "선정여부"], ["etcInfo", "비고"],
] as const;

/**
 * 공고 상세의 표시값이 있는 평가표 유형과 공개 평가결과를 구성한다.
 * @param stage 현재 표시할 단계의 원본과 공개 조건.
 * @param result 같은 공고 차수에 저장된 결과 원본.
 * @returns 평가 섹션을 구성할 표 목록과 결과 행.
 */
export function evaluationContent(stage: NoticeEvaluation["stages"][number] | undefined, result: NoticeEvaluation["result"]) {
  // 등록 건수와 실제 값이 있는 행을 함께 확인하고 원본 유형 순서를 유지한다.
  const sheets = noticeEvaluationKinds.flatMap(([code, name]) => {
    // 동일 유형의 상세 원본과 표시 가능한 행을 찾는다.
    const sheet = stage?.sheets.find((item) => item.code === code);
    // 계층이 두 수준인 원본의 숨은 세부 항목은 표시 여부에 포함하지 않는다.
    const source = rows(sheet?.detail?.dlEvstInfoL);
    // 원본 첫 행의 최대 계층값으로 추가 열을 표시한다.
    const deep = Number(source[0]?.maxLvel) > 2;
    // 실제로 표시되는 셀을 기준으로 빈 행을 제외한다.
    const entries = source.filter((row) => sheetKeys.some((key) => (key !== "evlPritmNmDepth3" || deep) && text(row[key])));
    // 등록 건수와 표시할 값이 모두 확인된 유형만 노출한다.
    return sheet?.count && entries.length ? [{ code, title: `${name}(${sheet.count})`, entries, deep }] : [];
  });
  // 공개 조건을 거친 단계에만 같은 공고 차수의 결과 행을 전달한다.
  const results = stage?.publicResult ? rows(result?.dlSrchEvlRsltL) : [];
  // 기존 상세의 섹션 표시 여부에 사용할 값을 반환한다.
  return { sheets, results };
}

/**
 * 평가표와 공개 평가결과의 라벨 및 독립적으로 열리는 값 영역을 렌더링한다.
 * @param props 평가 유형별 상세 및 공개 결과 행.
 * @returns 표시할 필드만 포함하는 설명 목록.
 */
export function NoticeEvaluationFields({ sheets, results }: ReturnType<typeof evaluationContent>) {
  // 원본은 첫 행 합계점수가 0일 때 결과의 점수 열 전체를 숨긴다.
  const columns = resultColumns.filter(([key]) => key !== "sumScr" || Number(results[0]?.sumScr) !== 0);

  // 표마다 독립 아코디언을 사용해 동시에 여러 평가 유형을 펼칠 수 있게 한다.
  return (
    <dl className="grid gap-4 text-sm">
      {/* 등록 건수와 상세가 확인된 평가표 유형에 한해 필드 전체를 표시한다. */}
      {sheets.length > 0 && (
        <div className="grid gap-2">
          <dt className="font-medium text-muted-foreground">평가표</dt>
          <dd className="grid min-w-0 gap-2">
            {sheets.map(({ code, title, entries, deep }) => (
              <InlineAccordion key={code} title={title}>
                {/* 원본 계층과 배점 형식을 유지한 표를 좁은 화면에서 가로 스크롤한다. */}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-max text-sm">
                    <thead className="bg-muted">
                      <tr>
                        <th scope="col" className="border p-2">평가항목</th>
                        <th scope={deep ? "colgroup" : "col"} colSpan={deep ? 2 : 1} className="border p-2">세부평가항목</th>
                        <th scope="col" className="border p-2">설명</th>
                        <th scope="col" className="border p-2">배점</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* 앞 행과 같은 계층 셀은 건너뛰고 시작 행에 연속 행 수를 지정한다. */}
                      {entries.map((row, index) => (
                        <tr key={index}>
                          {sheetKeys.map((key, column) => {
                            // 최대 계층이 두 수준이면 원본에서 숨기는 세 번째 항목 열을 생략한다.
                            if (column === 2 && !deep) return null;
                            // 원본은 평가항목과 첫 세부항목의 연속 행을 병합한다.
                            const grouped = column < 2 && Boolean(text(row[key]));
                            // 같은 부모의 바로 다음 행만 병합에 포함한다.
                            const group = grouped ? groupKey(row, column + 1) : undefined;
                            // 앞 행에 이미 포함된 셀을 다시 출력하지 않는다.
                            if (group && index > 0 && groupKey(entries[index - 1], column + 1) === group) return null;
                            // 현재 행부터 이어지는 동일 계층 행 수를 센다.
                            let end = index + 1;
                            while (group && end < entries.length && groupKey(entries[end], column + 1) === group) end++;
                            // 배점은 원본의 천 단위 구분과 최대 두 자리 소수 형식을 적용한다.
                            const value = text(row[key]);
                            return (
                              <td key={key} rowSpan={end - index} className={`border p-2 whitespace-pre-wrap ${key === "alptScr" ? "text-right" : ""}`}>
                                {key === "alptScr" ? formatG2bDisplayNumber(value, 2) : value}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </InlineAccordion>
            ))}
          </dd>
        </div>
      )}
      {/* 공개 결과가 있는 단계에만 필드 라벨과 결과 표를 표시한다. */}
      {results.length > 0 && (
        <div className="grid gap-2">
          <dt className="font-medium text-muted-foreground">평가결과</dt>
          <dd className="min-w-0">
            <InlineAccordion title={`평가결과(${results.length}건)`}>
              {/* 사업정보 대신 원본 결과 목록의 공개 열만 순서대로 표시한다. */}
              <div className="overflow-x-auto">
                <table className="w-full min-w-max text-sm">
                  <thead className="bg-muted">
                    <tr>{columns.map(([key, label]) => <th key={key} scope="col" className="border p-2">{label}</th>)}</tr>
                  </thead>
                  <tbody>
                    {results.map((row, index) => (
                      <tr key={index}>
                        {columns.map(([key]) => (
                          <td key={key} className={`border p-2 whitespace-pre-wrap ${key === "sumScr" ? "text-right" : ""}`}>{text(row[key])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </InlineAccordion>
          </dd>
        </div>
      )}
    </dl>
  );
}
