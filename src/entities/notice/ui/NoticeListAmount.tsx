import { defaultNoticeCurrency, noticeAmountLabel } from "../model/notice-list-query";

// 원화와 외화에 같은 자릿수 구분을 적용하고 저장된 소수점 이하 금액을 표시한다.
const amountFormat = new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 21 });

/**
 * 저장된 공고의 금액과 통화를 공개·관리자 목록 카드에 같은 형식으로 표시한다.
 * @param props 금액이 있는 저장 공고의 숫자 금액과 통화 코드. 금액이 비어 있으면 항목을 생략한다.
 * @returns 원화는 원 단위로, 외화는 통화 코드와 함께 표시하는 금액 항목 또는 null.
 */
export function NoticeListAmount({ budget, currency }: { budget: number | null | undefined; currency: string }) {
  // 수집 원본에 금액이 없는 공고에는 목록 금액 항목을 추가하지 않는다.
  if (budget == null) return null;
  // 저장된 숫자에 자릿수 구분을 적용하고 통화에 맞는 단위를 붙인다.
  const amount = amountFormat.format(budget);
  // 카드 오른쪽에서 금액의 라벨과 단위를 함께 읽을 수 있게 한다.
  return (
    <span className="shrink-0 tabular-nums">
      {noticeAmountLabel} {currency === defaultNoticeCurrency ? `${amount}원` : `${amount} ${currency}`}
    </span>
  );
}
