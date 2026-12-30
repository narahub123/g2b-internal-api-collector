import { withBusinessAccess } from "@/server/auth/business-access";
import { getG2bRepository } from "@/server/g2b/repository";
import { etcNoticeDetail, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import type { NoticeKey } from "@/entities/notice/model/types";
import {
  groupOpeningResultQueries,
  hasExcludedOpeningClassification,
  openingResultQueries,
  type OpeningResultQuery,
} from "@/entities/opening-result/model/opening-result";
import { acceptNoticeJob, checkNoticeQueueMaintenance } from "@/features/collect-g2b/api/notice-queue-service";
import { collectOpeningGroups, type OpeningCollectionReport } from "@/features/collect-g2b/api/opening-results";
import { parseCollectNoticeInput } from "@/features/collect-g2b/model/input";
import { maintenanceResponse } from "@/shared/api/g2b/g2b-maintenance";

/**
 * 현재 공고에서 생성한 개찰결과 조회 조건에 기존 저장 자료의 누락된 분류를 보충한다.
 *
 * 현재 공고의 조회 조건을 우선하고, 공고에 없는 저장된 분류만 보충한다.
 * 개찰차수별로 분류번호의 중복을 방지하며 기존 조회 조건을 덮어쓰지 않는다.
 *
 * @param groups 개찰차수별 현재 조회 조건. 누락된 분류를 이 Map에 직접 추가한다.
 * @param saved 이전에 저장된 개찰결과 자료.
 */
function mergeSavedQueries(
  groups: Map<string, OpeningResultQuery[]>,
  saved: Awaited<ReturnType<
    ReturnType<typeof getG2bRepository>["listOpeningResults"]
  >>,
) {
  for (const result of saved) {
    const queries = groups.get(result.openingRevision) ?? [];
    const known = new Set(queries.map((query) => query.classification));
    for (const { query } of result.results) {
      if (known.has(query.classification)) continue;
      // 과거 유찰 저장 자료는 status/endpoint 없이도 재수집할 수 있다.
      queries.push(query);
      known.add(query.classification);
    }
    if (queries.length) groups.set(result.openingRevision, queries);
  }
}

function responseDetails(report: OpeningCollectionReport | undefined, noticeSaved: boolean) {
  return {
    noticeSaved,
    targetRevisions: report?.targetRevisions ?? [],
    succeededRevisions: report?.succeededRevisions ?? [],
    failedRevisions: report?.failures.map(({ revision }) => revision) ?? [],
  };
}

/**
 * 선택적으로 큐에서 목록까지 갱신하며 저장된 상세만 요청한 호출은 직접 재수집한다.
 * @param request 선택적으로 낙찰방법 코드를 JSON 본문에 전달한다. 기존 상세 버튼은 본문을 생략한다.
 * @param params 차세대 BK 공고번호와 세 자리 공고차수.
 * @returns 직접 조회 성공 시 공고 식별자와 차수별 결과, 공고 수집 접수 시 202와 작업 ID. 입력 오류는 400, 개찰 대상 없음은 404,
 * 수집 실패는 502, 점검은 503으로 응답한다.
 * @throws 저장된 공고나 개찰결과 조회에 실패한 경우.
 */
async function handlePOST(
  request: Request,
  { params }: { params: Promise<NoticeKey> },
) {
  const key = await params;
  if (!key.number.trim()) return Response.json({ error: "번호를 입력해 주세요." }, { status: 400 });
  if (!/^\d{3}$/.test(key.revision)) {
    return Response.json({ error: "공고차수를 확인하세요." }, { status: 400 });
  }

  const body = await request.text();
  let input: ReturnType<typeof parseCollectNoticeInput> = null;
  // 기존 상세만 수집하는 호출과 목록까지 갱신하는 관리자 화면 요청을 구분한다.
  let includeList = false;
  try {
    const options = body.trim() ? JSON.parse(body) : {};
    if (options && typeof options === "object" && !Array.isArray(options)) {
      // 목록을 요청한 화면만 전체 공고 수집 작업으로 접수한다.
      includeList = options.includeList === true || options.includeList === "true";
      input = parseCollectNoticeInput({
        ...key,
        methodCode: Object.hasOwn(options, "methodCode") ? options.methodCode : "",
      });
    }
  } catch {
    // 잘못된 본문은 외부 요청을 보내기 전에 400으로 처리한다.
  }
  if (!input) {
    return Response.json({ error: "낙찰방법 코드를 확인하세요." }, { status: 400 });
  }

  const repository = getG2bRepository();
  const notice = await repository.find(key);
  // 카탈로그·민간·연계기관의 개찰 후보는 별도로 받은 업무진행에서 판정한다.
  const needsWorkProgress = notice && (notice.documents?.catalog || privateNoticeResult(notice.payload) ||
    notice.documents?.linkedInstitution);
  // 저장된 일반 상세에 Y 후보가 없으면 기존 개찰 상세 API를 바로 사용한다.
  const needsListCheck = notice && includeList && !notice.documents?.mas &&
    (!etcNoticeDetail(notice.payload) || notice.documents?.linkedInstitution) &&
    (needsWorkProgress || hasExcludedOpeningClassification(notice.payload));
  // 목록이 필요하거나 최신 업무진행 판정이 필요한 공고만 목록과 상세를 같은 큐에서 처리한다.
  if (!notice || needsListCheck) {
    // 기존 저장 공고도 수동 수집으로 접수하며 작업 결과는 기존 큐 응답 형식으로 반환한다.
    return acceptNoticeJob({ ...input, opening: true });
  }
  // 공통 목록 적용 대상이 아닌 공고는 저장된 상세 재수집 경로를 유지한다.
  await checkNoticeQueueMaintenance();
  // 현재 원본과 이전에 저장한 개찰 조회 조건을 합친다.
  const groups = groupOpeningResultQueries(openingResultQueries(notice.payload));
  // 이전 결과에서 복구할 분류를 현재 조건 뒤에 보충한다.
  mergeSavedQueries(groups, await repository.listOpeningResults(key));
  // 기존 상세 경로의 강제 갱신 결과를 곧바로 반환한다.
  const report = await collectOpeningGroups(groups, true);

  const details = responseDetails(report, true);
  if (!report.targetRevisions.length) {
    return Response.json({
      ...details,
      error: "조회할 개찰결과 상세를 찾을 수 없습니다.",
    }, { status: 404 });
  }

  const maintenance = maintenanceResponse(new AggregateError(report.failures.map(({ error }) => error)), details);
  if (maintenance) return maintenance;
  if (report.failures.length) {
    for (const { revision, error } of report.failures) {
      console.error("[개찰결과 수집 실패]", { ...key, openingRevision: revision, error });
    }
    return Response.json({
      ...details,
      error: "나라장터에서 개찰결과를 모두 수집하지 못했습니다.",
    }, { status: 502 });
  }
  return Response.json({ ...key, ...details });
}

// 최신 관리자 권한을 확인한 뒤 운영 기능을 실행한다.
export const POST = withBusinessAccess("ADMIN", handlePOST);
