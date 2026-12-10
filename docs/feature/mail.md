# 사내 메일 (이름@posmos.net) — 테스트

전산 안에서 회사 도메인 메일을 실제로 주고받는다. 메일 서버를 직접 두지 않고 Resend가 발송·수신을 맡는다.

```
보내기  전산 /mail → 서버 액션 → Resend API → 상대방
받기    상대방 → posmos.net MX(Resend) → 웹훅 POST /api/mail/inbound → mail_messages
```

## 결정 사항

| 항목            | 결정                                                       | 이유                                                                                 |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 주소            | `아이디@posmos.net` (루트 도메인)                          | 사용자 선택. posmos.net에는 기존 MX가 없어 충돌 없음 (2026-12-10 확인, DNS는 가비아) |
| 메일 아이디     | 로그인 이메일과 별개로 마스터가 직원별로 새로 정함         | 전산에 등록된 로그인 이메일이 정리되지 않은 상태라 그대로 쓰지 않음                  |
| 화면 위치       | 전산 안 `/mail` (공통 메뉴 "사내 메일")                    | 사용자 요청. 로그인도 전산 계정 그대로                                               |
| DB              | 새 표 3개 + 새 저장소 1개만 추가, 기존 표는 변경 없음      | "현재 DB에는 문제가 생기지 않아야 함". 167 마이그레이션은 CREATE만 있음              |
| 저장 단위       | 사서함(계정)마다 한 행. 사내 여러 명에게 온 메일은 행 복제 | 읽음·별표·휴지통을 사람마다 따로 갖기 위해                                           |
| 중복 수신       | `(account_id, resend_email_id)` 유니크                     | 웹훅은 재전송될 수 있음                                                              |
| 첨부(받기)      | 15MB 이하만 `mail-attachments` 저장소에 보관               | Resend 첨부 주소는 1시간 뒤 만료. 큰 파일은 이름만 남김                              |
| 첨부(보내기)    | 합계 3.5MB                                                 | 서버 액션 요청 한도. Vercel 함수 요청 본문이 4.5MB까지라 `bodySizeLimit: "4mb"`      |
| HTML 본문 표시  | `<iframe sandbox="">` 안에서만                             | 외부 메일의 스크립트·폼이 전산 권한으로 실행되지 않게                                |
| 권한            | 조회는 RLS(본인 사서함만), 쓰기는 서버 액션에서 계정 확인  | admin 클라이언트는 RLS를 우회하므로 모든 쓰기를 `account_id = 내 계정`으로 묶음      |
| 주소 관리       | 마스터만 (`/mail?tab=accounts`)                            | 주소 발급·중지·직원 연결                                                             |
| 웹훅 인증       | Svix 서명(HMAC-SHA256) 직접 검증, 5분 넘은 요청 거절       | 패키지 추가 없이. `svix-id.svix-timestamp.본문`                                      |
| 등록 안 된 주소 | 버림                                                       | 테스트 단계. 나중에 catch-all이 필요하면 다시 결정                                   |

## 한도 (Resend Free)

- 하루 100통, 한 달 3,000통. **보낸 메일과 받은 메일을 합쳐서** 센다
- 사내끼리 보내도 posmos.net MX를 거쳐 다시 들어오므로 2통으로 센다
- 넘으면 429. 실사용으로 넘어가면 Pro($20/월, 5만 통) 검토

## 설정 순서

1. Supabase SQL Editor에서 `supabase/167_mail.sql` 실행
2. Resend 가입 → Domains에 `posmos.net` 추가 → Enable Receiving 켜기
3. Resend가 보여 주는 DNS 값을 가비아 DNS에 추가 (DKIM TXT, send 서브도메인 SPF/MX, 루트 MX)
4. Resend Webhooks에 `https://pos-system-ten-phi.vercel.app/api/mail/inbound`, 이벤트 `email.received` 등록
5. Vercel 환경변수 `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` 추가 후 재배포
6. 전산 `/mail?tab=accounts`에서 직원별 주소 발급

키가 없으면 화면에 안내만 뜨고, 167이 적용되지 않으면 메일 화면만 안내가 뜬다. 다른 전산 화면에는 영향이 없다.

## 아직 안 하는 것

- 받은 메일 실시간 알림 (60초마다 새로고침)
- 서명, 서식 있는 메일 쓰기 (보내기는 텍스트만)
- 스팸 판정 (Resend가 주는 spf/dkim 결과는 아직 저장하지 않음)
- 오래된 첨부 정리
