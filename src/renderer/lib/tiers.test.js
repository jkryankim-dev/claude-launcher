'use strict';
// 등급 배정표 화면용 순수 함수 테스트: src/renderer/lib/tiers.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('./tiers');
const core = require('../../core/tiers');

const PRESETS = core.presetList();
const DEFS = core.TIER_DEFAULTS;
const GLM = [{ id: 'glm-5.3', label: 'GLM 5.3', efforts: ['low', 'high', 'max'] }, { id: 'glm-5.3-flash', efforts: ['low', 'high'] }];
const CLAUDE = [{ id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high', 'max'] }, { id: 'sonnet', efforts: ['low', 'high'] }, { id: 'haiku', efforts: [] }];

test('화면 기본값이 core 기본값과 같다(두 벌이 어긋나지 않게)', () => {
  assert.deepEqual(T.normalizeTiers(undefined), DEFS);
  assert.deepEqual(T.normalizeTiers(null, DEFS), DEFS);
});

test('normalizeTiers: 옛 프로필(tiers 없음)·일부 등급만·이상한 값', () => {
  assert.deepEqual(T.normalizeTiers({}, DEFS), DEFS);
  const n = T.normalizeTiers({ t2: { model: 'opus', effort: 'high' }, t3: 'x', t9: { model: 'a' } }, DEFS);
  assert.deepEqual(n.t2, { model: 'opus', effort: 'high' });
  assert.deepEqual(n.t3, DEFS.t3);
  assert.equal(n.t9, undefined);
  assert.equal(T.normalizeTiers({ t1: { model: 'haiku' } }, DEFS).t1.effort, 'low'); // effort 생략 → 기본 배정의 값
  assert.equal(T.normalizeTiers({ t1: { model: 'haiku', effort: '' } }, DEFS).t1.effort, ''); // 빈 문자열은 "기본"으로 유지
  assert.equal(T.normalizeTiers({ t3: { model: 'opus', effort: 'off' } }, DEFS).t3.effort, '');
  assert.deepEqual(T.normalizeTiers(T.normalizeTiers({ t4: { model: 'sonnet' } }, DEFS), DEFS), T.normalizeTiers({ t4: { model: 'sonnet' } }, DEFS)); // 멱등
});

test('matchPresetId: 세 프리셋 일치·effort만 다름·모르는 모델·옛 객체', () => {
  for (const p of PRESETS) assert.equal(T.matchPresetId(p.tiers, PRESETS, DEFS), p.id);
  assert.equal(T.matchPresetId({}, PRESETS, DEFS), 'balanced'); // 빈 객체는 기본 배정 = 균형
  const t = JSON.parse(JSON.stringify(DEFS));
  t.t2.effort = 'high'; // effort만 다르다
  assert.equal(T.matchPresetId(t, PRESETS, DEFS), null);
  const u = JSON.parse(JSON.stringify(DEFS));
  u.t3.model = 'glm-9';
  assert.equal(T.matchPresetId(u, PRESETS, DEFS), null);
  assert.equal(T.matchPresetId(null, PRESETS, DEFS), null);
  assert.equal(T.matchPresetId(DEFS, null, DEFS), null);
  // 일부 등급만 있어도 나머지를 기본으로 채워 비교한다
  assert.equal(T.matchPresetId({ t3: { model: 'glm-5.3', effort: 'max' }, t4: { model: 'sonnet', effort: '' } }, PRESETS, DEFS), 'save');
});

test('presetTiers·presetChoices', () => {
  const q = T.presetTiers(PRESETS, 'quality', DEFS);
  assert.equal(q.t1.model, 'haiku');
  q.t1.model = 'x';
  assert.equal(PRESETS.find(p => p.id === 'quality').tiers.t1.model, 'haiku'); // 복사본
  assert.equal(T.presetTiers(PRESETS, 'nope', DEFS), null);
  const c = T.presetChoices(PRESETS, DEFS, DEFS);
  assert.equal(c.selected, 'balanced');
  assert.deepEqual(c.list.map(x => x.id), ['save', 'balanced', 'quality', 'custom']);
  assert.equal(c.list[3].label, '직접 설정');
  assert.equal(T.presetChoices(PRESETS, { ...DEFS, t1: { model: 'haiku', effort: '' } }, DEFS).selected, 'custom');
});

test('effortsForModel: 목록의 efforts·빈 efforts(haiku)·목록에 없는 모델', () => {
  assert.deepEqual(T.effortsForModel('glm-5.3-flash', GLM, CLAUDE), ['low', 'high']);
  assert.deepEqual(T.effortsForModel('haiku', GLM, CLAUDE), []);
  assert.deepEqual(T.effortsForModel('glm-9', GLM, CLAUDE), ['low', 'high', 'max']);
  assert.deepEqual(T.effortsForModel('claude-x', GLM, CLAUDE), ['low', 'medium', 'high', 'max']);
  assert.deepEqual(T.effortsForModel('opus', undefined, undefined), ['low', 'medium', 'high', 'max']);
  const a = T.effortsForModel('opus', GLM, CLAUDE);
  a.push('z');
  assert.equal(CLAUDE[0].efforts.length, 4); // 원본 불변
});

test('fixEffort: 유지·GLM은 가장 높은 값·Claude는 기본·haiku', () => {
  assert.equal(T.fixEffort('glm-5.3', '', ['low', 'high', 'max']), '');
  assert.equal(T.fixEffort('glm-5.3', 'high', ['low', 'high', 'max']), 'high');
  assert.equal(T.fixEffort('glm-5.3-flash', 'max', ['low', 'high']), 'high'); // 새 모델에 없음 → 그 모델의 가장 높은 값
  assert.equal(T.fixEffort('sonnet', 'max', ['low', 'high']), ''); // Claude는 기본
  assert.equal(T.fixEffort('haiku', 'high', []), '');
  assert.equal(T.fixEffort('glm-x', 'xhigh', []), ''); // GLM인데 후보가 없으면 ''
  assert.equal(T.fixEffort('opus', 'off', ['low']), '');
  assert.equal(T.fixEffort('opus', undefined, ['low']), '');
});

test('modelGroups: 그룹 나눔·목록에 없는 현재 값 추가·중복 없음', () => {
  const g = T.modelGroups(GLM, CLAUDE, ['glm-5.3', 'opus']);
  assert.equal(g[0].label, 'GLM (z.ai)');
  assert.equal(g[1].label, 'Claude 하위 모델 (구독)');
  assert.deepEqual(g[0].options.map(o => o.id), ['glm-5.3', 'glm-5.3-flash']);
  assert.equal(g[0].options[1].label, 'glm-5.3-flash'); // label 없으면 id
  assert.ok(g.every(x => x.options.every(o => !o.missing)));
  const h = T.modelGroups(GLM, CLAUDE, ['glm-old', 'old-claude', 'glm-old', '', null, 'haiku']);
  assert.deepEqual(h[0].options[0], { id: 'glm-old', label: 'glm-old', missing: true });
  assert.deepEqual(h[1].options[0], { id: 'old-claude', label: 'old-claude', missing: true });
  assert.equal(h[0].options.filter(o => o.id === 'glm-old').length, 1);
  assert.equal(h[1].options.filter(o => o.id === 'haiku').length, 1);
  const e = T.modelGroups(undefined, undefined, 'solo');
  assert.deepEqual(e[1].options.map(o => o.id), ['solo']); // 단일 문자열 허용
});

test('modelGroups: opts로 GLM 그룹 라벨 바꾸기·항목 잠금(z.ai 키 없는 사용자). opts 없으면 기존대로', () => {
  const locked = T.modelGroups(GLM, CLAUDE, ['glm-old'], { glmLabel: 'GLM (z.ai 키 필요)', glmDisabled: true });
  assert.equal(locked[0].label, 'GLM (z.ai 키 필요)');
  assert.equal(locked[1].label, 'Claude 하위 모델 (구독)');
  assert.ok(locked[0].options.every(o => o.locked === true), 'GLM 항목 전부 잠금');
  assert.ok(locked[0].options.every(o => o.id !== undefined), 'id는 그대로(값을 바꾸지 않는다)');
  assert.ok(locked[1].options.every(o => o.locked === undefined), 'Claude 항목은 잠그지 않는다');
  assert.equal(locked[0].options[0].missing, true, '목록에 없는 현재 값도 잠금 표시와 함께 추가');
  const noop = T.modelGroups(GLM, CLAUDE, [], {});
  assert.equal(noop[0].label, 'GLM (z.ai)');
  assert.ok(noop[0].options.every(o => o.locked === undefined));
  const bad = T.modelGroups(GLM, CLAUDE, [], { glmLabel: 7, glmDisabled: 'x' });
  assert.equal(bad[0].label, 'GLM (z.ai)', '이상한 opts는 무시');
});

test('tierSummary·shortTierModel·tierSummaryLong', () => {
  assert.equal(T.tierSummary(DEFS, DEFS), '1 flash·low  2 glm-5.3·max  3 sonnet  4 opus');
  assert.equal(T.tierSummary(undefined), '1 flash·low  2 glm-5.3·max  3 sonnet  4 opus'); // 옛 프로필
  assert.equal(T.tierSummary({ t3: { model: 'claude-opus-4-7', effort: 'high' } }, DEFS), '1 flash·low  2 glm-5.3·max  3 opus-4-7·high  4 opus');
  assert.equal(T.shortTierModel('glm-5.3-flash'), 'flash');
  assert.equal(T.shortTierModel('glm-5.3'), 'glm-5.3');
  assert.equal(T.shortTierModel(''), '');
  const long = T.tierSummaryLong(DEFS, DEFS, id => (id === 'sonnet' ? 'Sonnet 4.6' : ''));
  assert.match(long, /1 단순: glm-5\.3-flash · low/);
  assert.match(long, /3 판단: Sonnet 4\.6/);
});

test('sectionsFor: 모드별 보이는 구역', () => {
  assert.deepEqual(T.sectionsFor('split'), { main: true, tiers: true, worker: false, studio: true });
  assert.deepEqual(T.sectionsFor('claude'), { main: true, tiers: false, worker: false, studio: false });
  assert.deepEqual(T.sectionsFor('glm'), { main: false, tiers: false, worker: true, studio: false });
});

test('roleTierModel: 고정 모델·등급 역할·등급 없음', () => {
  assert.deepEqual(T.roleTierModel({ tier: 2 }, DEFS, DEFS), { tier: 2, model: 'glm-5.3', effort: 'max', pinned: false });
  assert.deepEqual(T.roleTierModel({ tier: 3 }, undefined, DEFS), { tier: 3, model: 'sonnet', effort: '', pinned: false });
  assert.deepEqual(T.roleTierModel({ tier: 1, model: 'opus', effort: 'high' }, DEFS, DEFS), { tier: 1, model: 'opus', effort: 'high', pinned: true });
  assert.equal(T.roleTierModel({ engine: 'glm' }, DEFS, DEFS), null);
  assert.equal(T.roleTierModel({ tier: '2' }, DEFS, DEFS), null);
  assert.equal(T.roleTierModel({ tier: 5 }, DEFS, DEFS), null);
  assert.equal(T.roleTierModel(null, DEFS, DEFS), null);
});
