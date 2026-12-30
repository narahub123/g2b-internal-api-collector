-- 원본 HTML을 문서 단위와 분리하고 결과 삭제 시 원본도 함께 삭제한다.
CREATE TABLE g2b_attachment_html_originals (
  -- 원본의 해시 및 형식은 재사용 대상인 결과 행의 메타데이터를 따른다.
  result_id BIGINT PRIMARY KEY REFERENCES g2b_attachment_results(id) ON DELETE CASCADE,
  -- 인코딩을 변환하지 않은 다운로드 바이트를 보관한다.
  body BYTEA NOT NULL,
  -- 미리보기 디코딩에서 사용할 다운로드 응답의 문자 인코딩이다.
  charset TEXT
);
