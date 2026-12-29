'use strict';
// src/core/prereq-host.js 테스트: prereq 모듈·send·spawn·execText·refreshChecks·openExternal·claude 경로
// 찾기를 전부 가짜로 주입한다. 실제 프로세스·네트워크·레지스트리는 전혀 건드리지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createPrereqHost, BUSY_ERR, NO_CLAUDE_ERR, LOGIN_TITLE } = require('../src/core/prereq-host');

/** 가짜 prereq 모듈. found = { id: 경로 }인 것만 설치된 것으로 본다.
 *  outcomes = { id: { result, lines, pending } } — pending이면 테스트가 직접 끝낸다. */
function fakePrereq(over = {}) {
  const found = over.found || {};
  const hasWinget = over.hasWinget !== false;
  const outcomes = over.outcomes || {};
  const calls = { detect: 0, plans: [], installs: [], refresh: 0, refreshDeps: null, cancels: [] };
  const pending = []; // { resolve } — pending 항목의 결제 버튼
  const api = {
    calls, pending,
    ITEMS: [
      { id: 'claude', label: 'Claude Code', required: true, winget: null, needsAdmin: false },
      { id: 'node', label: 'Node.js LTS', required: false, winget: 'OpenJS.NodeJS.LTS', needsAdmin: true },
      { id: 'git', label: 'Git', required: false, winget: 'Git.Git', needsAdmin: true },
    ],
    async detectAll(deps) { calls.detect++; calls.detectDeps = deps; return { items: api.ITEMS.map(i => ({ id: i.id, found: !!found[i.id], path: found[i.id] || null })), hasWinget }; },
    plan(ids, opts = {}) {
      const list = (Array.isArray(ids) ? ids : []).map(String);
      calls.plans.push({ ids: list, opts });
      return list.map(id => {
        const it = api.ITEMS.find(x => x.id === id) || {};
        if (id === 'claude') return { id, label: it.label, kind: 'powershell', file: 'powershell.exe', url: null, needsAdmin: false };
        return opts.hasWinget
          ? { id, label: it.label, kind: 'winget', file: 'winget', url: null, needsAdmin: it.needsAdmin }
          : { id, label: it.label, kind: 'manual', file: null, url: `https://example.com/${id}`, needsAdmin: it.needsAdmin };
      });
    },
    runInstall(item, deps = {}) {
      calls.installs.push({ item, deps });
      let resolveP;
      const p = new Promise(res => { resolveP = res; });
      p.cancel = () => { calls.cancels.push(item.id); resolveP({ ok: false, code: -1, timedOut: false, cancelled: true }); };
      const out = outcomes[item.id] || {};
      if (out.pending) { pending.push({ item, resolve: resolveP }); return p; }
      setImmediate(() => {
        if (Array.isArray(out.lines)) for (const l of out.lines) deps.onLine && deps.onLine(l);
        resolveP({ ok: true, code: 0, timedOut: false, cancelled: false, ...(out.result || {}) });
      });
      return p;
    },
    async refreshPath(d) { calls.refresh++; calls.refreshDeps = d; return over.newPath || 'C:\\fresh;C:\\old'; },
  };
  return api;
}

/** 가짜 의존 기록기. returns.refresh에 프라미스를 넣으면 refreshChecks가 그것을 기다린다. */
function makeDeps(fake, over = {}) {
  const rec = { events: [], refreshes: 0, externals: [], spawns: [] };
  const env = over.env || { PATH: 'C:\\old' };
  const deps = {
    prereq: fake,
    send: (ch, d) => rec.events.push({ ch, d }),
    spawn: (file, args, opts) => { const c = { file, args, opts, on: () => {}, unref: () => {} }; rec.spawns.push(c); if (over.spawnThrow) throw new Error(over.spawnThrow); return c; },
    env,
    execText: over.execText || (async () => ({ ok: true, code: 0, out: '', err: '' })),
    refreshChecks: async () => { rec.refreshes++; if (over.refreshResult) return over.refreshResult(); },
    openExternal: url => rec.externals.push(url),
    resolveClaude: over.resolveClaude,
  };
  return { rec, deps, env };
}

const evSeq = rec => rec.events.map(e => `${e.d.id}:${e.d.phase}`);

// ── status ──
test('status: 항목별 found·path·installable·needsAdmin, 없는 항목의 kind, hasWinget·running', async () => {
  const fake = fakePrereq({ found: { claude: 'C:\\c\\claude.exe' }, hasWinget: true });
  const { deps } = makeDeps(fake);
  const host = createPrereqHost(deps);
  const s = await host.status();
  assert.equal(s.running, false);
  assert.equal(s.hasWinget, true);
  assert.deepEqual(s.items.map(i => i.id), ['claude', 'node', 'git']);
  assert.deepEqual(s.items[0], { id: 'claude', label: 'Claude Code', required: true, found: true, path: 'C:\\c\\claude.exe', installable: false, needsAdmin: false, kind: null }, '설치된 항목은 kind 없음');
  assert.deepEqual(s.items[1], { id: 'node', label: 'Node.js LTS', required: false, found: false, path: null, installable: true, needsAdmin: true, kind: 'winget' });
  assert.equal(s.items[2].kind, 'winget');
  const f2 = fakePrereq({ hasWinget: false });
  const s2 = await createPrereqHost(makeDeps(f2).deps).status();
  assert.equal(s2.hasWinget, false);
  assert.equal(s2.items.find(i => i.id === 'node').kind, 'manual', 'winget 없으면 manual');
  assert.equal(s2.items.find(i => i.id === 'claude').kind, 'powershell', 'claude는 winget이 없어도 powershell');
});

// ── install: 전부 설치 ──
test('install: ids가 비면 없는 것 전부를 표 순서대로 설치하고 이벤트가 start·line·done 순서로 나간다', async () => {
  const fake = fakePrereq({ outcomes: { claude: { lines: ['claude 1', 'claude 2'] }, node: { lines: ['node 1'] } } });
  const { rec, deps, env } = makeDeps(fake);
  const host = createPrereqHost(deps);
  const r = await host.install();
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map(x => x.id), ['claude', 'node', 'git']);
  assert.deepEqual(fake.calls.plans.map(p => p.ids), [['claude', 'node', 'git']], '없는 것 전부를 한 번에 계획');
  assert.deepEqual(evSeq(rec), [
    'claude:start', 'claude:line', 'claude:line', 'claude:done',
    'node:start', 'node:line', 'node:done',
    'git:start', 'git:done',
  ]);
  assert.equal(rec.events[0].ch, 'prereq:event');
  assert.equal(rec.events[1].d.line, 'claude 1');
  assert.equal(env.PATH, 'C:\\fresh;C:\\old', 'refreshPath 결과를 env.PATH에 넣는다');
  assert.equal(rec.refreshes, 1, '끝나면 refreshChecks를 부른다');
  assert.equal((await host.status()).running, false, '끝나면 running이 아님');
});

test('install: 이미 있는 항목은 건너뛰고, ids를 주면 그것만 설치한다', async () => {
  const f1 = fakePrereq({ found: { claude: 'C:\\c\\claude.exe' } });
  const r1 = await createPrereqHost(makeDeps(f1).deps).install();
  assert.deepEqual(r1.results.map(x => x.id), ['node', 'git'], '있는 claude는 빠진다');
  assert.deepEqual(f1.calls.plans.map(p => p.ids), [['node', 'git']]);
  const f2 = fakePrereq({});
  const r2 = await createPrereqHost(makeDeps(f2).deps).install(['git', 'node']);
  assert.deepEqual(r2.results.map(x => x.id), ['node', 'git'], '표 순서(claude→node→git)를 유지');
  assert.deepEqual(f2.calls.plans.map(p => p.ids), [['node', 'git']]);
});

test('install: 설치할 것이 없으면 { ok:true, results:[] }이고 PATH 갱신·점검도 하지 않는다', async () => {
  const fake = fakePrereq({ found: { claude: 'c', node: 'n', git: 'g' } });
  const { rec, deps } = makeDeps(fake);
  const r = await createPrereqHost(deps).install();
  assert.deepEqual(r, { ok: true, results: [] });
  assert.equal(fake.calls.refresh, 0);
  assert.equal(rec.refreshes, 0);
});

test('install: 진행 중이면 거부한다(중복 실행 방지)', async () => {
  const fake = fakePrereq({ outcomes: { claude: { pending: true } } });
  const { deps } = makeDeps(fake);
  const host = createPrereqHost(deps);
  const first = host.install();
  const second = await host.install();
  assert.deepEqual(second, { ok: false, error: BUSY_ERR });
  assert.equal((await host.status()).running, true, '첫 설치가 진행 중');
  fake.pending[0].resolve({ ok: true, code: 0, timedOut: false, cancelled: false });
  const r = await first;
  assert.equal(r.ok, true);
});

// ── manual 항목 ──
test('install: manual 항목은 openExternal로 내려받기 페이지를 열고 spawn하지 않는다', async () => {
  const fake = fakePrereq({ hasWinget: false });
  const { rec, deps } = makeDeps(fake);
  const r = await createPrereqHost(deps).install(['node']);
  assert.deepEqual(r.results, [{ id: 'node', ok: true, manual: true, url: 'https://example.com/node' }]);
  assert.deepEqual(rec.externals, ['https://example.com/node']);
  assert.equal(rec.spawns.length, 0, 'manual은 프로세스를 띄우지 않는다');
  assert.deepEqual(evSeq(rec), ['node:start', 'node:done']);
});

// ── 실패가 섞인 결과 ──
test('install: 하나라도 실패하면 ok:false지만 나머지 결과도 모두 담는다', async () => {
  const fake = fakePrereq({ outcomes: { node: { result: { ok: false, code: 1, timedOut: false, cancelled: false } } } });
  const { rec, deps } = makeDeps(fake);
  const r = await createPrereqHost(deps).install();
  assert.equal(r.ok, false);
  assert.deepEqual(r.results.map(x => [x.id, x.ok]), [['claude', true], ['node', false], ['git', true]], '실패 뒤에도 계속한다');
  assert.equal(rec.refreshes, 1, '실패가 섞여도 PATH 갱신·점검은 한다');
});

// ── cancel ──
test('cancel: 지금 항목을 끊고 남은 항목은 시작하지 않으며, 진행 중이 아니면 무해하다', async () => {
  const fake = fakePrereq({ outcomes: { node: { pending: true } } });
  const { rec, deps } = makeDeps(fake);
  const host = createPrereqHost(deps);
  const p = host.install();
  for (let i = 0; i < 20 && !fake.calls.installs.some(x => x.item.id === 'node'); i++) await new Promise(r => setImmediate(r)); // claude(즉시 종료)를 지나 node가 pending으로 시작할 때까지
  assert.ok(fake.calls.installs.some(x => x.item.id === 'node'), 'node가 진행 중');
  assert.equal((await host.status()).running, true);
  host.cancel(); // node 설치 중에 취소
  const r = await p;
  assert.equal(r.ok, false);
  assert.deepEqual(r.results.map(x => x.id), ['claude', 'node'], '취소 뒤 git은 시작하지 않는다');
  assert.equal(r.results[1].cancelled, true);
  assert.deepEqual(fake.calls.installs.map(x => x.item.id), ['claude', 'node']);
  assert.deepEqual(fake.calls.cancels, ['node'], '지금 항목의 cancel을 불렀다');
  assert.equal((await host.status()).running, false);
  assert.deepEqual(host.cancel(), { ok: true }, '끝난 뒤 cancel은 무해');
  assert.equal(rec.refreshes, 1);
});

// ── login ──
test('login: cmd.exe /c start "Claude 로그인" <claude 경로> 인자 배열을 조립한다(네이티브·node+cli 두 형태)', async () => {
  const fake = fakePrereq({});
  const native = makeDeps(fake, { resolveClaude: () => ({ cmd: 'C:\\Users\\a b\\.local\\bin\\claude.exe', pre: [], shell: false, label: 'x' }) });
  const r1 = await createPrereqHost(native.deps).login();
  assert.deepEqual(r1, { ok: true });
  assert.equal(native.rec.spawns.length, 1);
  const c1 = native.rec.spawns[0];
  assert.equal(c1.file, 'cmd.exe');
  assert.deepEqual(c1.args, ['/c', 'start', LOGIN_TITLE, 'C:\\Users\\a b\\.local\\bin\\claude.exe']);
  assert.equal(c1.opts.detached, true, '앱을 닫아도 창이 남게');
  const cli = makeDeps(fake, { resolveClaude: () => ({ cmd: 'node', pre: ['C:\\app\\cli.js'], shell: false, label: 'x' }) });
  await createPrereqHost(cli.deps).login();
  assert.deepEqual(cli.rec.spawns[0].args, ['/c', 'start', LOGIN_TITLE, 'node', 'C:\\app\\cli.js']);
});

test('login: claude를 못 찾으면 Claude Code가 설치되어 있지 않습니다, spawn 실패는 오류로', async () => {
  const fake = fakePrereq({});
  const none = makeDeps(fake, { resolveClaude: () => null });
  assert.deepEqual(await createPrereqHost(none.deps).login(), { ok: false, error: NO_CLAUDE_ERR });
  const nofn = makeDeps(fake, {});
  assert.deepEqual(await createPrereqHost(nofn.deps).login(), { ok: false, error: NO_CLAUDE_ERR }, 'resolveClaude가 없어도 같은 오류');
  const boom = makeDeps(fake, { resolveClaude: () => ({ cmd: 'C:\\c.exe', pre: [] }), spawnThrow: '붐' });
  const r = await createPrereqHost(boom.deps).login();
  assert.equal(r.ok, false);
  assert.match(r.error, /붐/);
});

// ── 오류 경로 ──
test('install·status: detectAll이 실패하면 {ok:false,error} / 점검 갱신 실패는 결과에 반영하지 않는다', async () => {
  const broken = { ITEMS: [], detectAll: async () => { throw new Error('찾기 실패'); }, plan: () => [], runInstall: () => {}, refreshPath: async () => '' };
  const host = createPrereqHost(makeDeps(broken).deps);
  assert.equal((await host.status()).error, '찾기 실패');
  const r = await host.install();
  assert.equal(r.ok, false);
  assert.equal(r.error, '찾기 실패');
  const fake = fakePrereq({});
  const bad = makeDeps(fake, { refreshResult: () => { throw new Error('점검 오류'); } });
  const r2 = await createPrereqHost(bad.deps).install(['git']);
  assert.equal(r2.ok, true, 'refreshChecks 실패가 설치 결과를 해치지 않는다');
});
