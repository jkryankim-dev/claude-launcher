'use strict';
// 폴더 설정 → 채팅 모델 따라가기 순수 함수 테스트: src/renderer/lib/chatmodel.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chatModelOf, modelFollow } = require('./chatmodel');

const proj = (over = {}) => ({ id: 'p1', name: 'launcher', mode: 'split', main: { model: 'sonnet', effort: 'medium' }, worker: { model: 'glm-5.3', effort: 'max' }, ...over });
const glm = (over = {}) => proj({ mode: 'glm', ...over });

test('chatModelOf: 모드별로 main/worker 모델을 고른다', () => {
  assert.equal(chatModelOf(proj()), 'sonnet');
  assert.equal(chatModelOf(proj({ mode: 'claude' })), 'sonnet');
  assert.equal(chatModelOf(glm()), 'glm-5.3');
  assert.equal(chatModelOf(proj({ mode: 'claude', main: { model: 'fable', effort: 'high' } })), 'fable');
});

test('chatModelOf: 값이 없거나 깨진 입력은 예외 없이 빈 문자열', () => {
  assert.equal(chatModelOf(null), '');
  assert.equal(chatModelOf(undefined), '');
  assert.equal(chatModelOf({}), '');
  assert.equal(chatModelOf('x'), '');
  assert.equal(chatModelOf({ mode: 'split' }), '', 'main 없음');
  assert.equal(chatModelOf({ mode: 'split', main: null }), '');
  assert.equal(chatModelOf({ mode: 'glm' }), '', 'worker 없음');
  assert.equal(chatModelOf({ mode: 'glm', worker: { model: 3 } }), '', '모델이 문자열이 아님');
});

test('modelFollow: 메인 모델이 바뀌면 changed + 새 모델(effort가 함께 바뀌어도)', () => {
  assert.deepEqual(modelFollow(proj(), proj({ main: { model: 'fable', effort: 'high' } })), { changed: true, model: 'fable' });
  assert.deepEqual(modelFollow(proj({ mode: 'claude' }), proj({ mode: 'claude', main: { model: 'opus', effort: 'medium' } })), { changed: true, model: 'opus' });
});

test('modelFollow: 메인 모델이 같으면 effort·이름·추가 인자가 바뀌어도 not changed', () => {
  assert.equal(modelFollow(proj(), proj()).changed, false, '아무것도 안 바뀜');
  assert.equal(modelFollow(proj(), proj({ name: '다른 이름', main: { model: 'sonnet', effort: 'max' }, extraArgs: '--plan', openWith: 'chat' })).changed, false);
});

test('modelFollow: glm 모드에서는 worker 모델만 따라간다', () => {
  assert.deepEqual(modelFollow(glm(), glm({ worker: { model: 'glm-5.4', effort: 'low' } })), { changed: true, model: 'glm-5.4' });
  assert.equal(modelFollow(glm(), glm({ main: { model: 'fable', effort: 'high' } })).changed, false, 'glm에서 main 변경은 무관');
});

test('modelFollow: 모드가 바뀌면 not changed(worker·main이 바뀌어도)', () => {
  assert.equal(modelFollow(proj({ mode: 'claude' }), glm()).changed, false);
  assert.equal(modelFollow(glm(), proj()).changed, false);
  assert.deepEqual(modelFollow(proj({ mode: 'claude' }), glm()), { changed: false, model: '' }, 'model도 비어 있다');
});

test('modelFollow: prev·next가 없거나 값이 깨져 있으면 예외 없이 not changed', () => {
  assert.deepEqual(modelFollow(null, proj()), { changed: false, model: '' });
  assert.deepEqual(modelFollow(proj(), null), { changed: false, model: '' });
  assert.deepEqual(modelFollow(undefined, undefined), { changed: false, model: '' });
  assert.deepEqual(modelFollow({}, {}), { changed: false, model: '' });
  assert.equal(modelFollow(proj(), proj({ main: null })).changed, false, 'next main 없음');
  assert.equal(modelFollow({ mode: 'split' }, proj()).changed, false, 'prev main 없음');
  assert.equal(modelFollow(proj(), { mode: 'split', main: { model: '' } }).changed, false, '새 값이 빈 문자열');
  assert.equal(modelFollow({ mode: 'glm', worker: { model: '' } }, glm()).changed, false, '이전 값이 빈 문자열');
});

test('modelFollow: not changed일 때 model은 비어 있다', () => {
  assert.equal(modelFollow(proj(), proj()).model, '');
  assert.equal(modelFollow(null, proj()).model, '');
});
