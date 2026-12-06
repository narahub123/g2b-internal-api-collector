type G2bWorkflow = "notice-collection.yml" | "attachment-processing.yml" | "dictionary-collection.yml";
type WorkflowTarget = { repository?: string; ref?: string; credential?: string };

// Vercel은 워크플로 실행 접수 응답까지만 기다리며 공고 수집과 첨부 처리에 같은 제한을 적용한다.
const WORKFLOW_DISPATCH_TIMEOUT_MS = 8_000;

/**
 * 워크플로 호출에 필요한 배포 설정을 검증하고 공백을 정리한다.
 * @param target 명시적인 호출 설정. 생략하면 웹 서버 배포 설정을 사용한다.
 * @returns 검증한 저장소, 브랜치 또는 태그, 인증 토큰.
 * @throws 설정 형식이 잘못됐거나 필수 값이 비어 있는 경우.
 */
export function requireWorkflowTarget(target: WorkflowTarget = {
  repository: process.env.NOTICE_GITHUB_REPOSITORY,
  ref: process.env.NOTICE_GITHUB_REF,
  credential: process.env.NOTICE_GITHUB_TOKEN,
}) {
  const repository = target.repository?.trim();
  const ref = target.ref?.trim();
  const credential = target.credential?.trim();
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !ref || !credential) {
    throw new Error("GitHub Actions 배포 설정을 확인해 주세요.");
  }
  // 검증된 설정을 조회와 실제 호출에서 동일하게 사용한다.
  return { repository, ref, credential };
}

/**
 * 지정한 워크플로를 호출한다.
 * @param workflow 호출할 워크플로 파일.
 * @param target 호출 설정. 생략하면 웹 서버 배포 설정을 사용한다.
 * @param inputs 워크플로에 전달할 선택 입력.
 * @throws 설정 누락, 통신 실패, 시간 제한 초과 또는 GitHub 요청 거절.
 */
export async function dispatchG2bWorkflow(workflow: G2bWorkflow, target?: WorkflowTarget, inputs?: Record<string, string | boolean>) {
  // GitHub에 요청하기 전에 기존 배포 설정 검증을 적용한다.
  const { repository, ref, credential } = requireWorkflowTarget(target);
  const response = await fetch(`https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${credential}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: JSON.stringify({ ref, inputs }),
    signal: AbortSignal.timeout(WORKFLOW_DISPATCH_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`${workflow} 호출 실패 (HTTP ${response.status})`);
}
