# claude-launcher 개발 메모

Windows용 Electron 앱. 폴더별 모델·effort로 Claude Code를 연다. 메인(Claude 구독) + 작업자(GLM) 분담.

## 구조
- `src/main.js` Electron 메인(IPC, 업데이트), `src/preload.js` 렌더러용 좁은 API
- `src/renderer/` 빌드 도구 없는 HTML/CSS/JS. `terminal.js`는 런처 안 터미널(xterm.js 탭)
- `src/core/ptyhost.js` 런처 안 터미널의 의사 터미널 세션 관리(@lydell/node-pty = 미리 빌드된 node-pty, 컴파일 불필요)
- `src/core/tiers.js` 난이도 등급 배정표(t1–t4 기본값·프리셋·정규화). 모델 id가 `glm`으로 시작하면 z.ai 작업자(glm-delegate의 `tier:` 명세), 아니면 Claude 하위 모델(Agent 도구). 분담 세션에서 start-session이 `renderTierBrief`로 배정표를 `--append-system-prompt`(채팅은 SDK `systemPrompt.append`)에 넣고 `GLM_TIERS` 환경변수로 glm-run에 알린다. `worker`는 GLM만(비상구) 모드 전용
- `src/core/remote.js` 원격(SSH) 프로젝트의 ssh 인자·payload·원격 준비(prepareOpen)
- `runtime/remote-apply.cjs` 원격 node가 표준 입력으로 받아 실행하는 설치·점검 스크립트(의존성 없는 단일 파일)
- asar를 끈 이유: node-pty의 워커 스크립트·보조 실행 파일을 실제 파일 경로로 두기 위해. `build/installer.nsh`는 예전 버전의 app.asar를 지운다
- `src/core/` Electron 없이 도는 순수 Node 모듈(테스트 대상). 로직은 여기에 둔다
- `runtime/start-session.mjs` Windows Terminal 탭에서 실행되는 세션 시작기(앱이 `%APPDATA%\claude-launcher\runtime`에 복사)
- `skills/glm-delegate/` GLM 위임 스킬(앱이 `~/.claude/skills`에 복사). `scripts/glm-run.mjs`는 의존성 없는 단일 파일
- 작업자 프롬프트 문안은 glm-run.mjs의 RULES_EDIT/RULES_SCAN/buildPrompt에 있다. 작업자를 더 깊게 일하게 하려면 여기를 고친다
- `src/renderer/workspace.js` 작업 공간(지난 대화 사이드바·위임 현황/조직도 패널), `src/renderer/chat.js` 채팅 화면, `src/renderer/lib/` DOM 없는 순수 함수(마크다운 렌더러 등, 테스트 대상)
- `src/core/chat.js` 채팅 세션 호스트(Agent SDK로 설치된 claude.exe를 화면 없이 구동), `src/core/history.js` 대화 기록(~/.claude/projects) 읽기, `src/core/runs.js` GLM 위임 기록(.glm/runs) 읽기, `src/core/bridge.js` 이들을 IPC로 잇는 로직
- `src/core/room.js` 대화방 상태 기계(문제 하나를 채팅 참가자 a·b가 번갈아 발언하며 해결, 합의·라운드 상한·pause/stop·권한 라우팅, 참가자는 새 세션 또는 지난 대화(분기 복사 기본)). bridge가 `room:open·send·pause·resume·stop·close·respond·list` IPC 채널과 `room:event`로 연결하고, 화면은 `src/renderer/room.js`
- `runtime/studio.mjs` 게임 스튜디오 조직도 도구(폴더의 `.studio/org.json` → `.claude/agents`·`.studio/roles`·CLAUDE.md 구간 생성). 폴더별 확장 옵션 `ext.studio`가 켜진 폴더를 열 때 start-session이 심는다. 기본 조직도는 `runtime/studio-org.default.json`
- 위임 명세의 `persona: <역할 id>`는 조직도의 GLM 역할 지침·모델·effort를 작업자에 적용한다(glm-run.mjs)
- 작업 공간 규칙: 왼쪽 콤보(#ws-project) = 활성 탭의 폴더(workspace.js setProject↔setActive 양방향). 위임 현황·조직도는 가운데 서랍 `#ws-drawer`, 우측 패널은 플래너(`src/renderer/planner.js`)
- 플래너: `src/core/planner.js`(할 일·메모, `<런처홈>/planner.json`) · `src/core/ical.js`(구글 캘린더 비공개 iCal 읽기, 주소는 `calendar-ics.dpapi`) · `src/core/planner-host.js`(IPC 로직·마감 알림). 캘린더 등록은 사용자의 Claude 구독으로만(headless haiku + claude.ai Google Calendar 커넥터, `subscriptionEnv`로 API 키·GLM env 제거). API 키·GLM·Google OAuth를 쓰지 않는다
- `catalog.json` 모델·effort 목록. 설치된 앱이 main 브랜치의 이 파일을 받아 갱신한다

## 규칙
- 테스트: `npm test` (node:test). 새 로직은 core/runtime/skills에 두고 테스트를 붙인다
- 비밀값을 코드·카탈로그·세션 파일에 넣지 않는다(저장소 공개 전제). z.ai 키는 DPAPI 파일(zai-key.dpapi)에만 둔다
- z.ai 키는 원격으로 보낼 때 표준 입력으로만 전달하고 명령줄·로그에 넣지 않는다. 원격에는 `zai-key.txt`(`plain:`)로 저장된다
- 사용자 설정(`%APPDATA%\claude-launcher\config.json`) 형식을 바꿀 때는 `config.normalize`가 옛 형식도 받아들이게 한다

## 배포
- 모델 목록만 바뀔 때: `catalog.json` 수정 + `version` 1 올림 → main에 푸시. 앱 재배포는 필요 없다
- 앱·스킬 변경: 커밋 → `npm run release:local -- X.Y.Z`. 이 PC에서 테스트 → 빌드 → 태그 → 푸시 → 릴리스 업로드 → 파일 3개 확인까지 하고, 설치된 앱이 스스로 업데이트한다. `--dry-run`은 빌드까지만 한다(`scripts/release-local.mjs`)
- GitHub Actions(`.github/workflows/release.yml`)는 같은 절차의 예비 수단이다. 2026-11-26 기준 GitHub 계정이 결제 문제로 잠겨 Actions가 시작되지 않는다. 잠금이 풀리면 태그 푸시 때 워크플로도 돌아 같은 릴리스에 파일을 덮어쓴다
- package.json의 version은 올리지 않는다. 버전은 태그가 정하고 빌드할 때만 잠깐 넣는다
- 릴리스 파일(exe·blockmap·latest.yml)은 gh CLI로 올린다. electron-builder의 `--publish always`는 릴리스를 두 번 만들고 파일을 빠뜨린 적이 있어 쓰지 않는다
- 배포 스크립트가 마지막에 파일 3개를 확인한다. 손으로 볼 때는 `gh release view vX.Y.Z --json assets`. latest.yml이 없으면 설치된 앱이 업데이트를 못 본다
