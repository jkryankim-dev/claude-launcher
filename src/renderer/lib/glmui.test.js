'use strict';
// z.ai 키 없는 사용자용 화면 판단 순수 함수 테스트: src/renderer/lib/glmui.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('./glmui');

// ── 잠금·숨김 판단 ──
test('glmLocked·glmDisabledTitle·glmNoteHidden: 키가 있으면 전부 풀려 있다(지금 화면 그대로)', () => {
  assert.equal(G.glmLocked(true), false);
  assert.equal(G.glmDisabledTitle(true), '');
  assert.equal(G.glmNoteHidden(true), false);
  for (const no of [false, undefined, null, 0, '', 'yes', 1]) { // 참 같은 값도 true와 정확히 같아야 키로 본다
    assert.equal(G.glmLocked(no), true, `keySaved=${JSON.stringify(no)}`);
    assert.equal(G.glmDisabledTitle(no), 'z.ai 키가 필요합니다');
    assert.equal(G.glmNoteHidden(no), true);
  }
});

test('glmGroupLabel: 키 유무에 따라 GLM 그룹 라벨', () => {
  assert.equal(G.glmGroupLabel(true), 'GLM (z.ai)');
  assert.equal(G.glmGroupLabel(false), 'GLM (z.ai 키 필요)');
});

test('zaiChips: 키가 없으면 z.ai 키·요금 칩을 숨긴다', () => {
  assert.deepEqual(G.zaiChips(true), { key: true, rate: true });
  assert.deepEqual(G.zaiChips(false), { key: false, rate: false });
  assert.deepEqual(G.zaiChips(undefined), { key: false, rate: false });
});

// ── 모델 선택 항목 잠금 ──
test('optionLocked: 키가 없을 때만 GLM(id가 glm으로 시작) 항목을 잠근다. 대소문자·공백 허용', () => {
  assert.equal(G.optionLocked(false, 'glm-5.3'), true);
  assert.equal(G.optionLocked(false, 'GLM-5.4'), true);
  assert.equal(G.optionLocked(false, ' glm-5.3 '), true);
  assert.equal(G.optionLocked(false, 'sonnet'), false);
  assert.equal(G.optionLocked(false, 'claude-opus-4-7'), false);
  assert.equal(G.optionLocked(false, ''), false);
  assert.equal(G.optionLocked(false, null), false);
  assert.equal(G.optionLocked(false, 'xglm'), false, '시작해야만 GLM');
  assert.equal(G.optionLocked(true, 'glm-5.3'), false, '키가 있으면 GLM도 잠그지 않는다');
  assert.equal(G.optionLocked(undefined, 'glm-5.3'), true);
});

// ── 배정표 안내 ──
test('hasGlmTier: 등급에 GLM 모델이 하나라도 있는지. 깨진 입력은 없는 것으로 본다', () => {
  assert.equal(G.hasGlmTier({ t1: { model: 'glm-5.3-flash' }, t2: { model: 'sonnet' } }), true);
  assert.equal(G.hasGlmTier({ t1: { model: 'haiku' }, t2: { model: 'sonnet' }, t3: { model: 'opus' }, t4: { model: 'opus' } }), false);
  assert.equal(G.hasGlmTier({}), false);
  assert.equal(G.hasGlmTier(null), false);
  assert.equal(G.hasGlmTier('x'), false);
  assert.equal(G.hasGlmTier({ t1: '깨짐', t2: { effort: 'max' } }), false, '등급 값이 객체가 아니면 건너뛴다');
  assert.equal(G.hasGlmTier({ t4: { model: 'glm-5.3' } }), true);
});

test('tierNote: 키가 없고 GLM 등급이 있을 때만 한 줄 안내 문구', () => {
  const glmTiers = { t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' }, t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' } };
  const claudeTiers = { t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' } };
  assert.equal(G.tierNote(false, glmTiers), 'z.ai 키가 없어 GLM 등급은 Claude 하위 모델로 돌립니다.');
  assert.equal(G.tierNote(false, claudeTiers), '', 'GLM 등급이 없으면 안내하지 않는다');
  assert.equal(G.tierNote(true, glmTiers), '', '키가 있으면 안내하지 않는다');
  assert.equal(G.tierNote(false, null), '');
});

// ── 경고 토스트 걸러 내기 ──
test('warnVisible: 키 없는 사용자의 "z.ai 키가 없어"로 시작하는 경고만 숨긴다(문구 전체가 아니라 앞부분 판별)', () => {
  const warn = 'z.ai 키가 없어 GLM 등급은 Claude 하위 모델로 돌립니다';
  assert.equal(G.warnVisible(warn, true), true, '키가 있으면 그대로 보여 준다');
  assert.equal(G.warnVisible(warn, false), false);
  assert.equal(G.warnVisible('  z.ai 키가 없어 등급을 바꿉니다  ', false), false, '앞뒤 공백은 무시');
  assert.equal(G.warnVisible('z.ai 키 오류', false), true, '같은 단어라도 앞부분이 다르면 보여 준다');
  assert.equal(G.warnVisible('폴더가 없습니다: C:\\x', false), true, '다른 경고는 그대로');
  assert.equal(G.warnVisible('', false), true);
  assert.equal(G.warnVisible(null, false), true);
  assert.equal(G.warnVisible(undefined, true), true);
});
