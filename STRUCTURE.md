# 코드 구조 규칙

## 1. 공개 URL·API 경로 (변경 금지)
nginx(`infra/nginx.conf`), 테스트, 외부 북마크가 의존하므로 경로는 고정입니다.

| 구분 | 경로 |
|---|---|
| 페이지 | `/`, `/exhibitions/{slug}`, `{ADMIN_PATH}/`, `{ADMIN_PATH}/preview/draft`, `{ADMIN_PATH}/preview/{key}` |
| 공개 API | `/api/exhibitions`, `/api/exhibitions/{slug}` |
| 관리자 API | `/api/admin/{csrf, session, exhibitions[/{key}[/preview]], exhibitions/preview, media[/{key}/status], backup, restore}` |
| 미디어 | `/media/{key}/{variant}` (`/media/originals/*` 는 차단) |
| 정적 파일 | `/js/**`, `/css/**`, `{ADMIN_PATH}/**` |

규칙: 리소스는 복수형 명사, 관리자 기능은 `/api/admin/` 아래, 하위 동작은 `/{key}/{동작}`.

## 2. 디렉토리
```
js/                 공개 사이트 (classic script, IIFE → window.X 전역)
  shared/           공개 사이트 + 관리자 공용 (theme, layout, placard)
  common/           공개 사이트 내 여러 기능이 쓰는 도우미 (art-fallback, view-utils)
  data/             데이터 로딩 (exhibition-store)
  archive/          1단계: 포스터 목록
  gallery/          2단계: 전시장 (gallery, lighting, placard-zoom, entrance)
  main.js           진입점 (마지막에 로드)
css/
  shared/           공개 사이트 + 관리자 공용
  site/content/     자주 바뀌는 콘텐츠 UI (포스터, 제목 벽, 레이아웃, 명판 …)
  site/shell/       잘 바뀌지 않는 틀 (토큰, 기본, 전시장 셸, 조명, 반응형 …)
admin/              관리자 SPA (ES module, 평면 구조)
  app.js            화면 조립·상태 (섹션 주석으로 구분)
  constants.js      라벨·한도·메시지 이름 (백엔드와 값 동기화)
  dom.js toast.js format.js api-errors.js validation.js layout-editor.js tour-order.js
  css/content/      대시보드·에디터 화면
  css/shell/        토큰·리셋·프레임·공용 컨트롤
backend/
  main.py           create_app(): 앱·미들웨어·의존성·정적 마운트
  config.py         Settings, 상수, 공용 메시지
  context.py        라우트 등록 함수에 넘기는 AppContext
  security.py       IP·CSRF·세션·보안 헤더·로그인 제한
  uploads.py        업로드 스트리밍
  routes/           register_*_routes(app, ctx) — 기능별 라우트
  store.py storage.py schema.py backup.py live_archive.py image_worker.py auth.py
```

## 3. 순서가 곧 동작인 곳 (재정렬 금지)
- **CSS 파일 번호** = cascade 순서. `index.html`, `admin/index.html`의 `<link>` 순서를 번호 순으로 유지하세요.
  새 규칙은 해당 번호 파일 안에 넣고, 반응형 덮어쓰기는 `16-responsive.css`/`24-responsive.css`에 둡니다.
- **`index.html` 스크립트 순서**: 뒤 파일이 앞 파일의 `window.X`를 사용합니다. `view-utils.js`는 모든 기능 스크립트보다 앞에 있어야 합니다.
- **`backend/main.py`의 `register_*_routes` 호출 순서** = 라우트 매칭 순서. 정적 마운트와 관리자 리다이렉트는 항상 마지막입니다.

## 4. 이름 규칙
- 파일: kebab-case (`poster-stack.js`), CSS는 `NN-기능.css`.
- 공개 사이트 전역: PascalCase 한 개 (`window.GalleryLayout`, `window.ViewUtils`).
- 백엔드 라우트 모듈: `routes/<영역>.py` 와 `register_<영역>_routes`.
