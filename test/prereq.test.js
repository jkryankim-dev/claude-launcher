'use strict';
// 필수 프로그램 설치 로직 테스트: src/core/prereq.js + src/core/checks.js
// 가짜 주입만 쓴다 — 실제 설치·네트워크·레지스트리·하위 프로세스를 전혀 실행하지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const prereq = require('../src/core/prereq');
const checks = require('../src/core/checks');

const ENV = {
  USERPROFILE: 'C:\\Users\\prereq-test',
  APPDATA: 'C:\\Users\\prereq-test\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\prereq-test\\AppData\\Local',
  ProgramFiles: 'C:\\PF',
  PATH: 'C:\\Windows\\system32;C:\\Windows',
};
const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const USER_KEY = 'HKCU\\Environment';
const WINGET_TAIL = ['-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--silent'];

// ── 가짜 자식 프로세스(터미널 없이 줄·종료 코드를 테스트가 밀어 넣는다) ──
function makeChild(pid = 4242) {
  const c = new EventEmitter();
  c.pid = pid;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.killCalls = 0;
  c.kill = () => { c.killCalls++; };
  return c;
}
function manualSpawn() {
  const calls = [];
  const spawnFn = (file, args, opts) => { const child = makeChild(); calls.push({ child, file, args, opts }); return child; };
  return { calls, spawnFn };
}
/** spawn 즉시(다음 티크에) 출력 줄을 흘리고 종료하는 가짜. installAll 순차 실행 확인용 */
function autoSpawn(codes, lines = {}) {
  const calls = [];
  const spawnFn = (file, args, opts) => {
    const child = makeChild();
    calls.push({ child, file, args, opts });
    setImmediate(() => {
      for (const l of lines[file] || []) child.stdout.emit('data', `${l}\n`);
      child.emit('close', codes[file]);
    });
    return child;
  };
  return { calls, spawnFn };
}
const killEmitsClose = code => child => { child.kill(); child.emit('close', code); };

// ── ITEMS·guessPaths ──
test('ITEMS: 네 항목, 순서·required·winget id·수동 주소', () => {
  assert.deepEqual(prereq.ITEMS.map(i => i.id), ['claude', 'node', 'git', 'wt']);
  const m = Object.fromEntries(prereq.ITEMS.map(i => [i.id, i]));
  assert.equal(m.claude.required, true);
  for (const id of ['node', 'git', 'wt']) assert.equal(m[id].required, false, `${id} required=false`);
  assert.equal(m.claude.winget, null);
  assert.equal(m.node.winget, 'OpenJS.NodeJS.LTS');
  assert.equal(m.git.winget, 'Git.Git');
  assert.equal(m.wt.winget, 'Microsoft.WindowsTerminal');
  assert.equal(m.claude.url, null);
  assert.equal(m.node.url, 'https://nodejs.org/ko/download');
  assert.equal(m.git.url, 'https://git-scm.com/download/win');
  assert.equal(m.wt.url, 'https://aka.ms/terminal');
});

test('guessPaths: 항목별 추측 경로(claude는 claudebin과 같게), 환경변수 없으면 빈 배열', () => {
  assert.deepEqual(prereq.guessPaths('claude', ENV), ['C:\\Users\\prereq-test\\.local\\bin\\claude.exe', 'C:\\Users\\prereq-test\\AppData\\Roaming\\npm\\claude.cmd']);
  assert.deepEqual(prereq.guessPaths('node', ENV), ['C:\\PF\\nodejs\\node.exe']);
  assert.deepEqual(prereq.guessPaths('git', ENV), ['C:\\PF\\Git\\cmd\\git.exe']);
  assert.deepEqual(prereq.guessPaths('wt', ENV), ['C:\\Users\\prereq-test\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe']);
  assert.deepEqual(prereq.guessPaths('node', {}), []);
  assert.deepEqual(prereq.guessPaths('vscode', ENV), [], '모르는 id');
});

// ── plan ──
test('plan: 순서 고정(claude→node→git→wt), 모르는 id 무시, 빈 목록', () => {
  assert.deepEqual(prereq.plan(['wt', 'vscode', 'claude', 'git', 'node', 'npm'], { hasWinget: true }).map(i => i.id), ['claude', 'node', 'git', 'wt']);
  assert.deepEqual(prereq.plan([], { hasWinget: true }), []);
  assert.deepEqual(prereq.plan(null, { hasWinget: true }), []);
  assert.deepEqual(prereq.plan(['node'], { hasWinget: true }).map(i => i.id), ['node']);
});

test('plan: winget 있을 때 인자 배열이 표와 정확히 같다(문자열 통째 비교)', () => {
  assert.deepEqual(prereq.plan(['claude'], { hasWinget: true }), [{
    id: 'claude', label: 'Claude Code', kind: 'powershell', file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'],
    url: null, needsAdmin: false, required: true,
  }]);
  assert.deepEqual(prereq.plan(['node'], { hasWinget: true })[0], {
    id: 'node', label: 'Node.js LTS', kind: 'winget', file: 'winget',
    args: ['install', '--id', 'OpenJS.NodeJS.LTS', ...WINGET_TAIL],
    url: null, needsAdmin: true, required: false,
  });
  assert.deepEqual(prereq.plan(['git'], { hasWinget: true })[0].args, ['install', '--id', 'Git.Git', ...WINGET_TAIL]);
  assert.deepEqual(prereq.plan(['wt'], { hasWinget: true })[0].args, ['install', '--id', 'Microsoft.WindowsTerminal', ...WINGET_TAIL]);
  assert.equal(prereq.plan(['node'], { hasWinget: true })[0].needsAdmin, true);
  assert.equal(prereq.plan(['git'], { hasWinget: true })[0].needsAdmin, true);
  assert.equal(prereq.plan(['wt'], { hasWinget: true })[0].needsAdmin, false);
  assert.equal(prereq.plan(['claude'], { hasWinget: false })[0].needsAdmin, false);
});

test('plan: winget 없으면 node·git·wt는 manual(url만), claude는 그래도 powershell', () => {
  const pl = prereq.plan(['node', 'git', 'wt', 'claude'], { hasWinget: false });
  assert.deepEqual(pl.map(i => i.kind), ['powershell', 'manual', 'manual', 'manual']);
  for (const i of pl.slice(1)) {
    assert.equal(i.file, null);
    assert.equal(i.args, null);
    assert.ok(i.url && /^https:/.test(i.url), `${i.id} 수동 주소 있음`);
  }
  assert.equal(pl[0].file, 'powershell.exe');
});

// ── detect·detectAll ──
test('detect: where로 찾음 / where 실패지만 추측 경로에 있음(PATH 옛 상태) / 둘 다 없음', async () => {
  assert.deepEqual(await prereq.detect('node', { where: async () => ['C:\\tools\\node.exe'], existsSync: () => false, env: ENV }),
    { id: 'node', found: true, path: 'C:\\tools\\node.exe' });
  assert.deepEqual(await prereq.detect('node', { where: async () => [], existsSync: p => p === 'C:\\PF\\nodejs\\node.exe', env: ENV }),
    { id: 'node', found: true, path: 'C:\\PF\\nodejs\\node.exe' });
  assert.deepEqual(await prereq.detect('claude', { where: async () => [], existsSync: () => false, env: ENV }),
    { id: 'claude', found: false, path: null });
});

test('detectAll: 네 항목 순서 + winget 유무', async () => {
  const r = await prereq.detectAll({ where: async n => (n === 'winget' ? ['C:\\winget.exe'] : []), existsSync: () => false, env: ENV });
  assert.deepEqual(r.items.map(i => i.id), ['claude', 'node', 'git', 'wt']);
  assert.equal(r.hasWinget, true);
  const r2 = await prereq.detectAll({ where: async () => [], existsSync: () => false, env: ENV });
  assert.equal(r2.hasWinget, false);
});

// ── parseRegPath ──
test('parseRegPath: REG_EXPAND_SZ·REG_SZ, 값 안 공백·%VAR%·한글, 값 없음', () => {
  const machine = [
    '',
    'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
    '    Path    REG_EXPAND_SZ    C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Git\\cmd',
    '',
  ].join('\r\n');
  assert.equal(prereq.parseRegPath(machine), 'C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Git\\cmd');
  assert.equal(prereq.parseRegPath('    Path    REG_SZ    C:\\Users\\김철수\\bin;%JAVA_HOME%\\bin;C:\\a  b'),
    'C:\\Users\\김철수\\bin;%JAVA_HOME%\\bin;C:\\a  b');
  assert.equal(prereq.parseRegPath('    Path    REG_SZ'), '', '값 없음');
  assert.equal(prereq.parseRegPath('HKEY_CURRENT_USER\\Environment\r\n'), '', 'Path 줄이 없음');
  assert.equal(prereq.parseRegPath(''), '');
});

// ── expandEnv ──
test('expandEnv: 대소문자 무시, 없는 변수 보존, 연속 변수', () => {
  assert.equal(prereq.expandEnv('%programfiles%\\Git\\cmd', { ProgramFiles: 'C:\\Program Files' }), 'C:\\Program Files\\Git\\cmd');
  assert.equal(prereq.expandEnv('%NOPE%\\x;%ALSO_NOPE%', { A: '1' }), '%NOPE%\\x;%ALSO_NOPE%');
  assert.equal(prereq.expandEnv('%A%/%a%-%b%', { A: 'x', B: 'y' }), 'x/x-y');
  assert.equal(prereq.expandEnv('변수 없음', ENV), '변수 없음');
  assert.equal(prereq.expandEnv('', ENV), '');
});

// ── mergePath ──
test('mergePath: 순서 유지, 대소문자·끝 역슬래시 중복 제거, 빈 항목 제거, %VAR% 전개', () => {
  assert.equal(prereq.mergePath('C:\\B;C:\\A', 'c:\\a\\\\;C:\\C', 'C:\\D;;', ENV), 'C:\\B;C:\\A;C:\\C;C:\\D');
  assert.equal(prereq.mergePath('C:\\Cur', '%SR%\\bin', 'C:\\M', { SR: 'C:\\SR' }), 'C:\\Cur;C:\\SR\\bin;C:\\M', '머신·사용자 값은 %VAR%를 전개한다');
  assert.equal(prereq.mergePath('C:\\A;;C:\\B', '', '', ENV), 'C:\\A;C:\\B');
  assert.equal(prereq.mergePath('', 'C:\\M', 'C:\\U', ENV), 'C:\\M;C:\\U');
  assert.equal(prereq.mergePath('C:\\A/', 'C:\\A\\', '', ENV), 'C:\\A/', '끝 슬래시(양쪽) 동일 항목');
  assert.equal(prereq.mergePath(null, undefined, null, ENV), '');
});

// ── refreshPath ──
function regExec(results) {
  const calls = [];
  const execTextFn = async (file, args) => {
    calls.push({ file, args });
    const r = results[args[1] === MACHINE_KEY ? 'machine' : args[1] === USER_KEY ? 'user' : 'other'];
    if (typeof r === 'function') return r();
    return r || { ok: false, code: 1, out: '', err: '오류' };
  };
  return { calls, execTextFn };
}
const MACHINE_OUT = ['', `HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment`, '    Path    REG_EXPAND_SZ    %SR%\\bin', ''].join('\r\n');
const USER_OUT = ['HKEY_CURRENT_USER\\Environment', '    Path    REG_SZ    C:\\U1;c:\\windows\\', ''].join('\r\n');

test('refreshPath: 두 키 모두 성공 → 머신·사용자 항목을 전개·중복 제거해 합친다', async () => {
  const { calls, execTextFn } = regExec({ machine: { ok: true, code: 0, out: MACHINE_OUT, err: '' }, user: { ok: true, code: 0, out: USER_OUT, err: '' } });
  const merged = await prereq.refreshPath({ execText: execTextFn, env: { PATH: 'C:\\Windows\\system32;C:\\Windows', SR: 'C:\\SR' } });
  assert.deepEqual(calls.map(c => [c.file, ...c.args]), [
    ['reg', 'query', MACHINE_KEY, '/v', 'Path'],
    ['reg', 'query', USER_KEY, '/v', 'Path'],
  ]);
  assert.equal(merged, 'C:\\Windows\\system32;C:\\Windows;C:\\SR\\bin;C:\\U1');
});

test('refreshPath: 한쪽 실패는 빈 값으로 보고 계속, 둘 다 실패면 현재 PATH 그대로', async () => {
  const a = regExec({ machine: { ok: false, code: 1, out: '', err: '키 없음' }, user: { ok: true, code: 0, out: USER_OUT, err: '' } });
  assert.equal(await prereq.refreshPath({ execText: a.execTextFn, env: { PATH: 'C:\\Windows', SR: 'C:\\SR' } }), 'C:\\Windows;C:\\U1');
  const b = regExec({ machine: { ok: false, code: 1, out: '', err: '' } });
  assert.equal(await prereq.refreshPath({ execText: b.execTextFn, env: { PATH: 'C:\\A;C:\\B' } }), 'C:\\A;C:\\B');
  const c = regExec({ machine: () => { throw new Error('reg 없음'); }, user: () => { throw new Error('reg 없음'); } });
  assert.equal(await prereq.refreshPath({ execText: c.execTextFn, env: { PATH: 'C:\\A' } }), 'C:\\A', 'execText가 throw해도 현재 PATH');
});

// ── runInstall ──
test('runInstall: 청크 경계·CRLF 분할, 끝 조각 전달, env·stdio 인자', async () => {
  const { calls, spawnFn } = manualSpawn();
  const lines = [];
  const item = prereq.plan(['claude'], { hasWinget: true })[0];
  const p = prereq.runInstall(item, { spawn: spawnFn, env: ENV, onLine: l => lines.push(l), killTree: () => {} });
  const c = calls[0].child;
  assert.equal(calls[0].file, 'powershell.exe');
  assert.equal(calls[0].opts.env, ENV);
  assert.deepEqual(calls[0].opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(typeof p.cancel, 'function', '취소 수단이 붙어 있다');
  c.stdout.emit('data', '설치 시작\r');        // CRLF가 청크 경계에서 갈림
  c.stdout.emit('data', '\n50% 완료\n');       // LF 마지막
  c.stderr.emit('data', '경고\n');             // 표준 오류도 같이 흐른다
  c.stdout.emit('data', 'a\n\nb\n');           // 빈 줄도 온전한 줄로
  c.stdout.emit('data', '끝 조각');            // 줄바꿈 없이 끝
  c.emit('close', 0);
  assert.deepEqual(await p, { ok: true, code: 0, timedOut: false, cancelled: false });
  assert.deepEqual(lines, ['설치 시작', '50% 완료', '경고', 'a', '', 'b', '끝 조각']);
});

test('runInstall: 실패 코드, winget "이미 설치됨" 두 형태는 성공, powershell엔 적용 안 함', async () => {
  const run = (code, kindItem) => {
    const { spawnFn } = autoSpawn({ winget: code, 'powershell.exe': code }, { winget: ['설치 로그'], 'powershell.exe': ['설치 로그'] });
    return prereq.runInstall(kindItem, { spawn: spawnFn, onLine: () => {}, killTree: () => {} });
  };
  assert.deepEqual(await run(1, prereq.plan(['node'], { hasWinget: true })[0]), { ok: false, code: 1, timedOut: false, cancelled: false });
  for (const code of [-1978335189, 2316632107]) {
    const r = await run(code, prereq.plan(['node'], { hasWinget: true })[0]);
    assert.deepEqual(r, { ok: true, code, timedOut: false, cancelled: false }, `이미 설치됨 코드 ${code}는 성공`);
  }
  assert.equal((await run(-1978335189, prereq.plan(['claude'], { hasWinget: true })[0])).ok, false,
    'powershell 종료 코드는 0만 성공');
});

test('runInstall: timeoutMs 초과 → 프로세스 트리 종료 + timedOut', async () => {
  const { spawnFn } = manualSpawn();
  const p = prereq.runInstall(prereq.plan(['node'], { hasWinget: true })[0], { spawn: spawnFn, onLine: () => {}, timeoutMs: 40, killTree: killEmitsClose(1) });
  assert.deepEqual(await p, { ok: false, code: 1, timedOut: true, cancelled: false });
});

test('runInstall: cancel() → cancelled, 끝난 뒤 cancel은 무해', async () => {
  const { spawnFn } = manualSpawn();
  const p = prereq.runInstall(prereq.plan(['node'], { hasWinget: true })[0], { spawn: spawnFn, onLine: () => {}, killTree: killEmitsClose(null) });
  p.cancel();
  assert.deepEqual(await p, { ok: false, code: -1, timedOut: false, cancelled: true });
  const done = autoSpawn({ winget: 0 });
  const q = prereq.runInstall(prereq.plan(['node'], { hasWinget: true })[0], { spawn: done.spawnFn, onLine: () => {}, killTree: () => {} });
  const r = await q;
  q.cancel(); // 이미 끝남 — 결과도 promise도 영향 없음
  assert.equal(r.ok, true);
});

test('runInstall: spawn ENOENT(에러 이벤트)와 동기 throw는 { ok: false } + 오류 줄 한 줄', async () => {
  const { calls, spawnFn } = manualSpawn();
  const lines = [];
  const p = prereq.runInstall(prereq.plan(['node'], { hasWinget: true })[0], { spawn: spawnFn, onLine: l => lines.push(l), killTree: () => {} });
  calls[0].child.emit('error', Object.assign(new Error('spawn winget ENOENT'), { code: 'ENOENT' }));
  assert.deepEqual(await p, { ok: false, code: -1, timedOut: false, cancelled: false });
  assert.deepEqual(lines, ['winget을(를) 찾을 수 없습니다']);
  const lines2 = [];
  const q = prereq.runInstall(prereq.plan(['node'], { hasWinget: true })[0], { spawn: () => { throw new Error('인자 오류'); }, onLine: l => lines2.push(l), killTree: () => {} });
  assert.deepEqual(await q, { ok: false, code: -1, timedOut: false, cancelled: false });
  assert.deepEqual(lines2, ['인자 오류']);
});

test('runInstall: manual 항목은 오류를 던진다', () => {
  const manual = prereq.plan(['node'], { hasWinget: false })[0];
  assert.throws(() => prereq.runInstall(manual, { spawn: () => {}, onLine: () => {} }), /수동/);
  assert.throws(() => prereq.runInstall({ id: 'x', kind: 'winget' }, { spawn: () => {} }), /설치 명령이 없습니다/);
});

// ── installAll ──
test('installAll: 순차 실행·중간 실패 뒤 계속·manual 건너뜀·이벤트 순서', async () => {
  const items = prereq.plan(['claude', 'node'], { hasWinget: true }); // claude(powershell) → node(winget)
  items.push(prereq.plan(['wt'], { hasWinget: false })[0]); // manual 항목 섞기
  const { calls, spawnFn } = autoSpawn({ 'powershell.exe': 0, winget: 1 }, { 'powershell.exe': ['claude 설치 중'], winget: ['node 실패'] });
  const events = [];
  const results = await prereq.installAll(items, { spawn: spawnFn, killTree: () => {}, onEvent: e => events.push(e) });
  assert.equal(calls.length, 2, 'manual(wt)는 spawn하지 않는다');
  assert.deepEqual(results.map(r => r.id), ['claude', 'node', 'wt']);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false, 'node 실패');
  assert.deepEqual(results[2], { id: 'wt', ok: true, skipped: true }, 'manual은 skipped, 실패여도 계속 진행됐다');
  assert.deepEqual(events.map(e => `${e.id}:${e.phase}`), [
    'claude:start', 'claude:line', 'claude:done',
    'node:start', 'node:line', 'node:done',
    'wt:start', 'wt:done',
  ]);
  assert.equal(events[1].line, 'claude 설치 중');
  assert.equal(events[2].result.ok, true);
});

// ── checks.js: 주입점 + 추측 경로 폴백 + installable ──
const FAKE_CLAUDE_BIN = { cmd: 'C:\\Users\\prereq-test\\.local\\bin\\claude.exe', pre: [], shell: false, label: 'C:\\Users\\prereq-test\\.local\\bin\\claude.exe' };
const fakeVersionExec = async (file) => ({ ok: true, code: 0, out: /claude/i.test(file) ? '2.1.300 Claude Code' : 'v22.13.1', err: '' });

test('checks: node·wt는 PATH에 없어도 추측 경로에서 찾는다(설치 직후 PATH 옛 상태)', async () => {
  const r = await checks.runAll({
    hasKey: false,
    env: ENV,
    where: async n => (n === 'git' ? ['C:\\PF\\Git\\cmd\\git.exe'] : []),
    existsSync: p => p === 'C:\\PF\\nodejs\\node.exe' || p === 'C:\\Users\\prereq-test\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
    execText: fakeVersionExec,
    resolveClaude: () => FAKE_CLAUDE_BIN,
  });
  const byId = Object.fromEntries(r.items.map(i => [i.id, i]));
  assert.equal(r.node, 'C:\\PF\\nodejs\\node.exe');
  assert.deepEqual(byId.node, { id: 'node', level: 'ok', label: 'Node.js v22.13.1', detail: 'C:\\PF\\nodejs\\node.exe' }, '설치된 항목은 기존 필드만(추가 필드 없음)');
  assert.equal(r.wt, 'C:\\Users\\prereq-test\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe');
  assert.equal(byId.wt.level, 'ok');
  assert.equal(byId.git.level, 'ok');
  assert.equal(byId.git.detail, 'C:\\PF\\Git\\cmd\\git.exe');
  assert.equal(byId.claude.level, 'ok');
  assert.equal(byId.key.level, 'info', '다른 점검 항목 문구·동작 불변');
  assert.ok(!Number.isNaN(Date.parse(r.at)));
});

test('checks: 네 항목이 모두 없으면 installable: true, 반환 모양 유지', async () => {
  const r = await checks.runAll({
    hasKey: true,
    env: ENV,
    where: async () => [],
    existsSync: () => false,
    execText: fakeVersionExec,
    resolveClaude: () => null,
  });
  const byId = Object.fromEntries(r.items.map(i => [i.id, i]));
  assert.deepEqual(byId.claude, { id: 'claude', level: 'error', label: 'Claude Code 없음', detail: 'claude 명령을 찾지 못했습니다. 설치 후 다시 점검하세요.', installable: true });
  assert.equal(byId.node.installable, true);
  assert.equal(byId.node.level, 'error');
  assert.equal(byId.git.installable, true);
  assert.equal(byId.git.level, 'warn');
  if (process.platform === 'win32') {
    assert.equal(byId.wt.installable, true);
    assert.equal(byId.wt.level, 'warn');
    assert.equal(r.wt, null);
  }
  assert.equal(r.node, null);
  assert.equal(byId.key.level, 'ok');
  assert.equal(byId.key.detail, 'Windows 계정으로 암호화해 저장됨');
});
