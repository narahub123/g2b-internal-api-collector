-- 선택지 집계와 외화 비교는 같은 목록 인덱스를 사용하고 원화와 미수집 공고는 제외한다.
CREATE INDEX g2b_notice_list_nondefault_currency
  ON g2b_notice_list ((public.g2b_search_json(fields) ->> 'currency'))
  WHERE collected_at IS NOT NULL AND (public.g2b_search_json(fields) ->> 'currency') <> 'KRW';
