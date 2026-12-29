'use strict';
// 작업 공간 탭·서랍 표시용 순수 함수 테스트: src/renderer/lib/wstabs.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { modeLabel, headModeLabel, EVERYDAY_LABEL, tabTitle, tabTooltip, drawerSummary, pickProjectTab } = require('./wstabs');

test('modeLabel: 세 모드·모르는 값·빈 값', () => {
  assert.equal(modeLabel('split'), '분담');
  assert.equal(modeLabel('claude'), 'Claude만');
  assert.equal(modeLabel('glm'), 'GLM만');
  assert.equal(modeLabel('worker'), 'worker');
  assert.equal(modeLabel(''), '');
  assert.equal(modeLabel(null), '');
  assert.equal(modeLabel(undefined), '');
});

test('tabTitle: 폴더 접두·긴 폴더 줄임·폴더 없음·제목 없음', () => {
  assert.equal(tabTitle('launcher', '버그 고치기'), '[launcher] 버그 고치기');
  assert.equal(tabTitle('launcher', ''), '[launcher]');
  assert.equal(tabTitle('', '버그 고치기'), '버그 고치기');
  assert.equal(tabTitle(null, undefined), '');
  const long = tabTitle('아주 긴 한국어 폴더 이름 프로젝트', '제목');
  assert.ok(long.startsWith('[아주 긴 한국어 폴더 이'));
  assert.ok(long.endsWith('…] 제목'));
  assert.equal(tabTitle('열두글자가넘는폴더이름여기', '제목').startsWith('['), true);
  assert.equal(tabTitle('  launcher  ', '  제목  '), '[launcher] 제목', '앞뒤 공백·줄바꿈은 묶는다');
  assert.equal(tabTitle('launch', '제목', 4), '[lau…] 제목', 'maxFolder 조절');
});

test('tabTooltip: 폴더·제목·경로·메타 줄과 없는 값 건너뛰기', () => {
  const full = tabTooltip({ folder: 'launcher', title: '버그 고치기', path: 'C:\\dev\\launcher', mode: 'split', model: 'sonnet', effort: 'high', remote: false });
  assert.equal(full, 'launcher — 버그 고치기\nC:\\dev\\launcher\n분담 · 모델 sonnet · effort high');
  const remote = tabTooltip({ folder: 'mini', title: 't', path: 'C:\\p', mode: 'glm', model: 'glm-5.3', remote: true });
  assert.equal(remote, 'mini — t\nC:\\p\nGLM만 · 원격 · 모델 glm-5.3');
  assert.equal(tabTooltip({ folder: 'f', title: 't' }), 'f — t', '경로·메타 없으면 1줄');
  assert.equal(tabTooltip({ title: '제목만' }), '제목만');
  assert.equal(tabTooltip(null), '', '입수가 없으면 빈 문자열');
  assert.equal(tabTooltip({ folder: 'f', title: 't', mode: '', model: '', effort: '' }), 'f — t', '빈 메타는 줄을 만들지 않는다');
});

test('tabTooltip: 대화방 탭 표시', () => {
  assert.equal(tabTooltip({ folder: 'launcher', title: '빌드 오류 잡기', path: 'C:\\p', room: true, mode: 'split' }),
    'launcher — 빌드 오류 잡기\nC:\\p\n대화방 · 분담');
  assert.equal(tabTooltip({ folder: 'f', title: 't', room: true }), 'f — t\n대화방', '메타가 대화방뿐이면 그것만');
  assert.equal(tabTooltip({ folder: 'f', title: 't', room: false }), 'f — t', 'room이 거짓이면 표시하지 않는다');
});

// ── 일상 대화 탭 ──
test('headModeLabel: 일상 대화면 모드 대신 일상 대화, 아니면 모드 표기 그대로', () => {
  assert.equal(headModeLabel('claude', true), '일상 대화');
  assert.equal(headModeLabel('split', true), '일상 대화');
  assert.equal(headModeLabel('claude', false), 'Claude만');
  assert.equal(headModeLabel('split', undefined), '분담');
  assert.equal(headModeLabel('glm'), 'GLM만');
  assert.equal(headModeLabel('', true), '일상 대화');
});

test('tabTooltip: 일상 대화 탭은 경로 줄을 빼고 모드 자리에 일상 대화를 찍는다', () => {
  assert.equal(tabTooltip({ folder: '일상 대화', title: '제주 일정', path: 'C:\\런처\\everyday', mode: 'claude', model: 'fable', effort: 'medium', everyday: true }),
    '일상 대화 — 제주 일정\n일상 대화 · 모델 fable · effort medium');
  assert.equal(tabTooltip({ folder: '일상 대화', title: '', path: 'C:\\e', mode: 'claude', everyday: true }),
    '일상 대화\n일상 대화', '제목이 없으면 폴더만');
  assert.equal(tabTooltip({ folder: '일상 대화', title: 't', everyday: true }), '일상 대화 — t\n일상 대화', '경로·모델 없이도 표시');
  assert.equal(tabTooltip({ folder: 'f', title: 't', path: 'C:\\p', mode: 'claude', everyday: false }),
    'f — t\nC:\\p\nClaude만', 'everyday가 거짓이면 기존대로');
  assert.equal(tabTooltip({ folder: '일상 대화', title: 't', room: true, everyday: true }), '일상 대화 — t\n일상 대화', '방 표기 대신 일상 대화가 이긴다');
  assert.equal(EVERYDAY_LABEL, '일상 대화');
});

test('drawerSummary: 항목 조합·0 생략·전부 0·이상한 값', () => {
  assert.equal(drawerSummary({ running: 2, done: 5, agents: 1 }), '위임 진행 2 · 완료 5 · 에이전트 1');
  assert.equal(drawerSummary({ running: 1, done: 0, agents: 0 }), '위임 진행 1');
  assert.equal(drawerSummary({ running: 0, done: 3, agents: 0 }), '완료 3');
  assert.equal(drawerSummary({ running: 0, done: 0, agents: 2 }), '에이전트 2');
  assert.equal(drawerSummary({ running: 0, done: 0, agents: 0 }), '위임 없음');
  assert.equal(drawerSummary({}), '위임 없음');
  assert.equal(drawerSummary(null), '위임 없음');
  assert.equal(drawerSummary({ running: -3, done: 'x', agents: NaN }), '위임 없음', '음수·문자열·NaN은 0으로 본다');
  assert.equal(drawerSummary({ running: 2.9 }), '위임 진행 2', '소수는 버린다');
});

test('pickProjectTab: 최근 탭 고르기·다른 폴더 제외·없을 때 null', () => {
  const tabs = [
    { key: 'chat:a', projectId: 'p1', last: 1 },
    { key: 'term:b', projectId: 'p2', last: 5 },
    { key: 'chat:c', projectId: 'p1', last: 3 },
    { key: 'hist:p1:s', projectId: 'p1', last: 2 },
  ];
  assert.equal(pickProjectTab(tabs, 'p1'), 'chat:c');
  assert.equal(pickProjectTab(tabs, 'p2'), 'term:b');
  assert.equal(pickProjectTab(tabs, 'p9'), null);
  assert.equal(pickProjectTab([], 'p1'), null);
  assert.equal(pickProjectTab(null, 'p1'), null);
  assert.equal(pickProjectTab(tabs, ''), null);
  assert.equal(pickProjectTab(tabs, null), null);
  assert.equal(pickProjectTab([{ key: 'chat:x', projectId: 'p1' }, { key: 'chat:y', projectId: 'p1' }], 'p1'), 'chat:x', 'last 없으면 앞쪽(먼저 연) 것');
  assert.equal(pickProjectTab([
    { key: 'chat:a', projectId: 'p1', last: 7 },
    null,
    { projectId: 'p1', last: 9 }, // key 없음
    { key: 'chat:z', last: 9 }, // projectId 없음
  ], 'p1'), 'chat:a', '못 쓰는 항목은 건너뛴다');
  assert.equal(pickProjectTab([{ key: 'chat:a', projectId: 'p1', last: 4 }, { key: 'chat:b', projectId: 'p1', last: 4 }], 'p1'), 'chat:a', '동률이면 앞쪽');
});

test('pickProjectTab: 대화방 탭도 후보가 된다', () => {
  const tabs = [
    { key: 'chat:a', projectId: 'p1', last: 1 },
    { key: 'room:r9', projectId: 'p1', last: 6 },
    { key: 'term:b', projectId: 'p1', last: 3 },
  ];
  assert.equal(pickProjectTab(tabs, 'p1'), 'room:r9', '최근에 쓴 방 탭을 고른다');
  assert.equal(pickProjectTab(tabs.filter(t => !t.key.startsWith('room:')), 'p1'), 'term:b', '방이 없으면 기존대로');
});
