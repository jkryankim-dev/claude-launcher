'use strict';
// 필수 프로그램 설치: 개발 도구가 없는 새 Windows PC에서 런처가 스스로 준비한다.
// 찾기(detect) → 계획(plan) → 실행(runInstall·installAll) → PATH 갱신(refreshPath).
// 외부 효과(spawn·where·execText·existsSync·env)는 모두 주입받는다(remote.js 방식, node:test 대상).
// 실제 호출은 main.js(IPC)가 하고, 화면 붙이기는 다음 명세에서 한다.
const { spawn: cpSpawn } = require('node:child_process');
const { cleanEnv, execText, killTree, where } = require('./proc');

const PS_FILE = 'powershell.exe';
const PS_PREFIX = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
const CLAUDE_PS = 'irm https://claude.ai/install.ps1 | iex'; // 네이티브 설치(%USERPROFILE%\.local\bin\claude.exe). npm claude.cmd는 채팅이 못 쓴다
const WINGET_FILE = 'winget';
const WINGET_TAIL = ['-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--silent'];
const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const USER_KEY = 'HKCU\\Environment';
const ALREADY_EXIT = [-1978335189, 2316632107]; // 0x8A15002B '이미 설치됨' — 부호 있는/없는 형태 모두 성공으로 본다
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/** 설치 대상 표. 배열 순서가 설치 순서다(claude → node → git → wt). */
const ITEMS = [
  { id: 'claude', label: 'Claude Code', required: true, winget: null, url: null, needsAdmin: false },
  { id: 'node', label: 'Node.js LTS', required: false, winget: 'OpenJS.NodeJS.LTS', url: 'https://nodejs.org/ko/download', needsAdmin: true },
  { id: 'git', label: 'Git', required: false, winget: 'Git.Git', url: 'https://git-scm.com/download/win', needsAdmin: true },
  { id: 'wt', label: 'Windows Terminal', required: false, winget: 'Microsoft.WindowsTerminal', url: 'https://aka.ms/terminal', needsAdmin: false },
];

const joinWin = (base, ...rest) => (base ? [String(base).replace(/[\\/]+$/, ''), ...rest].join('\\') : null);

/** PATH에 없어도 설치돼 있을 수 있는 경로 후보. claude는 claudebin.js의 추측 경로와 같다(.exe 우선). */
function guessPaths(id, env = process.env) {
  const e = env || {};
  let list = null;
  if (id === 'claude') list = [joinWin(e.USERPROFILE, '.local', 'bin', 'claude.exe'), joinWin(e.APPDATA, 'npm', 'claude.cmd')];
  else if (id === 'node') list = [joinWin(e.ProgramFiles, 'nodejs', 'node.exe')];
  else if (id === 'git') list = [joinWin(e.ProgramFiles, 'Git', 'cmd', 'git.exe')];
  else if (id === 'wt') list = [joinWin(e.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe')];
  return (list || []).filter(Boolean);
}

/** 항목 하나 찾기: PATH(where) 우선, 없으면 추측 경로(설치 직후 PATH가 옛 상태일 때). */
async function detect(id, { where: wh = where, existsSync = () => false, env = process.env } = {}) {
  const list = (await wh(id)) || [];
  const onPath = list.filter(Boolean);
  if (onPath.length) return { id, found: true, path: onPath[0] };
  const guess = guessPaths(id, env).find(p => existsSync(p));
  return { id, found: !!guess, path: guess || null };
}

/** 네 항목 + winget 유무를 한 번에. 화면·계획 세우기의 입력. */
async function detectAll(deps = {}) {
  const items = [];
  for (const it of ITEMS) items.push(await detect(it.id, deps));
  const wl = (await (deps.where || where)('winget')) || [];
  return { items, hasWinget: wl.length > 0 };
}

/** 없는 항목들의 설치 계획. claude는 winget이 없어도 PowerShell로 설치된다. 모르는 id는 무시. */
function plan(missingIds, { hasWinget } = {}) {
  const want = new Set(Array.isArray(missingIds) ? missingIds.map(String) : []);
  const out = [];
  for (const it of ITEMS) {
    if (!want.has(it.id)) continue;
    if (it.id === 'claude') {
      out.push({ id: it.id, label: it.label, kind: 'powershell', file: PS_FILE, args: [...PS_PREFIX, CLAUDE_PS], url: null, needsAdmin: it.needsAdmin, required: it.required });
    } else if (hasWinget && it.winget) {
      out.push({ id: it.id, label: it.label, kind: 'winget', file: WINGET_FILE, args: ['install', '--id', it.winget, ...WINGET_TAIL], url: null, needsAdmin: it.needsAdmin, required: it.required });
    } else {
      out.push({ id: it.id, label: it.label, kind: 'manual', file: null, args: null, url: it.url, needsAdmin: it.needsAdmin, required: it.required });
    }
  }
  return out;
}

/** `reg query "<키>" /v Path` 출력에서 값 부분만 뽑는다. 값이 없으면 빈 문자열. */
function parseRegPath(text) {
  for (const l of String(text || '').split(/\r?\n/)) {
    const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s*(.*)$/i.exec(l);
    if (m) return m[1].replace(/\s+$/, '');
  }
  return '';
}

/** %NAME%을 env 값으로 바꾼다(이름 대소문자 무시, 없는 변수는 그대로). */
function expandEnv(str, env = process.env) {
  const map = {};
  for (const [k, v] of Object.entries(env || {})) if (typeof v === 'string') map[k.toLowerCase()] = v;
  return String(str ?? '').replace(/%([^%]+)%/g, (whole, name) => (name.toLowerCase() in map ? map[name.toLowerCase()] : whole));
}

const pathKey = s => String(s || '').trim().toLowerCase().replace(/[\\/]+$/, '');

/** 세 PATH(현재·머신·사용자) 합치기. 현재 값 순서 유지, 대소문자·끝 역슬래시 차이는 같은 항목으로 중복 제거, 빈 항목 제거.
 *  머신·사용자 값은 레지스트리 원문(%VAR% 미전개)일 수 있어 env로 전개한다. */
function mergePath(current, machine, user, env = process.env) {
  const seen = new Set();
  const out = [];
  const push = raw => {
    const t = String(raw || '').trim();
    if (!t) return;
    const k = pathKey(t);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };
  String(current || '').split(';').forEach(push);
  expandEnv(machine, env).split(';').forEach(push);
  expandEnv(user, env).split(';').forEach(push);
  return out.join(';');
}

/** 레지스트리의 머신·사용자 PATH를 읽어 지금 env.PATH와 합친 새 PATH 문자열을 돌려준다(반영은 호출자가).
 *  reg 실패(키 없음·명령 없음)는 그 부분을 빈 값으로 보고 계속한다. */
async function refreshPath({ execText: et = execText, env = process.env } = {}) {
  const e = env || {};
  const current = e.PATH || e.Path || '';
  const read = async key => {
    try {
      const r = await et('reg', ['query', key, '/v', 'Path']);
      return r && r.ok ? parseRegPath(r.out) : '';
    } catch { return ''; }
  };
  const machine = await read(MACHINE_KEY);
  const user = await read(USER_KEY);
  return mergePath(current, machine, user, e);
}

/** 항목 하나 설치. 돌려주는 프로메스에 cancel()이 붙어 있다(취소 → 프로세스 트리 종료 → cancelled: true).
 *  표준 출력·표준 오류를 온전한 줄 단위로 onLine에 넘긴다(청크 경계·CRLF 처리, 끝 조각도 넘김).
 *  timeoutMs(기본 15분) 초과면 프로세스 트리를 끊고 timedOut: true. winget '이미 설치됨' 코드도 성공.
 *  spawn 실패(ENOENT 등)는 예외가 아니라 { ok: false } + 오류 줄 한 줄. manual 항목은 오류를 던진다. */
function runInstall(item, { spawn: spawnFn = cpSpawn, onLine = () => {}, timeoutMs = DEFAULT_TIMEOUT_MS, env, killTree: kill = killTree } = {}) {
  if (!item || typeof item !== 'object') throw new Error('설치 항목이 없습니다');
  if (item.kind === 'manual') throw new Error(`수동 설치 항목은 자동으로 설치할 수 없습니다: ${item.label || item.id}`);
  if (!item.file || !Array.isArray(item.args)) throw new Error(`설치 명령이 없습니다: ${item.label || item.id}`);
  const emit = l => { if (l !== '' && l !== null && l !== undefined) onLine(String(l)); };
  const state = { child: null, done: false, timedOut: false, cancelled: false, timer: null, rest: '' };
  const p = new Promise(resolve => {
    const finish = () => { if (!state.done) { state.done = true; if (state.timer) clearTimeout(state.timer); } };
    const feed = chunk => {
      state.rest += chunk;
      const lines = state.rest.split(/\r?\n/);
      state.rest = lines.pop();
      for (const l of lines) onLine(l); // 빈 줄도 온전한 줄로 넘긴다(끝 조각은 close에서 걸러냄)
    };
    const flush = () => { const tail = state.rest; state.rest = ''; emit(tail); };
    const settle = code => {
      finish();
      const c = typeof code === 'number' ? code : -1;
      const ok = !state.timedOut && !state.cancelled && (c === 0 || (item.kind === 'winget' && ALREADY_EXIT.includes(c)));
      resolve({ ok, code: c, timedOut: state.timedOut, cancelled: state.cancelled });
    };
    try {
      state.child = spawnFn(item.file, item.args, { windowsHide: true, env: env || cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish();
      emit(e.message);
      resolve({ ok: false, code: -1, timedOut: false, cancelled: false });
      return;
    }
    state.timer = setTimeout(() => { state.timedOut = true; try { kill(state.child); } catch { /* 이미 끝남 */ } }, timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS);
    for (const s of [state.child.stdout, state.child.stderr]) {
      if (!s || typeof s.on !== 'function') continue;
      if (typeof s.setEncoding === 'function') s.setEncoding('utf8'); // 청크 경계의 멀티바이트 UTF-8 방어
      s.on('data', feed);
    }
    state.child.on('error', e => {
      if (state.done) return;
      flush();
      emit(e.code === 'ENOENT' ? `${item.file}을(를) 찾을 수 없습니다` : e.message);
      settle(-1);
    });
    state.child.on('close', code => {
      if (state.done) return;
      flush();
      settle(code);
    });
  });
  p.cancel = () => {
    if (state.done) return;
    state.cancelled = true;
    try { kill(state.child); } catch { /* 이미 끝남 */ }
  };
  return p;
}

/** 계획 항목을 순서대로 설치. 하나가 실패해도 다음 항목을 계속하고 항목별 결과 배열을 돌려준다.
 *  진행은 deps.onEvent({ id, phase: 'start'|'line'|'done', line?, result? }). manual 항목은 건너뛰고 skipped: true. */
async function installAll(items, deps = {}) {
  const onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : () => {};
  const results = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.id) continue;
    if (item.kind === 'manual') {
      onEvent({ id: item.id, phase: 'start' });
      const result = { id: item.id, ok: true, skipped: true };
      results.push(result);
      onEvent({ id: item.id, phase: 'done', result });
      continue;
    }
    onEvent({ id: item.id, phase: 'start' });
    let result;
    try {
      const r = await runInstall(item, {
        spawn: deps.spawn, env: deps.env, timeoutMs: deps.timeoutMs, killTree: deps.killTree,
        onLine: line => onEvent({ id: item.id, phase: 'line', line }),
      });
      result = { id: item.id, ...r };
    } catch (e) {
      result = { id: item.id, ok: false, code: -1, timedOut: false, cancelled: false, error: e.message };
    }
    results.push(result);
    onEvent({ id: item.id, phase: 'done', result });
  }
  return results;
}

module.exports = {
  ITEMS, guessPaths, detect, detectAll, plan,
  parseRegPath, expandEnv, mergePath, refreshPath,
  runInstall, installAll,
};
