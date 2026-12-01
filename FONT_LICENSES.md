# Font License & Exhibition Compliance Record (폰트 라이선스 및 사용 규제 안내)

본 온라인 사진전(`c2gnoEx`)에 적용된 모든 웹폰트는 **SIL Open Font License 1.1 (OFL-1.1)** 을 따르는 오픈소스 서체입니다. 상업적·비상업적 전시, 웹 임베딩, 전시 도록 및 월 그래픽(시트지) 출력, 영상·홍보물 제작 등 전시 기획 및 운영 전반에 별도 유료 라이선스 구매 없이 합법적으로 사용할 수 있습니다.

---

## 1. 적용 폰트 목록 (Applied Font Stack)

| 역할 (Role) | CSS 변수 | 서체명 (Font Family) | 제작자 / 파운드리 | 라이선스 | 로드 소스 (CDN) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 전시 대형 타이틀 / 영문 디스플레이 | `--font-display` | **Archivo** (500, 600, 700) | Omnibus-Type | SIL OFL 1.1 | Google Fonts |
| 국·영문 본문 / UI / 벽면 캡션 | `--font-sans` | **Pretendard Variable** (v1.3.9) | 길형진 (Kil Hyung-jin) | SIL OFL 1.1 | jsDelivr (Dynamic Subset) |
| 영문 세리프 / 이탤릭 부제 | `--font-serif` | **Cormorant Garamond** (400, 500, Italic) | Catharsis Fonts | SIL OFL 1.1 | Google Fonts |
| 국문 명조 / 작가 인용문·전시 부제 | `--font-serif` | **Noto Serif KR** (400, 500) | Google & Adobe | SIL OFL 1.1 | Google Fonts |
| 작품 번호 / EXIF / 아카이브 인덱스 | `--font-mono` | **IBM Plex Mono** (400, 500) | IBM | SIL OFL 1.1 | Google Fonts |

---

## 2. 전시 사용 범위별 규제 준수 여부 (SIL OFL 1.1)

| 사용 용도 | 허용 여부 | 비고 |
| :--- | :---: | :--- |
| **웹/모바일 온라인 전시 임베딩** (`@font-face` / CDN) | 허용 | 별도 트래픽(PV) 제한이나 도메인 등록 절차 없음 |
| **전시장 월 레터링 / 시트지 / 포스터 / 도록 인쇄** | 허용 | 비상업·상업 전시(티켓 유료 판매·굿즈 제작 포함) 모두 가능 |
| **전시 BI/CI, 타이틀 로고타입 제작** | 허용 | 수정·변형 후 아트워크 형태로 사용 가능 |
| **전시 홍보 영상 / 유튜브·SNS 송출** | 허용 | 자막 및 모션 그래픽 임베딩 제한 없음 |
| **수정 및 재배포** | 조건부 허용 | 수정 시 기존 저작권 고지 및 OFL-1.1 라이선스 유지 필요 |

### 주의 사항 (SIL OFL 1.1 표준 제한 2가지)
1. **폰트 파일 단독 재판매 금지**: 폰트 파일(`.woff2`, `.ttf` 등) 자체를 유료로 판매할 수 없습니다. (전시 콘텐츠·디자인 결과물에 사용하는 것은 제한 없음)
2. **예약 폰트명(Reserved Font Name) 사용 제한**: 서체 원본을 직접 개조(파생 폰트 제작)해 배포하는 경우, 원저작권자의 예약 폰트명을 그대로 사용할 수 없습니다.

---

## 3. 오프라인 전시장 키오스크 / 개인정보(GDPR) 대응 안내

- 현재 설정은 Google Fonts 및 jsDelivr CDN을 통해 필요한 글리프만 경량 로드합니다.
- 인터넷 연결이 차단된 **전시장 내 오프라인 키오스크** 환경이나, 방문자 IP의 외부 CDN 전송을 엄격히 제한해야 하는 **기관 보안·개인정보(GDPR) 규정** 환경에서는 위 5개 서체의 `.woff2` 파일을 로컬 `assets/fonts/` 경로에 직접 호스팅(Self-hosting)하여 동일한 SIL OFL 1.1 라이선스 하에 무수정으로 운영할 수 있습니다.
