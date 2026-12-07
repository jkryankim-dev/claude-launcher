'use strict';
// src/core/planner.js 테스트: 정규화 엣지, add/update/toggle 불변성, 정렬·분류 경계, 알림 대상,
// 깨진 파일 백업·원자적 저장(임시 폴더 사용). 시각은 모두 명시적인 Date로 넣는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const p = require('../src/core/planner');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-'));
const fileOf = name => path.join(TMP, name);
const D = s => new Date(s); // '2026-12-07T09:00:00Z' 같은 명시적 시각
const snap = o => JSON.parse(JSON.stringify(o));

test('normalize: 쓰레기 입력은 빈 상태', () => {
  for (const bad of [null, undefined, '', 'x', 42, [], [{ title: 'a' }]])
    assert.deepEqual(p.normalize(bad), { version: 1, tasks: [], memos: [] });
  assert.deepEqual(p.normalize({ tasks: 'x', memos: 7 }), { version: 1, tasks: [], memos: [] });
});

test('normalize: 모르는 키 제거·타입 교정·빈 제목 버림·id 생성·중복 id는 뒤의 것 버림', () => {
  const n = p.normalize({
    version: 9, nope: true,
    tasks: [
      null, 'x', { title: '   ' }, { title: 'ok', extra: 1, remind: 'yes', notes: 7, due: '2026-13-01', scope: '  ' },
      { title: 'dup', id: 't_1' }, { title: 'dup 뒤', id: 't_1' },
      { title: 'done', id: 't_2', done: 1, doneAt: '2026-01-01T00:00:00Z', createdAt: 'not-a-date' },
      { title: 'done2', id: 't_3', done: true, doneAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' },
    ],
    memos: [null, { text: '   ' }, { text: 'memo', zz: 1, pinned: 1 }, { text: 'm', id: 'm_1' }, { text: 'm 뒤', id: 'm_1' }],
  });
  assert.equal(n.version, 1);
  assert.equal(n.tasks.length, 4);
  const ok = n.tasks[0];
  assert.equal(ok.title, 'ok');
  assert.match(ok.id, /^t_[0-9a-f]+$/);
  assert.equal(ok.scope, 'global');
  assert.equal(ok.notes, '');
  assert.equal(ok.due, null);
  assert.equal(ok.remind, false);
  assert.deepEqual(Object.keys(ok), ['id', 'scope', 'title', 'notes', 'due', 'remind', 'done', 'doneAt', 'createdAt', 'updatedAt', 'notified', 'gcal']);
  assert.equal(ok.gcal, null);
  assert.deepEqual(n.tasks.filter(t => t.title.startsWith('dup')).map(t => t.title), ['dup']);
  const d2 = n.tasks[2];
  assert.equal(d2.done, false);            // done: 1 같은 숫자는 못 믿는다
  assert.equal(d2.doneAt, null);
  assert.equal(d2.createdAt, null);
  assert.equal(n.tasks[3].done, true);
  assert.equal(n.tasks[3].doneAt, '2026-01-01T00:00:00Z', '파싱 가능한 원문 문자열 보존');
  assert.equal(n.memos.length, 2);
  assert.equal(n.memos[0].text, 'memo');
  assert.equal(n.memos[0].pinned, false);
  assert.equal(n.memos.filter(m => m.id === 'm_1').length, 1, '메모 중복 id도 뒤의 것 버림');
});

test('normalize: due 형식 검증', () => {
  const dueOf = raw => p.normalize({ tasks: [{ title: 'x', due: raw }] }).tasks[0].due;
  assert.equal(dueOf('2026-12-08'), '2026-12-08');
  assert.equal(dueOf('2026-12-08T09:00'), '2026-12-08T09:00');
  assert.equal(dueOf(' 2026-12-08 '), '2026-12-08');
  for (const bad of ['2026-12-8', '2026-13-01', '2026-02-30', '2026-12-08T24:00', '2026-12-08T09:60', '2026-12-08 09:00', '20261208', 20261208, '', null, '2026-12-08T09:00:00'])
    assert.equal(dueOf(bad), null, `due=${JSON.stringify(bad)}`);
});

test('addTask·addMemo: 새 state, 원본 불변, 기본값 채움, 빈 값은 예외', () => {
  const s0 = p.normalize({});
  const s1 = p.addTask(s0, { title: ' 할 일 ', scope: 'p1', notes: '메모', due: '2026-12-08T09:00', remind: true }, D('2026-01-01T00:00:00Z'));
  assert.notEqual(s1, s0);
  assert.deepEqual(s0, { version: 1, tasks: [], memos: [] });
  assert.equal(s1.tasks.length, 1);
  const t = s1.tasks[0];
  assert.match(t.id, /^t_[0-9a-f]+$/);
  assert.deepEqual([t.scope, t.title, t.notes, t.due, t.remind, t.done, t.doneAt, t.notified], ['p1', '할 일', '메모', '2026-12-08T09:00', true, false, null, false]);
  assert.equal(t.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(t.updatedAt, '2026-01-01T00:00:00.000Z');
  assert.throws(() => p.addTask(s0, { title: '  ' }));
  assert.throws(() => p.addTask(s0, {}));
  // scope·due·remind 생략 기본값
  const s2 = p.addTask(s0, { title: '기본' }, D('2026-01-01T00:00:00Z'));
  assert.deepEqual([s2.tasks[0].scope, s2.tasks[0].due, s2.tasks[0].remind, s2.tasks[0].notes], ['global', null, false, '']);
  const m1 = p.addMemo(s0, { text: '메모', pinned: true }, D('2026-01-01T00:00:00Z'));
  assert.deepEqual(snap(s0), snap({ version: 1, tasks: [], memos: [] }));
  assert.match(m1.memos[0].id, /^m_[0-9a-f]+$/);
  assert.deepEqual([m1.memos[0].scope, m1.memos[0].pinned, m1.memos[0].createdAt], ['global', true, '2026-01-01T00:00:00.000Z']);
  assert.throws(() => p.addMemo(s0, { text: ' ' }));
});

test('updateTask: 패치 적용·빈 제목 무시·due 바뀌면 notified 초기화·원본 불변·없는 id', () => {
  let s = p.addTask(p.normalize({}), { title: '원래', notes: 'n', due: '2026-12-01T09:00' }, D('2026-01-01T00:00:00Z'));
  s = p.updateTask(s, s.tasks[0].id, { notified: true }, D('2026-01-01T00:00:00Z')); // 패치에 없는 키
  assert.equal(s.tasks[0].notified, false, '패치가 다른 키는 못 바꾼다');
  const before = snap(s);
  const s2 = p.updateTask(s, s.tasks[0].id, { title: '  ', notes: '바뀜', due: '2026-12-02', remind: true, scope: 'p2' }, D('2026-02-01T00:00:00Z'));
  assert.deepEqual(s, JSON.parse(JSON.stringify(before)), '원본 불변');
  const t = s2.tasks[0];
  assert.deepEqual([t.title, t.notes, t.due, t.remind, t.scope, t.updatedAt], ['원래', '바뀜', '2026-12-02', true, 'p2', '2026-02-01T00:00:00.000Z']);
  assert.equal(t.createdAt, '2026-01-01T00:00:00.000Z');
  // due가 바뀌면 notified=false
  let s3 = p.updateTask(s2, t.id, { due: '2026-12-03' }, D('2026-02-01T00:00:00Z'));
  assert.equal(s3.tasks[0].notified, false);
  s3 = p.markNotified(s3, [t.id]);
  assert.equal(s3.tasks[0].notified, true);
  s3 = p.updateTask(s3, t.id, { due: '2026-12-04' }, D('2026-02-01T00:00:00Z'));
  assert.equal(s3.tasks[0].notified, false, 'due가 바뀌면 알림 상태 되돌림');
  s3 = p.updateTask(s3, t.id, { due: '2026-12-04' }, D('2026-02-02T00:00:00Z')); // 같은 due
  assert.equal(s3.tasks[0].notified, false);
  // 없는 id — 상태 내용 그대로
  const s4 = p.updateTask(s3, 'nope', { title: 'x' }, D('2026-02-01T00:00:00Z'));
  assert.deepEqual(s4.tasks, s3.tasks);
});

test('removeTask·toggleTask: done ↔ doneAt·updatedAt, 없는 id 무해', () => {
  let s = p.addTask(p.normalize({}), { title: 'a' }, D('2026-01-01T00:00:00Z'));
  s = p.addTask(s, { title: 'b' }, D('2026-01-01T00:00:00Z'));
  const idA = s.tasks[0].id, idB = s.tasks[1].id;
  const before = snap(s);
  let s2 = p.toggleTask(s, idA, D('2026-03-01T00:00:00Z'));
  assert.deepEqual(s, JSON.parse(JSON.stringify(before)));
  assert.deepEqual([s2.tasks[0].done, s2.tasks[0].doneAt, s2.tasks[0].updatedAt], [true, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z']);
  s2 = p.toggleTask(s2, idA, D('2026-04-01T00:00:00Z'));
  assert.deepEqual([s2.tasks[0].done, s2.tasks[0].doneAt], [false, null]);
  s2 = p.toggleTask(s2, 'nope', D('2026-04-01T00:00:00Z'));
  assert.deepEqual(p.toggleTask(s, 'nope', D('2026-04-01T00:00:00Z')).tasks, s.tasks, '없는 id는 아무 변화 없음');
  assert.equal(s2.tasks[0].updatedAt, '2026-04-01T00:00:00.000Z');
  const s3 = p.removeTask(s, idB);
  assert.deepEqual(s3.tasks.map(t => t.title), ['a']);
  assert.deepEqual(p.removeTask(s, 'nope').tasks.map(t => t.title), ['a', 'b']);
  // 메모: update·remove
  let sm = p.addMemo(p.normalize({}), { text: 'm1' }, D('2026-01-01T00:00:00Z'));
  const mid = sm.memos[0].id;
  sm = p.updateMemo(sm, mid, { text: '', pinned: true }, D('2026-02-01T00:00:00Z'));
  assert.deepEqual([sm.memos[0].text, sm.memos[0].pinned, sm.memos[0].updatedAt], ['m1', true, '2026-02-01T00:00:00.000Z'], '빈 문자열 패치는 무시');
  sm = p.removeMemo(sm, 'nope');
  assert.equal(sm.memos.length, 1);
  sm = p.removeMemo(sm, mid);
  assert.equal(sm.memos.length, 0);
});

test('listTasks: 범위 걸러내기·정렬(미완료 먼저, due 이른 순 → 생성 순, 완료는 doneAt 최근 순)', () => {
  const mk = (title, o = {}) => ({ title, scope: 'global', notes: '', due: null, remind: false, done: false, doneAt: null, notified: false, ...o });
  const s = p.normalize({ tasks: [
    mk('없음-늦게생성', { id: 't_a', createdAt: '2026-06-02T00:00:00Z', updatedAt: '2026-06-02T00:00:00Z' }),
    mk('due-12-05', { id: 't_b', due: '2026-12-05', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' }),
    mk('완료-옛날', { id: 't_c', done: true, doneAt: '2026-01-01T00:00:00Z', createdAt: '2025-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }),
    mk('없음-일찍생성', { id: 't_d', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' }),
    mk('due-12-03T09', { id: 't_e', due: '2026-12-03T09:00', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' }),
    mk('완료-최근', { id: 't_f', done: true, doneAt: '2026-11-01T00:00:00Z', createdAt: '2025-01-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }),
    mk('폴더것', { id: 't_g', scope: 'p1', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' }),
  ] });
  assert.deepEqual(p.listTasks(s).map(t => t.id), ['t_e', 't_b', 't_d', 't_a', 't_f', 't_c'], '전역만(due순 → 생성순, 완료는 doneAt 최근 순)');
  assert.deepEqual(p.listTasks(s, { scope: 'p1' }).map(t => t.id), ['t_g']);
  assert.deepEqual(p.listTasks(s, { scope: 'p1', includeGlobal: true }).map(t => t.id), ['t_e', 't_b', 't_d', 't_g', 't_a', 't_f', 't_c'], '전역+폴더(같은 생성순 안에서 t_g가 t_a보다 먼저)');
  assert.deepEqual(p.listTasks(s, { scope: 'global' }).map(t => t.id), ['t_e', 't_b', 't_d', 't_a', 't_f', 't_c']);
  assert.deepEqual(p.listTasks(p.normalize({})), []);
});

test('listMemos: 고정 먼저 → updatedAt 최근 순, 범위 걸러내기', () => {
  const s = p.normalize({ memos: [
    { id: 'm_1', text: '보통-새것', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-05T00:00:00Z' },
    { id: 'm_2', text: '고정-오래됨', pinned: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-05T00:00:00Z' },
    { id: 'm_3', text: '폴더', scope: 'p1', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-02T00:00:00Z' },
    { id: 'm_4', text: '고정-새것', pinned: true, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-03T00:00:00Z' },
  ] });
  assert.deepEqual(p.listMemos(s).map(m => m.id), ['m_4', 'm_2', 'm_1'], '고정 먼저(그 안 updatedAt 최근 순)');
  assert.deepEqual(p.listMemos(s, { scope: 'p1' }).map(m => m.id), ['m_3']);
  assert.deepEqual(p.listMemos(s, { scope: 'p1', includeGlobal: true }).map(m => m.id), ['m_4', 'm_2', 'm_1', 'm_3']);
});

test('classifyDue: 자정 전후·날짜만 있는 due 경계', () => {
  const task = due => ({ due });
  const localNoon = new Date(2026, 11, 7, 12, 0); // 오늘 날짜(로컬)
  assert.equal(p.classifyDue(task('2026-12-07'), localNoon), 'today');
  assert.equal(p.classifyDue(task('2026-12-06T23:59'), localNoon), 'overdue');   // 자정 전 → 전날
  assert.equal(p.classifyDue(task('2026-12-07T00:00'), new Date(2026, 11, 7, 23, 59)), 'today'); // 그날 끝까지 overdue 아님
  assert.equal(p.classifyDue(task('2026-12-06'), new Date(2026, 11, 7, 0, 1)), 'overdue');
  assert.equal(p.classifyDue(task('2026-12-06'), new Date(2026, 11, 7, 0, 1)), 'overdue');
  assert.equal(p.classifyDue(task('2026-12-08T23:00'), localNoon), 'tomorrow');
  assert.equal(p.classifyDue(task('2026-12-14'), localNoon), 'week');            // 7일 뒤까지
  assert.equal(p.classifyDue(task('2026-12-15'), localNoon), 'later');           // 8일째부터
  assert.equal(p.classifyDue(task(null), localNoon), 'none');
  assert.equal(p.classifyDue(task('까짓것'), localNoon), 'none');
  assert.equal(p.classifyDue(null, localNoon), 'none');
});

test('dueReminders: remind·미완료·미알림·due 지남(날짜만 있으면 그날 09:00 기준)', () => {
  const mk = (id, over) => ({ id, title: id, scope: 'global', notes: '', due: over, remind: true, done: false, doneAt: null, notified: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  const s = p.normalize({ tasks: [
    mk('t_due', '2026-12-06T08:00'),      // 시각 지남
    mk('t_day', '2026-12-07'),            // 오늘 — 09:00 기준
    mk('t_no', '2026-12-08T09:00'),       // 아직
    { ...mk('t_noremind', '2026-12-06T08:00'), remind: false },
    { ...mk('t_done', '2026-12-06T08:00'), done: true, doneAt: '2026-12-06T09:00:00Z' },
    { ...mk('t_notified', '2026-12-06T08:00'), notified: true },
    { ...mk('t_baddue', '짜장면'), due: '짜장면' },
  ] });
  const at0859 = new Date(2026, 11, 7, 8, 59);
  const at0900 = new Date(2026, 11, 7, 9, 0);
  assert.deepEqual(p.dueReminders(s, at0859).map(t => t.id), ['t_due']);
  assert.deepEqual(p.dueReminders(s, at0900).map(t => t.id), ['t_due', 't_day']);
  const atEdge = new Date(2026, 11, 6, 8, 0);
  assert.deepEqual(p.dueReminders(s, atEdge).map(t => t.id), ['t_due'], 'due == now 포함');
  assert.deepEqual(p.dueReminders(p.normalize({}), at0900), []);
  // markNotified 후엔 대상에서 빠진다
  const s2 = p.markNotified(s, ['t_due', 't_day']);
  assert.deepEqual(p.dueReminders(s2, at0900), []);
  const s3 = p.markNotified(s, []);
  assert.equal(p.dueReminders(s3, at0900).length, 2, '빈 목록은 아무 표시도 안 함');
  const s4 = p.markNotified(s, 't_due');
  assert.deepEqual(p.dueReminders(s4, at0900).map(t => t.id), ['t_day'], '단일 id도 받는다');
});

test('markNotified: 새 state·대상만 표시', () => {
  const s = p.normalize({ tasks: [1, 2].map(i => ({ id: `t_${i}`, title: `x${i}`, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })) });
  const before = snap(s);
  const s2 = p.markNotified(s, ['t_1', 'nope']);
  assert.deepEqual(s, JSON.parse(JSON.stringify(before)));
  assert.deepEqual(s2.tasks.map(t => t.notified), [true, false]);
  assert.equal(s2.tasks[0].updatedAt, '2026-01-01T00:00:00Z', '부기라 updatedAt 안 건드림');
});

test('load·save: 없는 파일·왕복·부모 폴더 생성·임시 파일 남지 않음', () => {
  const f = fileOf('a/planner.json');
  assert.deepEqual(p.load(f), { version: 1, tasks: [], memos: [] });
  const s = p.addTask(p.normalize({}), { title: '저장', due: '2026-12-08T09:00', remind: true }, D('2026-01-01T00:00:00Z'));
  p.save(f, s);
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['planner.json'], '임시 파일이 남지 않는다');
  assert.deepEqual(p.load(f), s);
  const messy = { version: 3, tasks: [{ title: 'ok', junk: 1 }, { title: '' }], memos: [] };
  const f2 = fileOf('b/planner.json');
  const saved = p.save(f2, messy);
  assert.match(saved.tasks[0].id, /^t_[0-9a-f]{12}$/, 'id 없던 항목은 id를 만든다');
  assert.deepEqual({ ...saved.tasks[0], id: 't_x' }, { id: 't_x', scope: 'global', title: 'ok', notes: '', due: null, remind: false, done: false, doneAt: null, createdAt: null, updatedAt: null, notified: false, gcal: null });
  assert.equal(saved.tasks.length, 1, '빈 제목은 저장에서도 버림');
  assert.equal(saved.version, 1);
  assert.equal(fs.readFileSync(f2, 'utf8'), JSON.stringify(saved, null, 2));
  assert.deepEqual(p.load(f2), saved, '저장→읽기 왕복');
});

test('load: 깨진 JSON은 .bak으로 옮겨 보존, 두 번 다시 깨진 파일 없음', () => {
  const f = fileOf('c/planner.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{ 깨진 json');
  const s = p.load(f);
  assert.deepEqual(s, { version: 1, tasks: [], memos: [] });
  assert.ok(!fs.existsSync(f), '원본 경로에서는 사라진다');
  const baks = fs.readdirSync(path.dirname(f)).filter(n => n.startsWith('planner.json.bak-'));
  assert.equal(baks.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(f), baks[0]), 'utf8'), '{ 깨진 json');
  assert.deepEqual(p.load(f), { version: 1, tasks: [], memos: [] }, '이미 옮겼으면 두 번째 bak 없음');
  assert.equal(fs.readdirSync(path.dirname(f)).length, 1);
});

test('gcal: normalize가 등록 부기를 보존하고 깨진 값은 버린다', () => {
  const good = { eventId: 'ev1', htmlLink: 'https://calendar.google.com/x', addedAt: '2026-12-07T09:00:00.000Z' };
  const n = p.normalize({ tasks: [{ title: 'a', gcal: good }] });
  assert.deepEqual(n.tasks[0].gcal, good);
  // eventId가 없으면 등록된 게 아니다 — 잘못된 형태·빈 값은 null
  for (const bad of [null, 1, 'x', [], {}, { eventId: '  ' }, { htmlLink: 'https://x' }, { eventId: 7, addedAt: 'nope' }]) {
    const s = p.normalize({ tasks: [{ title: 'b', gcal: bad }] });
    assert.equal(s.tasks[0].gcal, null, `gcal=${JSON.stringify(bad)}`);
  }
  // 온전하지 않은 부기는 살릴 수 있는 부분만 살린다
  const s2 = p.normalize({ tasks: [{ title: 'c', gcal: { eventId: 'ev2', addedAt: '짜장면' } }] });
  assert.deepEqual(s2.tasks[0].gcal, { eventId: 'ev2', htmlLink: '', addedAt: null });
});

test('gcal: updateTask 패치로 부기를 붙이고, 저장→읽기 왕복에도 남는다', () => {
  let s = p.addTask(p.normalize({}), { title: '회의', due: '2026-12-08T10:00' }, D('2026-01-01T00:00:00Z'));
  const id = s.tasks[0].id;
  const gcal = { eventId: 'ev9', htmlLink: 'https://cal/link', addedAt: '2026-12-07T09:00:00.000Z' };
  s = p.updateTask(s, id, { gcal }, D('2026-12-07T09:00:00Z'));
  assert.deepEqual(s.tasks[0].gcal, gcal);
  assert.equal(s.tasks[0].updatedAt, '2026-12-07T09:00:00.000Z', '부기도 수정으로 본다');
  s = p.updateTask(s, id, { gcal: {} }, D('2026-12-07T09:00:00Z'));
  assert.equal(s.tasks[0].gcal, null, '빈 부기로 덮으면 지운다');
  const f = fileOf('d/planner.json');
  s = p.updateTask(s, id, { gcal }, D('2026-12-07T09:00:00Z'));
  p.save(f, s);
  assert.deepEqual(p.load(f).tasks[0].gcal, gcal, '저장·읽기 왕복 보존');
});

test('newId: prefix와 무작위 부분', () => {
  assert.match(p.newId('t'), /^t_[0-9a-f]{12}$/);
  assert.match(p.newId('m'), /^m_[0-9a-f]{12}$/);
  assert.match(p.newId(), /^id_[0-9a-f]{12}$/);
  assert.match(p.newId(''), /^id_[0-9a-f]{12}$/);
  assert.notEqual(p.newId('t'), p.newId('t'));
});
