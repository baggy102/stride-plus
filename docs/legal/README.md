# 약관 문서

| 문서 | 파일 | 버전 | 앱·웹 표기 |
|---|---|---|---|
| 이용약관 | [terms-of-service.md](terms-of-service.md) | 2026-12-14 | 이용약관 |
| 개인정보처리방침 | [privacy-policy.md](privacy-policy.md) | 2026-12-14 | 개인정보처리방침 |
| 위치기반서비스 이용약관 | [location-terms.md](location-terms.md) | 2026-12-14 | 위치기반서비스 이용약관(개인위치정보 수집·이용 동의 포함) |

검토 자료(앱에 나오지 않음)

| 문서 | 파일 |
|---|---|
| 위치기반서비스사업 신고 검토 메모 | [location-business-review.md](location-business-review.md) |
| 자문 문의 안내(창구·준비물·질문 목록·답변 기록) | [consulting-guide.md](consulting-guide.md) |

## 상태
- **자문 전 초안이다(2026-12-14).** 화면 제목에서는 「초안」을 뺐고, 초안이라는 사실과 검토 메모는 각 문서의 `<!-- 주석 -->`에 남겼다(앱·웹에 나오지 않음).
- 화면에 보이는 `[확인 필요: …]`는 배포 전에 사람이 채운다. 남은 개수는 생성 스크립트가 출력한다.
- 법적 판단은 확정하지 않았다. 자문 답을 받으면 `consulting-guide.md`의 「답변 기록」에 적고 문서를 고친다.

## 고치는 방법
1. 이 폴더의 원문(md)을 고친다. 내용을 바꾸면 머리의 「버전」을 올린다.
2. `node scripts/gen-legal-texts.js` — 앱(`apps/mobile/src/legal/legalTexts.ts`)과 서버(`apps/server/src/legal/legal-texts.ts`)의 생성 파일을 다시 만든다.
3. 버전을 올렸으면 서버 `apps/server/src/auth/legal-versions.ts`와 앱 `apps/mobile/src/config/legal.ts`의 값도 같이 올린다. 두 앱의 테스트가 원문·생성 파일·버전이 같은지 확인한다.
4. 버전을 올리면 이전 버전 앱은 가입할 수 없으므로(400 consent_required) 서버와 앱을 같은 날 배포한다.

## 실제 처리와 맞출 곳
문서는 코드의 실제 처리를 적는다. 아래를 바꾸면 문서도 고친다.

| 처리 | 코드 | 문서 |
|---|---|---|
| 출발·도착 100m 가림 | `apps/server/src/runs/home-privacy.ts` | 위치 제9조, 처리방침 2항 |
| 밀도 3명 미만 비표시, 최근 7일 | `apps/server/src/runs/density.ts`, `runs.service.ts` | 위치 제4조·제9조 |
| 확인자료 기록·1년 보관·계정 삭제 시 파기 | `apps/server/src/runs/location-log*.ts`, `users.service.ts` | 위치 제8조, 처리방침 1·6항 |
| 러닝 삭제·계정 삭제 | `runs.service.ts` remove, `users.service.ts` deleteAccount | 위치 제11조, 처리방침 7·8항 |
| 만 14세 이상 확인 | `apps/server/src/auth/dto/register.dto.ts`, 앱 가입 화면 | 위치 제12조, 처리방침 9항, 이용약관 제3조 |
| 외부 연결(지도 타일, 주소 변환, 앱 업데이트) | `apps/mobile` 지도·역지오코딩·EAS Update | 위치 제10조, 처리방침 5항 |
