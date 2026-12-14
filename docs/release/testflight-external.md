# TestFlight 외부 테스트 입력값 (초안, 2026-12-14)

App Store Connect → 앱 → TestFlight에 넣을 값이다. `<…>`는 사람이 채운다. 비밀번호·전화번호는 이 문서와 저장소에 적지 않는다.

## 0. 올리기 전 순서

1. 서버와 앱을 **같은 날** 올린다(약관 버전이 2026-12-14로 바뀌어 이전 빌드는 가입이 막힌다). 올리기 전에 약관의 `[확인 필요]` 자리를 채운다(`node scripts/gen-legal-texts.js`가 남은 개수를 출력).
   1. 서버: main 병합 → CodeBuild `stride-api` 기본 빌드(헬스 체크 경로가 `/health`로 바뀐다).
   2. 배포 확인: `<운영 API 주소>/health` → `{"status":"ok"}`, `<운영 API 주소>/legal/privacy`가 열리는지, `<운영 API 주소>/api`(API 문서)가 **열리지 않는지**.
   3. 앱: `eas build --platform ios --profile production` → `eas submit --platform ios --profile production`.
2. 운영 서버에 심사용 데모 계정을 만든다(아래 4절). 운영자(S) 계정과 따로 만든다.
3. 외부 그룹을 만든다(4절). 「Stride dev testers」가 내부 그룹이면 그대로 두고 외부 그룹을 새로 만든다.

`<운영 API 주소>`는 `apps/mobile/eas.json`의 production `EXPO_PUBLIC_API_URL`과 같다.

## 1. Test Information (테스트 정보)

| 항목 | 값 |
|---|---|
| Beta App Description | 아래 2절 |
| Feedback Email | stride.plus1@gmail.com |
| Marketing URL | 비움(선택 항목) |
| Privacy Policy URL | `<운영 API 주소>/legal/privacy` |

## 2. Beta App Description (베타 설명)

> Stride+는 러닝 경로를 지도에 남기고, 같은 동네 러너들의 길을 발견하는 러닝 기록 앱입니다.
>
> - 러닝을 기록하면 GPS로 경로·거리·페이스를 계산합니다. 러닝 중 화면이 꺼져도 경로를 이어서 기록하기 위해 백그라운드 위치를 사용합니다(기록 중에만).
> - 저장한 러닝은 지도와 프로필에 공개됩니다. 다른 사람에게는 경로의 출발·도착 100m를 잘라서 보여 줍니다.
> - 다른 사람의 러닝에 응원을 보낼 수 있고, 부적절한 러닝이나 사용자는 신고·차단할 수 있습니다.
> - 내 러닝은 러닝 상세 화면에서 하나씩 삭제할 수 있고, 설정에서 계정을 삭제할 수 있습니다.

## 3. What to Test (테스트할 것)

> 1. 가입: 만 14세 이상인지 확인하고, 약관 3개(이용약관·개인정보처리방침·위치기반서비스 이용약관)를 각각 열어 보고 동의한 뒤 가입해 주세요.
> 2. 위치 권한: 처음 지도를 열 때 나오는 위치 권한 요청에 응답해 주세요. 러닝을 기록할 때 「항상 허용」을 고르면 화면이 꺼져도 기록이 이어집니다.
> 3. 기록: 집이 아닌 곳에서 출발해 5분 이상 달리거나 걸은 뒤 종료하고, 저장 전 결과 화면의 공개 안내를 읽고 저장해 주세요.
> 4. 지도: 저장한 러닝이 지도와 프로필에 보이는지, 다른 사람 러닝에 응원을 보낼 수 있는지 확인해 주세요.
> 5. 삭제: 내 러닝 하나를 상세 화면에서 삭제해 보고, 지도와 프로필에서 사라지는지 확인해 주세요.
> 6. 문제가 있으면 TestFlight 앱에서 스크린샷을 찍어 피드백을 보내 주세요.

## 4. Beta App Review Information (심사 정보)

| 항목 | 값 |
|---|---|
| Contact first/last name | `<담당자 이름>` |
| Phone | `<전화번호>` |
| Email | stride.plus1@gmail.com |
| Sign-in required | 예 |
| User name | `<데모 계정 이메일>` |
| Password | `<데모 계정 비밀번호>` — App Store Connect에만 입력 |

### Review Notes (심사 메모)

> This app records running routes with GPS and shares saved runs on a map.
>
> - Demo account: use the credentials above. The account already has a few saved runs.
> - Background location is used only while a run is being recorded, so the route continues when the screen is off.
> - Report / block: open any other user's run (tap a marker on the map, then the card), or another user's profile, and tap the "•••" button at the top right. The menu has "신고하기" (Report) and "차단하기" (Block). Blocked users can be unblocked in Settings → 차단한 사용자.
> - Delete: own runs can be deleted at the bottom of the run detail screen ("이 러닝 삭제"). The account can be deleted in Settings → 계정 삭제.
> - Terms, privacy policy and location-based service terms can be read in Settings → 약관 및 정책, and during sign-up. Sign-up requires confirming the user is 14 or older (Korean law); users under 14 cannot register.
> - Objectionable content: nicknames and course descriptions are filtered for banned words, and reports are reviewed by the operator.

- 「•••」 버튼은 UI 사전의 미트볼(Meatballs, 가로 점 세 개) 버튼이다. 위치(오른쪽 위)는 실기기에서 한 번 보고 확정한다.
- 데모 계정에 러닝 몇 개를 미리 저장해 둔다(심사자가 빈 지도만 보지 않게). 집이 아닌 곳에서 기록한다.

## 5. App Privacy (앱 개인정보 보호, App Store 제출 때 필요)

TestFlight 외부 테스트에는 필수가 아니지만 정식 제출 전에 채운다. 코드 기준(2026-12-14)이다.

| Apple 분류 | 항목 | 용도 | 사용자와 연결 | 추적 |
|---|---|---|---|---|
| Contact Info | Email Address | App Functionality(로그인) | 예 | 아니요 |
| Identifiers | User ID(닉네임·계정 ID) | App Functionality | 예 | 아니요 |
| Location | Precise Location(러닝 경로) | App Functionality | 예 | 아니요 |
| User Content | Photos(러닝 사진, 최대 3장) | App Functionality | 예 | 아니요 |
| User Content | Other User Content(코스 소개, 신고 사유) | App Functionality | 예 | 아니요 |

- 분석·광고·크래시 SDK가 없다(TestFlight 크래시 보고는 Apple이 수집).
- 「추적(Tracking)」 없음: 다른 회사 앱·웹 데이터와 연결하지 않는다.
- 사진의 위치 메타데이터: iOS에서는 사진을 품질 0.7로 다시 압축하면서 메타데이터가 빠지는 경로다(expo-image-picker 58 코드 기준, GIF 제외). 실기기에서 올린 사진 파일로 확인한다.

## 6. 외부 그룹 운영

- 처음 10명 → 20명 → 50명. 한 명씩 초대한다.
- 테스터에게 알릴 규칙: 집이 아닌 곳에서 출발, 문제는 TestFlight 피드백으로.
- 신고 확인 담당자를 정한다. 이용약관 제4조는 신고를 24시간 안에 처리한다고 약속한다.
- 외부 테스트를 시작한 날을 적어 둔다. 위치기반서비스사업 신고 기한(개시일부터 1개월)의 기준이 될 수 있다(`docs/legal/location-business-review.md`).
