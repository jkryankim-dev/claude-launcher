'use strict';
// 플래너 화면용 순수 함수 테스트: src/renderer/lib/planner-view.js (+ src/renderer/planner.js 로드 점검).
// 날짜는 모두 로컬 시간으로 만들어(문자열 파싱 금지) 시간대와 무관하게 돈다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const PV = require('../src/renderer/lib/planner-view');
const {
  parseQuickAdd, groupTasks, formatDue, memoTitle, filterMemos, escapeHtml, splitDue, mergeDue,
} = PV;

const NOW = new Date(2026, 11, 7, 15, 0); // 2026-12-07(월) 15:00
const D = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h || 0, mi || 0);
const key = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

test('기준 시각: 2026-12-07은 월요일(테스트 전제)', () => {
  assert.equal(NOW.getDay(), 1);
  assert.equal(new Date(2026, 11, 13).getDay(), 0, '2026-12-13은 일요일(이번 주의 마지막)');
});

// ── parseQuickAdd: 날짜 단어
test('parseQuickAdd: 오늘·내일·모레', () => {
  assert.deepEqual(parseQuickAdd('빨래 오늘', NOW), { title: '빨래', due: key(2026, 12, 7) });
  assert.deepEqual(parseQuickAdd('빨래 내일', NOW), { title: '빨래', due: key(2026, 12, 8) });
  assert.deepEqual(parseQuickAdd('빨래 모레', NOW), { title: '빨래', due: key(2026, 12, 9) });
  assert.deepEqual(parseQuickAdd('  빨래   내일  ', NOW), { title: '빨래', due: key(2026, 12, 8) }, '공백 정리');
  assert.deepEqual(parseQuickAdd('내일', NOW), { title: '', due: key(2026, 12, 8) }, '토큰만 있으면 제목 없음');
});

// ── parseQuickAdd: 요일(다가오는 그 요일, 오늘이 그 요일이면 다음 주)
test('parseQuickAdd: 월~일요일', () => {
  assert.deepEqual(parseQuickAdd('회의 화요일', NOW), { title: '회의', due: key(2026, 12, 8) });
  assert.deepEqual(parseQuickAdd('회의 일요일', NOW), { title: '회의', due: key(2026, 12, 13) });
  assert.deepEqual(parseQuickAdd('회의 월요일', NOW), { title: '회의', due: key(2026, 12, 14) }, '오늘이 월요일이면 다음 주 월요일');
  assert.deepEqual(parseQuickAdd('회의 월요일', D(2026, 12, 13, 10, 0)), { title: '회의', due: key(2026, 12, 14) }, '일요일에 월요일 = 다음 날');
});

// ── parseQuickAdd: M/D(올해, 지났으면 내년)·잘못된 날짜
test('parseQuickAdd: M/D', () => {
  assert.deepEqual(parseQuickAdd('제출 12/8', NOW), { title: '제출', due: key(2026, 12, 8) });
  assert.deepEqual(parseQuickAdd('제출 12/7', NOW), { title: '제출', due: key(2026, 12, 7) }, '오늘이면 오늘');
  assert.deepEqual(parseQuickAdd('계획 1/5', NOW), { title: '계획', due: key(2027, 1, 5) }, '올해 날짜가 지났으면 내년');
  const inv = parseQuickAdd('세미나 2/30', NOW);
  assert.equal(inv.due, null);
  assert.equal(inv.title, '세미나 2/30', '없는 날짜는 토큰으로 안 끊는다');
  assert.equal(parseQuickAdd('세미나 13/1', NOW).due, null);
  assert.equal(parseQuickAdd('세미나 2026/12/8', NOW).due, null, '연도까지 쓴 형태는 그대로 제목');
});

// ── parseQuickAdd: 시각(24시간·오전/오후, 경계인 12시)
test('parseQuickAdd: 시각', () => {
  assert.deepEqual(parseQuickAdd('회의 15:30', NOW), { title: '회의', due: `${key(2026, 12, 7)}T15:30` });
  assert.deepEqual(parseQuickAdd('회의 9:05', NOW), { title: '회의', due: `${key(2026, 12, 7)}T09:05` });
  assert.deepEqual(parseQuickAdd('회의 오후 3시', NOW), { title: '회의', due: `${key(2026, 12, 7)}T15:00` });
  assert.deepEqual(parseQuickAdd('회의 오전 10시', NOW), { title: '회의', due: `${key(2026, 12, 7)}T10:00` });
  assert.deepEqual(parseQuickAdd('회의 오후 3시 30분', NOW), { title: '회의', due: `${key(2026, 12, 7)}T15:30` });
  assert.deepEqual(parseQuickAdd('회의 오후 12시', NOW), { title: '회의', due: `${key(2026, 12, 7)}T12:00` }, '오후 12시 = 정오');
  assert.deepEqual(parseQuickAdd('회의 오전 12시', NOW), { title: '회의', due: `${key(2026, 12, 7)}T00:00` }, '오전 12시 = 자정');
  assert.deepEqual(parseQuickAdd('회의 오전 12시 5분', NOW), { title: '회의', due: `${key(2026, 12, 7)}T00:05` });
  assert.equal(parseQuickAdd('회의 24:00', NOW).due, null, '24:00은 못 쓴다');
  assert.equal(parseQuickAdd('회의 12:60', NOW).due, null);
  assert.equal(parseQuickAdd('회의 오후 13시', NOW).due, null, '오후 13시는 못 쓴다');
  assert.equal(parseQuickAdd('회의 3시', NOW).due, null, '오전/오후 없는 시는 못 쓴다');
});

// ── parseQuickAdd: 토큰 조합·인식 조건
test('parseQuickAdd: 날짜+시각 조합, 끝에 있을 때만, 앞글자 보호', () => {
  assert.deepEqual(parseQuickAdd('보고서 제출 내일 15:30', NOW), { title: '보고서 제출', due: `${key(2026, 12, 8)}T15:30` });
  assert.deepEqual(parseQuickAdd('발표 모레 오전 10시', NOW), { title: '발표', due: `${key(2026, 12, 9)}T10:00` });
  assert.deepEqual(parseQuickAdd('출시 12/8 오전 9시', NOW), { title: '출시', due: `${key(2026, 12, 8)}T09:00` });
  assert.deepEqual(parseQuickAdd('약속 오늘 내일', NOW), { title: '약속', due: key(2026, 12, 7) }, '같은 종류가 겹치면 앞쪽 토큰이 이긴다');
  assert.deepEqual(parseQuickAdd('내일까지 마감', NOW), { title: '내일까지 마감', due: null }, '끝이 아니면 인식 안 함');
  assert.deepEqual(parseQuickAdd('15:30 회의', NOW), { title: '15:30 회의', due: null });
  assert.deepEqual(parseQuickAdd('그모레', NOW), { title: '그모레', due: null }, '한글이 앞에 붙으면 끊지 않는다');
  assert.deepEqual(parseQuickAdd('', NOW), { title: '', due: null });
  assert.deepEqual(parseQuickAdd(null, NOW), { title: '', due: null });
});

// ── parseQuickAdd: 자정 경계에서의 오늘
test('parseQuickAdd: 자정 경계', () => {
  assert.equal(parseQuickAdd('메모 오늘', D(2026, 12, 8, 0, 1)).due, key(2026, 12, 8));
  assert.equal(parseQuickAdd('메모 오늘', D(2026, 12, 7, 23, 59)).due, key(2026, 12, 7));
});

// ── groupTasks: 묶음 분류(자정·주 경계)
test('groupTasks: 지남·오늘·내일·이번 주·나중·날짜 없음·완료', () => {
  const t = (id, due, extra) => ({ id, title: id, due, done: false, ...extra });
  const groups = groupTasks([
    t('over1', key(2026, 12, 5)),          // 토요일 = 지남
    t('over2', `${key(2026, 12, 6)}T23:59`), // 어제 밤 = 지남
    t('today0', `${key(2026, 12, 7)}T00:00`), // 자정 = 오늘(지남 아님)
    t('todayPast', `${key(2026, 12, 7)}T01:00`), // 오늘 새벽(시각 지났어도 달력상 오늘)
    t('tom', key(2026, 12, 8)),
    t('day7', key(2026, 12, 14)),          // 7일 뒤까지 = 이번 주(core classifyDue와 같은 규칙)
    t('later', key(2026, 12, 15)),         // 8일째부터 = 나중
    t('nodate', null),
    t('bad', '2026-02-30'),                // 없는 날짜 = 날짜 없음 취급
    t('done1', key(2026, 12, 7), { done: true, doneAt: 200 }),
  ], [], NOW);
  assert.deepEqual(groups.map(g => g.key), ['overdue', 'today', 'tomorrow', 'week', 'later', 'nodate', 'done']);
  assert.deepEqual(groups[0].items.map(i => i.id), ['over1', 'over2']);
  assert.deepEqual(groups[1].items.map(i => i.id), ['today0', 'todayPast']);
  assert.deepEqual(groups[2].items.map(i => i.id), ['tom']);
  assert.deepEqual(groups[3].items.map(i => i.id), ['day7']);
  assert.deepEqual(groups[4].items.map(i => i.id), ['later']);
  assert.deepEqual(groups[5].items.map(i => i.id), ['bad', 'nodate'], '시간 없는 항목끼리는 만든 순(여기선 같아서 제목순)');
  assert.deepEqual(groups[6].items.map(i => i.id), ['done1']);
  assert.deepEqual(groupTasks([], [], NOW), []);
  assert.deepEqual(groupTasks(null, null, NOW), []);
});

test('groupTasks: 주 경계에서도 내일 우선·이번 주는 오늘부터 7일', () => {
  const t = (id, due) => ({ id, title: id, due, done: false });
  const sat = D(2026, 12, 12, 12, 0); // 토요일: 다음 주 월요일도 '이번 주'(7일 안)
  const groups = groupTasks([t('sun', key(2026, 12, 13)), t('mon', key(2026, 12, 14))], [], sat);
  assert.deepEqual(groups.map(g => [g.key, g.items.map(i => i.id)]), [['tomorrow', ['sun']], ['week', ['mon']]]);
  const sun = D(2026, 12, 13, 9, 0); // 일요일: 내일(월)은 여전히 내일
  assert.deepEqual(groupTasks([t('mon', key(2026, 12, 14)), t('tue', key(2026, 12, 15))], [], sun).map(g => [g.key, g.items.map(i => i.id)]), [['tomorrow', ['mon']], ['week', ['tue']]]);
});

test('groupTasks: 자정 경계(어제 23:59 마감은 지남, 자정 직후의 오늘)', () => {
  const t = (id, due) => ({ id, title: id, due, done: false });
  const justAfter = groupTasks([t('a', key(2026, 12, 6)), t('b', key(2026, 12, 7))], [], D(2026, 12, 7, 0, 1));
  assert.deepEqual(justAfter.map(g => [g.key, g.items.map(i => i.id)]), [['overdue', ['a']], ['today', ['b']]]);
  const justBefore = groupTasks([t('b', key(2026, 12, 7))], [], D(2026, 12, 6, 23, 59));
  assert.deepEqual(justBefore.map(g => [g.key, g.items.map(i => i.id)]), [['tomorrow', ['b']]]);
});

// ── groupTasks: 완료 최근순 20개
test('groupTasks: 완료는 최근 20개만(doneAt은 숫자·ISO 문자열 둘 다)', () => {
  const tasks = Array.from({ length: 25 }, (_, i) => ({ id: `d${i}`, title: `d${i}`, due: key(2026, 12, 7), done: true, doneAt: i % 2 ? new Date(i + 1).toISOString() : i + 1 }));
  const groups = groupTasks(tasks, [], NOW);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'done');
  assert.equal(groups[0].items.length, 20);
  assert.deepEqual(groups[0].items.map(i => i.id).slice(0, 3), ['d24', 'd23', 'd22'], 'doneAt 큰 것부터');
});

// ── groupTasks: 캘린더 일정 섞기(시간순, 종일, 이어지는 일정, 끝난 일정)
test('groupTasks: 캘린더 일정을 날짜 묶음에 시간순으로', () => {
  const t = (id, due) => ({ id, title: id, due, done: false });
  const ev = (title, start, end, allDay) => ({ title, start, end, allDay });
  const groups = groupTasks(
    [t('b task', `${key(2026, 12, 7)}T09:00`), t('a task', `${key(2026, 12, 7)}T09:00`), t('anytime', key(2026, 12, 7))],
    [
      ev('휴가(종일)', key(2026, 12, 7), key(2026, 12, 7), true),
      ev('스탠드업', `${key(2026, 12, 7)}T10:00`, `${key(2026, 12, 7)}T10:15`, false),
      ev('저녁', `${key(2026, 12, 7)}T19:00`, `${key(2026, 12, 7)}T20:00`, false),
    ],
    NOW);
  const today = groups.find(g => g.key === 'today');
  assert.deepEqual(today.items.map(i => [i.kind, i.title]), [
    ['task', 'anytime'],            // 시간 없는 할 일 먼저
    ['event', '휴가(종일)'],         // 종일 일정
    ['task', 'a task'],             // 같은 시각이면 할 일 → 제목
    ['task', 'b task'],
    ['event', '스탠드업'],           // 시각 오름차순
    ['event', '저녁'],
  ]);
  assert.equal(today.items.find(i => i.title === '휴가(종일)').time, '');
});

test('groupTasks: 이어지는 일정은 오늘, 끝난 일정은 뺀다, 이번 주 밖은 나중', () => {
  const ev = (title, start, end, allDay) => ({ title, start, end, allDay });
  const groups = groupTasks([], [
    ev('여행', key(2026, 12, 6), key(2026, 12, 8), true),              // 어제 시작, 모레 끝 → 오늘
    ev('끝남', key(2026, 12, 5), key(2026, 12, 5), true),              // 이미 끝남 → 제외
    ev('다음주 발표', `${key(2026, 12, 15)}T18:00`, `${key(2026, 12, 15)}T19:00`, false), // 8일째 = 이번 주 밖
    { title: '시작 모름', start: null },                               // start 없음 → 제외
  ], NOW);
  assert.deepEqual(groups.map(g => [g.key, g.items.map(i => i.title)]), [
    ['today', ['여행']],
    ['later', ['다음주 발표']],
  ]);
});

// ── calendarEvents 실제 반환 형식(core/planner-host expand()가 주는 모양) 샘플
test('groupTasks: calendarEvents 실제 형식(uid·summary·toISOString start·end)을 로컬로 읽는다', () => {
  const iso = d => new Date(d.getTime()).toISOString(); // 호스트는 start·end를 toISOString()으로 준다
  const events = [
    { uid: 'ev1@google', summary: '스탠드업', location: '', start: iso(D(2026, 12, 7, 10, 0)), end: iso(D(2026, 12, 7, 10, 15)), allDay: false },
    { uid: 'ev2@google', summary: '휴가(종일)', location: '', start: iso(D(2026, 12, 9)), end: iso(D(2026, 12, 10)), allDay: true },
    { uid: 'ev3@google', summary: '끝남', location: '', start: iso(D(2026, 12, 5)), end: iso(D(2026, 12, 5)), allDay: true },
  ];
  const groups = groupTasks([{ id: 'x1', title: '회의', due: `${key(2026, 12, 7)}T10:00`, done: false }], events, NOW);
  assert.deepEqual(groups.map(g => [g.key, g.items.map(i => [i.kind, i.title, i.time])]), [
    ['today', [['task', '회의', '10:00'], ['event', '스탠드업', '10:00']]], // 제목은 summary에서, 같은 시각이면 할 일 먼저
    ['week', [['event', '휴가(종일)', '']]],                               // 모레 종일 일정(time ''), 12/5에 끝난 일정은 제외
  ]);
});

// ── 캘린더 시각 값 형태(시간대 문자열·Date·밀리초) — 시간대에 관계없이 같은 시각은 같게 읽는다
test('toLocalParts/groupTasks: 시간대 붙은 ISO·Date·밀리초가 같은 시각이면 같은 날짜·시간', () => {
  const local = D(2026, 12, 7, 11, 0); // 오늘(2026-12-07) 11:00 로컬
  const parts = { date: key(2026, 12, 7), time: '11:00' };
  assert.deepEqual(PV.toLocalParts(local.toISOString()), parts, 'UTC(Z) 문자열');
  assert.deepEqual(PV.toLocalParts(new Date(local.getTime())), parts, 'Date 인스턴스');
  assert.deepEqual(PV.toLocalParts(local.getTime()), parts, '밀리초 숫자');
  assert.deepEqual(PV.toLocalParts('2026-12-07T15:30'), { date: key(2026, 12, 7), time: '15:30' }, '시간대 없는 문자열은 로컬 벽시각');
  assert.deepEqual(PV.toLocalParts(null), { date: '', time: '' });
  const ev = v => ({ title: 'x', start: v, end: v, allDay: false });
  const shape = gs => gs.map(g => [g.key, g.items.map(i => [i.title, i.time])]);
  const g1 = groupTasks([], [ev(local.toISOString())], NOW);
  const g2 = groupTasks([], [ev(new Date(local.getTime()))], NOW);
  assert.deepEqual(shape(g1), shape(g2), '문자열과 Date가 같은 묶음·같은 줄');
});

// ── formatDue
test('formatDue: 오늘·내일·날짜(요일)·시각 붙이기', () => {
  assert.equal(formatDue(`${key(2026, 12, 7)}T15:30`, NOW), '오늘 15:30');
  assert.equal(formatDue(key(2026, 12, 7), NOW), '오늘');
  assert.equal(formatDue(key(2026, 12, 8), NOW), '내일');
  assert.equal(formatDue(key(2026, 12, 10), NOW), '12/10(목)');
  assert.equal(formatDue(`${key(2026, 12, 10)}T09:00`, NOW), '12/10(목) 09:00');
  assert.equal(formatDue(key(2026, 12, 5), NOW), '12/5(토)', '지난 날짜도 같은 형식');
  assert.equal(formatDue(key(2027, 1, 2), D(2026, 12, 28, 12, 0)), '1/2(토)', '연도가 넘어가도 M/D(요일)');
  assert.equal(formatDue(D(2026, 12, 7, 15, 30), NOW), '오늘 15:30', 'Date 인스턴스도 받는다');
  assert.equal(formatDue(null, NOW), '');
  assert.equal(formatDue('2026-02-30', NOW), '');
  assert.equal(formatDue('', NOW), '');
});

// ── 메모
test('memoTitle: 첫 줄이 제목, 비면 (제목 없음)', () => {
  assert.equal(memoTitle('첫 줄\n둘째 줄'), '첫 줄');
  assert.equal(memoTitle('  앞뒤 공백  '), '앞뒤 공백');
  assert.equal(memoTitle('\n둘째 줄'), '(제목 없음)', '첫 줄이 비면 제목 없음');
  assert.equal(memoTitle(''), '(제목 없음)');
  assert.equal(memoTitle(null), '(제목 없음)');
});

test('filterMemos: 본문 부분 일치·대소문자 무시·빈 검색어', () => {
  const memos = [
    { id: 'a', text: '회의록\n오전 10시 스탠드업' },
    { id: 'b', text: 'MEMO ideas' },
    { id: 'c', text: '장보기 목록' },
  ];
  assert.deepEqual(filterMemos(memos, '회의').map(m => m.id), ['a']);
  assert.deepEqual(filterMemos(memos, 'memo').map(m => m.id), ['b'], '대소문자 무시');
  assert.deepEqual(filterMemos(memos, '스탠드업').map(m => m.id), ['a'], '둘째 줄 본문에서도');
  assert.equal(filterMemos(memos, '').length, 3);
  assert.equal(filterMemos(memos, null).length, 3);
  assert.deepEqual(filterMemos(null, 'x'), []);
  assert.deepEqual(filterMemos(memos, '없는말'), []);
});

// ── escapeHtml·splitDue·mergeDue
test('escapeHtml: &<>"\' 치환·null 안전', () => {
  assert.equal(escapeHtml(`<a href="x">&'"`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&quot;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(123), '123');
});

test('splitDue/mergeDue: 날짜·시간 나누고 합치기', () => {
  assert.deepEqual(splitDue(`${key(2026, 12, 8)}T15:30`), { date: key(2026, 12, 8), time: '15:30' });
  assert.deepEqual(splitDue(key(2026, 12, 8)), { date: key(2026, 12, 8), time: '' });
  assert.deepEqual(splitDue('2026-02-30'), { date: '', time: '' }, '없는 날짜');
  assert.deepEqual(splitDue(`${key(2026, 12, 8)}T25:00`), { date: key(2026, 12, 8), time: '' }, '못 쓰는 시각은 버린다');
  assert.deepEqual(splitDue(''), { date: '', time: '' });
  assert.equal(mergeDue(key(2026, 12, 8), '15:30'), `${key(2026, 12, 8)}T15:30`);
  assert.equal(mergeDue(key(2026, 12, 8), ''), key(2026, 12, 8));
  assert.equal(mergeDue('', '15:30'), null);
  assert.equal(mergeDue('2026-02-30', '10:00'), null);
  assert.equal(mergeDue(key(2026, 12, 8), '25:00'), key(2026, 12, 8));
});

// ── planner.js: 로드 시점에 DOM 없이 window.Planner만 정의
test('planner.js 로드: window.Planner 노출(mount·setProject)', () => {
  if (!globalThis.PlannerView) globalThis.PlannerView = PV;
  globalThis.window = globalThis.window || globalThis;
  require('../src/renderer/planner.js');
  assert.equal(typeof globalThis.Planner, 'object');
  assert.equal(typeof globalThis.Planner.mount, 'function');
  assert.equal(typeof globalThis.Planner.setProject, 'function');
});
