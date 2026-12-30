import type { OpeningListEntry } from "@/entities/opening-result/model/opening-result";
import type { ContractRequestKey } from '@/entities/contract-request/model/contract-request';
import type { ContractKey } from '@/entities/contract/model/contract';
import type { NoticeEvaluation } from './notice-evaluation';
import type { NoticeBaseAmount } from './base-amount';
import type { NoticePosts } from './notice-posts';
import type { NoticeGuidanceResult } from './conditional-guidance';
import type { orderPlanUnprocessableStatus } from '@/shared/config/g2b-order-plan';
import type { priorSpecUnavailableStatus } from '@/shared/config/g2b-prior-spec';

export type NoticeKey = { number: string; revision: string };

export type NoticeSummary = NoticeKey & {
  title: string;
  collectedAt: string;
  businessCode?: string | null;
  businessLabel?: string | null;
};

export type Notice = NoticeSummary & {
  payload: Record<string, unknown>;
  // 원본 공고의 조회 번호와 다를 수 있는, 실제로 저장한 발주계획의 번호.
  orderPlanNumber?: string;
  // 원본 발주계획번호의 상세를 조회했으나 나라장터에서 미존재를 확인한 경우에만 저장한다.
  orderPlanStatus?: typeof orderPlanUnprocessableStatus;
  // 공고 원본의 등록번호를 유지하면서 사전규격 상세 조회 불가를 표시한다.
  priorSpecStatus?: typeof priorSpecUnavailableStatus;
  posts?: NoticePosts;
  baseAmount?: NoticeBaseAmount;
  /** 부가 조회를 포함해 수집 시점에 확정한 조건부 안내다. 이전 저장본에는 없다. */
  conditionalGuidance?: NoticeGuidanceResult;
  // 누리장터 변경·취소 공지의 원본 조회 응답이다.
  privatePosts?: { list: Record<string, unknown>; details: ({ raw: Record<string, unknown>; attachments?: Record<string, unknown> } | undefined)[] };
  privateCodeNames?: Record<string, Record<string, string>>;
  contractRequests?: ContractRequestKey[];
  contracts?: ContractKey[];
  documents?: {
    // 전 페이지를 검증한 분류별 개찰 목록이다. 빈 배열은 정상 조회 결과다.
    openingList?: OpeningListEntry[];
    // 미수집과 최근 목록 조회 실패를 구분하며 이전 완성본과 함께 존재할 수 있다.
    openingListFailed?: true;
    // 대상 단계의 평가표와 공개 평가결과를 담는 선택 원본이다.
    evaluation?: NoticeEvaluation;
    // 기술용역 전용 상세 API에서 수집한 공고에만 저장하는 표시 출처다.
    technicalService?: true;
    // 물품 외자 전용 상세 API 응답으로 저장한 공고를 구분한다.
    foreignGoods?: true;
    // 카탈로그 전용 상세 API로 수집한 공고인지 구분한다.
    catalog?: true;
    // 리스 전용 응답으로 수집한 상세에만 표시 모델을 적용한다.
    lease?: true;
    // 비축 전용 API로 수집한 저장본에서 전용 상세를 표시한다.
    reserve?: true;
    // MAS 전용 본문과 두 품목 탭을 저장한 경우 표시하는 식별값이다.
    mas?: true;
    // 품목공고 첨부와 구분한 MAS 공고규격 그룹의 원본 응답이다.
    masSpecifications?: Record<string, unknown>;
    // 재수집할 수 있도록 MAS 규격 조회 실패 상태를 보존한다.
    masSpecificationFailed?: true;
    // 비축 파일첨부 안내의 적용일과 변경되지 않은 메뉴 응답을 저장한다.
    reserveAttachmentNotice?: {
      // 원본 안내에 넣는 YYYYMMDD 형식의 시행일이다.
      appliesFrom: string;
      // 파일첨부 안내문을 포함하는 메뉴 조회 원본이다.
      notice: Record<string, unknown>;
    };
    // 연계기관 전용 상세로 수집한 원본을 구분한다.
    linkedInstitution?: true;
    // 전용 상세가 제공하지 않는 연계기관 번호의 차수를 목록 원본 그대로 보관한다.
    linkedInstitutionSourceRevision?: string;
    // 공사 전용 상세 수집 여부와 규격서 목록 원본을 저장한다. 목록이 없어도 전용 상세임을 구분한다.
    construction?: {
      // 세부심사요령·조사내역서·물량내역서 조회의 원본 목록이다.
      specifications?: Record<string, unknown>;
      // 국가계약법 전문 유지보수공사에서 원본 기준에 따른 주공종 평가비율 적용 여부다.
      mainTradeRateApplies?: boolean;
    };
    attachments?: Record<string, unknown>;
    proposal?: Record<string, unknown>;
    // 경쟁적대화 최종제안요청서 교부 첨부의 원본 목록 응답이다.
    finalRfpAttachments?: Record<string, unknown>;
    // 재수집에서 조회에 실패한 문서 종류를 저장한다.
    unavailable?: ('attachments' | 'proposal' | 'construction-specifications' | 'finalRfpAttachments')[];
    proposalAccessDenied?: boolean;
  };
};
