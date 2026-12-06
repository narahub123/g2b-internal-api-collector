# 나라장터 공고 수집 PoC

## 폴더 구조

- `app/`은 Next.js의 페이지와 API 경로, 전역 스타일, TanStack Query Provider를 정의합니다.
- `src/_pages/admin/`은 관리자 전용 메뉴, 경로와 화면 구성을 관리합니다. 나라장터 화면은 `g2b/` 아래에 업무별로 배치합니다. `_pages` 이름은 Next.js Pages Router와의 충돌을 피하기 위해 사용합니다.
- `src/features/collect-g2b/`는 나라장터 업무별 수집, 입력 검증과 수집 UI를 담당합니다. `src/features/download-g2b-attachment/`는 첨부 다운로드를 처리합니다.
- `src/entities/`에는 업무별 원본 타입, 표시 데이터 변환과 화면 컴포넌트가 있습니다.
- `src/server/g2b/repository/`는 여섯 업무가 함께 사용하는 저장소 계약과 PostgreSQL 구현을 관리합니다.
- `src/shared/`에는 공용 업무 명칭과 순서, 나라장터 세션·포맷·UI, shadcn/ui 기본 컴포넌트가 있습니다.

## 목록 화면 구성

검색·필터·정렬·페이지 이동이 필요한 새 목록은 `@/shared/ui/list-controls/ListView`의 `ListView`를 사용합니다. 검색과 정렬은 상단 한 줄에 배치하고, 이어서 필터, 결과, 페이지 이동을 표시합니다. 좁은 화면에서는 상단 조작부가 줄바꿈됩니다.

```tsx
<ListView
  search={{ fields, defaultField, value: searchValue, onSubmit: applySearch }}
  sort={{ options: sortOptions, value: sortValue, onChange: applySort }}
  filters={{ filters: filterDefinitions, value: filterValues, onApply: applyFilters }}
  pagination={{ page, totalPages, hrefForPage }}
>
  {results}
</ListView>
```

화면마다 검색 대상·필터 항목·정렬 옵션과 결과 표시만 정합니다. 사용하지 않는 기능은 해당 prop을 생략합니다. 콜백은 클라이언트 컴포넌트에서 연결하고, 목록 조회와 URL 조건은 호출부에서 관리합니다. 검색·필터·정렬을 적용할 때는 1페이지로 돌아가고, 페이지 이동 링크에는 적용된 조건을 유지합니다. 공통 배치를 바꿀 때는 `ListView`를 수정합니다.

## 실행

Node.js 24 이상과 npm으로 실행합니다. 로컬 PostgreSQL 17에 빈 DB를 만들고 `.env.local`에 앱과 워커의 `DATABASE_URL`을 설정합니다. `.env.local` 또는 셸에 직접 연결용 `DATABASE_URL_UNPOOLED`를 지정해 `npm run db:migrate`를 실행합니다. 로컬 실행에는 쿼리 매개변수가 없는 루프백 주소를 사용합니다. 첨부 미리보기 발급·검증 서버에는 같은 `ATTACHMENT_PREVIEW_SIGNING_SECRET`을 설정합니다. Next.js 서버에서 `selectItemAnncMngV.do`를 HTTP POST로 호출해 물품 공고 상세를 수집합니다.

Neon에 스키마를 적용할 때는 대상 브랜치에서 발급한 **직접 연결** URL을 `.env.local`의 `DATABASE_URL_UNPOOLED`에 지정합니다. npm 명령은 이 파일이 있으면 읽고, 이미 실행 환경에 설정된 값이 있으면 그 값을 우선합니다. 다음 예시는 셸에서 대상 확인값을 지정하는 방법입니다. 호스트와 DB 이름은 Neon 콘솔에서 대상 브랜치를 확인한 뒤 지정합니다. 풀링 URL은 앱과 워커의 `DATABASE_URL`에 사용합니다.

```powershell
$env:G2B_MIGRATION_ALLOW_NEON = 'true'
$env:G2B_MIGRATION_EXPECTED_HOST = '<Neon 직접 연결 호스트>'
$env:G2B_MIGRATION_EXPECTED_DATABASE = '<DB 이름>'
npm run db:migrate
```

스키마 적용은 버전별로 완료됩니다. 재실행하면 `g2b_schema_migrations`에 기록된 버전을 건너뜁니다.

### 업종 및 법정동 사전 저장소

관리자 사전 화면과 두 로컬 수집 명령은 연결된 Private Vercel Blob을 사용합니다. 로컬 CLI는 프로젝트 루트의 `.env.local`에서 연결 설정을 읽습니다. 기본 접두사는 `dictionaries`이며, 검증 환경은 선택 변수 `DICTIONARY_BLOB_PREFIX`에 별도 접두사를 설정합니다. 같은 사전 데이터를 공유할 환경에는 같은 저장소와 접두사를 사용합니다.

```powershell
node scripts/migrate-dictionaries-to-blob.cjs
node scripts/collect-g2b-industry-law.cjs
node scripts/collect-legal-districts.cjs
```

이전 명령은 Blob에 해당 사전이 비어 있을 때만 기존 로컬 자료를 옮기고 다시 읽어 대조합니다. 원본 위치가 기본값과 다르면 이전 명령에서 `--industry` 또는 `--districts`로 지정합니다. 전환 후 수집과 조회는 Blob에서 수행합니다. 이전 결과를 검증한 뒤 로컬 사전 JSON을 별도로 정리할 수 있습니다.

이전 세대의 정리 지연이 기록되면 해당 접두사의 수집이 끝난 뒤 현재 `metadata.json`의 `listFile`을 확인합니다. 정리 작업에서는 해당 사전의 `rows/` 아래에서 현재 참조가 없는 세대만 대상으로 삼습니다.

#### 사전 자동 확인과 수동 큐 배포

공고 설정을 수정하는 관리자 요청과 공고 정기 호출을 잠시 멈추고 실행 중인 공고 워커를 마칩니다. 새 DB에 승인된 스키마를 적용한 뒤 웹과 워크플로를 함께 반영합니다. 처음 사용할 수집 일정과 빈 큐 상태를 확인한 뒤 공고 호출을 재개합니다.

GitHub Actions의 `dictionary-collection` 환경에 운영과 동일한 `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN` 시크릿을 설정합니다. 웹에 기본값이 아닌 사전 저장 접두사를 사용했다면 같은 값으로 환경 변수 `DICTIONARY_BLOB_PREFIX`를 설정합니다. GitHub 환경 변수 `BLOB_STORE_ID`는 연결한 Blob의 ID로 설정할 수 있습니다. 웹은 기존 워크플로 호출 설정 `NOTICE_GITHUB_REPOSITORY`, `NOTICE_GITHUB_REF`, `NOTICE_GITHUB_TOKEN`을 사용합니다.

사전 워크플로가 기본 브랜치에 반영된 뒤 cron-job.org에서 `POST /api/dictionaries/queue/tick`을 매일 **03:10 Asia/Seoul**로 등록합니다. `Authorization: Bearer <NOTICE_CRON_TOKEN>` 헤더를 사용합니다. 자동 확인은 두 사전 모두 기본 비활성이므로 관리자 화면에서 필요한 사전을 활성화합니다. 실패한 자동 작업의 15분 재시도는 실행 중인 Actions 워커가 맡고, 강제 종료로 남은 작업은 다음 일일 호출에서 복구합니다.

기존 시간별 기록 정리 워크플로의 `dry_run=true`로 사전 큐의 삭제 후보를 확인할 수 있습니다. 정리 워크플로에서 `DATABASE_URL` 시크릿을 사용할 수 있게 등록합니다. 실제 정리는 기존 `NOTICE_ACTIONS_CLEANUP_ENABLED` 값에 따라 실행됩니다.

### Google 회원가입·로그인 개발 검증

검증용 DB에 마이그레이션 19를 적용하고 `.env.local`에 `AUTH_SECRET`, `AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`을 설정합니다. `AUTH_URL`은 브라우저에서 여는 서비스 origin입니다. Google Cloud의 웹 애플리케이션 OAuth 클라이언트에 `AUTH_URL`과 `/auth/google/callback`을 결합한 콜백 URL을 등록합니다. 로컬 예시는 `http://127.0.0.1:3000/auth/google/callback`입니다.

`/signup`의 초기 동의 문구는 개발 검증용입니다. 공개 가입을 열기 전에 정식 문서와 버전을 연결합니다.

### 마이페이지 프로필 이미지

웹 서버에 Cloudinary 제품 환경의 `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`을 설정합니다. 서버는 업로드·다운로드·삭제와 목록 조회에 이 자격 증명을 사용합니다. `AUTH_URL`은 브라우저에서 접속하는 서비스 주소로 설정합니다.

프로필 파일은 Cloudinary의 `authenticated` 유형으로 저장합니다. 앱이 로그인 사용자와 현재 버전을 검증한 뒤 서버에서 서명한 주소로 파일을 읽어 전달합니다. 버전별 브라우저 캐시는 최대 5분입니다. `npm run profile:cleanup`은 24시간 이상 된 미참조 파일 수를 확인합니다. 실제 삭제는 대상 DB와 Cloudinary 환경을 확인한 뒤 `npm run profile:cleanup -- --apply`로 실행합니다.

### 첨부 처리 워커

1. 웹과 공고 워커를 새 버전으로 전환하기 전에 같은 DB에 `npm run db:migrate`를 적용합니다.
2. `docker compose -f compose.attachments.yaml up -d --build`로 첨부 워커를 시작합니다. 로컬 프로세스로 실행할 때는 `npm run worker:attachments`를 사용합니다.
3. 관리자 상세 화면에서 수동 우선 처리 요청을 허용하려면 웹 서버에 `ATTACHMENT_MANUAL_TOKEN`을 설정합니다. 공고·발주계획·사전규격 상세의 첨부 처리 영역에서 파일 상태와 해시를 볼 수 있습니다.

PostgreSQL에서는 수집 완료 시 저장된 첨부 목록에서 추출 대상을 판별해 파일 작업을 직접 등록합니다. 첨부 워커를 중지한 동안에는 등록된 파일 작업이 DB에 남고 재시작 뒤 이어서 처리됩니다. 기존 해시 작업은 관리자 상세의 **추출 요청**으로 추출 작업으로 전환할 수 있습니다. 같은 수집 건에 확장자만 다른 PDF가 있으면 PDF를 우선합니다.

추출용 원본은 임시 파일로만 사용합니다. 동일한 SHA-256, 형식, 추출기 버전으로 완료된 결과는 재사용합니다. PDF 스캔본은 OCR 없이 **텍스트 없음**으로 표시합니다. 운영 반영 후 추출 실패율과 처리 시간, `pg_stat_statements`에서 파일 등록과 선점 쿼리의 실행 횟수·시간·블록 접근량을 확인합니다.

공통 추출 구조를 배포할 때는 첨부 요청 접수와 워커·첨부 Actions의 신규 실행을 중지하고 진행 중인 작업이 끝날 때까지 기다립니다. 새 운영 DB에 승인된 스키마를 적용한 후 웹과 워커를 함께 전환합니다. 접수를 재개한 뒤 신규 PDF 추출과 미리보기 링크 재발급을 확인합니다. 원복할 때는 이전 배포 버전과 이전 DB 연결 설정을 함께 복원합니다.

#### GitHub Actions로 원격 실행

공고 수집을 다시 해야 하면 GitHub Actions에서 **Re-run all jobs**를 선택합니다. 실패한 Job만 재실행하면 현재 시도의 초기화가 없어 수집·추출·정리 Job의 첫 단계에서 실패합니다. 공고 수집은 이미 끝났고 첨부만 남았다면 다음 복구 tick을 기다리거나 독립 워크플로 **첨부 처리**를 직접 실행합니다.

#### 첨부 이미지 준비 시간 비교

`perf/docker-image-preparation` 브랜치에 push하면 **작업 브랜치 첨부 이미지 비교**가 실행됩니다. 같은 커밋에서 베이스 다이제스트를 한 번 정하고 사전 게시, 캐시 여유 확인, 선별 측정을 순서대로 진행합니다. 캐시 한도와 사용량 또는 예상 저장량을 확인할 수 없거나 여유가 부족하면 캐시 내보내기 없는 build/load와 pull만 비교합니다. GHCR의 `<저장소>-attachment-benchmark` 패키지는 비공개로 관리합니다.

선별 결과를 바탕으로 `max-warm`과 pull을 다섯 쌍 비교하려면 커밋 본문에 `Benchmark-Confirm: pull`을 넣고 같은 브랜치에 push합니다. `min-warm`을 확인하려면 `Benchmark-Confirm: min-warm`을 사용합니다. 소스 변경 없이 확인하려면 `git commit --allow-empty -m "chore: 첨부 이미지 준비 시간 확인" -m "Benchmark-Confirm: pull"`로 실행용 커밋을 만들 수 있습니다.

기본 브랜치에 벤치마크가 등록된 경우 개별 조건은 **첨부 이미지 준비 벤치마크**에서 수동 실행할 수 있습니다. 비교 실행마다 같은 Git ref의 커밋과 같은 `base_digest`를 사용합니다. 기준 커밋이 이동하면 해당 실행은 비교에서 제외합니다.

1. 저장소 캐시 여유를 확인한 뒤 동일한 `cache_series`로 `seed-max`, `seed-min`을 실행합니다. 콜드 측정도 새 범위에 캐시를 내보내므로 모든 예정 실행의 저장량을 반영합니다. 운영 캐시가 밀려날 가능성이 있거나 예상 사용량을 확인할 수 없으면 캐시 비교를 보류합니다. 확인이 끝난 실행에서만 `cache_budget_checked`를 선택합니다.
2. `publish`를 실행하고 요약의 다이제스트를 복사합니다. `max-cold`, `max-warm`, `min-cold`, `min-warm`, `pull`을 각각 한 번 실행합니다. `pull`에는 복사한 `image_digest`를 전달합니다. 각 실행이 끝난 뒤 다음 실행을 요청합니다. 웜 조건에서 캐시 가져오기와 의존성·OCR 레이어 적중을 빌드 로그로 확인합니다.
3. 요약의 준비 시간, 커밋, 베이스, 이미지 크기와 검증 결과를 기록합니다. Buildx 빌드 기록에서 가져오기·빌드·캐시 내보내기·적재 시간을 확인합니다. 확인 가능한 전송량과 실패·재시도, Job 대기 시간도 별도로 기록합니다. 캐시 준비 및 이미지 게시 비용은 실행당 준비 시간과 별도로 집계합니다.
4. 기준선과 유력 후보를 순서를 바꿔 5쌍 새로 측정합니다. 4쌍 이상에서 더 빠르고 쌍별 절감 시간의 중앙값이 같은 조건에서 측정한 기준선의 중앙절대편차보다 큰지 확인합니다. 게시·갱신 비용을 이미지 재사용 횟수로 나눠 실행 비용에 합산합니다. 실행당 비용이 기준선 이하이고 오프라인 검증과 재시도까지 통과한 경우에 채택 후보로 유지합니다.

벤치마크의 컨테이너 검증은 네트워크 없이 필수 모듈과 OCR 모델을 확인합니다. 최종 운영 적용을 검토할 때는 격리 PostgreSQL과 고정 첨부 입력으로 기준선 및 후보를 각각 실행해 병렬 실행, 조기 등록, 첫 추출 시작 시점과 처리 결과를 비교합니다.

1. 웹과 워크플로를 전환하기 전에 승인된 운영 PostgreSQL에 마이그레이션 015를 적용합니다. GitHub Environment `notice-collection`과 `attachment-processing`의 `DATABASE_URL` 시크릿이 웹과 같은 DB를 가리키는지 확인합니다.
2. 공고 수집 Actions는 등록 대기 상태를 기록한 뒤 공고 수집과 추출 이미지 준비를 병렬로 실행합니다. PDF는 해당 첨부 목록을 확보하면 등록하고, 비PDF는 PDF 우선 판단에 필요한 목록을 모두 확인한 뒤 등록합니다. 목록이 누락됐거나 조기 등록에 실패하면 기존 수집 완료 경로를 사용합니다. 전환 시 조기 작업의 다운로드 정보를 읽는 수동·복구 워커를 먼저 배포합니다. 추출 Job은 공고 등록이 끝나고 지연 재시도까지 처리하면 종료합니다. Vercel의 관리자 수동 요청과 복구 호출은 `ATTACHMENT_WORKER_MODE=github-actions`와 기존 `NOTICE_GITHUB_REPOSITORY`, `NOTICE_GITHUB_REF`, `NOTICE_GITHUB_TOKEN`을 사용합니다. 이 토큰에는 해당 저장소의 Actions 조회와 호출 권한이 필요합니다.
3. cron-job.org에 기존 공고 수집 작업과 별도로 **매분** 실행하는 HTTPS `POST /api/g2b/attachment-queue/tick`을 등록합니다. 요청 헤더는 기존 공고 수집 작업과 같은 `Authorization: Bearer <NOTICE_CRON_TOKEN>`입니다. 응답은 실행 접수 202, 빈 큐 또는 다른 Job 처리 중 204, 인증 실패 401, 필수 설정 누락이나 호출 오류 503입니다. GitHub 자체 예약 실행은 사용하지 않습니다.
4. 격리 환경에서 하나의 공고 워크플로에 수집 Job과 추출 Job이 함께 생기는지 확인합니다. 추출 Job 로그에서 초기화 완료부터 첫 단계까지, 이미지 준비까지, 첫 파일 선점까지의 시간을 확인합니다. 관리자 수동 요청과 외부 복구도 각각 검증합니다. 운영 전환 후 실패율, Actions 사용량, PostgreSQL 쿼리 실행 횟수와 블록 접근량을 비교합니다.

로컬에서 같은 일회 모드를 실행하려면 `npm run worker:attachments -- --once`를 사용합니다. 큐가 비면 즉시 종료하고, 파일 큐 처리 시작 5분 뒤에는 신규 작업을 가져오지 않습니다. 이미 선점한 다운로드와 추출은 각 작업 제한 내에서 완료합니다.

#### 기존 이벤트 큐 전환

1. 수집 진입점을 일시 중지하고 실행 중인 수집을 마칩니다. 기존 버전 첨부 워커로 대기·재시도 이벤트를 처리한 뒤 구버전 워커와 신규 호출을 중지합니다.
2. 기존 이벤트 테이블에서 최종 실패 행의 식별 정보와 오류를 접근이 제한된 운영 기록에 보관합니다. 대기·재시도 이벤트가 남아 있으면 마이그레이션 013이 롤백됩니다.
3. `npm run db:migrate`로 이벤트 생성 트리거를 제거한 뒤 웹·수집·추출 워커를 함께 전환합니다. 수집을 재개해 파일 작업 직접 등록과 추출을 확인합니다. 자동 등록 SQL에 실패하면 해당 수집 완료 트랜잭션이 롤백됩니다. 이미 등록된 파일의 추출 실패는 파일 작업에 기록됩니다.
4. 전환을 검증하고 구버전 실행이 없는지 확인합니다. 보관이 확인된 최종 실패 행만 이벤트 테이블에서 정리한 뒤 `npm run db:migrate -- --drop-attachment-events`를 실행합니다. 마이그레이션 014는 이벤트가 한 행이라도 남아 있으면 중단합니다.

014 적용 전에 복귀할 경우 수집과 첨부 워커를 중지하고, 초기 PostgreSQL 마이그레이션의 이벤트 생성 함수 두 개와 트리거 두 개를 복원한 뒤 이전 버전으로 전환합니다. 다음 전환에서 013을 재적용할 수 있도록 복원 트랜잭션에서 스키마 이력의 013 기록도 함께 되돌립니다.

```sql
SELECT id, section, number, revision, completion_id, failures, error, failed_at
FROM g2b_attachment_events
WHERE failed_at IS NOT NULL
ORDER BY id;
```

```powershell
npm ci
npm run db:migrate
npm run dev
npm exec -- postman --version
```

브라우저에서 `http://127.0.0.1:3000/admin/g2b/notices`를 열고 공고번호와 차수를 입력합니다. 낙찰방법 코드는 확보한 요청에 값이 있을 때 입력합니다. 수집에 성공하면 TanStack Query가 저장 목록을 다시 읽고 공고 상세로 이동합니다. 저장 목록에서도 공고를 선택해 상세 페이지를 열 수 있습니다.

상세 페이지는 첨부된 나라장터 상세 JS에서 화면 연결을 확인한 필드와 표를 섹션별로 표시합니다. 전체 응답 JSON은 PostgreSQL에 보관하며, 화면에는 표시 기준을 충족하는 데이터만 전달합니다.

같은 공고번호와 차수의 자료는 한 행에 저장됩니다. 새 DB에서 수집을 시작하며 기존 로컬 자료는 이전하지 않습니다.

## 공고 수집 워커

로컬에서는 별도 프로세스로 `npm run worker:notices`를 실행합니다. 웹과 워커에 동일한 PostgreSQL DB를 설정합니다. 워커는 DB에서 90초 실행권을 획득하고 30초마다 갱신합니다. 공고 수집의 HTTP 202는 큐에 접수됐음을 뜻합니다. 작업 상태는 관리자 메뉴의 공고 수집 큐에서 확인하고 장애 로그는 JSON의 `component: "notice-queue"`로 찾을 수 있습니다.

### GitHub Actions 연동 검증

1. 테스트 DB에 PostgreSQL 스키마를 적용합니다. 웹과 GitHub 환경 `notice-collection`에 같은 테스트 DB의 `DATABASE_URL`을 설정합니다. 수집 워크플로가 GitHub 기본 브랜치에 있어야 호출할 수 있습니다.
2. 테스트 웹 서버에 `NOTICE_WORKER_MODE=github-actions`, `NOTICE_GITHUB_REPOSITORY`(소유자/저장소), `NOTICE_GITHUB_REF`(실행할 브랜치 또는 태그), `NOTICE_GITHUB_TOKEN`(대상 저장소 Actions 쓰기 권한), `NOTICE_CRON_TOKEN`(정기 호출 전용 비밀값)을 설정합니다. 로컬 상시 워커를 함께 실행할 경우 기존 워커가 실행권을 계속 사용하므로 Actions 경로를 검증할 때에는 테스트용 상시 워커를 종료합니다.
3. 배포 환경에서 관리자 화면과 쓰기 API, PDF 페이지 조회 경로(`/api/g2b/attachment-results/*`)를 같은 인증 정책으로 보호합니다. HTTPS의 `POST /api/g2b/notice-queue/tick` 경로만 정기 호출에 허용하고 애플리케이션의 전용 토큰 검증을 사용합니다. cron-job.org에서 매분 POST와 `Authorization: Bearer <NOTICE_CRON_TOKEN>` 헤더를 설정합니다. 응답은 호출을 요청했으면 202, 실행할 작업이 없거나 이미 예약됐으면 204, 인증 실패 시 401, 호출 오류 시 503입니다.
4. 테스트 화면에서 수동 수집과 자동 수집 시작·재개를 요청하고 워크플로 실행 및 PostgreSQL 저장을 확인합니다. Actions 호출이 실패해도 큐 접수는 유지됩니다. 다음 정기 호출은 실행 가능한 작업을 재확인하고, 러너가 시작하지 않은 예약은 3분 후 만료됩니다.
5. **공고·첨부·사전 실행 기록 정리**를 `dry_run=true`로 수동 실행해 누적 삭제 후보를 확인합니다. 실제 예약 정리를 활성화하려면 GitHub **Settings → Secrets and variables → Actions → Variables**의 **Repository variables**에 `NOTICE_ACTIONS_CLEANUP_ENABLED=true`를 등록합니다. GitHub가 매시간 17분에 실행을 요청합니다. 세 워크플로의 완료 후 24시간 지난 성공 실행만 정리하며 이전 시도에 실패가 있었던 실행과 실패·취소 기록은 보존합니다.
