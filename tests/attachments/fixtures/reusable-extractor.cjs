// 부모로부터 받은 파일 경로를 테스트 시나리오 이름으로 사용한다.
/**
 * 응답, 비정상 종료, 지연 중 요청된 동작을 수행한다.
 * @param {{ id: string, path: string }} request 요청 식별자와 테스트 시나리오.
 */
function respond({ id, path }) {
  // 충돌을 재현해 부모가 종료를 확인하고 다시 시작하는지 검증한다.
  if (path === "exit") process.exit(2);
  // 시간 제한과 취소를 시험할 수 있도록 응답을 보류한다.
  if (path === "wait") return;
  // 정상적인 영구 오류를 보내고 다음 요청을 기다린다.
  if (path === "permanent") {
    process.send({ id, error: "지원하지 않는 형식", permanent: true });
    return;
  }
  // 파일별 결과와 자식 재사용 여부를 함께 검사할 수 있도록 경로와 PID를 반환한다.
  process.send({
    id: path === "wrong-id" ? id + "-other" : id,
    result: { document: { schemaVersion: path === "invalid" ? 0 : 1, units: [
      { blocks: [{ id: "1", kind: "paragraph", text: path + ":" + process.pid }] },
    ] } },
  });
}

// 부모가 종료할 때까지 순차적으로 요청을 수신한다.
process.on("message", respond);
