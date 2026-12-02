// glm-run.mjs 통합 테스트 — 가짜 claude(test/fixtures/mock-claude.mjs)로 실제 git 저장소에서 실행한다.
import { test } from 'node:test';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RUN = path.join(ROOT, 'skills/glm-delegate/scripts/glm-run.mjs');
const MOCK = path.join(HERE, 'fixtures/mock-claude.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'glmtest-'));
const LHOME = path.join(TMP, 'launcher-home');
const CONF = path.join(TMP, 'worker-config');

function baseEnv(extra = {}) {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GLM_|ZAI_|ANTHROPIC_|CLAUDE|MOCK_)/i.test(k)) e[k] = v;
  return {
    ...e, GLM_CLAUDE_BIN: MOCK, ZAI_API_KEY: 'zai-test-key-1234', GLM_CONFIG_DIR: CONF, CLAUDE_LAUNCHER_HOME: LHOME,
    GLM_HEARTBEAT_SEC: '1', ANTHROPIC_API_KEY: 'sk-ant-SHOULD-NOT-LEAK', ANTHROPIC_BASE_URL: 'https://example.invalid',
    CLAUDECODE: '1', CLAUDE_CODE_EFFORT_LEVEL: 'max', GLM_WORKER_ENV_FOO_BAR: 'baz', ...extra,
  };
}
function run(args, cwd, extra = {}) {
  const r = spawnSync(process.execPath, [RUN, ...args], { cwd, encoding: 'utf8', env: baseEnv(extra), timeout: 180e3 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function write(dir, rel, s) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(TMP, 'repo-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'user.name', 't'); git(dir, 'config', 'core.autocrlf', 'false');
  const init = {
    'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n', 'src/app/api/[id]/route.ts': 'export async function GET() {}\n',
    'src/한글.ts': 'export const 한 = 1;\n', 'src/c.ts': 'export const c = 1;\n', 'README.md': '# t\n',
  };
  for (const [f, c] of Object.entries(init)) write(dir, f, c);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  write(dir, 'src/b.ts', 'export const b = 2; // 실행 전 미커밋 변경\n');
  write(dir, 'src/untracked.ts', 'export const u = 1;\n');
  return dir;
}
function files(dir) {
  const res = {};
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === '.glm') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else res[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return res;
}
const SPEC = `---
title: 테스트 편집
role: edit
scope:
  - src/**
  - "!src/c.ts"
verify:
  - node -e "process.exit(0)"
---
## 목표
각 파일 끝에 주석을 추가한다.
`;
function spec(dir, name = 't1.md', text = SPEC) { write(dir, `.glm/tasks/${name}`, text); return `.glm/tasks/${name}`; }
const readLog = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const promptOf = dir => {
  const ids = fs.readdirSync(path.join(dir, '.glm/runs'));
  assert.equal(ids.length, 1, '실행 기록이 1개여야 함');
  return fs.readFileSync(path.join(dir, '.glm/runs', ids[0], 'prompt.md'), 'utf8');
};

test('편집 실행: 요약·환경 격리·권한 설정·정확한 되돌리기', () => {
  const dir = makeRepo();
  const before = files(dir);
  const log = path.join(TMP, 'log1.json');
  const r = run([spec(dir)], dir, {
    MOCK_FILES: 'src/a.ts,src/b.ts,src/app/api/[id]/route.ts,src/한글.ts,+src/new/d.ts,src/untracked.ts,src/c.ts',
    MOCK_BASH_FILE: 'README.md', MOCK_LOG: log, MOCK_SID: 'sid-1111',
  });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /✅ 완료/);
  assert.match(r.out, /변경 8파일/);
  assert.match(r.out, /A src\/new\/d\.ts/);
  assert.match(r.out, /M src\/app\/api\/\[id\]\/route\.ts/);
  assert.match(r.out, /M src\/한글\.ts/);
  assert.match(r.out, /M src\/untracked\.ts/);
  assert.match(r.out, /범위 밖 변경 2개: README\.md, src\/c\.ts/);
  assert.match(r.out, /검증 ✅ PASS/);
  assert.match(r.out, /크레딧/);
  assert.match(r.out, /권한 거부 1건: Bash\(npm run build\)/);
  assert.match(r.out, /API 재시도 1회/);
  assert.match(r.out, /── 작업자 보고 ──\n## 결과/);

  const L = readLog(log);
  assert.equal(L.env.ANTHROPIC_API_KEY, undefined, 'Anthropic 키가 작업자로 새면 안 됨');
  assert.equal(L.env.ANTHROPIC_AUTH_TOKEN, 'zai-test-key-1234');
  assert.equal(L.env.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  assert.equal(L.env.CLAUDECODE, undefined);
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  assert.equal(L.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT, '1');
  assert.equal(L.env.GLM_WORKER, '1');
  assert.equal(L.env.CLAUDE_CONFIG_DIR, CONF);
  assert.equal(L.env.FOO_BAR, 'baz');
  assert.equal(L.env.ZAI_API_KEY, undefined);
  assert.ok(L.args.includes('dontAsk') && L.args.includes('stream-json'));
  assert.equal(L.args[L.args.indexOf('--max-turns') + 1], '200');
  assert.match(L.stdin, /\[작업 명세\] 테스트 편집/);
  assert.match(L.stdin, /\[작업 규칙\]/);
  assert.match(L.stdin, /수정 허용 범위\(이 밖은 수정 금지\): src\/\*\*, !src\/c\.ts/);

  const S = readLog(L.args[L.args.indexOf('--settings') + 1]);
  assert.equal(S.permissions.defaultMode, 'dontAsk');
  assert.ok(S.permissions.allow.includes('Bash(node -e "process.exit(0)")'));
  assert.ok(S.permissions.deny.includes('Skill'));
  assert.equal(S.env.ANTHROPIC_AUTH_TOKEN, undefined, '키는 설정 파일에 쓰지 않음');
  assert.match(fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8'), /^\/\.glm\/$/m);

  assert.match(run(['--status', 'latest'], dir).out, /✅ 완료/);
  assert.match(run(['--list'], dir).out, /최근 GLM 실행[\s\S]*테스트 편집/);

  const rb = run(['--rollback', 'latest'], dir);
  assert.equal(rb.code, 0, rb.out + rb.err);
  assert.match(rb.out, /삭제 1/);
  assert.deepEqual(files(dir), before, '미커밋 변경·미추적 파일까지 실행 전 그대로');
  assert.ok(!fs.existsSync(path.join(dir, 'src/new')), '빈 폴더 정리');
  assert.equal(run(['--rollback', 'latest'], dir).code, 2, '두 번 되돌리기 방지');
});

test('되돌리기: 실행 뒤 직접 고친 파일은 건너뛰고 --force면 복원', () => {
  const dir = makeRepo();
  const before = files(dir);
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts,src/b.ts' });
  assert.equal(r.code, 0, r.out + r.err);
  fs.appendFileSync(path.join(dir, 'src/a.ts'), '// 사용자가 직접 수정\n');
  const rb = run(['--rollback', 'latest'], dir);
  assert.equal(rb.code, 1);
  assert.match(rb.out, /건너뜀: src\/a\.ts \(실행 후 다시 수정됨/);
  assert.equal(files(dir)['src/b.ts'], before['src/b.ts']);
  const rb2 = run(['--rollback', 'latest', '--force'], dir);
  assert.equal(rb2.code, 0, rb2.out + rb2.err);
  assert.deepEqual(files(dir), before);
});

test('이어서(--resume): 같은 세션으로 후속 지시, 부모·자식 연결', () => {
  const dir = makeRepo();
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts', MOCK_SID: 'sid-parent' });
  assert.equal(r.code, 0, r.out + r.err);
  write(dir, '.glm/tasks/fix.md', '# 후속\nsrc/a.ts 주석을 한 줄 더 추가한다.\n');
  const log = path.join(TMP, 'log-resume.json');
  const r2 = run(['--resume', 'latest', '.glm/tasks/fix.md'], dir, { MOCK_FILES: 'src/a.ts', MOCK_LOG: log });
  assert.equal(r2.code, 0, r2.out + r2.err);
  const L = readLog(log);
  assert.equal(L.args[L.args.indexOf('--resume') + 1], 'sid-parent');
  assert.match(L.stdin, /\[후속 지시\]/);
  const ids = fs.readdirSync(path.join(dir, '.glm/runs')).sort();
  const [p, c] = ids.map(id => readLog(path.join(dir, '.glm/runs', id, 'meta.json')));
  assert.equal(c.parent, p.id);
  assert.deepEqual(p.children, [c.id]);
  assert.match(r2.out, /이어서: /);
  assert.equal(run(['--rollback', p.id], dir).code, 2, '후속 실행이 있으면 부모 먼저 되돌리기 거부');
});

test('안전장치: 재귀 위임·키 없음·위임 꺼짐', () => {
  const dir = makeRepo();
  const s = spec(dir);
  let r = run([s], dir, { GLM_WORKER: '1' });
  assert.equal(r.code, 2); assert.match(r.err, /다시 위임할 수 없습니다/);
  r = run([s], dir, { ZAI_API_KEY: '', CLAUDE_LAUNCHER_HOME: path.join(TMP, 'no-key-home') });
  assert.equal(r.code, 2); assert.match(r.err, /z\.ai API 키가 없습니다/);
  r = run([s], dir, { GLM_DELEGATE: 'off' });
  assert.equal(r.code, 2); assert.match(r.err, /위임이 꺼져/);
});

test('런처에 저장한 키 사용 (plain: 형식은 비Windows 개발용)', () => {
  const dir = makeRepo();
  const home = path.join(TMP, 'home-key');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'zai-key.dpapi'), 'plain:filekey-9999');
  const log = path.join(TMP, 'log-key.json');
  const r = run([spec(dir)], dir, { ZAI_API_KEY: '', CLAUDE_LAUNCHER_HOME: home, MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(readLog(log).env.ANTHROPIC_AUTH_TOKEN, 'filekey-9999');
  assert.match(r.out, /변경 없음/);
});

test('시간 제한: 작업자를 끝내고 시간 초과로 보고', () => {
  const dir = makeRepo();
  const t0 = Date.now();
  const r = run([spec(dir), '--timeout', '0.05'], dir, { MOCK_MODE: 'sleep' });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /⏱ 시간 초과/);
  assert.ok(Date.now() - t0 < 60e3);
});

test('--check: 설치·연결 점검', () => {
  const dir = makeRepo();
  const r = run(['--check'], dir, { MOCK_MODE: 'check' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Claude Code 2\.1\.260/);
  assert.match(r.out, /응답 "GLM_OK"/);
  assert.match(r.out, /준비 완료/);
});

test('git 저장소가 아닌 폴더에서도 동작', () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'plain-'));
  write(dir, 'x.txt', 'x\n');
  write(dir, 'spec.md', '# 단순 작업\nx.txt 끝에 한 줄 추가\n');
  const r = run(['spec.md'], dir, { MOCK_FILES: 'x.txt' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /git 저장소가 아니라/);
  assert.match(r.out, /git 비교 없이 도구 기록 기준/);
  assert.match(r.out, /\? x\.txt/);
});

test('오류 설명: 최대 턴·인증 실패', () => {
  const dir = makeRepo();
  let r = run([spec(dir)], dir, { MOCK_MODE: 'maxturns' });
  assert.equal(r.code, 1); assert.match(r.out, /최대 턴\(200\) 도달/);
  r = run([spec(dir)], dir, { MOCK_MODE: 'autherr' });
  assert.equal(r.code, 1); assert.match(r.out, /인증 실패\(401\)/);
});

test('조사(scan) 역할: 편집 도구 차단과 조사 규칙', () => {
  const dir = makeRepo();
  const log = path.join(TMP, 'log-scan.json');
  const r = run([spec(dir, 'scan.md', '---\nrole: scan\nscope: [src]\n---\n# 조사\n한글 문자열 위치 목록\n')], dir, { MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  const L = readLog(log);
  const S = readLog(L.args[L.args.indexOf('--settings') + 1]);
  assert.ok(S.permissions.deny.includes('Edit') && !S.permissions.allow.includes('Edit'));
  assert.match(L.stdin, /조사\(읽기 전용/);
});

test('작업자 프롬프트(edit): 심층 절차·보고서 절·범위 문구 포함', () => {
  const dir = makeRepo();
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts' });
  assert.equal(r.code, 0, r.out + r.err);
  const p = promptOf(dir);
  assert.match(p, /숙련된 코딩 작업자다/);
  assert.match(p, /자체 리뷰/);
  assert.match(p, /처리한 엣지 케이스/);
  assert.match(p, /## 테스트/);
  assert.match(p, /## 리스크·후속 제안/);
  assert.match(p, /수정 허용 범위\(이 밖은 수정 금지\): src\/\*\*, !src\/c\.ts/);
});

test('작업자 프롬프트(scan): 조사 절차·보고서 절·수정 금지 문구 포함', () => {
  const dir = makeRepo();
  const r = run([spec(dir, 'scan.md', '---\nrole: scan\nscope: [src]\n---\n# 조사\n한글 문자열 위치 목록\n')], dir);
  assert.equal(r.code, 0, r.out + r.err);
  const p = promptOf(dir);
  assert.match(p, /## 구조·흐름/);
  assert.match(p, /## 제안/);
  assert.match(p, /파일을 수정하지 않는다/);
});

test('기본값: effort max · 최대 200턴 · 제한 60분 (환경변수 없으면)', () => {
  const dir = makeRepo();
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /편집 · glm-5\.3 · effort max · 최대 200턴 · 제한 60분/);
});

test('SKILL.md의 명세 템플릿이 경고 없이 해석됨', () => {
  const md = fs.readFileSync(path.join(ROOT, 'skills/glm-delegate/SKILL.md'), 'utf8');
  const tpl = /~~~markdown\r?\n([\s\S]*?)\r?\n~~~/.exec(md)[1]
    .replaceAll('npm test', 'node -e "process.exit(0)"')
    .replaceAll('npx tsc --noEmit', 'node -e "process.exit(0)"');
  const dir = makeRepo();
  const r = run([spec(dir, 'tpl.md', tpl)], dir, { MOCK_FILES: 'src/a.ts' });
  assert.match(r.out, /\[GLM\] 시작 · \S+ · API 라우트 에러 응답을 apiError\(\)로 통일/);
  assert.doesNotMatch(r.out, /머리말/);
  assert.match(r.out, /범위 밖 변경 1개: src\/a\.ts/);
});

test('--stop: 실행 중인 작업 중단', async () => {
  const dir = makeRepo();
  const child = spawn(process.execPath, [RUN, spec(dir)], { cwd: dir, env: baseEnv({ MOCK_MODE: 'sleep' }), stdio: 'ignore' });
  const exited = once(child, 'exit');
  const runs = path.join(dir, '.glm/runs');
  let meta = null;
  for (let i = 0; i < 300 && !meta?.sessionId; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { const id = fs.readdirSync(runs)[0]; meta = readLog(path.join(runs, id, 'meta.json')); } catch { /* 아직 없음 */ }
  }
  assert.ok(meta?.sessionId, '작업자가 시작되어야 함');
  const r = run(['--stop', 'latest'], dir);
  assert.match(r.out, /⏹ 중단/, r.out + r.err);
  await exited;
});

test('병렬 실행: 서로의 변경을 가져가지 않음', async () => {
  const dir = makeRepo();
  const s1 = spec(dir, 'p1.md'), s2 = spec(dir, 'p2.md');
  const go = (s, env) => new Promise(res => {
    const c = spawn(process.execPath, [RUN, s], { cwd: dir, env: baseEnv(env) });
    let out = '';
    c.stdout.on('data', d => { out += d; });
    c.on('close', code => res({ code, out }));
  });
  const [a, b] = await Promise.all([
    go(s1, { MOCK_FILES: 'src/a.ts', MOCK_SLOW: '6000' }),
    go(s2, { MOCK_FILES: 'src/b.ts', MOCK_SLOW: '6000' }),
  ]);
  assert.match(a.out, /변경 1파일.*병렬 실행 중/, a.out);
  assert.match(a.out, /M src\/a\.ts/); assert.doesNotMatch(a.out, /src\/b\.ts/);
  assert.match(b.out, /M src\/b\.ts/); assert.doesNotMatch(b.out, /src\/a\.ts/);
});

test('링크·정션·짧은 이름 경로로 들어와도 저장소 안의 변경으로 인식', () => {
  const dir = makeRepo();
  const link = path.join(TMP, `link-${Date.now()}`);
  fs.symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
  const s = spec(link);
  const r = run([path.join(link, s), '--cwd', link], TMP, { MOCK_FILES: 'src/a.ts' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /M src\/a\.ts/);
  assert.doesNotMatch(r.out, /⚠ ?(범위 밖|저장소 밖)/, r.out);
});

test('Windows: 런처가 DPAPI로 저장한 키로 작업자 실행 (PowerShell 7 환경 흉내)', { skip: process.platform !== 'win32' }, () => {
  const secrets = createRequire(import.meta.url)('../src/core/secrets.js');
  const home = path.join(TMP, 'home-dpapi');
  fs.mkdirSync(home, { recursive: true });
  secrets.saveKey(path.join(home, 'zai-key.dpapi'), 'dpapi-key-5678');
  const dir = makeRepo();
  const log = path.join(TMP, 'log-dpapi.json');
  const r = run([spec(dir)], dir, { ZAI_API_KEY: '', CLAUDE_LAUNCHER_HOME: home, MOCK_LOG: log, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\nope\\Modules' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(readLog(log).env.ANTHROPIC_AUTH_TOKEN, 'dpapi-key-5678');
});

test('병렬 실행: 마무리 중에 끼어든 늦은 실행의 변경도 가져가지 않음', async () => {
  const dir = makeRepo();
  const s1 = spec(dir, 'q1.md'), s2 = spec(dir, 'q2.md');
  const go = (s, env) => new Promise(res => {
    const c = spawn(process.execPath, [RUN, s], { cwd: dir, env: baseEnv(env) });
    let out = '';
    c.stdout.on('data', d => { out += d; });
    c.on('close', code => res({ code, out }));
  });
  const pa = go(s1, { MOCK_FILES: 'src/a.ts', GLM_TEST_HOLD_MS: '5000' }); // A: 작업자는 바로 끝나고 마무리 직전 5초 대기
  const runs = path.join(dir, '.glm/runs');
  for (let i = 0; i < 300; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { const m = readLog(path.join(runs, fs.readdirSync(runs)[0], 'meta.json')); if (m.sessionId) break; } catch { /* 아직 */ }
  }
  await new Promise(r => setTimeout(r, 800));
  const b = await go(s2, { MOCK_FILES: 'src/b.ts' }); // B: A의 마무리 대기 중에 시작해 b.ts를 고침
  const a = await pa;
  assert.match(a.out, /M src\/a\.ts/, a.out);
  assert.doesNotMatch(a.out, /src\/b\.ts/, a.out);
  assert.match(b.out, /M src\/b\.ts/, b.out);
  assert.doesNotMatch(b.out, /src\/a\.ts/, b.out);
});

// ───────── persona(조직도 역할) ─────────
const ROLE_MD = `<!-- studio:generated at=2026-11-01T00:00:00Z by=claude-launcher -->
# 게임플레이 프로그래머 지침
- 테스트 없는 기능은 머지 금지.
- 프레임 예산 0.5ms 이내 유지.
<!-- studio:generated hash=deadbeef -->
`;
function makeStudio(dir, roles, { broken = false } = {}) {
  write(dir, '.studio/org.json', broken ? '{broken json' : JSON.stringify({ schema: 1, roles }, null, 2));
  for (const r of roles) write(dir, `.studio/roles/${r.id}.md`, r.file ?? ROLE_MD);
}
const ROLE_GLM = { id: 'gameplay-programmer', engine: 'glm', model: 'glm-4.7', effort: 'xhigh', name: '게임플레이 프로그래머' };
function personaSpec(persona, extraFm = '') {
  return `---
title: 페르소나 테스트
role: edit
scope: [src]
${persona ? `persona: ${persona}\n` : ''}${extraFm}---
## 목표
src/a.ts에 주석을 추가한다.
`;
}
const runsOf = dir => fs.readdirSync(path.join(dir, '.glm/runs')).sort();
const promptAt = (dir, i) => fs.readFileSync(path.join(dir, '.glm/runs', runsOf(dir)[i], 'prompt.md'), 'utf8');
const metaAt = (dir, i) => readLog(path.join(dir, '.glm/runs', runsOf(dir)[i], 'meta.json'));

test('persona id: 역할 지침 블록 + org.json model·effort 기본값', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM]);
  const log = path.join(TMP, 'log-persona.json');
  const r = run([spec(dir, 'persona.md', personaSpec('gameplay-programmer'))], dir, { MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /편집 · glm-4\.7 · effort xhigh · 최대 200턴 · 제한 60분 · 역할 gameplay-programmer/);
  assert.doesNotMatch(r.out, /org\.json/);

  const p = promptOf(dir);
  assert.match(p, /\[역할 지침\]/);
  assert.match(p, /너는 이 스튜디오의 gameplay-programmer 역할이다\. 아래 지침을 따르되, 작업 명세와 작업 규칙이 지침과 충돌하면 명세·규칙이 우선한다\./);
  assert.match(p, /테스트 없는 기능은 머지 금지/);
  assert.doesNotMatch(p, /studio:generated/);
  assert.ok(p.indexOf('[작업 정보]') < p.indexOf('[역할 지침]') && p.indexOf('[역할 지침]') < p.indexOf('[작업 명세] 페르소나 테스트'), '블록 순서: 작업 정보 < 역할 지침 < 작업 명세');

  const L = readLog(log);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-4.7');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'xhigh');
  assert.match(L.stdin, /\[역할 지침\]/);
  assert.equal(metaAt(dir, 0).cfg.persona, 'gameplay-programmer');
  assert.match(run(['--status', 'latest'], dir).out, /역할 gameplay-programmer/);
});

test('persona 없음: 기존 프롬프트 그대로(역할 지침 블록 없음)', () => {
  const dir = makeRepo();
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts' });
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(promptOf(dir), /\[역할 지침\]/);
  assert.doesNotMatch(promptOf(dir), /스튜디오의/);
  assert.doesNotMatch(r.out, /역할 /);
  assert.equal(metaAt(dir, 0).cfg.persona, null);
});

test('persona 모델 우선순위: 명세 머리말 > 조직도, 명령줄 인자 > 머리말', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM]);
  const la = path.join(TMP, 'log-prio-a.json');
  let r = run([spec(dir, 'pa.md', personaSpec('gameplay-programmer', 'model: flash\neffort: high\n'))], dir, { MOCK_LOG: la });
  assert.equal(r.code, 0, r.out + r.err);
  let L = readLog(la);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-5.3-flash', '머리말 model이 조직도보다 우선');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'high', '머리말 effort가 조직도보다 우선');
  const lb = path.join(TMP, 'log-prio-b.json');
  r = run([spec(dir, 'pb.md', personaSpec('gameplay-programmer', 'model: flash\n')), '--model', 'glm-4.6'], dir, { MOCK_LOG: lb });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(lb);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-4.6', '명령줄 --model이 머리말보다 우선');
});

test('조직도 model이 flash 별칭이면 fastModel로 해석', () => {
  const dir = makeRepo();
  makeStudio(dir, [{ ...ROLE_GLM, model: 'flash' }]);
  const log = path.join(TMP, 'log-flash.json');
  const r = run([spec(dir, 'flash.md', personaSpec('gameplay-programmer'))], dir, { MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  const L = readLog(log);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-5.3-flash');
});

test('engine claude 역할: 경고 출력, 조직도 모델 무시, 지침은 포함', () => {
  const dir = makeRepo();
  makeStudio(dir, [{ ...ROLE_GLM, engine: 'claude' }]);
  const log = path.join(TMP, 'log-claude.json');
  const r = run([spec(dir, 'claude.md', personaSpec('gameplay-programmer'))], dir, { MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /gameplay-programmer는 Claude 역할이다\. Agent 도구로 불러야 한다/);
  const L = readLog(log);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-5.3', '조직도 모델 무시 → 기본 모델');
  assert.match(L.stdin, /\[역할 지침\]/);
  assert.match(promptOf(dir), /테스트 없는 기능은 머지 금지/);
});

test('지침 파일 없는 id: 경고만 내고 정상 실행', () => {
  const dir = makeRepo();
  makeStudio(dir, []); // org.json에는 역할 없음, roles 폴더도 비움
  const r = run([spec(dir, 'missing.md', personaSpec('no-such-role'))], dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /역할 지침 파일 없음: \.studio\/roles\/no-such-role\.md — studio sync를 돌렸는지 확인/);
  assert.doesNotMatch(r.out, /org\.json/);
  assert.doesNotMatch(promptOf(dir), /\[역할 지침\]/);
  assert.match(r.out, /역할 no-such-role/);
});

test('경로 형식 persona: 파일 있으면 포함, 없으면 실행 시작 없이 중단', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM]);
  const r = run([spec(dir, 'bypath.md', personaSpec('.studio/roles/gameplay-programmer.md'))], dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /역할 \.studio\/roles\/gameplay-programmer\.md/);
  const p = promptOf(dir);
  assert.match(p, /\[역할 지침\]/);
  assert.match(p, /너는 이 스튜디오의 \.studio\/roles\/gameplay-programmer\.md 역할이다/);

  const dir2 = makeRepo();
  const log = path.join(TMP, 'log-nofile.json');
  const r2 = run([spec(dir2, 'nofile.md', personaSpec('docs/roles/missing.md'))], dir2, { MOCK_LOG: log });
  assert.notEqual(r2.code, 0);
  assert.match(r2.err, /persona 지침 파일을 읽을 수 없습니다: docs\/roles\/missing\.md/);
  assert.ok(!fs.existsSync(log), '작업자가 실행되지 않아야 함');
  assert.ok(!fs.existsSync(path.join(dir2, '.glm/runs')), '실행 기록이 만들어지지 않아야 함');
});

test('경로 형식 persona: 저장소 루트 밖이면 거부', () => {
  const dir = makeRepo();
  const r = run([spec(dir, 'escape.md', personaSpec('../x.md'))], dir);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /persona 경로가 저장소 루트를 벗어납니다: \.\.\/x\.md/);
  const r2 = run([spec(dir, 'abs.md', personaSpec(path.join(TMP, 'outside.md')))], dir);
  assert.notEqual(r2.code, 0);
  assert.match(r2.err, /벗어납니다/);
});

test('깨진 org.json: 경고 한 줄, 실행은 계속', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM], { broken: true });
  const log = path.join(TMP, 'log-broken.json');
  const r = run([spec(dir, 'broken.md', personaSpec('gameplay-programmer'))], dir, { MOCK_LOG: log });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal((r.out.match(/org\.json/g) || []).length, 1, 'org.json 경고는 정확히 한 줄');
  assert.match(r.out, /\.studio\/org\.json을 해석할 수 없어 조직도 기본값을 건너뜀/);
  const L = readLog(log);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-5.3', '깨진 조직도는 무시 → 기본 모델');
  assert.match(promptOf(dir), /\[역할 지침\]/, '지침 파일은 살아 있으므로 포함');
});

test('지침 32KB 초과: 자르고 경고', () => {
  const dir = makeRepo();
  makeStudio(dir, [{ ...ROLE_GLM, file: `<!-- studio:generated x -->\nTRUNC-HEAD\n${'x'.repeat(40000)}\nTRUNC-TAIL\n` }]);
  const r = run([spec(dir, 'big.md', personaSpec('gameplay-programmer'))], dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /역할 지침이 32KB를 넘어 잘렸음: \.studio\/roles\/gameplay-programmer\.md/);
  const p = promptOf(dir);
  assert.match(p, /TRUNC-HEAD/);
  assert.doesNotMatch(p, /TRUNC-TAIL/);
});

test('--resume: persona 유지(후속 명세에 없으면 원 실행 것), 있으면 그쪽 우선', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM, { id: 'level-designer', engine: 'glm', model: 'glm-4.8', effort: 'high', name: '레벨 디자이너' }]);
  const l1 = path.join(TMP, 'log-rp1.json');
  let r = run([spec(dir, 'rp1.md', personaSpec('gameplay-programmer'))], dir, { MOCK_LOG: l1 });
  assert.equal(r.code, 0, r.out + r.err);
  // 후속 명세에 persona 없음 → 원 실행 persona 상속
  write(dir, '.glm/tasks/rp-fix.md', '# 후속\n추가로 한 줄 더.\n');
  const l2 = path.join(TMP, 'log-rp2.json');
  r = run(['--resume', 'latest', '.glm/tasks/rp-fix.md'], dir, { MOCK_LOG: l2 });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /이어서\(/);
  assert.match(r.out, /· 역할 gameplay-programmer/);
  let L = readLog(l2);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-4.7', '상속한 persona의 조직도 모델');
  assert.match(L.stdin, /\[역할 지침\]/);
  assert.match(promptAt(dir, 1), /\[역할 지침\]/);
  assert.equal(metaAt(dir, 1).cfg.persona, 'gameplay-programmer');
  // 후속 명세에 persona 있으면 그쪽 우선
  write(dir, '.glm/tasks/rp-fix2.md', '---\npersona: level-designer\n---\n# 후속\n추가로 한 줄 더.\n');
  const l3 = path.join(TMP, 'log-rp3.json');
  r = run(['--resume', 'latest', '.glm/tasks/rp-fix2.md'], dir, { MOCK_LOG: l3 });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(l3);
  assert.equal(L.args[L.args.indexOf('--model') + 1], 'glm-4.8');
  assert.match(promptAt(dir, 2), /이 스튜디오의 level-designer 역할이다/);
  assert.equal(metaAt(dir, 2).cfg.persona, 'level-designer');
});

// ── 등급(tier) ──
const TIERS_ENV = JSON.stringify({
  1: { model: 'glm-5.3-flash', effort: 'low' }, 2: { model: 'glm-5.3', effort: 'max' }, 3: { claude: 'sonnet' }, 4: { claude: 'opus' },
});
const tierSpec = (fm, persona = '') => `---
title: 등급 테스트
role: edit
scope: [src]
${persona ? `persona: ${persona}\n` : ''}${fm}---
## 목표
src/a.ts에 주석을 추가한다.
`;
const modelOf = L => L.args[L.args.indexOf('--model') + 1];

test('tier: 1 / t2 / "2" 형식 모두 허용 — 모델·effort가 GLM_TIERS에서 오고 meta.cfg.tier·상태 줄에 남는다', () => {
  const dir = makeRepo();
  const l1 = path.join(TMP, 'log-tier1.json');
  let r = run([spec(dir, 'tier1.md', tierSpec('tier: 1\n'))], dir, { MOCK_LOG: l1, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /편집 · 1등급 · glm-5\.3-flash · effort low/);
  let L = readLog(l1);
  assert.equal(modelOf(L), 'glm-5.3-flash');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'low');
  assert.equal(metaAt(dir, 0).cfg.tier, 1);
  assert.match(r.out, /\[GLM\] .* · 1등급 · glm-5\.3-flash · effort low · /, '요약의 모델 줄에 등급');
  const l2 = path.join(TMP, 'log-tier2.json');
  r = run([spec(dir, 'tier2.md', tierSpec('tier: t2\n'))], dir, { MOCK_LOG: l2, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(l2);
  assert.equal(modelOf(L), 'glm-5.3');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  assert.equal(metaAt(dir, 1).cfg.tier, 2);
  const l3 = path.join(TMP, 'log-tier3.json');
  r = run([spec(dir, 'tier3.md', tierSpec('tier: "2"\n'))], dir, { MOCK_LOG: l3, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(metaAt(dir, 2).cfg.tier, 2);
  assert.match(run(['--status', runsOf(dir)[0]], dir).out, /1등급/);
});

test('tier: 범위 밖 값은 실행 전에 오류, Claude 배정 등급은 Agent 도구 안내 오류', () => {
  const dir = makeRepo();
  for (const bad of ['9', '0', 'abc', 't5']) {
    const r = run([spec(dir, 'bad.md', tierSpec(`tier: ${bad}\n`))], dir, { GLM_TIERS: TIERS_ENV });
    assert.notEqual(r.code, 0, bad);
    assert.match(r.err, /tier는 1–4/, bad);
  }
  let r = run([spec(dir, 'c3.md', tierSpec('tier: 3\n'))], dir, { GLM_TIERS: TIERS_ENV });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /3등급은 Claude 하위 모델\(sonnet\) 배정입니다 — glm-delegate가 아니라 Agent 도구\(model: sonnet\)로 맡기세요\./);
  r = run([spec(dir, 'c4.md', tierSpec('tier: 4\n'))], dir, { GLM_TIERS: TIERS_ENV });
  assert.match(r.err, /4등급은 Claude 하위 모델\(opus\)/);
  assert.ok(!fs.existsSync(path.join(dir, '.glm/runs')), '실행 기록을 만들지 않는다');
});

test('tier: GLM_TIERS가 없거나 깨졌을 때 — 1등급 flash·low, 2등급 기본, 3·4등급은 경고 + 기본 모델·max', () => {
  const dir = makeRepo();
  for (const [name, env] of [['없음', {}], ['깨짐', { GLM_TIERS: '{not json' }], ['배열', { GLM_TIERS: '[1,2]' }]]) {
    const la = path.join(TMP, `log-tf1-${name}.json`);
    let r = run([spec(dir, `tf1-${name}.md`, tierSpec('tier: 1\n'))], dir, { MOCK_LOG: la, ...env });
    assert.equal(r.code, 0, name + r.out + r.err);
    let L = readLog(la);
    assert.equal(modelOf(L), 'glm-5.3-flash', name);
    assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'low', name);
    const lb = path.join(TMP, `log-tf2-${name}.json`);
    r = run([spec(dir, `tf2-${name}.md`, tierSpec('tier: 2\n'))], dir, { MOCK_LOG: lb, GLM_MODEL: 'glm-5.3[1m]', GLM_EFFORT: 'high', ...env });
    assert.equal(r.code, 0, name + r.out + r.err);
    L = readLog(lb);
    assert.equal(modelOf(L), 'glm-5.3[1m]', '2등급은 세션 환경의 기본 작업자 모델');
    assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'high');
    const lc = path.join(TMP, `log-tf3-${name}.json`);
    r = run([spec(dir, `tf3-${name}.md`, tierSpec('tier: 3\n'))], dir, { MOCK_LOG: lc, ...env });
    assert.equal(r.code, 0, name + r.out + r.err);
    assert.match(r.out, /3등급 배정을 알 수 없어/);
    L = readLog(lc);
    assert.equal(modelOf(L), 'glm-5.3');
    assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  }
});

test('tier 우선순위: 명령줄 > 명세 model/effort > 명세 tier — model과 effort가 따로 사다리를 탄다', () => {
  const dir = makeRepo();
  const la = path.join(TMP, 'log-tp-a.json');
  let r = run([spec(dir, 'tpa.md', tierSpec('tier: 1\neffort: max\n'))], dir, { MOCK_LOG: la, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  let L = readLog(la);
  assert.equal(modelOf(L), 'glm-5.3-flash', 'model은 tier에서');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'max', 'effort는 명세에서');
  const lb = path.join(TMP, 'log-tp-b.json');
  r = run([spec(dir, 'tpb.md', tierSpec('tier: 1\nmodel: glm-4.6\n'))], dir, { MOCK_LOG: lb, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(lb);
  assert.equal(modelOf(L), 'glm-4.6', '명세 model이 tier를 이긴다');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'low', 'effort는 tier에서');
  const lc = path.join(TMP, 'log-tp-c.json');
  r = run([spec(dir, 'tpc.md', tierSpec('tier: 2\nmodel: glm-4.6\n')), '--model', 'glm-4.5', '--effort', 'medium'], dir, { MOCK_LOG: lc, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(lc);
  assert.equal(modelOf(L), 'glm-4.5', '명령줄이 최우선');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'medium');
  assert.equal(metaAt(dir, 2).cfg.tier, 2, '모델을 덮어써도 등급은 기록');
});

test('tier 우선순위: 명세 tier > persona 역할 model, 역할 tier는 역할 model이 없을 때만, 세션 환경보다 앞', () => {
  const dir = makeRepo();
  makeStudio(dir, [ROLE_GLM, { id: 'tier-role', engine: 'glm', tier: 1, name: '등급 역할' }]);
  const la = path.join(TMP, 'log-pt-a.json');
  let r = run([spec(dir, 'pta.md', tierSpec('tier: 2\n', 'gameplay-programmer'))], dir, { MOCK_LOG: la, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  let L = readLog(la);
  assert.equal(modelOf(L), 'glm-5.3', '명세 tier가 역할 model(glm-4.7)보다 앞');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'max');
  const lb = path.join(TMP, 'log-pt-b.json');
  r = run([spec(dir, 'ptb.md', tierSpec('', 'tier-role'))], dir, { MOCK_LOG: lb, GLM_TIERS: TIERS_ENV, GLM_MODEL: 'glm-9', GLM_EFFORT: 'high' });
  assert.equal(r.code, 0, r.out + r.err);
  L = readLog(lb);
  assert.equal(modelOf(L), 'glm-5.3-flash', '역할 tier가 세션 환경보다 앞');
  assert.equal(L.env.CLAUDE_CODE_EFFORT_LEVEL, 'low');
  assert.equal(metaAt(dir, 1).cfg.tier, 1);
  assert.doesNotMatch(r.out, /Claude 역할/);
});

test('persona 역할 tier가 Claude 배정이면(engine 없음) 기존 Agent 도구 경고 경로, 모델은 기본값', () => {
  const dir = makeRepo();
  makeStudio(dir, [{ id: 'writer', tier: 3, name: '작가' }, { id: 'sonnet-role', model: 'sonnet', name: '소넷 역할' }]);
  const la = path.join(TMP, 'log-pc-a.json');
  let r = run([spec(dir, 'pca.md', tierSpec('', 'writer'))], dir, { MOCK_LOG: la, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /writer는 Claude 역할이다\. Agent 도구로 불러야 한다/);
  assert.equal(modelOf(readLog(la)), 'glm-5.3');
  const lb = path.join(TMP, 'log-pc-b.json');
  r = run([spec(dir, 'pcb.md', tierSpec('', 'sonnet-role'))], dir, { MOCK_LOG: lb });
  assert.match(r.out, /sonnet-role는 Claude 역할이다/, 'engine이 없으면 풀린 모델로 판단');
  assert.equal(modelOf(readLog(lb)), 'glm-5.3');
});

test('--resume: 부모의 tier를 유지하고, 후속 명세의 tier가 있으면 그쪽', () => {
  const dir = makeRepo();
  const l1 = path.join(TMP, 'log-rt1.json');
  let r = run([spec(dir, 'rt1.md', tierSpec('tier: 1\n'))], dir, { MOCK_LOG: l1, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  write(dir, '.glm/tasks/rt-fix.md', '# 후속\n한 줄 더.\n');
  const l2 = path.join(TMP, 'log-rt2.json');
  r = run(['--resume', 'latest', '.glm/tasks/rt-fix.md'], dir, { MOCK_LOG: l2, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /이어서\(/);
  assert.match(r.out, /1등급 · glm-5\.3-flash/);
  assert.equal(modelOf(readLog(l2)), 'glm-5.3-flash');
  assert.equal(metaAt(dir, 1).cfg.tier, 1, '부모의 등급 유지');
  write(dir, '.glm/tasks/rt-fix2.md', '---\ntier: 2\n---\n# 후속\n한 줄 더.\n');
  const l3 = path.join(TMP, 'log-rt3.json');
  r = run(['--resume', 'latest', '.glm/tasks/rt-fix2.md'], dir, { MOCK_LOG: l3, GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(modelOf(readLog(l3)), 'glm-5.3');
  assert.equal(metaAt(dir, 2).cfg.tier, 2);
});

test('tier 없는 실행: meta.cfg.tier는 null이고 상태 줄·요약에 등급이 나오지 않는다', () => {
  const dir = makeRepo();
  const r = run([spec(dir)], dir, { MOCK_FILES: 'src/a.ts', GLM_TIERS: TIERS_ENV });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(metaAt(dir, 0).cfg.tier, null);
  assert.doesNotMatch(r.out, /등급/);
  assert.doesNotMatch(JSON.stringify(metaAt(dir, 0)), /zai-test-key/, '키는 meta에 없다');
});
