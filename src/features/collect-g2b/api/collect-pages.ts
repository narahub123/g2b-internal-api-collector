// 각 조회가 반환한 원본과 추출한 행을 페이지별로 함께 보존한다.
type CollectedPage<Response, Row> = {
  /** 1부터 시작하는 요청 페이지 번호다. */
  number: number;
  /** 호출부가 제공한 API의 원본 응답이다. */
  response: Response;
  /** 원본 순서를 유지한 페이지의 행이다. */
  rows: readonly Row[];
  /** 현재 페이지까지 수집한 전체 행 수다. */
  received: number;
};

// 페이지 순회에 필요한 업무별 동작을 호출부에서 전달한다.
type PageCollection<Response, Row> = {
  /** 순번과 직전 응답을 사용해 페이지 번호나 응답의 다음 조회 키로 요청한다. */
  fetchPage: (number: number, previous: CollectedPage<Response, Row> | undefined) => Promise<Response>;
  /** 원본 응답에서 수집할 행을 추출한다. 응답 형식이 잘못되면 오류를 전달한다. */
  readRows: (response: Response, number: number) => readonly Row[];
  /** 응답 식별자, 이전 페이지와의 관계 등 업무별 제약을 확인한다. */
  validatePage: (page: CollectedPage<Response, Row>, previous: CollectedPage<Response, Row> | undefined) => void;
  /** 현재까지 검증한 응답을 바탕으로 후속 요청이 필요한지 판단한다. */
  hasNextPage: (page: CollectedPage<Response, Row>) => boolean;
};

/**
 * 업무별 요청과 검증 규칙에 따라 첫 페이지부터 끝까지 순차적으로 수집한다.
 * @param collection 페이지 요청, 행 추출, 검증 및 종료 조건을 제공하는 호출부 설정.
 * @returns 검증을 통과한 원본 응답과 추출한 행을 요청 순서대로 담은 배열.
 * @throws 조회, 추출 또는 검증이 실패하면 호출부 오류를 전달하며 부분 결과를 반환하지 않는다.
 */
export async function collectPages<Response, Row>(collection: PageCollection<Response, Row>) {
  // 검증된 응답을 순서대로 보관해 호출부가 기존 저장 구조에 맞게 사용할 수 있게 한다.
  const pages: CollectedPage<Response, Row>[] = [];
  // 현재 페이지의 조회와 검증이 끝나기 전에는 다음 페이지를 요청하지 않는다.
  for (let number = 1; ; number++) {
    // 다음 조회 키가 필요한 API도 사용할 수 있도록 검증된 직전 페이지를 전달한다.
    const previous = pages.at(-1);
    // 호출부의 요청 방식으로 원본 응답을 받고 행을 추출한다.
    const response = await collection.fetchPage(number, previous);
    const rows = collection.readRows(response, number);
    // 바로 앞 페이지와 누적 건수를 검증 및 종료 판정에 제공한다.
    const page = { number, response, rows, received: (previous?.received ?? 0) + rows.length };
    // 잘못된 응답을 저장 후보에 넣기 전에 업무별 규칙을 검증한다.
    collection.validatePage(page, previous);
    pages.push(page);
    // 호출부가 더 조회할 페이지가 없다고 판정하면 순회를 종료한다.
    if (!collection.hasNextPage(page)) return pages;
  }
}
