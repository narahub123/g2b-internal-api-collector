/**
 * 사용자 입력을 저장·조회에 공통으로 사용할 사업자번호로 변환한다.
 * @param input 구분자 없는 10자리 번호 또는 3-2-5 형식.
 * @returns 앞자리 0을 보존한 검증된 10자리 번호.
 * @throws 입력의 형식이나 검증 숫자가 맞지 않는 경우.
 */
export function normalizeBusinessNumber(input: string) {
  // 입력 바깥의 공백만 제거하고 유효한 두 표기법을 확인한다.
  const text = input.trim();
  if (!/^(?:\d{10}|\d{3}-\d{2}-\d{5})$/.test(text)) {
    // 임의 문자가 섞인 입력은 저장소로 전달하지 않는다.
    throw new Error("사업자등록번호 형식을 확인해 주세요.");
  }

  // 각 자리의 검증 가중치와 아홉째 자리 곱의 십의 자리를 합산한다.
  const number = text.replaceAll("-", "");
  const digits = Array.from(number, Number);
  const weights = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  const sum = weights.reduce((total, weight, index) => total + weight * digits[index], Math.floor(digits[8] * 5 / 10));
  if ((10 - sum % 10) % 10 !== digits[9]) {
    // 잘못 입력한 번호로 공유 사업자나 연결이 생기는 것을 막는다.
    throw new Error("사업자등록번호의 검증 숫자를 확인해 주세요.");
  }

  // 형식과 체크섬을 모두 검증한 번호만 반환한다.
  return number;
}
