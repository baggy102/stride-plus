// 현재 시행 중인 약관 버전 — docs/legal/*.md 머리의 버전과 같아야 한다(C3).
// 약관을 고치면 여기 값을 올린다. 앱은 가입 시 동의한 버전을 그대로 보낸다.
export const LEGAL_VERSIONS = {
  terms: '2026-12-14',
  privacy: '2026-12-14',
  location: '2026-12-14',
} as const;

export interface Consents {
  terms: string;
  privacy: string;
  location: string;
  // 만 14세 이상이라고 확인했는지. 이 항목이 생기기 전에 가입한 사용자는 값이 없다
  over14?: boolean;
  agreedAt: Date;
}
