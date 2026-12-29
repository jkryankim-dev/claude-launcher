'use strict';
// src/core/bridge.js 테스트: history·runs·studio·chat IPC 본문의 검증·조립.
// history·runs는 실제 모듈을 임시 폴더 픽스처로 돌리고, 채팅 호스트·키·claude 경로는 가짜를 주입한다.
// buildChatSession(runtime/start-session.mjs)과 스튜디오 도구(runtime/studio.mjs)는 실제 파일을 동적 import해 쓴다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const history = require('../src/core/history');
const runs = require('../src/core/runs');
const { createBridge, CHAT_ID_RE } = require('../src/core/bridge');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
const UUID = '1f0e8d9a-2345-4bc8-8d9a-c0ffee123456';
const KEY = 'zk-bridge-secret-1234';

let mods = null;
async function getMods() {
  if (!mods) {
    const ss = await import(pathToFileURL(path.join(ROOT, 'runtime', 'start-session.mjs')).href);
    const st = await import(pathToFileURL(path.join(ROOT, 'runtime', 'studio.mjs')).href);
    mods = { buildChat: ss.buildChatSession, studio: st };
  }
  return mods;
}

// ── 가짜 채팅 호스트: 호출 기록 + 살아 있는 세션 집합 ──
function fakeChatHost(over = {}) {
  const calls = { open: [], send: [], respond: [], interrupt: [], close: [], setModel: [], setPermissionMode: [], commands: [] };
  const live = new Set();
  return {
    calls, live,
    async open(o) { calls.open.push(o); if (over.openFail) return { ok: false, error: over.openFail }; live.add(o.id); return { ok: true }; },
    send(id, d) { calls.send.push([id, d]); return live.has(id) ? { ok: true } : { ok: false, error: '닫힌 세션입니다' }; },
    respond(id, rid, a) { calls.respond.push([id, rid, a]); return { ok: true }; },
    interrupt(id) { calls.interrupt.push(id); return live.has(id) ? { ok: true } : { ok: false, error: '닫힌 세션입니다' }; },
    async setModel(id, m) { calls.setModel.push([id, m]); return { ok: true }; },
    async setPermissionMode(id, m) { calls.setPermissionMode.push([id, m]); return { ok: true, mode: m }; },
    async commands(id) { calls.commands.push(id); return [{ name: 'review', description: '리뷰', argumentHint: '<file>' }]; },
    close(id) { calls.close.push(id); return live.delete(id); },
    closeAll() { for (const id of [...live]) this.close(id); },
    list() { return [...live].map(id => ({ id, cwd: 'C:/w', sessionId: 's-' + id, model: 'm', busy: false, pending: 0 })); },
  };
}

/** 브리지 의존 주입 꾸러미. projects는 정규화된 프로젝트 모양 그대로. */
function makeDeps(over = {}) {
  const chatHost = over.chatHost || fakeChatHost(over.hostOver || {});
  let n = 0;
  return {
    deps: {
      getConfig: () => ({ projects: over.projects || [], settings: { glmConfigDir: over.glmConfigDir || '' }, defaults: {} }),
      history,
      runs,
      chatHost,
      getStudio: over.getStudio || (async () => (await getMods()).studio),
      getBuildChat: over.getBuildChat || (async () => (await getMods()).buildChat),
      sessionExtra: over.sessionExtra || (() => ({ keyFile: 'K.dpapi', glmConfigDir: '/h/.claude-glm', zaiBaseUrl: 'https://api.z.ai/api/anthropic', fastModel: 'glm-5.3-flash', keepShell: true })),
      resolveClaudeExe: over.resolveClaudeExe || (() => (over.claudeExe === undefined ? 'C:/bin/claude.exe' : over.claudeExe)),
      loadKey: over.loadKey || (() => KEY),
      hasKey: over.hasKey || (() => (over.hasKeyResult === undefined ? true : over.hasKeyResult)),
      newChatId: () => `c${String(++n).padStart(8, '0')}`,
      envBase: over.envBase || { PATH: '/bin' },
      home: over.home || tmp(),
      notifyRuns: over.notifyRuns || (() => {}),
      warn: over.warn || (() => {}),
      existsSync: over.existsSync,
      watchOpts: over.watchOpts,
      roomHost: over.roomHost,
      onRoomEvent: over.onRoomEvent,
      now: over.now,
    },
    chatHost,
  };
}
const P = (over = {}) => ({
  id: 'std1', name: '프로젝트', path: tmp(), mode: 'split', openWith: 'inapp', extraArgs: '',
  main: { model: 'fable', effort: 'high' }, worker: { model: 'glm-5.3', effort: 'max' }, ext: { studio: false }, ...over,
});
/** 일상 대화 프로젝트(config.normalize가 만드는 모양 그대로) */
const EV = (over = {}) => ({
  id: 'everyday', kind: 'everyday', name: '일상 대화', path: tmp(), mode: 'claude', openWith: 'chat', extraArgs: '',
  main: { model: 'fable', effort: 'medium' }, worker: { model: 'glm-5.3', effort: 'max' }, ext: { studio: false }, ...over,
});
const writeSession = (cfgDir, proj, id, text) => {
  const dir = history.projectDir(cfgDir, proj);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd: proj, timestamp: '2026-11-01T00:00:00Z', message: { content: text } }) + '\n');
};
const writeRun = (proj, id, files) => {
  const d = path.join(proj, '.glm', 'runs', id);
  fs.mkdirSync(d, { recursive: true });
  for (const [name, content] of Object.entries(files || {})) fs.writeFileSync(path.join(d, name), content);
};
const META = (p, id, over = {}) => JSON.stringify({
  id, parent: null, children: [], title: `실행 ${id}`, spec: '.glm/tasks/t.md', root: p, cwd: p,
  cfg: { role: 'edit', model: 'glm-5.3', effort: 'high' }, pid: 0, startedAt: '2026-11-01T00:00:00.000Z',
  status: 'done', endedAt: '2026-11-01T00:01:00.000Z', turns: 3, ...over,
});
const SPEC = '---\ntitle: 테스트 실행\n---\n## 목표\n본문.\n';
const PROMPT = '너는 숙련된 작업자다.\n[작업 명세]\n';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 대화 기록 ──
test('historyList: Session.file 미노출·glm/기본 configDir 구분·원격·없는 프로젝트', async () => {
  await getMods();
  const home = tmp(), proj = tmp(), glmCfg = tmp(), envCfg = tmp();
  writeSession(path.join(home, '.claude'), proj, UUID, '기본 폴더 대화');
  writeSession(glmCfg, proj, '2f0e8d9a-2345-4bc8-8d9a-c0ffee123456', 'GLM 대화');
  writeSession(envCfg, proj, '3f0e8d9a-2345-4bc8-8d9a-c0ffee123456', '환경변수 폴더 대화');
  const projects = [
    P({ id: 'std1', path: proj }),
    P({ id: 'glm1', path: proj, mode: 'glm' }),
    P({ id: 'rmt1', path: 'C:\\dev\\r', remote: { host: 'example-host', user: '', port: 0 } }),
  ];
  const b = createBridge(makeDeps({ projects, glmConfigDir: glmCfg, home }).deps);
  const r = await b.historyList('std1', { limit: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.remote, false);
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].id, UUID);
  assert.ok(!('file' in r.sessions[0]), 'Session.file은 렌더러에 나가지 않는다');
  assert.match(r.sessions[0].firstPrompt, /기본 폴더 대화/, '기본값은 ~/.claude');
  const g = await b.historyList('glm1');
  assert.equal(g.ok, true);
  assert.match(g.sessions[0].firstPrompt, /GLM 대화/, 'glm 모드는 GLM 설정 폴더에서 읽는다');
  assert.deepEqual(await b.historyList('rmt1'), { ok: true, remote: true, sessions: [] });
  assert.deepEqual(await b.historyList('nope'), { ok: false, error: '프로젝트를 찾을 수 없습니다' });
  // CLAUDE_CONFIG_DIR 환경변수가 있으면 구독 모드도 그 폴더에서 읽는다
  const b2 = createBridge(makeDeps({ projects: [P({ id: 'env1', path: proj, mode: 'claude' })], home, envBase: { CLAUDE_CONFIG_DIR: envCfg } }).deps);
  const e = await b2.historyList('env1');
  assert.equal(e.sessions.length, 1);
  assert.match(e.sessions[0].firstPrompt, /환경변수 폴더 대화/);
});

test('historyRead·historySearch: UUID 검증·파일 재탐색·검색·원격', async () => {
  await getMods();
  const home = tmp(), proj = tmp();
  const cfg = path.join(home, '.claude');
  writeSession(cfg, proj, UUID, 'npm 이야기');
  writeSession(cfg, proj, '4f0e8d9a-2345-4bc8-8d9a-c0ffee123456', '다른 주제');
  const projects = [P({ path: proj }), P({ id: 'rmt1', path: 'C:\\dev\\r', remote: { host: 'example-host', user: '', port: 0 } })];
  const b = createBridge(makeDeps({ projects, home }).deps);
  const r = await b.historyRead('std1', UUID, { limit: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.total, 1);
  assert.equal(r.messages[0].text, 'npm 이야기');
  assert.deepEqual(await b.historyRead('std1', 'not-a-uuid'), { ok: false, error: '세션 id가 UUID 형식이 아닙니다' });
  assert.equal((await b.historyRead('std1', '5f0e8d9a-2345-4bc8-8d9a-c0ffee123456')).ok, false, '없는 세션 파일');
  assert.equal((await b.historyRead('rmt1', UUID)).ok, false, '원격은 대화 기록 읽기 불가');
  const h = await b.historySearch('std1', 'npm');
  assert.equal(h.ok, true);
  assert.equal(h.hits.length, 1);
  assert.equal(h.hits[0].id, UUID);
  assert.ok(!('file' in h.hits[0]));
  assert.deepEqual((await b.historySearch('std1', 'x')).hits, [], '2자 미만 검색어');
});

// ── GLM 실행 기록 ──
test('runsList·runsRead: 목록·origin(맨 처음 실행의 명세·프롬프트)·검증·원격', async () => {
  await getMods();
  const proj = tmp();
  writeRun(proj, '20260102-010000-01ab', { 'meta.json': META(proj, '20260102-010000-01ab'), 'spec.md': SPEC, 'prompt.md': PROMPT });
  writeRun(proj, '20260102-020000-02cd', { 'meta.json': META(proj, '20260102-020000-02cd', { parent: '20260102-010000-01ab', title: '후속 1' }), 'spec.md': '# 후속1\n' });
  writeRun(proj, '20260102-030000-03ef', { 'meta.json': META(proj, '20260102-030000-03ef', { parent: '20260102-020000-02cd', title: '후속 2' }) });
  writeRun(proj, '20260102-040000-04a0', { 'meta.json': META(proj, '20260102-040000-04a0', { parent: '20260102-030000-03ef' }), 'spec.md': '# 후속3\n' });
  const projects = [P({ path: proj }), P({ id: 'rmt1', path: 'C:\\dev\\r', remote: { host: 'example-host', user: '', port: 0 } })];
  const b = createBridge(makeDeps({ projects }).deps);
  const list = await b.runsList('std1');
  assert.equal(list.ok, true);
  assert.deepEqual(list.runs.map(x => x.id).slice(0, 3), ['20260102-040000-04a0', '20260102-030000-03ef', '20260102-020000-02cd']);
  assert.equal(list.runs[2].resumeOf, '20260102-010000-01ab');
  const one = await b.runsRead('std1', '20260102-020000-02cd');
  assert.equal(one.run.origin.id, '20260102-010000-01ab');
  assert.equal(one.run.origin.title, '실행 20260102-010000-01ab');
  assert.equal(one.run.origin.spec, SPEC, '맨 처음 실행의 명세 원문');
  assert.equal(one.run.origin.prompt, PROMPT);
  const deep = await b.runsRead('std1', '20260102-040000-04a0'); // 3단 사슬도 맨 처음 실행까지 올라간다
  assert.equal(deep.run.origin.id, '20260102-010000-01ab');
  const root = await b.runsRead('std1', '20260102-010000-01ab');
  assert.equal(root.run.origin, undefined, '이어받지 않은 실행에는 origin 없음');
  assert.equal((await b.runsRead('std1', '../x')).ok, false, 'runId 형식 검증');
  assert.deepEqual(await b.runsRead('std1', '20260102-999999-99ff'), { ok: true, run: null }, '형식은 맞지만 없는 실행');
  assert.deepEqual(await b.runsRead('rmt1', '20260102-010000-01ab'), { ok: true, run: null }, '원격은 실행 기록 없음');
  assert.equal((await b.runsList('nope')).ok, false);
});

test('runsWatch·runsUnwatch: 변화 알림({projectId})·해제·없는 프로젝트', async () => {
  await getMods();
  const proj = tmp();
  const notified = [];
  const projects = [P({ path: proj })];
  const b = createBridge(makeDeps({ projects, notifyRuns: d => notified.push(d), watchOpts: { debounceMs: 40, pollMs: 120 } }).deps);
  assert.deepEqual(await b.runsWatch('nope'), { ok: false, error: '프로젝트를 찾을 수 없습니다' });
  assert.equal((await b.runsWatch('std1')).ok, true);
  writeRun(proj, '20260102-030000-01ab', { 'meta.json': META(proj, '20260102-030000-01ab') });
  const t0 = Date.now();
  while (!notified.length && Date.now() - t0 < 5000) await sleep(100);
  assert.deepEqual(notified[0], { projectId: 'std1' });
  assert.equal((await b.runsUnwatch('std1')).ok, true);
  const at = notified.length;
  writeRun(proj, '20260102-040000-02cd', { 'meta.json': META(proj, '20260102-040000-02cd') });
  await sleep(600);
  assert.equal(notified.length, at, 'unwatch 뒤에는 알림 없음');
});

// ── 스튜디오 조직도 ──
test('studioOrg: 꺼짐·org.json 없음·깨짐·검증 오류·경고·원격·없는 프로젝트', async () => {
  await getMods();
  const off = tmp(), empty = tmp(), broken = tmp(), warn = tmp(), bad = tmp();
  fs.mkdirSync(path.join(broken, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(broken, '.studio', 'org.json'), '{ 깨진 json');
  const warnOrg = { schema: 1, name: 's', director: { name: '디렉터' }, departments: [{ id: 'design', name: '기획' }, { id: 'art', name: '아트' }], roles: [{ id: 'r1', dept: 'design', name: '역할', when: '언제', engine: 'claude', model: 'opus', reports_to: 'director', brief: 'b' }] };
  fs.mkdirSync(path.join(warn, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(warn, '.studio', 'org.json'), JSON.stringify(warnOrg)); // art 부서에 역할 0개 → 경고
  fs.mkdirSync(path.join(bad, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(bad, '.studio', 'org.json'), JSON.stringify({ ...warnOrg, roles: [{ ...warnOrg.roles[0], id: 'Bad ID' }] }));
  const projects = [
    P({ id: 'off1', path: off }),
    P({ id: 'emp1', path: empty, ext: { studio: true } }),
    P({ id: 'brk1', path: broken, ext: { studio: true } }),
    P({ id: 'wrn1', path: warn, ext: { studio: true } }),
    P({ id: 'bad1', path: bad, ext: { studio: true } }),
    P({ id: 'rmt1', path: 'C:\\dev\\r', ext: { studio: true }, remote: { host: 'example-host', user: '', port: 0 } }),
  ];
  const b = createBridge(makeDeps({ projects }).deps);
  assert.deepEqual(await b.studioOrg('off1'), { ok: true, enabled: false, org: null, warnings: [] });
  assert.deepEqual(await b.studioOrg('emp1'), { ok: true, enabled: true, org: null, warnings: [] }, 'org.json 없으면 org:null');
  const brk = await b.studioOrg('brk1');
  assert.equal(brk.enabled, true);
  assert.equal(brk.org, null);
  assert.match(brk.error, /해석하지 못했습니다/);
  const wrn = await b.studioOrg('wrn1');
  assert.equal(wrn.error, null);
  assert.equal(wrn.org.name, 's');
  assert.ok(wrn.warnings.some(w => /art.*역할이 0개/.test(w)), JSON.stringify(wrn.warnings));
  const badr = await b.studioOrg('bad1');
  assert.match(badr.error, /조직도 오류/);
  assert.equal(badr.org.roles[0].id, 'Bad ID', '깨졌어도 org는 돌려준다');
  assert.deepEqual(await b.studioOrg('rmt1'), { ok: true, enabled: true, org: null, warnings: [] });
  assert.deepEqual(await b.studioOrg('nope'), { ok: false, error: '프로젝트를 찾을 수 없습니다' });
});

// ── 채팅 ──
test('chatOpen: 검증(없는 프로젝트·원격·폴더·키·resume UUID)과 host.open 인자', async () => {
  await getMods();
  const proj = tmp();
  const projects = [
    P({ path: proj, extraArgs: '--permission-mode plan --verbose' }),
    P({ id: 'glm1', path: proj, mode: 'glm' }),
    P({ id: 'rmt1', path: 'C:\\dev\\r', remote: { host: 'example-host', user: '', port: 0 } }),
    P({ id: 'gone1', path: path.join(tmp(), '없는폴더') }),
  ];
  const { deps, chatHost } = makeDeps({ projects, hasKeyResult: false });
  const b = createBridge(deps);
  assert.deepEqual(await b.chatOpen({ projectId: 'nope' }), { ok: false, error: '프로젝트를 찾을 수 없습니다' });
  assert.deepEqual(await b.chatOpen({ projectId: 'rmt1' }), { ok: false, error: '원격 프로젝트는 채팅을 아직 지원하지 않습니다. 터미널로 여세요' });
  assert.match((await b.chatOpen({ projectId: 'gone1' })).error, /폴더가 없습니다/);
  assert.match((await b.chatOpen({ projectId: 'glm1' })).error, /z\.ai 키가 필요합니다/);
  assert.match((await b.chatOpen({ projectId: 'std1', resume: 'junk' })).error, /UUID/);

  const r = await b.chatOpen({ projectId: 'std1' });
  assert.deepEqual(r, { ok: true, chatId: 'c00000001' });
  const o = chatHost.calls.open[0];
  assert.equal(o.id, 'c00000001');
  assert.equal(o.cwd, proj);
  assert.equal(o.model, 'fable');
  assert.equal(o.effort, 'high');
  assert.equal(o.permissionMode, 'plan', 'extraArgs의 --permission-mode');
  assert.deepEqual(o.extraArgs, { chrome: null, verbose: null }, 'Claude in Chrome 기본 + 사용자 인자');
  assert.equal(o.claudePath, 'C:/bin/claude.exe');
  assert.equal(o.resume, undefined);
  assert.equal(o.env.GLM_DELEGATE, 'off', '키가 없어 GLM 등급은 Claude 하위 모델로 대체');
  assert.equal(o.env.GLM_MODEL, undefined);
  assert.ok(!('CLAUDE_CONFIG_DIR' in o.env), '구독 모드는 기본 설정 폴더');

  const r2 = await b.chatOpen({ projectId: 'std1', resume: UUID });
  assert.equal(chatHost.calls.open[1].resume, UUID);

  const noExe = createBridge(makeDeps({ projects, claudeExe: null }).deps);
  assert.match((await noExe.chatOpen({ projectId: 'std1' })).error, /claude 실행 파일을 찾을 수 없습니다/);
  const failHost = createBridge(makeDeps({ projects, hostOver: { openFail: '이미 열린 세션 id입니다' } }).deps);
  assert.deepEqual(await failHost.chatOpen({ projectId: 'std1' }), { ok: false, error: '이미 열린 세션 id입니다' });
});

test('chatOpen: glm 키는 env로만 전달되고 반환값에는 없다', async () => {
  await getMods();
  const proj = tmp();
  const projects = [P({ id: 'glm1', path: proj, mode: 'glm' })];
  const { deps, chatHost } = makeDeps({ projects });
  const b = createBridge(deps);
  const r = await b.chatOpen({ projectId: 'glm1' });
  assert.equal(r.ok, true);
  const o = chatHost.calls.open[0];
  assert.equal(o.env.ANTHROPIC_AUTH_TOKEN, KEY, '키는 세션 환경으로만 흘러간다');
  assert.equal(o.model, 'glm-5.3');
  assert.equal(o.effort, 'max');
  assert.equal(o.env.CLAUDE_CONFIG_DIR, '/h/.claude-glm');
  assert.ok(!JSON.stringify(r).includes(KEY), 'chatOpen 반환값에 평문 키 없음');
});

test('chatOpen: ext.studio면 ensureStudio를 부르고 STUDIO_TOOL/STUDIO_ORG가 환경에 들어간다(실패는 경고로만)', async () => {
  await getMods();
  const mods = await getMods();
  const proj = tmp();
  const ensured = [];
  const getStudio = async () => ({
    ensureStudio: dir => { ensured.push(dir); if (dir === 'THROW') throw new Error('읽기 전용 폴더'); return { seeded: true, written: [], removed: [], kept: [], warnings: [] }; },
    validateOrg: mods.studio.validateOrg,
  });
  const projects = [P({ id: 'stud1', path: proj, ext: { studio: true } })];
  const warns = [];
  const { deps, chatHost } = makeDeps({ projects, getStudio, warn: m => warns.push(m) });
  const b = createBridge(deps);
  assert.equal((await b.chatOpen({ projectId: 'stud1' })).ok, true);
  assert.deepEqual(ensured, [proj]);
  const o = chatHost.calls.open[0];
  assert.equal(o.env.STUDIO_ORG, path.join(proj, '.studio', 'org.json'));
  assert.ok(o.env.STUDIO_TOOL.endsWith('studio.mjs'), o.env.STUDIO_TOOL);
  // ensureStudio가 던져도 채팅은 연다(경고만)
  const p2 = [P({ id: 'stud1', path: 'THROW', ext: { studio: true } })];
  const b2 = createBridge(makeDeps({ projects: p2, getStudio, warn: m => warns.push(m), existsSync: () => true }).deps);
  assert.equal((await b2.chatOpen({ projectId: 'stud1' })).ok, true);
  assert.ok(warns.some(w => /실패/.test(w)), JSON.stringify(warns));
});

test('chat 래퍼: chatId·requestId 검증, chatList의 projectId 병합·정리, closeAll', async () => {
  await getMods();
  const projA = tmp(), projB = tmp();
  const projects = [P({ id: 'pa', path: projA }), P({ id: 'pb', path: projB })];
  const { deps, chatHost } = makeDeps({ projects });
  const b = createBridge(deps);
  const a = await b.chatOpen({ projectId: 'pa' });
  const c = await b.chatOpen({ projectId: 'pb' });
  assert.ok(CHAT_ID_RE.test(a.chatId) && CHAT_ID_RE.test(c.chatId));

  assert.equal(b.chatSend('bad-id', { text: 'x' }).ok, false);
  assert.deepEqual(b.chatSend(a.chatId, { text: '안녕' }), { ok: true });
  assert.equal(b.chatRespond(a.chatId, '', { allow: true }).ok, false);
  assert.deepEqual(b.chatRespond(a.chatId, 'req1', { allow: true }), { ok: true });
  assert.equal(b.chatInterrupt('nope!!').ok, false);
  assert.deepEqual(b.chatInterrupt(a.chatId), { ok: true });
  assert.equal((await b.chatSetModel(a.chatId, ' ')).ok, false);
  assert.deepEqual(await b.chatSetModel(a.chatId, 'opus'), { ok: true });
  assert.equal((await b.chatSetPermissionMode(a.chatId, 'plan')).ok, true);
  const cmds = await b.chatCommands(a.chatId);
  assert.deepEqual(cmds, { ok: true, commands: [{ name: 'review', description: '리뷰', argumentHint: '<file>' }] });
  assert.equal((await b.chatCommands('zzz')).ok, false);

  const list = b.chatList();
  assert.equal(list.ok, true);
  assert.deepEqual(list.chats.map(x => x.projectId).sort(), ['pa', 'pb']);
  assert.ok(list.chats.every(x => CHAT_ID_RE.test(x.id) && x.cwd && 'sessionId' in x && 'busy' in x && 'pending' in x));
  assert.deepEqual(await b.chatClose(c.chatId), { ok: true });
  assert.equal(b.chatList().chats.length, 1);
  assert.deepEqual(await b.chatClose(c.chatId), { ok: false, error: '세션을 찾을 수 없습니다' }, '두 번 닫기');
  b.closeAll();
  assert.deepEqual(b.chatList().chats, [], 'closeAll이 전부 닫는다');
  assert.deepEqual(chatHost.calls.close.length >= 2, true);
});

test('bridge 결과 전반에 평문 키가 없다', async () => {
  await getMods();
  const proj = tmp();
  writeRun(proj, '20260102-010000-01ab', { 'meta.json': META(proj, '20260102-010000-01ab', { warnings: ['경고'] }), 'spec.md': SPEC, 'prompt.md': PROMPT });
  const home = tmp();
  writeSession(path.join(home, '.claude'), proj, UUID, '대화');
  const projects = [P({ path: proj, mode: 'glm' })];
  const b = createBridge(makeDeps({ projects, home }).deps);
  const results = [
    await b.historyList('std1'), await b.historyRead('std1', UUID), await b.historySearch('std1', '대화'),
    await b.runsList('std1'), await b.runsRead('std1', '20260102-010000-01ab'), await b.studioOrg('std1'),
    b.chatList(), b.chatSend('c12345678', { text: 'x' }),
  ];
  for (const r of results) assert.ok(!JSON.stringify(r).includes(KEY), `평문 키 유출: ${JSON.stringify(r).slice(0, 80)}`);
});

test('chatOpen(분담): 배정표가 appendSystemPrompt로, ensureStudio에 { tiers, mainModel }이 전달된다', async () => {
  await getMods();
  const mods = await getMods();
  const proj = tmp();
  const seen = [];
  const getStudio = async () => ({
    ensureStudio: (dir, opts) => { seen.push([dir, opts]); return { seeded: false, warnings: [] }; },
    validateOrg: mods.studio.validateOrg,
  });
  const tiers = {
    t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
    t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
  };
  const projects = [P({ id: 'sp1', path: proj, tiers, ext: { studio: true }, extraArgs: '--append-system-prompt "내 지침"' })];
  const { deps, chatHost } = makeDeps({ projects, getStudio });
  const b = createBridge(deps);
  assert.equal((await b.chatOpen({ projectId: 'sp1' })).ok, true);
  assert.deepEqual(seen, [[proj, { tiers, mainModel: 'fable' }]]);
  const o = chatHost.calls.open[0];
  assert.ok(o.appendSystemPrompt.startsWith('## 작업 배정표 (이 세션)'));
  assert.ok(o.appendSystemPrompt.endsWith('\n\n내 지침'), '사용자 append는 뒤에 합쳐진다');
  assert.ok(!o.extraArgs || !('append-system-prompt' in o.extraArgs), 'extraArgs에 중복으로 넣지 않는다');
  assert.equal(o.env.GLM_DELEGATE, 'on');
  assert.ok(JSON.parse(o.env.GLM_TIERS)['3'].claude === 'sonnet');
  assert.ok(!JSON.stringify(o).includes(KEY.replace('zk-', 'NOPE')), '배정표에 비밀값 없음');
});

test('chatOpen: claude 모드는 배정표 없음, 분담이 아니면 조직도를 심지 않고 안내 경고', async () => {
  await getMods();
  const mods = await getMods();
  const proj = tmp();
  const ensured = [];
  const getStudio = async () => ({ ensureStudio: dir => { ensured.push(dir); return { seeded: false, warnings: [] }; }, validateOrg: mods.studio.validateOrg });
  const warns = [];
  const projects = [P({ id: 'cl1', path: proj, mode: 'claude', ext: { studio: true } })];
  const { deps, chatHost } = makeDeps({ projects, getStudio, warn: m => warns.push(m) });
  const b = createBridge(deps);
  assert.equal((await b.chatOpen({ projectId: 'cl1' })).ok, true);
  assert.deepEqual(ensured, [], 'ensureStudio를 부르지 않는다');
  assert.ok(warns.includes('조직도는 분담 모드에서만 씁니다 — 이번 세션에는 심지 않았습니다.'), JSON.stringify(warns));
  const o = chatHost.calls.open[0];
  assert.equal(o.appendSystemPrompt, undefined);
  assert.equal(o.env.STUDIO_ORG, undefined);
  assert.equal(o.env.GLM_TIERS, undefined);
});

// ── 대화방 ──
function fakeRoomHost(over = {}) {
  const calls = { open: 0, send: 0, pause: 0, resume: 0, stop: 0, close: 0, respond: 0, list: 0, closeAll: 0 };
  const snap = over.rooms && over.rooms[0] ? over.rooms[0] : { room: 'r00000001', projectId: 'std1', state: 'running', messages: [] };
  return {
    calls,
    async open(d) {
      calls.open++; calls.openArg = d;
      if (!(d && typeof d.problem === 'string' && d.problem.trim())) return { ok: false, error: '문제를 입력하세요' };
      return over.openResult !== undefined ? over.openResult : { ok: true, room: 'r00000001' };
    },
    send(id, d) { calls.send++; calls.sendArg = [id, d]; return { ok: true }; },
    pause(id) { calls.pause++; calls.pauseArg = id; return { ok: true }; },
    resume(id) { calls.resume++; calls.resumeArg = id; return { ok: true }; },
    stop(id) { calls.stop++; calls.stopArg = id; return { ok: true }; },
    close(id) { calls.close++; calls.closeArg = id; return { ok: true }; },
    respond(id, d) { calls.respond++; calls.respondArg = [id, d]; return { ok: true }; },
    list() { calls.list++; return over.rooms || [snap]; },
    get: () => snap,
    onChatEvent: () => {},
    owns: id => (over.owns || []).includes(id),
    closeAll() { calls.closeAll++; },
  };
}

test('room 래퍼: 검증(roomId·model override) 후 위임, roomOpen은 room+snapshot, roomList는 rooms', async () => {
  await getMods();
  const roomHost = fakeRoomHost();
  const b = createBridge(makeDeps({ projects: [P()], roomHost }).deps);
  assert.equal(roomHost.calls.open, 0, '아직 아무 방도 안 열었다');
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ model: 'bad model!' }] })).error, /참가자 모델 이름/);
  assert.equal(roomHost.calls.open, 0, 'override 검증 실패로 열지도 않는다');
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ effort: 'HIGH' }] })).error, /참가자 effort/);
  assert.equal((await b.roomOpen(null)).ok, false);
  const r = await b.roomOpen({ projectId: 'std1', problem: '버그를 잡아라', maxRounds: 3, participants: [{ name: '알파', model: 'opus' }] });
  assert.deepEqual(Object.keys(r).sort(), ['ok', 'room', 'snapshot']);
  assert.equal(r.room, 'r00000001');
  assert.equal(r.snapshot.room, 'r00000001');
  assert.equal(roomHost.calls.openArg.problem, '버그를 잡아라');

  assert.equal(b.roomSend('r12345!!', { text: 'x' }).ok, false);
  assert.equal(b.roomSend({ room: 'r00000001' }).ok, false, 'text 없음');
  assert.deepEqual(b.roomSend({ room: 'r00000001', text: '한마디' }), { ok: true });
  assert.deepEqual(roomHost.calls.sendArg, ['r00000001', { text: '한마디' }]);
  for (const [fn, arg] of [[b.roomPause, 'pause'], [b.roomResume, 'resume'], [b.roomStop, 'stop'], [b.roomClose, 'close']]) {
    assert.equal(fn({ room: 'bad' }).ok, false);
    assert.equal(fn({ room: 'r00000001' }).ok, true);
    assert.equal(roomHost.calls[arg + 'Arg'], 'r00000001');
  }
  assert.equal(b.roomRespond({ room: 'x', requestId: 'r1' }).ok, false, 'roomId 형식');
  assert.equal(b.roomRespond({ room: 'r00000001' }).ok, false, 'requestId 없음');
  assert.deepEqual(b.roomRespond({ room: 'r00000001', requestId: 'req1', allow: true, always: true }), { ok: true });
  assert.deepEqual(roomHost.calls.respondArg, ['r00000001', { room: 'r00000001', requestId: 'req1', allow: true, always: true }]);
  const list = b.roomList();
  assert.equal(list.ok, true);
  assert.equal(list.rooms.length, 1);
});

test('roomOpen 통합: 참가자 세션 조립(모델·effort 덮어쓰기·지침 병합)과 chatList에서 참가자 숨김', async () => {
  await getMods();
  const roomEvs = [];
  const projects = [P({ id: 'std1' }), P({ id: 'glm1', path: tmp(), mode: 'glm' })];
  const { deps, chatHost } = makeDeps({ projects, hasKeyResult: false, onRoomEvent: ev => roomEvs.push(ev) });
  const b = createBridge(deps);
  assert.match((await b.roomOpen({ projectId: 'glm1', problem: 'x' })).error, /z\.ai 키가 필요합니다/);
  assert.match((await b.roomOpen({ projectId: 'nope', problem: 'x' })).error, /프로젝트를 찾을 수 없습니다/);
  assert.equal(chatHost.calls.open.length, 0, '검증 실패로 세션을 열지 않았다');

  const chat = await b.chatOpen({ projectId: 'std1' }); // 일반 채팅 1개 — 참가자와 구분용
  const r = await b.roomOpen({ projectId: 'std1', problem: '로그인 버그를 잡아라', participants: [{ name: '알파', model: 'opus', effort: 'low' }, { name: '베타' }] });
  assert.equal(r.ok, true);
  assert.match(r.room, /^r[0-9a-z]{8}$/);
  assert.equal(r.snapshot.state, 'running');
  assert.equal(r.snapshot.problem, '로그인 버그를 잡아라');
  const parts = r.snapshot.participants;
  assert.deepEqual(parts.map(p => [p.key, p.name]), [['a', '알파'], ['b', '베타']]);
  assert.deepEqual([parts[0].model, parts[0].effort], ['opus', 'low'], '덮어쓴 값');
  assert.deepEqual([parts[1].model, parts[1].effort], ['fable', 'high'], '안 주면 폴더 값');
  const opens = chatHost.calls.open;
  assert.equal(opens.length, 3, '일반 채팅 1 + 참가자 2');
  assert.equal(opens[1].id, parts[0].chatId, '참가자 chatId를 방이 정해 준다');
  assert.equal(opens[1].model, 'opus');
  assert.equal(opens[1].effort, 'low');
  assert.ok(opens[1].appendSystemPrompt.includes('작업 배정표'), '폴더 배정표는 그대로');
  const sp = opens[1].appendSystemPrompt;
  assert.ok(sp.includes('## 대화방 참가 지침') && sp.indexOf('작업 배정표') < sp.indexOf('## 대화방 참가 지침'), '참가자 지침이 appendSystemPrompt 끝에 붙는다');
  assert.ok(opens[1].appendSystemPrompt.includes('알파') && opens[1].appendSystemPrompt.includes('베타의 발언'));
  assert.ok(opens[2].appendSystemPrompt.includes('[알파의 발언]'), 'b의 지침은 상대 이름으로');
  assert.ok(roomEvs.some(e => e.type === 'opened'), 'onRoomEvent로 방 이벤트가 나간다');
  // 일반 채팅만 목록에 나오고 참가자 세션은 숨겨진다
  const chats = b.chatList().chats;
  assert.deepEqual(chats.map(s => s.id), [chat.chatId]);
  assert.deepEqual(await b.roomClose({ room: r.room }), { ok: true });
  assert.deepEqual(chatHost.calls.close, parts.map(p => p.chatId), '방 닫기가 참가자 세션을 닫는다');
  assert.deepEqual(b.chatList().chats.map(s => s.id), [chat.chatId]);
});

test('buildChatSession 덮어쓰기: model·effort는 모드의 실제 모델에, appendExtra는 지침 끝에', async () => {
  const { buildChat } = await getMods();
  const env = { PATH: '/bin' };
  const split = P({ mode: 'split' });
  const over = buildChat(split, { env, key: '', home: tmp() }, { model: 'opus', effort: 'low', appendExtra: '참가자 지침' });
  assert.equal(over.model, 'opus');
  assert.equal(over.effort, 'low');
  assert.ok(over.appendSystemPrompt.endsWith('참가자 지침'));
  const plain = buildChat(split, { env, key: '', home: tmp() });
  assert.equal(plain.model, 'fable', '덮어쓰지 않으면 폴더 값 그대로(회귀)');
  const glm = buildChat(P({ mode: 'glm', path: tmp() }), { env, key: 'zk', home: tmp() }, { model: 'glm-4.7', effort: 'high' });
  assert.equal(glm.model, 'glm-4.7');
  assert.equal(glm.env.ANTHROPIC_MODEL, 'glm-4.7', 'glm 환경도 함께 따라온다');
  assert.equal(glm.effort, 'high');
});

// ── 대화방: 참가자별 폴더·이어받기(fork) ──
const UUID2 = '99999999-8888-7777-6666-555555555555';

test('roomOpen 참가자 검증: 없는 폴더·원격·UUID·기록에 없는 대화·같은 대화 이중 원본(모두 세션 열기 전)', async () => {
  await getMods();
  const home = tmp(), proj = tmp();
  writeSession(path.join(home, '.claude'), proj, UUID, '대화 A');
  const projects = [
    P({ path: proj }),
    P({ id: 'gone', path: path.join(tmp(), '없는폴더') }),
    P({ id: 'rmt', path: 'C:\\dev\\r', remote: { host: 'example-host', user: '', port: 0 } }),
  ];
  const { deps, chatHost } = makeDeps({ projects, home });
  const b = createBridge(deps);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ projectId: 'nope' }] })).error, /^A: 프로젝트를 찾을 수 없습니다/);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ name: '알파', projectId: 'rmt' }] })).error, /^알파: 원격 프로젝트는/);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ projectId: 'gone' }] })).error, /^A: 폴더가 없습니다/);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ resume: 'junk' }] })).error, /^A: 이어하기 세션 id가 UUID 형식이 아닙니다$/);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ resume: UUID2 }] })).error, /^A가 고른 대화를 찾을 수 없습니다$/);
  assert.match((await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ resume: UUID, fork: false }, { resume: UUID, fork: false }] })).error, /같은 원본 대화를 그대로 이어 쓰려고/);
  assert.equal(chatHost.calls.open.length, 0, '검증 실패로 세션을 열지 않았다');
  // 하나라도 fork면 허용한다(같은 맥락을 가진 두 참가자)
  const ok = await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ resume: UUID, fork: false }, { resume: UUID }] });
  assert.equal(ok.ok, true);
  await b.roomClose({ room: ok.room });
});

test('roomOpen: 참가자마다 자기 폴더의 설정으로 세션을 조립하고 forkSession·sourceTitle이 흐른다', async () => {
  await getMods();
  const home = tmp(), projA = tmp(), projG = tmp();
  writeSession(path.join(home, '.claude'), projA, UUID, '계산서 목록 점검');
  const projects = [P({ id: 'pa', path: projA }), P({ id: 'pg', path: projG, mode: 'glm' })];
  const { deps, chatHost } = makeDeps({ projects, home });
  const b = createBridge(deps);
  const r = await b.roomOpen({ projectId: 'pa', problem: '같은 문제를 두 폴더에서', participants: [
    { name: '알파', resume: UUID }, // fork 기본 true
    { name: '베타', projectId: 'pg' },
  ] });
  assert.equal(r.ok, true);
  const opens = chatHost.calls.open;
  assert.equal(opens.length, 2);
  assert.equal(opens[0].cwd, projA, 'a는 방 폴더');
  assert.equal(opens[0].resume, UUID);
  assert.equal(opens[0].forkSession, true, 'fork 기본값은 복사본');
  assert.equal(opens[0].env.GLM_DELEGATE, 'on', 'a는 분담 폴더 환경');
  assert.equal(opens[1].cwd, projG, 'b는 참가자 폴더');
  assert.equal(opens[1].resume, undefined, 'b는 새 세션');
  assert.equal(opens[1].forkSession, undefined);
  assert.equal(opens[1].env.CLAUDE_CONFIG_DIR, '/h/.claude-glm', 'b는 glm 폴더 환경');
  assert.equal(opens[1].model, 'glm-5.3');
  // 스냅숏 새 필드와 서로 다른 폴더 지침
  const [p0, p1] = r.snapshot.participants;
  assert.equal(p0.projectId, 'pa');
  assert.equal(p0.resume, UUID);
  assert.equal(p0.fork, true);
  assert.equal(p0.sourceTitle, '계산서 목록 점검');
  assert.equal(p1.projectId, 'pg');
  assert.equal(p1.resume, null);
  assert.match(opens[0].appendSystemPrompt, /상대는 다른 폴더\(/);
  assert.match(opens[1].appendSystemPrompt, /상대는 다른 폴더\(/);
  assert.ok(opens[0].appendSystemPrompt.includes('이전 대화의 맥락을 가진 채'), '이어받은 a의 지침');
  assert.ok(!opens[1].appendSystemPrompt.includes('이전 대화의 맥락을 가진 채'), '새 세션 b에는 맥락 단락 없음');
  await b.roomClose({ room: r.room });
  // fork:false면 원본 그대로(forkSession 없음)
  const r2 = await b.roomOpen({ projectId: 'pa', problem: 'x', participants: [{ resume: UUID, fork: false }, {}] });
  assert.equal(r2.ok, true);
  assert.equal(chatHost.calls.open[2].forkSession, undefined, 'fork:false는 원본 세션에 이어 쓴다');
  assert.equal(chatHost.calls.open[2].resume, UUID);
  await b.roomClose({ room: r2.room });
  // 일반 채팅 이어하기(chatOpen)에는 forkSession이 흐르지 않는다(회귀)
  await b.chatOpen({ projectId: 'pa', resume: UUID });
  assert.equal(chatHost.calls.open[4].resume, UUID);
  assert.equal(chatHost.calls.open[4].forkSession, undefined);
});

test('roomOpen: 참가자 폴더가 GLM만인데 키가 없으면 참가자 이름을 밝힌 오류', async () => {
  await getMods();
  const projects = [P({ id: 'pa', path: tmp() }), P({ id: 'pg', path: tmp(), mode: 'glm' })];
  const b = createBridge(makeDeps({ projects, hasKeyResult: false }).deps);
  const r = await b.roomOpen({ projectId: 'pa', problem: 'x', participants: [{ name: '알파' }, { name: '베타', projectId: 'pg' }] });
  assert.match(r.error, /^베타: GLM만 모드는 z\.ai 키가 필요합니다/);
});

test('roomOpen: sourceTitle은 60자로 자른다(기록에 있는 오래된 대화도 찾는다)', async () => {
  await getMods();
  const home = tmp(), proj = tmp();
  writeSession(path.join(home, '.claude'), proj, UUID, '가'.repeat(200));
  const b = createBridge(makeDeps({ projects: [P({ path: proj })], home }).deps);
  const r = await b.roomOpen({ projectId: 'std1', problem: 'x', participants: [{ resume: UUID }, {}] });
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.participants[0].sourceTitle.length, 60, '60자 상한');
  await b.roomClose({ room: r.room });
});

// ── 일상 대화 ──
test('chatOpen(일상 대화): 폴더 자동 생성, 키 없어도 열리고, 전용 프롬프트·settingSources·kind·resume이 흐른다', async () => {
  await getMods();
  const dir = path.join(tmp(), '런처 홈 공백', 'everyday'); // 아직 없는 폴더(공백·한글 경로)
  const projects = [P({ path: tmp() }), EV({ path: dir })];
  const { deps, chatHost } = makeDeps({ projects, hasKeyResult: false });
  const b = createBridge(deps);
  const r = await b.chatOpen({ projectId: 'everyday' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(fs.statSync(dir).isDirectory(), '작업 폴더를 만들었다');
  const o = chatHost.calls.open[0];
  assert.equal(o.cwd, dir);
  assert.equal(o.kind, 'everyday');
  assert.ok(o.systemPrompt.startsWith('너는 Claude다.'), '전용 시스템 프롬프트');
  assert.ok(o.systemPrompt.includes(dir), '프롬프트에 작업 폴더');
  assert.match(o.systemPrompt, /오늘 날짜는 \d{4}-\d{2}-\d{2} 이다\./);
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.appendSystemPrompt, undefined, '배정표 없음');
  assert.equal(o.extraArgs, undefined, '--chrome 기본 없음');
  assert.equal(o.env.GLM_DELEGATE, 'off');
  assert.equal(o.env.GLM_MODEL, undefined);
  assert.equal(o.env.GLM_TIERS, undefined);
  assert.equal(o.env.STUDIO_ORG, undefined);
  assert.equal(o.env.ANTHROPIC_AUTH_TOKEN, undefined, 'z.ai 키는 안 쓴다');
  // resume(지난 대화 이어 하기)도 같은 인자로 동작한다
  const r2 = await b.chatOpen({ projectId: 'everyday', resume: UUID });
  assert.equal(r2.ok, true);
  assert.equal(chatHost.calls.open[1].resume, UUID);
  assert.equal(chatHost.calls.open[1].kind, 'everyday');
  // 폴더가 이미 있어도 그대로 연다
  assert.equal((await b.chatOpen({ projectId: 'everyday' })).ok, true);
});

test('chatOpen(일상 대화): 폴더를 만들 수 없으면 기존 "폴더가 없습니다" 형식의 오류', async () => {
  await getMods();
  const file = path.join(tmp(), '그냥파일.txt');
  fs.writeFileSync(file, 'x');
  const projects = [EV({ path: path.join(file, 'everyday') })]; // 폴더 아래에 폴더를 못 만드는 경로
  const b = createBridge(makeDeps({ projects }).deps);
  const r = await b.chatOpen({ projectId: 'everyday' });
  assert.equal(r.ok, false);
  assert.match(r.error, /폴더가 없습니다/);
});

test('일상 대화: 위임 기록·조직도 조회는 빈 결과, 감시도 조용히 성공', async () => {
  await getMods();
  const projects = [EV()];
  const b = createBridge(makeDeps({ projects }).deps);
  assert.deepEqual(await b.runsList('everyday'), { ok: true, runs: [] });
  assert.deepEqual(await b.runsRead('everyday', '20260102-010000-01ab'), { ok: true, run: null });
  assert.deepEqual(await b.runsWatch('everyday'), { ok: true });
  assert.deepEqual(await b.studioOrg('everyday'), { ok: true, enabled: false, org: null, warnings: [] });
});

test('chatOpen(일상 대화): 오늘 날짜는 주입한 시계에서 만든다', async () => {
  await getMods();
  const projects = [EV()];
  const { deps, chatHost } = makeDeps({ projects, now: () => Date.UTC(2020, 0, 2, 12, 0, 0) });
  const b = createBridge(deps);
  assert.equal((await b.chatOpen({ projectId: 'everyday' })).ok, true);
  assert.match(chatHost.calls.open[0].systemPrompt, /오늘 날짜는 2020-01-0[23] 이다\./, '시간대에 따라 2일 또는 3일');
});

test('일상 대화: 대화방 참가자로 골라도 깨지지 않고 참가자 세션도 전용 프롬프트로 연다', async () => {
  await getMods();
  const proj = tmp();
  const projects = [P({ id: 'pa', path: proj }), EV()];
  const { deps, chatHost } = makeDeps({ projects });
  const b = createBridge(deps);
  const r = await b.roomOpen({ projectId: 'pa', problem: '초안을 다듬어라', participants: [{ name: '비서', projectId: 'everyday' }, {}] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const opens = chatHost.calls.open;
  assert.equal(opens.length, 2);
  assert.equal(opens[0].kind, 'everyday');
  assert.match(opens[0].systemPrompt, /개인 비서로 일한다/);
  assert.deepEqual(opens[0].settingSources, []);
  assert.equal(opens[0].env.GLM_DELEGATE, 'off');
  assert.equal(opens[1].kind, undefined, '일반 참가자는 kind 없음');
  assert.equal(opens[1].systemPrompt, undefined);
  assert.equal(opens[1].settingSources, undefined);
  await b.roomClose({ room: r.room });
});

// ── z.ai 키가 없을 때: 채팅·대화방도 대체된 배정표로 ──
test('chatOpen(분담, 키 없음): GLM env·배정표 glm 언급 없음, 키가 있으면 지금(변경 전)과 같다', async () => {
  await getMods();
  const tiers = {
    t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
    t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
  };
  const proj = tmp();
  const { deps, chatHost } = makeDeps({ projects: [P({ id: 'nk1', path: proj, tiers })], hasKeyResult: false });
  const b = createBridge(deps);
  assert.equal((await b.chatOpen({ projectId: 'nk1' })).ok, true);
  const o = chatHost.calls.open[0];
  assert.equal(o.env.GLM_DELEGATE, 'off');
  for (const k of ['GLM_MODEL', 'GLM_EFFORT', 'GLM_KEY_FILE', 'GLM_BASE_URL', 'GLM_FAST_MODEL']) assert.equal(o.env[k], undefined, k);
  assert.deepEqual(JSON.parse(o.env.GLM_TIERS), { 1: { claude: 'haiku' }, 2: { claude: 'sonnet' }, 3: { claude: 'sonnet' }, 4: { claude: 'opus' } });
  assert.ok(o.appendSystemPrompt.startsWith('## 작업 배정표'), '표 자체는 남는다');
  assert.ok(!/glm/i.test(o.appendSystemPrompt), '문안에 glm 없음');
  // 키가 있으면 이번 변경 전과 같다
  const { deps: d2, chatHost: ch2 } = makeDeps({ projects: [P({ id: 'wk1', path: proj, tiers })] });
  const b2 = createBridge(d2);
  assert.equal((await b2.chatOpen({ projectId: 'wk1' })).ok, true);
  const o2 = ch2.calls.open[0];
  assert.equal(o2.env.GLM_DELEGATE, 'on');
  assert.equal(o2.env.GLM_MODEL, 'glm-5.3');
  assert.match(o2.appendSystemPrompt, /glm-5\.3 · max/);
});

test('chatOpen(분담, 키 없음): ext.studio면 ensureStudio에 대체된 배정표를 넘긴다', async () => {
  await getMods();
  const mods = await getMods();
  const proj = tmp();
  const seen = [];
  const getStudio = async () => ({
    ensureStudio: (dir, opts) => { seen.push([dir, opts]); return { seeded: false, warnings: [] }; },
    validateOrg: mods.studio.validateOrg,
  });
  const tiers = {
    t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
    t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
  };
  const projects = [P({ id: 'st1', path: proj, tiers, ext: { studio: true } })];
  const b = createBridge(makeDeps({ projects, getStudio, hasKeyResult: false }).deps);
  assert.equal((await b.chatOpen({ projectId: 'st1' })).ok, true);
  assert.deepEqual(seen, [[proj, {
    tiers: { t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' } },
    mainModel: 'fable',
  }]], 'GLM 등급이 품질 프리셋 값으로 바뀌어 간다');
});

test('roomOpen(분담, 키 없음): 참가자 세션도 같은 경로로 대체된 환경으로 연다', async () => {
  await getMods();
  const projects = [P({ id: 'pa', path: tmp() })];
  const { deps, chatHost } = makeDeps({ projects, hasKeyResult: false });
  const b = createBridge(deps);
  const r = await b.roomOpen({ projectId: 'pa', problem: 'x', participants: [{ name: '알파' }, {}] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const opens = chatHost.calls.open;
  assert.equal(opens.length, 2);
  for (const o of opens) {
    assert.equal(o.env.GLM_DELEGATE, 'off');
    assert.equal(o.env.GLM_MODEL, undefined);
    assert.ok(!/glm/i.test(o.appendSystemPrompt));
  }
  await b.roomClose({ room: r.room });
});
