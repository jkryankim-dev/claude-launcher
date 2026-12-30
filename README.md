# Claude 런처

폴더마다 메인(Claude 구독) 모델·effort와 **난이도 등급 배정표**를 정해 두고, 클릭하면 그 설정으로 Windows Terminal에서 Claude Code를 여는 Windows 앱입니다. 메인 세션(Fable 등)은 설계와 리뷰를 맡고, 일을 받으면 등급(1 단순 / 2 일반 / 3 판단 / 4 심층)을 정해 표대로 GLM 작업자(z.ai) 또는 Claude 하위 모델(sonnet·opus 등)에게 맡깁니다.

- 폴더별 기본값: 모드(분담 / Claude만 / GLM만(비상구)), 메인 모델·effort, 등급 배정표(등급 4개 · 프리셋 절약/균형/품질), 열기 방식(런처 안 / 터미널 탭 / 새 창 / VS Code)
- **일상 대화**: 코딩이 아닌 질문·글쓰기·번역·조사를 돕는 개인 비서 대화를 폴더와 상관없이 바로 시작
- 런처 안 터미널: 런처 창의 탭에서 바로 Claude Code를 쓰고, 여러 폴더를 탭으로 오가며 작업
- 여러 폴더를 골라 Windows Terminal 한 창에 분할로 열기 (최대 2×2, 그 이상은 같은 창의 새 탭)
- 필수 프로그램 설치: 개발 도구가 없는 새 PC에서 첫 실행 화면의 **빠진 것 모두 설치**로 Claude Code·Node.js·Git·Windows Terminal을 직접 설치
- 앱과 위임 스킬은 GitHub 릴리스에서 스스로 업데이트하고, 모델·effort 목록은 [업데이트 확인]으로 갱신
- z.ai 키는 Windows 계정으로 암호화(DPAPI)해 저장하고, 세션을 열 때만 꺼내 씀. 키가 없어도 Claude 구독만으로 모든 기능이 돌아갑니다 (GLM 등급은 Claude 하위 모델로 대체)

## 처음 설치 (한 번만)

준비물: Windows 11과 **Claude Pro 이상 요금제**(무료 요금제는 Claude Code를 쓸 수 없음). Node.js·Git·Windows Terminal·Claude Code는 런처가 스스로 설치하므로 미리 깔 필요가 없고, z.ai GLM Coding Plan 키는 **선택 — GLM 작업자를 함께 쓸 때만** 넣습니다. 아래 1–3번(저장소 만들기)은 앱을 처음 배포하는 개발자만 합니다.

1. GitHub에 새 저장소를 만듭니다. 예: `claude-launcher`. 비밀값이 들어가지 않으므로 공개 저장소를 권장합니다.
2. 이 폴더를 `C:\dev\claude-launcher`에 풀고 저장소에 올립니다.
   ```powershell
   cd C:\dev\claude-launcher
   git init
   git add -A
   git commit -m "v1.0.0"
   git branch -M main
   git remote add origin https://github.com/<계정>/claude-launcher.git
   git push -u origin main
   ```
3. 버전 태그를 올립니다. GitHub Actions가 Windows에서 테스트한 뒤 설치 파일을 만들어 릴리스합니다(5–10분).
   ```powershell
   git tag v1.0.0
   git push origin v1.0.0
   ```
4. 저장소의 Releases에서 `Claude-Launcher-Setup-1.0.0.exe`를 받아 실행합니다. 서명하지 않은 개인 앱이라 Windows SmartScreen 경고가 뜨면 **추가 정보 → 실행**을 누릅니다.
5. 첫 실행 화면의 환경 점검에서 빠진 것이 있으면 **빠진 것 모두 설치**를 누릅니다(Node.js와 Git은 설치 중 Windows가 허용 여부를 물을 수 있습니다). 이어서 **Claude 로그인**으로 로그인 창을 열어 본인 Claude 계정으로 로그인합니다.
6. **일상 대화**를 열어 보거나 **폴더 추가**를 누르거나 폴더를 창에 끌어다 놓습니다.
7. z.ai 키를 넣었다면 설정 → **위임 연결 점검**으로 GLM 연결을 확인합니다. `✅ 준비 완료`가 나오면 끝입니다.

설치한 뒤로는 새 버전이 나오면 앱이 스스로 받아 둡니다. 배너의 **재시작해서 적용**을 누르거나 다음 실행 때 적용됩니다.

## 쓰는 법

| 모드 | 열리는 세션 | 위임 |
|---|---|---|
| 분담 | 메인 모델로 여는 Claude 구독 세션 (예: `claude --model fable --effort high`). 시작할 때 등급 배정표가 시스템 프롬프트에 들어간다 | 등급별로 맡김: 모델이 `glm`으로 시작하는 등급은 glm-delegate 스킬(GLM 작업자), 그 밖은 Agent 도구(Claude 하위 모델) |
| Claude만 | Claude 구독 세션 | 하지 않음 |
| GLM만(비상구) | z.ai 엔드포인트에 연결한 세션 (설정 폴더 `~/.claude-glm`). 구독 한도가 바닥났을 때 쓴다 | 하지 않음 |

등급 배정표의 기본값은 1 단순 = glm-5.3-flash·low, 2 일반 = glm-5.3·max, 3 판단 = sonnet, 4 심층 = opus입니다. 프리셋은 절약(3등급도 GLM, 4등급 sonnet) · 균형(기본값) · 품질(1등급 haiku, 2등급 sonnet, 3·4등급 opus)이고, 등급마다 모델·effort를 직접 고를 수도 있습니다. 옛 설정의 작업자 모델은 2등급으로 옮겨집니다.

- 행의 **열기** 또는 행 더블클릭으로 엽니다. 열기 방식이 **런처 안**이면 런처 창 위쪽에 탭이 생기고 그 안에서 바로 작업합니다. 체크한 뒤 **선택한 폴더를 분할 창으로 열기**를 누르면 Windows Terminal 한 창에 나란히 열립니다.
- 런처 안 터미널에서는 Ctrl+Tab으로 탭을 바꿉니다. 글자를 선택한 뒤 Ctrl+C나 우클릭으로 복사하고, Ctrl+V나 우클릭으로 붙여넣습니다. Shift+Enter는 Claude 입력창의 줄바꿈입니다.
- 런처 창을 닫으면 그 안의 세션도 끝나므로 닫기 전에 확인 창이 뜹니다. 업데이트를 적용할 때도 같습니다.
- 모든 폴더의 열기 방식을 한 번에 바꾸려면 설정 → 새 폴더 기본값에서 열기 방식을 고르고 **이 열기 방식을 모든 폴더에 적용**을 누릅니다.
- 행 왼쪽 색은 모드 색이고, 열린 탭(런처 안, Windows Terminal)도 같은 색입니다.
- 분담 모드에서는 평소처럼 일을 시키면 됩니다. 메인 세션이 일의 등급을 정해 표대로 맡기고(1·2등급은 명세를 써서 GLM에, 3·4등급은 Agent 도구로 Claude 하위 모델에), 요약만 받아 리뷰합니다. 같은 등급에서 2번 실패하면 한 등급 올려 맡깁니다. 직접 지시하려면 "2등급으로 맡겨서 …"라고 말합니다.
- 위임 기록은 각 저장소의 `.glm/runs/`에 남고 커밋되지 않습니다. 되돌리기(`--rollback`)와 후속 지시(`--resume`)는 `skills/glm-delegate/SKILL.md`에 정리되어 있습니다.
- Claude Code가 끝나도 탭은 그 폴더의 PowerShell로 남습니다. 이어서 하려면 화면에 안내된 `claude --continue …`를 입력합니다. 설정에서 끌 수 있습니다.
- 행의 ⋯ 버튼에서 이름, 폴더, claude 추가 인자(예: `--permission-mode plan`), 순서를 바꿉니다.
- Claude 구독 세션(분담·Claude만)에서는 크롬 연동(Claude in Chrome)이 기본으로 켜집니다. 끄려면 추가 인자에 `--no-chrome`을 넣으세요. GLM만 세션과 원격(SSH) 세션에는 적용되지 않습니다.

## 일상 대화

코딩이 아닌 일상적인 일 — 질문에 답하기, 글 쓰기와 고치기, 번역, 요약, 자료 조사, 계획 세우기 — 을 돕는 개인 비서 대화입니다. 첫 화면의 **일상 대화** 버튼, 폴더 목록 맨 위의 일상 대화 행, 작업 공간의 새 대화 메뉴에서 시작합니다. 이미 열린 일상 대화 탭이 있으면 그 탭으로 돌아갑니다.

폴더 세션과 다른 점:

- **전용 폴더**: `%APPDATA%\claude-launcher\everyday`에서 돌아갑니다. "이 파일 저장해 줘" 같은 요청은 이 폴더에 저장됩니다.
- **코딩 지침 미사용**: 전역 `~/.claude/CLAUDE.md`, 위임 스킬, 난이도 배정표를 읽지 않고 일상용 지침만으로 돌아갑니다. 그래서 폴더 세션의 분담 규칙이 일상 대화에 섞이지 않습니다.
- **채팅 화면 전용**: 터미널이나 VS Code로 열 수 없고, 항상 런처 안 채팅 탭으로 열립니다. 설정은 모델·effort만 고를 수 있습니다.
- 대화 기록은 다른 세션과 같이 `~/.claude/projects`에 쌓이고, 작업 공간 왼쪽의 지난 대화에서 이어할 수 있습니다.

## 원격(SSH) 프로젝트

Windows 미니PC(예: 테일스케일로 묶은 홈서버)의 폴더를 로컬 런처에서 바로 열 수 있습니다. 세션은 SSH로 미니PC 안에서 돌고, 화면은 로컬 터미널(런처 안 탭 또는 Windows Terminal)에 뜹니다.

### 미니PC 준비 (한 번만)

1. **OpenSSH Server** 설치·실행: Windows 설정 → 선택적 기능, 또는 PowerShell 관리자에서 `Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0` 후 `Start-Service sshd`·`Set-Service sshd -StartupType Automatic`.
2. **Node.js 18 이상** 설치.
3. **Claude Code** 설치 뒤 미니PC에서 `claude`를 한 번 실행해 로그인해 둡니다.
4. 로컬 PC의 공개 키(`%USERPROFILE%\.ssh\id_ed25519.pub` 등)를 미니PC에 등록합니다. **미니PC 계정이 관리자면 `C:\ProgramData\ssh\administrators_authorized_keys` 파일에** 넣어야 합니다(일반 사용자 계정은 `%USERPROFILE%\.ssh\authorized_keys`).
5. 로컬 PC에 OpenSSH 클라이언트(ssh.exe)가 있어야 합니다. 없으면 Windows 설정 → 선택적 기능에서 설치하세요.

### 원격 폴더 추가

툴바의 **원격 폴더 추가**를 눌러 호스트·사용자(선택)·포트(선택, 기본 22)·원격 경로(예: `C:\dev\project`)를 넣습니다. 같은 테일스케일 네트워크면 호스트에 테일스케일 장치 이름(예: `mini-pc`)이나 IP를 그대로 씁니다. **연결 확인**으로 SSH·Node.js·Claude Code·git·폴더를 미리 점검할 수 있고, **찾아보기**로 미니PC의 폴더를 골라 담을 수 있습니다. **추가하고 계속**로 여러 폴더를 이어서 등록하세요.

처음 열 때 런처가 세션 시작기·위임 스킬·세션 설정·CLAUDE.md 분담 규칙을 미니PC에 자동으로 맞춰 둡니다(1–3초 걸리고, 그동안 버튼이 '연결 중…'으로 표시됩니다).

### 제한

- 원격 프로젝트는 탐색기 열기·VS Code 열기를 쓸 수 없습니다. 항상 터미널(런처 안 또는 터미널 탭)로 열립니다.
- SSH 연결이 끊기면 세션도 함께 끝납니다. 다시 열고 이어 작업하려면 미니PC 셸에서 `claude --continue`를 입력하세요.
- 분담·GLM만 모드에서 쓰는 z.ai 키는 미니PC에 `zai-key.txt` **평문 파일**로 저장됩니다. 로컬의 DPAPI 암호화와 다르니 미니PC 접근 권한 관리에 유의하세요.

## 업데이트와 패치

| 대상 | 방법 |
|---|---|
| 앱 + 위임 스킬 + 세션 시작기 | 버전 태그를 올리면 자동으로 빌드·배포되고, 설치된 앱이 스스로 받아 적용 |
| 모델·effort 목록 | `catalog.json`을 고치고 `version`을 1 올려 main에 푸시 → 앱의 [업데이트 확인]에 표시 → [적용]. 재설치 필요 없음 |
| Claude Code 본체 | 설정 → **Claude Code 업데이트** (본체도 원래 스스로 업데이트됨) |

- 패치 만드는 법: 이 저장소(`C:\dev\claude-launcher`)도 런처에 폴더로 등록해 두고, 열어서 "○○ 기능 추가하고 릴리스해줘"라고 시키면 됩니다. 저장소의 `CLAUDE.md`에 구조와 배포 규칙이 적혀 있습니다.
- Claude 쪽은 `fable`, `opus` 같은 별칭이 최신 모델을 따라가므로 목록을 거의 바꿀 일이 없습니다. 목록 변경은 주로 GLM 새 모델이나 새 effort 단계 때문입니다.
- 새 모델을 당장 써야 하면 설정 → **모델 직접 추가**로 이 PC에서 바로 쓸 수 있습니다.

## 저장 위치

| 위치 | 내용 |
|---|---|
| `%APPDATA%\claude-launcher\` | `config.json`(폴더 목록·기본값), `zai-key.dpapi`(암호화된 키), `runtime\`(세션 시작기), `sessions\`, `catalog.json`(받은 모델 목록), `planner.json`(할 일·메모) |
| `%APPDATA%\claude-launcher\everyday\` | 일상 대화의 작업 폴더(사용자가 저장을 요청한 파일이 여기에 생깁니다) |
| `%USERPROFILE%\.claude\skills\glm-delegate\` | 위임 스킬 |
| `%USERPROFILE%\.claude\CLAUDE.md` | 표시 주석 사이의 작업 배정 규칙만 관리. 처음 바꾸기 전 원본은 `CLAUDE.md.launcher-backup` |
| `%USERPROFILE%\.claude-glm\` | GLM만 모드 세션의 설정 |
| `%USERPROFILE%\.claude-glm-worker\` | 위임 작업자의 설정 |

## 문제 해결

- 열기를 눌러도 반응이 없으면 상단 점검 칩(누르면 상세가 열립니다)을 확인합니다. 빠진 프로그램은 그 자리에서 **설치** 단추로 설치할 수 있고, Windows Terminal이 없으면 기본 콘솔 창으로 열립니다.
- Fable이 실패하면 Claude Code가 2.1.255 이상인지 확인합니다 (설정 → Claude Code 업데이트).
- rate_limit(크레딧 없음) 오류가 나면 요금제에 없는 모델일 수 있습니다. 모델을 Sonnet으로 바꿔 보세요.
- 위임 연결 점검이 실패하면 메시지를 봅니다. 401은 키 오류, 429는 z.ai 한도입니다. effort 관련 400이 나오면 작업자 effort를 **기본**으로 바꿉니다.
- [업데이트 확인]이 실패하면 저장소 공개 여부를 확인합니다. 비공개라면 설정에 GitHub 토큰(Contents 읽기 권한)을 넣습니다.
- 첫 릴리스가 Windows 테스트에서 실패하면 Actions 로그를 확인해 고칩니다. 급하면 Actions → release → Run workflow에서 **테스트 건너뛰기**를 켜고 실행합니다.
- 로컬에서 직접 빌드하려면 `npm install` → `npm run dist` → `dist\`의 설치 파일을 씁니다. 이때는 `package.json`의 `repository`를 본인 저장소로 바꿔야 자동 업데이트가 동작합니다.

## 알아둘 점

- z.ai 키가 없으면 GLM 관련 화면(키·요금 칩, GLM만 모드, GLM 모델 선택)은 숨겨지거나 잠기고, 배정표에 GLM이 배정된 등급은 Claude 하위 모델로 돌아갑니다. 나중에 설정에서 키를 넣으면 살아납니다.
- 위임 작업의 코드는 z.ai로 전송됩니다. 비밀값이나 고객 개인정보가 든 파일은 명세의 scope에서 빼세요.
- z.ai는 평일 15–19시(KST)가 피크라 비피크보다 크레딧이 2배 듭니다. 상단 칩에 표시됩니다.
- GLM만 모드 세션은 설정 폴더가 달라서 전역 CLAUDE.md·MCP 설정이 구독 세션과 따로입니다.
- 위임 스킬을 쓰지 않으려면 설정에서 분담 규칙을 끄고 `%USERPROFILE%\.claude\skills\glm-delegate`를 지웁니다.
- 모델별 effort 목록은 `catalog.json`에서 조정합니다. 어떤 모델이 특정 effort를 거부하면 **기본**을 고르세요.
