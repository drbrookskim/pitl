# PITL — Planning in the Loop

기획을 실제로 생성하는 일은 **내 컴퓨터에서 돌아가는 로컬 서버**(`localhost:7878`)가 합니다. 서버가 꺼져 있으면 웹 화면에 아래 오류가 뜹니다.

> 로컬 PITL 서버(localhost:7878)에 연결되지 않았습니다.

## 준비물

- [Node.js](https://nodejs.org)
- [Claude Code](https://claude.com/claude-code) CLI (기본 엔진). 터미널에서 `claude`로 한 번 로그인해 두어야 합니다. 서버는 기획을 만들 때 기본적으로 `claude -p`를 호출합니다.
- **기타 로컬 AI CLI 연동 가능**: 로컬호스트(`localhost:7878`) 서버 구조이므로 `claude -p` 외에도 **Codex CLI**(`codex`)나 **Gemini / AGY(Antigravity)** 방식의 로컬 CLI·에이전트로도 엔진을 연결해 사용할 수 있습니다.
- git. 코드를 처음 받을 때만 필요합니다.

## 한 줄로 바로 실행 (`npx`)

별도로 저장소를 받지 않고 터미널에서 한 줄로 바로 실행하고 브라우저(`http://localhost:7878`)를 열 수 있습니다.

```bash
npx github:drbrookskim/pitl
```

> 브라우저를 자동으로 열지 않으려면 `npx github:drbrookskim/pitl --no-open`을 쓰세요.

## 빠른 실행 (더블클릭)

| OS | 파일 | 실행 방법 |
| --- | --- | --- |
| macOS | `start.command` | Finder에서 더블클릭 |
| Windows | `start.cmd` | 탐색기에서 더블클릭 |

두 스크립트는 아래 순서로 같은 일을 합니다.

1. Node.js, npm과 로컬 AI CLI(`claude` / `codex` / `gemini` 중 하나)가 설치돼 있는지 확인합니다.
2. 스크립트가 저장소 폴더 안에 있으면 그 폴더를 씁니다. 스크립트만 따로 받았다면 옆에 `pitl` 폴더를 만들어 코드를 받습니다.
3. 첫 실행 때만 `npm install`로 패키지를 설치합니다.
4. `.env`가 없으면 `.env.example`을 복사해 만듭니다.
5. `npm start`로 서버를 켭니다.

서버를 쓰는 동안에는 열린 터미널 창을 닫지 마세요. 끄려면 `Ctrl+C`를 누릅니다.

> macOS에서 인터넷으로 받은 `start.command`를 처음 열면 "확인되지 않은 개발자" 경고가 뜰 수 있습니다. 파일을 우클릭한 뒤 **열기**를 누르세요.

## 직접 실행 (터미널)

```bash
git clone https://github.com/drbrookskim/pitl.git
cd pitl
npm install
cp .env.example .env    # 필요하면 값 수정
npm start
```

정상으로 켜지면 다음과 같이 출력됩니다.

```
[PITL Engine] Server is running on http://localhost:7878
[PITL Engine] Also accepting the web app from: https://drbrookskim.github.io
[PITL Engine] claude -p engine ready (...)
```

## 웹 화면과 연결하기

1. 서버를 켭니다.
2. https://drbrookskim.github.io/pitl/demo.html (또는 https://pitls.pages.dev/demo.html, http://localhost:7878) 에서 **다시 연결**을 누릅니다.
3. Chrome이 로컬 네트워크 접근을 물으면 **허용**을 누릅니다. 공개 사이트가 내 컴퓨터의 `localhost`에 접속하려면 이 허용이 필요합니다.

## 기록은 어디에 저장되나요

만든 기획서와 기록은 모두 이 컴퓨터의 `_workspace/history/` 폴더에만 JSON 파일로 저장됩니다. PITL은 기획서를 GitHub나 다른 서버에 올리지 않습니다. 기획 문서를 만들 때 아이디어와 앞 단계 문서가 내 컴퓨터에서 실행되는 로컬 AI CLI(기본 `claude -p`, 또는 설정에 따라 `codex` · `gemini(AGY)`)로 전달될 뿐입니다. 공유하려면 기획서 화면에서 HTML 문서·슬라이드로 내려받아 직접 보내세요.

`_workspace/`는 `.gitignore`에 들어 있어 커밋되지 않습니다.

## `.env` 주요 설정

| 키 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `7878` | 서버 포트 |
| `ALLOWED_ORIGINS` | `https://drbrookskim.github.io,https://pitls.pages.dev` | 로컬 서버에 접속할 수 있는 웹 주소 |
| `PITL_ENGINE` | `auto` | 사용할 로컬 CLI 엔진 (`auto`, `claude`, `codex`, `gemini`). `auto`는 `claude → codex → gemini` 순으로 자동 선택 |
| `CLAUDE_BIN` / `CODEX_BIN` / `GEMINI_BIN` | 비어 있음 | 각 CLI 실행 파일 경로 (PATH에 없을 때만 지정) |
| `CLAUDE_MODEL` / `CODEX_MODEL` / `GEMINI_MODEL` | 비어 있음 | 각 엔진별 모델 지정 |
| `LLM_TIMEOUT_MS` | `600000` | 1회 생성 최대 대기 시간(ms, `CLAUDE_TIMEOUT_MS` 호환) |
| `PITL_KO_STYLE` | `on` | 한국어 문장 규칙(`prompts/ko-writing-style.md`)을 생성 요청에 붙입니다. `off`로 끕니다. |

`.env`는 커밋하지 마세요. 값을 바꾼 뒤에는 서버를 다시 켜야 적용됩니다.

## 문제 해결

| 증상 | 해결 |
| --- | --- |
| 웹 화면에 "연결되지 않았습니다"가 뜸 | 서버가 켜져 있는지 확인한 뒤 **다시 연결**을 누르세요. |
| "포트 7878에서 이미 서버가 실행 중" | 이미 켜져 있습니다. 웹 화면에서 **다시 연결**만 누르면 됩니다. |
| 기획 생성이 실패함 | 터미널에서 `claude`를 실행해 로그인 상태를 확인하세요. |
| 다른 주소에서 띄운 웹 화면이 연결되지 않음 | `.env`의 `ALLOWED_ORIGINS`에 그 주소를 추가하고 서버를 다시 켜세요. |

## 라이선스

[MIT](LICENSE)
