#!/usr/bin/env bash
set -euo pipefail

# 기본 경로는 현재 체크아웃으로 이미지를 빌드하는 방식이다.
mode=build
reason=pull-disabled
digest=

# 스위치를 켠 경우에만 레지스트리에 접근하고 검증한 이미지를 로컬 실행 태그로 연결한다.
if [[ "${ATTACHMENT_IMAGE_PULL_ENABLED:-}" == true ]]; then
  # 이 커밋에 대응하는 저장소 전용 패키지와 태그를 조회한다.
  image="ghcr.io/${GITHUB_REPOSITORY,,}-attachment-worker"
  # 일시적인 인증 정보를 다음 단계와 분리하고 종료 시 디렉터리를 정리한다.
  export DOCKER_CONFIG
  DOCKER_CONFIG="$(mktemp -d)"
  trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
  # 인증과 다운로드에 시간 한도를 두어 레지스트리 문제로 큐 처리 예산을 소진하지 않게 한다.
  if ! printf '%s' "$ATTACHMENT_REGISTRY_TOKEN" | timeout 15s docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin; then
    reason=registry-login-failed
  elif ! digest="$(timeout 20s docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$image:sha-$GITHUB_SHA")" ||
       [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    # 게시가 아직 끝나지 않았거나 조회에 실패한 경우 같은 커밋을 직접 빌드한다.
    digest=
    reason=manifest-unavailable
  elif ! timeout 120s docker pull "$image@$digest"; then
    # 태그 조회 이후에는 다이제스트로 고정한 이미지에 대해서만 다운로드를 시도한다.
    reason=pull-failed
  elif ! revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image@$digest")" ||
       [[ "$revision" != "$GITHUB_SHA" ]]; then
    # 현재 실행 커밋을 검증할 수 없는 이미지는 워커 태그로 연결하지 않는다.
    reason=revision-mismatch
  elif docker image tag "$image@$digest" g2b-attachment-worker:run; then
    # 기존 워커 명령이 검증된 로컬 이미지를 실행하도록 준비 방식을 기록한다.
    mode=pull
    reason=verified-revision
  else
    # 로컬 태그 설정에도 성공해야 빌드를 생략할 수 있다.
    reason=tag-failed
  fi
fi

# 복합 액션이 기존 빌드 단계의 실행 여부와 요약에 사용할 값을 전달한다.
printf 'mode=%s\nreason=%s\ndigest=%s\n' "$mode" "$reason" "$digest" >> "$GITHUB_OUTPUT"
