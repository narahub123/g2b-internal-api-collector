import type { ContractRequest, ContractRequestKey } from '@/entities/contract-request/model/contract-request';
import type { Contract, ContractKey } from '@/entities/contract/model/contract';
import type { OpeningResult, OpeningResultKey } from '@/entities/opening-result/model/opening-result';
import type { OrderPlan } from '@/entities/order-plan/model/order-plan';
import type { PriorSpec } from '@/entities/prior-spec/model/prior-spec';
import type { Notice, NoticeKey, NoticeSummary } from '@/entities/notice/model/types';
import type { openCollectionAttempts } from './collection-attempts';
import type { LegalDistrictLookup } from '@/entities/notice/model/duty-legal-districts';

// 대시보드에 집계하는 여섯 업무의 저장 행 수이며, 키는 공용 업무 경로와 일치한다.
export type G2bCollectionCounts = {
  'order-plans': number;
  'prior-specs': number;
  notices: number;
  'contract-requests': number;
  'opening-results': number;
  contracts: number;
};

export interface G2bRepository {
  collectionDeletion: ReturnType<typeof import("./collection-deletion").openCollectionDeletion>;
  noticeQueue: import("./notice-queue-types").NoticeQueue;
  collectionAttempts: ReturnType<typeof openCollectionAttempts>;
  /**
   * 여섯 업무의 저장 행 수를 같은 시점 기준으로 조회한다.
   * @returns 차수가 다른 행은 각각 집계하며, 빈 테이블의 건수는 0이다.
   * @throws 저장소에서 집계 쿼리를 실행하지 못한 경우.
   */
  getCollectionCounts(): Promise<G2bCollectionCounts>;
  list(): Promise<NoticeSummary[]>;
  find(key: NoticeKey): Promise<Notice | null>;
  /**
   * 재사용할 수 있는 저장 상세를 읽고 업무별 상세 번호와 차수를 확인한다.
   * @returns 키가 일치하는 저장 공고. 행이 없거나 상세를 읽을 수 없으면 null.
   * @throws SQLite 조회에 실패한 경우.
   */
  findUsableNotice(key: NoticeKey): Promise<Notice | null>;
  /**
   * 승인된 공고 원본과 수집 중 확인한 직접 관계를 기록한다.
   * @param notice 검증한 공고 상세와 수집 결과.
   * @param openingRevisions 개별 상세 저장 여부와 무관하게 확인한 개찰차수.
   * @returns 이번 호출에서 실제 원본을 저장한 경우 true.
   * @throws 공고 원본 쓰기 또는 트랜잭션 처리에 실패한 경우.
   */
  /**
   * 공고 원본과 같은 저장 명령으로 조회용 가공값을 기록한다.
   * @param notice 저장할 공고 원본.
   * @param openingRevisions 공고와 연결할 개찰 차수.
   * @param legalDistricts 지역의무공동도급 누락값을 채울 선택 조회표.
   * @returns 원본이 실제 저장되었는지 여부.
   * @throws 원본 쓰기 또는 트랜잭션에 실패한 경우.
   */
  save(notice: Notice, openingRevisions?: readonly string[], legalDistricts?: LegalDistrictLookup): Promise<boolean>;
  /**
   * 발주계획을 번호로 조회한다.
   * @param number 조회할 발주계획번호.
   * @returns 저장된 계획 또는 null.
   */
  findOrderPlan(number: string): Promise<OrderPlan | null>;
  /**
   * 발주계획을 최초 한 번 저장한다. 같은 번호가 있으면 기존 자료를 유지한다.
   * @param plan 수집한 발주계획과 원본 응답.
   * @returns 새 발주계획을 저장한 경우 true.
   */
  saveOrderPlan(plan: OrderPlan): Promise<boolean>;
  /**
   * 최초 수집한 첨부 목록을 계획 원본에 추가한다.
   * @param number 이미 저장된 발주계획번호.
   * @param collectedAt 첨부 그룹을 확인한 발주계획 본문의 수집 시각.
   * @param attachments 첨부 목록 API 원본 응답.
   * @returns 이번 호출에서 원본에 첨부 목록을 추가했으면 true.
   * @throws 원본 조회나 첨부 저장에 실패한 경우.
   */
  saveOrderPlanAttachments(number: string, collectedAt: string, attachments: Record<string, unknown>): Promise<boolean>;
  /**
   * 발주계획을 참조하는 로컬 공고를 조회한다.
   * @param number 발주계획번호.
   * @returns 공고번호와 차수 목록.
   */
  findNoticesForOrderPlan(number: string): Promise<NoticeKey[]>;
  /**
   * 저장된 발주계획을 재수집 결과로 교체한다.
   * @param plan 새 상세와 첨부 목록.
   * @returns 교체 원본을 실제로 저장한 경우 true.
   */
  replaceOrderPlan(plan: OrderPlan): Promise<boolean>;
  /**
   * 번호에 해당하는 저장된 사전규격을 조회한다.
   * @param number 사전규격등록번호.
   * @returns 저장된 사전규격 또는 null.
   */
  findPriorSpec(number: string): Promise<PriorSpec | null>;
  /**
   * 사전규격을 번호별로 저장하거나 갱신한다.
   * @param spec 저장할 사전규격과 첨부 목록.
   * @returns 이번 호출에서 실제 원본을 저장한 경우 true.
   */
  savePriorSpec(spec: PriorSpec): Promise<boolean>;
  /**
   * 계약요청 상세와 품목을 조회한다.
   * @param key 계약요청접수번호와 차수.
   * @returns 저장된 계약요청 또는 null.
   */
  findContractRequest(key: ContractRequestKey): Promise<ContractRequest | null>;
  /**
   * 상세와 품목을 함께 저장하거나 갱신한다.
   * @param contractRequest 수집을 완료한 계약요청.
   * @returns 이번 호출에서 실제 원본을 저장한 경우 true.
   */
  saveContractRequest(contractRequest: ContractRequest): Promise<boolean>;
  /**
   * 계약현황 상세를 복합 키로 조회한다.
   * @param key 계약번호와 변경차수.
   * @returns 저장된 계약 또는 null.
   */
  findContract(key: ContractKey): Promise<Contract | null>;
  /**
   * 계약현황 상세와 목록을 함께 저장하거나 갱신한다.
   * @param contract 검증을 완료한 계약 상세와 세 목록.
   * @returns 이번 호출에서 실제 원본을 저장한 경우 true.
   */
  saveContract(contract: Contract): Promise<boolean>;
  /**
   * 개찰결과를 복합 키로 조회한다.
   * @param key 공고번호, 공고차수, 개찰차수.
   * @returns 저장된 개찰결과 또는 null.
   */
  findOpeningResult(key: OpeningResultKey): Promise<OpeningResult | null>;
  /**
   * 공고의 개찰결과를 개찰차수 순서로 조회한다.
   * @param key 공고번호와 공고차수.
   * @returns 저장된 개찰결과 목록.
   */
  listOpeningResults(key: NoticeKey): Promise<OpeningResult[]>;
  /**
   * 개찰차수의 유찰 상세를 함께 저장하거나 갱신한다.
   * @param result 해당 차수에서 수집한 결과와 조회 조건.
   * @returns 이번 호출에서 실제 원본을 저장한 경우 true.
   */
  saveOpeningResult(result: OpeningResult): Promise<boolean>;
}
