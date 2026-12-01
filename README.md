# c2gnoEx 온라인 사진전

c2gnoEx 공개 페이지와 관리자 페이지가 같은 주소에서 동작합니다. 첫 실행에서 기존 전시 4개를 공개 상태로 가져옵니다.

- 공개 목록 `/`, 전시별 주소 `/exhibitions/{slug}`
- 전시 관리 주소는 로컬에서 `/admin/`, NAS에서 `ADMIN_PATH`에 설정한 경로입니다. 상태 확인 주소는 `/health`입니다.

## 전시 정적 미리보기

`index.html`을 브라우저에서 직접 열면 기존 전시 4개를 관람할 수 있습니다. 서버를 실행하면 공개 목록과 전시 상세는 SQLite의 현재 상태를 따릅니다.

## 로컬 실행

Python 3.12 이상과 Docker Compose를 사용합니다. 비밀번호 관리자에서 15자 이상의 비밀번호를 생성한 다음 `python3 -m backend.auth`에 입력해 해시를 만듭니다. 프로젝트에는 해시만 저장합니다. 관리자 계정 로그인에 10분 내 5번 실패하면 5분간 잠깁니다. 비밀번호 해시를 바꾸고 백엔드를 재시작하면 기존 세션이 만료됩니다. NAS용 HTTPS 배포에는 15자 이상의 별도 비밀번호가 필요합니다.

1. `.env.example`을 `.env`로 복사해 `ADMIN_PASSWORD_HASH`를 채웁니다.
2. 로컬 Compose의 `APP_ORIGIN`은 `http://127.0.0.1:8921`로 지정합니다. `PUID`와 `PGID`에는 각각 `id -u`, `id -g` 결과를 넣고, `mkdir -p data`로 데이터 폴더를 준비합니다.
3. `docker compose config --quiet`로 설정을 검사하고 `docker compose up -d --build`로 시작합니다. `http://127.0.0.1:8921/admin/`에서 로그인합니다.

Docker 없이 실행할 때는 가상환경에서 `python -m pip install -r backend/requirements.txt`를 실행합니다. `ADMIN_PASSWORD_HASH`와 필요시 `ADMIN_USERNAME`, `ARCHIVE_DATA_DIR`를 환경에 설정하고 `python -m uvicorn backend.main:app --no-proxy-headers --no-server-header`를 실행합니다. 기본 주소는 `http://127.0.0.1:8000`입니다. 환경 변수의 `APP_ORIGIN`은 실제 브라우저 주소와 일치해야 합니다.

## NAS 배포

1. 이 프로젝트를 NAS로 복사합니다. `.env`의 `APP_ORIGIN`에는 전시 전용 HTTPS 주소를, `ARCHIVE_DATA_DIR`에는 암호화된 NAS 볼륨 또는 공유 폴더에 있는 데이터 경로를 설정합니다. 현재 데이터를 이전한다면 백업 후 새 폴더로 복원합니다. 데이터 폴더는 `PUID`와 `PGID`가 쓸 수 있게 설정하고, 같은 NAS의 c2gno와 별도 폴더·계정을 사용합니다.
2. `.env`의 `ADMIN_PATH`에는 `/admin-` 뒤에 무작위 소문자·숫자 16~64자가 붙은 경로를 설정합니다. `openssl rand -hex 16`으로 접미사를 만들 수 있습니다. `ADMIN_ALLOWED_IPS`에는 관리자 또는 VPN의 IP·CIDR을 쉼표로 구분해 넣습니다. `ARCHIVE_TRUSTED_PROXY`에는 컨테이너의 Nginx가 NAS 프록시 연결에서 실제로 보는 단일 IP를 지정합니다. Docker의 포트 전달 방식에 따라 이 IP는 NAS 프록시 자체 주소와 다를 수 있습니다.
3. `.env`의 `ARCHIVE_TLS_DIR`를 인증서 디렉터리의 절대 경로로 지정합니다. 이 폴더에 내부 CA 인증서 `ca.crt`, `DNS:backend` SAN을 포함한 `backend.crt`와 `backend.key`, NAS 프록시가 접속하는 이름이나 IP를 SAN에 포함한 `nginx.crt`와 `nginx.key`를 넣습니다. 예를 들어 프록시가 `127.0.0.1`로 접속하면 Nginx 인증서에 `IP:127.0.0.1`이 있어야 합니다. 백엔드 개인키는 `PUID`만 읽을 수 있게 설정합니다. CA 개인키는 별도로 보관합니다.
4. `docker compose -f compose.yaml -f compose.nas.yaml config --quiet`와 `docker compose -f compose.yaml -f compose.nas.yaml up -d --build`를 실행합니다. NAS 프록시의 업스트림은 `https://127.0.0.1:8921`이며 `ARCHIVE_PORT`로 포트를 바꿀 수 있습니다. 업스트림 검증용으로 내부 CA 인증서를 신뢰하도록 설정합니다. Nginx도 같은 CA로 백엔드 인증서를 검증합니다.
5. NAS 프록시에 공개 도메인의 인증서를 설정하고, HTTP를 HTTPS로 리디렉션하며 TLS 1.2 이상만 허용합니다. 프록시는 외부 요청의 `X-Real-IP`와 `X-Forwarded-Proto`를 덮어쓰고 각각 확인한 방문자 IP와 접속 프로토콜을 전달해야 합니다. 업로드 본문 제한은 20 MiB 이상으로 설정합니다. 배포 후 `/health`, 관리자의 로그인 화면, 허용 목록에 없는 IP에서 관리자 주소가 `404`로 응답하는지 확인합니다.

## 전시 배치

전시실에서 프리셋을 고르면 데스크톱·모바일 배치가 작품 블록으로 표시됩니다. 블록의 `+`를 누르거나 사진을 끌어다 놓아 업로드합니다. 자유 배치에서는 작품·명판을 드래그하거나 퍼센트 좌표를 입력합니다. 모바일은 자동 배치가 기본이며 `모바일 직접 편집`을 누르면 별도 좌표를 저장합니다. 관람 동선에서는 단계의 손잡이를 끌어서 순서를 바꾸고, 각 단계의 표시 여부를 설정합니다.

저장하기 전에도 `전시실 미리보기` 또는 `미리보기`에서 관람 화면을 확인할 수 있습니다. 새 전시는 초안으로 저장한 뒤 공개합니다. 공개 전시는 변경 저장 즉시 반영되며, 공개 주소는 첫 공개 이후 고정됩니다. 사진은 JPEG·PNG 단일 프레임, 파일당 20 MiB 및 5천만 픽셀까지 올릴 수 있습니다.

## 백업과 복원

관리자로 로그인한 뒤 상단 메뉴에서 `백업 및 복원`을 엽니다. `백업 파일 다운로드`를 누르면 저장된 공개·비공개 전시와 등록된 사진이 담긴 `.tar.gz` 파일을 받을 수 있습니다. 백업 파일은 암호화된 위치에 보관합니다.

복원하려면 백업 파일을 선택하고 `백업에서 복원`을 누릅니다. 서버가 파일을 검사한 뒤 현재 전시와 사진을 백업 시점의 내용으로 교체합니다. 복원이 성공하면 기존 관리자 세션이 만료되므로 다시 로그인합니다. 서버에 설정된 관리자 계정으로 로그인합니다.

관리자 화면은 압축 파일 1 GiB, 압축 해제 후 2 GiB까지 지원합니다. NAS에서 앞단 프록시를 사용하는 경우 `/api/admin/restore`의 요청 본문 제한을 1 GiB로, 백업·복원 경로의 응답 대기 시간을 최대 15분으로 설정합니다. 더 큰 백업이나 서버 간 이전에는 아래 명령을 사용합니다.

### 서버에서 백업과 복원

사진전 서비스를 잠시 중지한 뒤 DB와 모든 등록 사진을 하나의 압축 파일로 백업합니다. 백업에는 전시 메타데이터와 사진이 포함되므로 암호화된 위치에 둡니다. `.env`는 별도의 안전한 위치에 보관합니다. NAS에서 서비스를 중지하거나 다시 실행할 때는 `-f compose.yaml -f compose.nas.yaml`을 함께 지정합니다.

```sh
docker compose stop
python3 -m backend.backup backup /path/to/c2gnoex-data /path/to/backups/c2gnoex.tar.gz
docker compose up -d
```

복원은 비어 있는 새 경로를 사용합니다. 복원이 성공하면 `.env`의 데이터 경로를 해당 위치로 바꾸고 NAS 사용자의 소유권을 맞춘 뒤 Compose를 다시 실행합니다. 이전 폴더는 전시와 사진을 확인할 때까지 보관합니다.

```sh
docker compose stop
python3 -m backend.backup restore /path/to/backups/c2gnoex.tar.gz /path/to/c2gnoex-restored
```

## 테스트

가상환경에 백엔드 의존성과 `httpx`를 설치하고 `python -m unittest discover -s tests`를 실행합니다. 테스트는 임시 데이터와 테스트용 관리자 계정을 사용합니다.
