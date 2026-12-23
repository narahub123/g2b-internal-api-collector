import type { NoticeKey } from '@/entities/notice';

/** 목록에서 확인한 상세 조회 경로와 상세 유형 판정 및 외자 요청에 필요한 기준번호를 전달한다. */
export type NoticeLookup = {
  // 통합 공고와 일반 공고의 상세 진입 경로를 구분하는 등록 유형이다.
  registrationType: string;
  // 목록이 제공하는 상세 조회 대상의 업무구분이다.
  businessCode: string;
  // 같은 공고의 업무진행 행에 낙찰방법이 없을 때 상세 유형 판정에 쓰는 목록 코드다.
  methodCode?: string;
  // 전용 경로에서 그대로 사용하는 목록 응답의 차수다.
  rawRevision: string;
  // 연계기관 공고의 상세 API에 보내는 나라장터 통합번호와 원본 차수다.
  linkedInstitutionKey?: NoticeKey;
  // 통합번호로 직접 조회할 때도 기존 업무진행 조회에 사용할 연계기관 공고번호다.
  linkedInstitutionSourceNumber?: string;
  // 내자·일반용역의 유형 판정과 외자 요청에 쓰는 목록 기준번호다. 외자의 누락값은 빈 문자열로 보관한다.
  scsbdMthdDtlsCrtrNo?: string;
};
export type CollectNoticeInput = NoticeKey & { methodCode: string; lookup?: NoticeLookup };

/** 단건 요청의 필수값을 확인하고 기존 큐와 같은 세 자리 저장 차수를 만든다. */
export function parseCollectNoticeInput(input: unknown): CollectNoticeInput | null {
  if (!input || typeof input !== 'object') return null;
  const { number, revision, methodCode } = input as Partial<CollectNoticeInput>;
  if (typeof number !== 'string' || !number.trim() ||
      typeof revision !== 'string' || !/^\d{1,3}$/.test(revision) ||
      typeof methodCode !== 'string' || methodCode.length > 30) {
    return null;
  }
  return { number: number.trim(), revision: revision.padStart(3, '0'), methodCode };
}
