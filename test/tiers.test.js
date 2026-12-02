'use strict';
// 등급 배정표(src/core/tiers.js)와 그 주변(config 호환·claudemd 교체·runs의 tier 필드·원격 키 판정) 테스트
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tiers = require('../src/core/tiers');
const config = require('../src/core/config');
const claudemd = require('../src/core/claudemd');
const runs = require('../src/core/runs');
const remote = require('../src/core/remote');
const launch = require('../src/core/launch');

const D = tiers.TIER_DEFAULTS;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tiers-'));

test('상수: 등급 4개·기본값·프리셋 3개', () => {
  assert.deepEqual(tiers.TIER_IDS, ['t1', 't2', 't3', 't4']);
  assert.deepEqual(D, {
    t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
    t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
  });
  assert.deepEqual(Object.keys(tiers.TIER_PRESETS), ['save', 'balanced', 'quality']);
  assert.deepEqual(Object.values(tiers.TIER_PRESETS).map(p => p.label), ['절약', '균형', '품질']);
  assert.deepEqual(tiers.TIER_PRESETS.save.tiers.t3, { model: 'glm-5.3', effort: 'max' });
  assert.deepEqual(tiers.TIER_PRESETS.save.tiers.t4, { model: 'sonnet', effort: '' });
  assert.deepEqual(tiers.TIER_PRESETS.quality.tiers, {
    t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' },
  });
  assert.deepEqual(tiers.TIER_PRESETS.balanced.tiers, D);
  const list = tiers.presetList();
  assert.deepEqual(list.map(p => p.id), ['save', 'balanced', 'quality']);
  list[0].tiers.t1.model = 'x';
  assert.equal(tiers.TIER_PRESETS.save.tiers.t1.model, 'glm-5.3-flash', 'presetList는 복사본');
});

test('tierProvider·claudeAlias', () => {
  assert.equal(tiers.tierProvider('glm-5.3'), 'zai');
  assert.equal(tiers.tierProvider('GLM-5.3[1m]'), 'zai');
  assert.equal(tiers.tierProvider('sonnet'), 'claude');
  assert.equal(tiers.tierProvider('claude-xyz'), 'claude');
  assert.equal(tiers.tierProvider(''), 'claude');
  assert.equal(tiers.tierProvider(null), 'claude');
  assert.equal(tiers.claudeAlias('claude-opus-4-8'), 'opus');
  assert.equal(tiers.claudeAlias('Claude-Haiku-5'), 'haiku');
  assert.equal(tiers.claudeAlias('fable'), 'fable');
  assert.equal(tiers.claudeAlias('sonnet[1m]'), 'sonnet');
  assert.equal(tiers.claudeAlias('glm-5.3'), null);
  assert.equal(tiers.claudeAlias('claude-xyz'), null);
  assert.equal(tiers.claudeAlias(undefined), null);
});

test('normalizeTiers: 일부만·쓰레기 값·모르는 키·멱등·base', () => {
  assert.deepEqual(tiers.normalizeTiers(undefined, undefined), D);
  assert.deepEqual(tiers.normalizeTiers('x', null), D);
  assert.deepEqual(tiers.normalizeTiers([], D), D, '배열은 객체로 안 친다');
  const partial = tiers.normalizeTiers({ t2: { model: ' glm-4.7 ', effort: ' high ' }, t9: { model: 'x', effort: '' }, foo: 1 });
  assert.deepEqual(partial.t2, { model: 'glm-4.7', effort: 'high' }, 'trim');
  assert.deepEqual(partial.t1, D.t1);
  assert.deepEqual(Object.keys(partial), ['t1', 't2', 't3', 't4'], '항상 네 개, 모르는 키는 버림');
  const junk = tiers.normalizeTiers({ t1: { model: '', effort: 5 }, t2: { model: 7, effort: null }, t3: null, t4: { model: 'opus', effort: '' } });
  assert.deepEqual(junk, D, '빈 model·숫자 effort·null → 기본으로 복구');
  assert.deepEqual(tiers.normalizeTiers({ t3: { model: 'opus', effort: '' } }, { ...D, t3: { model: 'haiku', effort: 'x' }, t1: { model: 'glm-9', effort: 'low' } }).t1, { model: 'glm-9', effort: 'low' }, 'base 우선');
  assert.deepEqual(tiers.normalizeTiers({ t1: { model: 'glm-9' } }, { ...D, t1: { model: 'glm-5.3-flash', effort: 'high' } }).t1, { model: 'glm-9', effort: 'high' }, 'effort가 없으면 base 값');
  assert.equal(tiers.normalizeTiers({ t3: { model: 'sonnet', effort: '' } }, { ...D, t3: { model: 'x', effort: 'high' } }).t3.effort, '', '빈 effort는 유효한 값(base로 안 덮는다)');
  const again = tiers.normalizeTiers(partial);
  assert.deepEqual(again, partial, '멱등');
});

test('normalizeTiers: 옛 설정 호환 — tiers가 없으면 worker(GLM)가 t2', () => {
  const t = tiers.normalizeTiers(undefined, D, { model: 'glm-5.3[1m]', effort: 'high' });
  assert.deepEqual(t.t2, { model: 'glm-5.3[1m]', effort: 'high' });
  assert.deepEqual(t.t1, D.t1);
  assert.deepEqual(tiers.normalizeTiers(undefined, D, { model: 'sonnet', effort: '' }), D, '비 GLM worker는 채우지 않는다');
  assert.deepEqual(tiers.normalizeTiers({}, D, { model: 'glm-9', effort: 'low' }).t2, D.t2, '객체면(빈 객체 포함) worker는 안 쓴다');
  assert.deepEqual(tiers.normalizeTiers({ t2: { model: 'glm-5.3', effort: 'max' } }, D, { model: 'glm-9', effort: 'low' }).t2, { model: 'glm-5.3', effort: 'max' }, '객체면 worker는 안 쓴다');
  assert.equal(tiers.normalizeTiers(undefined, D, { model: 'glm-9', effort: 3 }).t2.effort, 'max', 'worker effort가 쓰레기면 base 값');
});

test('matchPreset', () => {
  assert.equal(tiers.matchPreset(D), 'balanced');
  assert.equal(tiers.matchPreset(tiers.TIER_PRESETS.save.tiers), 'save');
  assert.equal(tiers.matchPreset(tiers.TIER_PRESETS.quality.tiers), 'quality');
  assert.equal(tiers.matchPreset({ ...D, t3: { model: 'haiku', effort: '' } }), null);
  assert.equal(tiers.matchPreset(null), null);
  assert.equal(tiers.matchPreset({}), 'balanced', '비어 있으면 기본으로 정규화되므로 균형');
});

test('config: 옛 설정(tiers 없음, worker가 사용자 GLM 모델) → defaults·프로젝트 t2로 채워진다, 비 GLM worker는 안 채운다, 멱등', () => {
  const old = {
    defaults: { mode: 'split', main: { model: 'fable', effort: 'high' }, worker: { model: 'glm-5.3[1m]', effort: 'high' } },
    projects: [
      { path: 'C:\\dev\\a', worker: { model: 'glm-4.7', effort: 'low' } },
      { path: 'C:\\dev\\b' },
      { path: 'C:\\dev\\c', worker: { model: 'sonnet', effort: '' } },
    ],
  };
  const c = config.normalize(old);
  assert.deepEqual(c.defaults.tiers.t2, { model: 'glm-5.3[1m]', effort: 'high' });
  assert.deepEqual(c.defaults.worker, { model: 'glm-5.3[1m]', effort: 'high' }, 'worker는 그대로 남는다(GLM만 모드 모델)');
  assert.deepEqual(c.projects[0].tiers.t2, { model: 'glm-4.7', effort: 'low' });
  assert.deepEqual(c.projects[1].tiers, c.defaults.tiers, 'worker 없는 프로젝트는 기본값 상속');
  assert.deepEqual(c.projects[2].tiers.t2, c.defaults.tiers.t2, '비 GLM worker는 채우지 않고 기본값을 상속한다');
  assert.deepEqual(config.normalize(c), c, 'normalize 멱등');
  assert.deepEqual(config.normalize(JSON.parse(JSON.stringify(c))), c, '저장→읽기 왕복');
  assert.deepEqual(config.normalize({}).defaults.tiers, D);
  assert.deepEqual(config.normalize(null).defaults.tiers, D);
  assert.deepEqual(config.DEFAULTS.tiers, D);
});

test('config: tiers 일부만·쓰레기 값은 기본으로 복구, 모르는 키는 버림', () => {
  const c = config.normalize({
    defaults: { tiers: { t1: { model: 'glm-5.3-flash', effort: 5 }, t3: { model: '', effort: 'x' }, t9: { model: 'x' } } },
    projects: [{ path: 'C:\\dev\\a', tiers: { t4: { model: 'sonnet', effort: null } } }],
  });
  assert.deepEqual(c.defaults.tiers.t1, D.t1);
  assert.deepEqual(c.defaults.tiers.t3, { model: 'sonnet', effort: 'x' }, 'model만 빈 값이면 model만 복구');
  assert.deepEqual(Object.keys(c.defaults.tiers), ['t1', 't2', 't3', 't4']);
  assert.deepEqual(c.projects[0].tiers.t4, { model: 'sonnet', effort: '' });
});

test('config: addProject·addRemoteProject는 기본 등급을 복사해 물려받고, updateProject가 저장한다(옛 UI는 등급을 건드리지 않는다)', () => {
  const c = config.normalize({ defaults: { tiers: tiers.TIER_PRESETS.quality.tiers } });
  const dir = tmp();
  const p = config.addProject(c, dir);
  assert.deepEqual(p.tiers, tiers.TIER_PRESETS.quality.tiers);
  p.tiers.t1.model = 'zzz';
  assert.equal(c.defaults.tiers.t1.model, 'haiku', '복사본(기본값과 공유하지 않는다)');
  const r = config.addRemoteProject(c, { host: 'example-host', path: 'C:\\dev\\r' });
  assert.deepEqual(r.tiers, c.defaults.tiers);
  const saved = config.updateProject(c, { id: p.id, tiers: { t2: { model: 'glm-4.7', effort: 'high' } } });
  assert.deepEqual(saved.tiers.t2, { model: 'glm-4.7', effort: 'high' });
  assert.equal(saved.tiers.t1.model, 'zzz', '안 보낸 등급은 기존 값 유지');
  const file = path.join(tmp(), 'config.json');
  config.save(file, c);
  assert.deepEqual(config.load(file).projects[0].tiers, saved.tiers, '저장·읽기 왕복');
  // 옛 UI가 tiers 없이 worker만 보내도 기존 등급은 보존된다
  const legacy = config.updateProject(c, { id: p.id, worker: { model: 'glm-9', effort: 'low' }, mode: 'glm' });
  assert.deepEqual(legacy.tiers, saved.tiers);
  assert.deepEqual(legacy.worker, { model: 'glm-9', effort: 'low' });
});

test('launch.sessionTitle: 분담은 GLM 등급 모델(2→1) 또는 옛 worker', () => {
  const p = { name: 'x', mode: 'split', main: { model: 'fable', effort: 'high' }, worker: { model: 'glm-5.3', effort: 'max' } };
  assert.equal(launch.sessionTitle(p), 'x · fable/high + glm-5.3');
  assert.equal(launch.sessionTitle({ ...p, tiers: { ...D, t2: { model: 'glm-4.7', effort: 'low' } } }), 'x · fable/high + glm-4.7');
  assert.equal(launch.sessionTitle({ ...p, tiers: { ...D, t2: { model: 'sonnet', effort: '' } } }), 'x · fable/high + glm-5.3-flash');
});

test('launch.sessionData: 세션 파일(원격 payload도 같은 객체)에 tiers가 실린다', () => {
  const home = tmp();
  const p = { id: 'ab12', name: 'x', path: 'C:\\x', mode: 'split', main: { model: 'fable', effort: 'high' }, worker: D.t2, tiers: D };
  const f = launch.writeSessionFile(home, p, { keyFile: 'K' });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')).tiers, D);
  assert.deepEqual(launch.sessionData(p).tiers, D);
});

test('remote.needsKey: claude 모드 아니오, glm 모드 예, 분담은 GLM 등급이 있을 때만(옛 프로젝트는 worker→t2)', () => {
  const base = { worker: { model: 'glm-5.3', effort: 'max' } };
  assert.equal(remote.needsKey({ ...base, mode: 'claude' }), false);
  assert.equal(remote.needsKey({ ...base, mode: 'glm' }), true);
  assert.equal(remote.needsKey({ ...base, mode: 'split' }), true, 'tiers 없는 옛 프로젝트');
  assert.equal(remote.needsKey({ ...base, mode: 'split', tiers: D }), true);
  assert.equal(remote.needsKey({ ...base, mode: 'split', tiers: tiers.TIER_PRESETS.quality.tiers }), false, '모두 Claude');
  assert.equal(remote.needsKey({ mode: 'split', tiers: { ...tiers.TIER_PRESETS.quality.tiers, t3: { model: 'glm-5.3', effort: 'max' } } }), true);
  assert.equal(remote.needsKey(null), false);
});

test('claudemd: 옛 문안이 심긴 파일에 새 스니펫을 적용하면 관리 구간이 하나만 남고 바깥 내용은 보존', () => {
  const dir = tmp();
  const f = path.join(dir, 'CLAUDE.md');
  const oldBlock = '## 작업 분담: 메인(설계·리뷰만) + GLM(코드 작성·조사 대부분)\n- 옛 문안 GLM_WORKER=1 ...';
  fs.writeFileSync(f, '# 내 규칙\n- 한국어로\n');
  claudemd.apply(f, oldBlock);
  assert.ok(fs.readFileSync(f, 'utf8').includes('옛 문안'));
  const snippet = fs.readFileSync(path.join(__dirname, '..', 'snippets', 'CLAUDE.md.snippet'), 'utf8');
  assert.equal(claudemd.apply(f, snippet), true);
  const text = fs.readFileSync(f, 'utf8');
  assert.equal(text.match(/claude-launcher:start/g).length, 1);
  assert.equal(text.match(/claude-launcher:end/g).length, 1);
  assert.ok(!text.includes('옛 문안') && !text.includes('코드 작성·조사 대부분'));
  assert.ok(text.includes('## 작업 배정: 메인(설계·리뷰) + 등급별 작업자'));
  assert.ok(text.startsWith('# 내 규칙\n- 한국어로\n'), '바깥 내용 보존');
  assert.equal(claudemd.apply(f, snippet), false, '같은 문안이면 다시 쓰지 않는다');
});

test('스니펫·SKILL.md·remote-apply: 새 문안 핵심 항목, remote-apply는 같은 구간 표식을 쓴다', () => {
  const root = path.join(__dirname, '..');
  const snippet = fs.readFileSync(path.join(root, 'snippets', 'CLAUDE.md.snippet'), 'utf8');
  assert.match(snippet, /^## 작업 배정: 메인\(설계·리뷰\) \+ 등급별 작업자/);
  assert.match(snippet, /Agent 도구로 불린 서브에이전트/);
  assert.match(snippet, /작업 배정표 \(이 세션\)/);
  assert.match(snippet, /1등급 a건 · 2등급 b건 · 3등급 c건 · 4등급 d건 · 직접 m건/);
  assert.ok(snippet.trim().split('\n').length <= 12, '얇게');
  const skill = fs.readFileSync(path.join(root, 'skills', 'glm-delegate', 'SKILL.md'), 'utf8');
  assert.match(skill, /^description: 작업 배정표의 1·2등급/m);
  assert.match(skill, /tier: 2/);
  assert.match(skill, /명령줄 `--model\/--effort` > 명세 `model\/effort` > 명세 `tier`/);
  assert.match(skill, /한 등급 올려/);
  const agent = fs.readFileSync(path.join(root, 'runtime', 'remote-apply.cjs'), 'utf8');
  assert.ok(agent.includes('claude-launcher:start') && agent.includes('claude-launcher:end'));
});

test('runs.listRuns: cfg.tier를 목록 항목의 tier로 내놓고, 없거나 범위 밖이면 null', async () => {
  const proj = tmp();
  const mk = (id, cfg) => {
    const d = path.join(proj, '.glm', 'runs', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({
      id, parent: null, children: [], title: `실행 ${id}`, spec: '.glm/tasks/t.md', root: proj, cwd: proj,
      cfg: { role: 'edit', model: 'glm-5.3', effort: 'max', ...cfg }, pid: 0, startedAt: '2026-11-01T00:00:00.000Z',
      status: 'done', endedAt: '2026-11-01T00:01:00.000Z', turns: 1,
    }));
    fs.writeFileSync(path.join(d, 'spec.md'), '# t\n');
  };
  mk('20261101-000001-aaaa', { tier: 2 });
  mk('20261101-000002-bbbb', {});
  mk('20261101-000003-cccc', { tier: 9 });
  mk('20261101-000004-dddd', { tier: null });
  const list = await runs.listRuns(proj);
  const byId = Object.fromEntries(list.map(r => [r.id, r.tier]));
  assert.deepEqual(byId, { '20261101-000001-aaaa': 2, '20261101-000002-bbbb': null, '20261101-000003-cccc': null, '20261101-000004-dddd': null });
});
