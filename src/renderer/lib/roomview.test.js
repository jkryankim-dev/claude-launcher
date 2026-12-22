'use strict';
// 대화방 화면용 순수 함수 테스트: src/renderer/lib/roomview.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { roomStatusText, roomControls, stripAgreeMark, conclusionText, applyRoomEvent, participantName, participantBadge, validateRoomForm, buildRoomRequest } = require('./roomview');

const snap = over => ({
  room: 'r1', projectId: 'p1', title: '제목', problem: '문제', state: 'running', reason: null,
  turn: 'a', round: 3, maxRounds: 8, createdAt: 0,
  participants: [
    { key: 'a', name: '알파', role: '', chatId: 'c1', model: 'glm-5.3', effort: 'high' },
    { key: 'b', name: '베타', role: '', chatId: 'c2', model: 'sonnet', effort: '' },
  ],
  messages: [], pending: [],
  ...over,
});

test('roomStatusText: 상태별 문구와 참가자 이름', () => {
  assert.equal(roomStatusText(snap({ state: 'opening', turn: null })), '여는 중…');
  assert.equal(roomStatusText(snap()), '알파 발언 중 · 3/8');
  assert.equal(roomStatusText(snap({ turn: 'b' })), '베타 발언 중 · 3/8');
  assert.equal(roomStatusText(snap({ turn: null })), '진행 중 · 3/8', '발언 중이 아니면 진행 중');
  assert.equal(roomStatusText(snap({ state: 'running', round: undefined })), '알파 발언 중', 'round가 없으면 라운드를 붙이지 않는다');
  assert.equal(roomStatusText(snap({ state: 'paused' })), '일시정지');
  assert.equal(roomStatusText(snap({ state: 'done', reason: 'agreed', turn: null })), '합의로 끝남');
  assert.equal(roomStatusText(snap({ state: 'done', reason: 'limit', turn: null })), '왕복 상한(8회)에 닿음 — 한마디 하면 이어집니다');
  assert.equal(roomStatusText(snap({ state: 'done', reason: 'limit', maxRounds: undefined, turn: null })), '왕복 상한(?회)에 닿음 — 한마디 하면 이어집니다');
  assert.equal(roomStatusText(snap({ state: 'done', reason: 'stopped', turn: null })), '중지됨 — 한마디 하면 이어집니다');
  assert.equal(roomStatusText(snap({ state: 'done', reason: 'error', turn: null })), '오류로 멈춤');
  assert.equal(roomStatusText(snap({ state: 'done', reason: '???', turn: null })), '끝남', '모르는 사유');
  assert.equal(roomStatusText(snap({ state: 'closed', turn: null })), '닫힘');
});

test('roomStatusText: pending이 우선한다', () => {
  assert.equal(roomStatusText(snap({ pending: [{ requestId: 'q1' }] })), '권한 승인을 기다리는 중');
  assert.equal(roomStatusText(snap({ state: 'paused', pending: [{ requestId: 'q1' }] })), '권한 승인을 기다리는 중');
  assert.equal(roomStatusText(snap({ pending: [] })), '알파 발언 중 · 3/8', '빈 pending은 우선하지 않는다');
});

test('roomStatusText: 빈 스냅숏·참가자 이름이 비었으면 A/B', () => {
  assert.equal(roomStatusText(null), '');
  assert.equal(roomStatusText({}), '');
  assert.equal(roomStatusText(snap({ participants: [] })), 'A 발언 중 · 3/8');
  assert.equal(roomStatusText(snap({ participants: [{ key: 'a', name: '  ' }] })), 'A 발언 중 · 3/8', '공백 이름은 없는 것으로 본다');
  assert.equal(participantName(null, 'b'), 'B');
  assert.equal(participantName(snap(), 'a'), '알파');
  assert.equal(participantName(snap({ participants: [] }), 'a'), 'A');
});

test('roomControls: 상태별 버튼 활성', () => {
  const c = s => roomControls(snap(s));
  assert.deepEqual(c({ state: 'opening', turn: null }), { canPause: false, canResume: false, canStop: false, canSend: false, canCopy: false });
  assert.deepEqual(c({ state: 'running' }), { canPause: true, canResume: false, canStop: true, canSend: true, canCopy: false });
  assert.deepEqual(c({ state: 'paused' }), { canPause: false, canResume: true, canStop: true, canSend: true, canCopy: false });
  assert.deepEqual(c({ state: 'done', reason: 'agreed', turn: null }), { canPause: false, canResume: false, canStop: false, canSend: true, canCopy: false });
  assert.deepEqual(c({ state: 'done', reason: 'limit', turn: null, messages: [{ from: 'a' }] }), { canPause: false, canResume: false, canStop: false, canSend: true, canCopy: true });
  assert.deepEqual(c({ state: 'done', reason: 'stopped', turn: null }), { canPause: false, canResume: false, canStop: false, canSend: true, canCopy: false });
  assert.equal(c({ state: 'done', reason: 'error', turn: null }).canSend, false, '오류로 끝난 방은 더 넣지 못한다');
  assert.deepEqual(c({ state: 'closed', turn: null }), { canPause: false, canResume: false, canStop: false, canSend: false, canCopy: false });
  assert.deepEqual(roomControls(null), { canPause: false, canResume: false, canStop: false, canSend: false, canCopy: false });
  assert.equal(roomControls(snap({ messages: [{ from: 'user', text: 'x' }] })).canCopy, true, '메시지가 하나라도 있으면 복사 가능');
  assert.equal(roomControls(snap({ messages: '이상한 값' })).canCopy, false);
});

test('stripAgreeMark: 마지막 줄의 합의 표시만 뺀다', () => {
  assert.equal(stripAgreeMark('결론입니다.\n[합의]'), '결론입니다.');
  assert.equal(stripAgreeMark('결론입니다.\n**[합의]**'), '결론입니다.');
  assert.equal(stripAgreeMark('결론입니다.\n`[합의]`'), '결론입니다.');
  assert.equal(stripAgreeMark('결론입니다.\n**`[합의]`**'), '결론입니다.');
  assert.equal(stripAgreeMark('결론입니다.\n  [합의]  \n\n'), '결론입니다.', '앞뒤 공백과 뒤따르는 빈 줄');
  assert.equal(stripAgreeMark('결론입니다.\n\n[합의]'), '결론입니다.', '표시 앞의 빈 줄도 정리');
  assert.equal(stripAgreeMark('[합의]'), '', '표시만 있으면 빈 문자열');
  assert.equal(stripAgreeMark('중간에 [합의] 가 있고\n끝'), '중간에 [합의] 가 있고\n끝', '본문 중간은 그대로');
  assert.equal(stripAgreeMark('끝이 [합의] 인 발언'), '끝이 [합의] 인 발언', '줄 끝에 붙어만 있으면 안 뺀다');
  assert.equal(stripAgreeMark('마지막 줄이 아닌\n[합의]\n덧붙임'), '마지막 줄이 아닌\n[합의]\n덧붙임');
  assert.equal(stripAgreeMark(''), '');
  assert.equal(stripAgreeMark(null), '');
  assert.equal(stripAgreeMark(undefined), '');
  assert.equal(stripAgreeMark('그냥 발언'), '그냥 발언');
  assert.equal(stripAgreeMark('  \n\n  '), '  \n\n  ', '내용 없는 텍스트는 그대로');
});

test('conclusionText: 합의면 마지막 발언, 그 밖엔 A·B의 마지막 발언', () => {
  const msgs = [
    { from: 'user', text: '문제', seq: 1 },
    { from: 'a', text: 'A 첫 발언', seq: 2 },
    { from: 'b', text: 'B 첫 발언', seq: 3 },
    { from: 'a', text: 'A 마지막\n[합의]', agree: true, seq: 4 },
  ];
  assert.equal(conclusionText(snap({ state: 'done', reason: 'agreed', turn: null, messages: msgs })),
    '알파: A 마지막');
  assert.equal(conclusionText(snap({ state: 'running', messages: msgs })),
    '알파: A 마지막\n\n베타: B 첫 발언', 'running이면 A·B의 마지막 발언');
  assert.equal(conclusionText(snap({ state: 'done', reason: 'stopped', turn: null, messages: msgs })),
    '알파: A 마지막\n\n베타: B 첫 발언');
  assert.equal(conclusionText(snap({ messages: [{ from: 'b', text: 'B만', seq: 1 }] })),
    '베타: B만', '한쪽 발언만 있으면 그것만');
  assert.equal(conclusionText(snap({ messages: [{ from: 'user', text: '사용자만', seq: 1 }] })), '', '발언이 없으면 빈 문자열');
  assert.equal(conclusionText(snap({ messages: [] })), '');
  assert.equal(conclusionText(snap({ participants: [], messages: msgs })),
    'A: A 마지막\n\nB: B 첫 발언', '참가자 이름이 없으면 A/B');
  assert.equal(conclusionText(null), '');
});

test('applyRoomEvent: message 추가·중복 seq 무시·400개 상한', () => {
  const s0 = snap({ messages: [] });
  const s1 = applyRoomEvent(s0, { type: 'message', from: 'a', text: '안녕', round: 1, agree: false, seq: 1, at: 't' });
  assert.deepEqual(s1.messages, [{ from: 'a', text: '안녕', round: 1, agree: false, seq: 1, at: 't' }]);
  assert.equal(s0.messages.length, 0, '원본 스냅숏은 바뀌지 않는다');
  const dup = applyRoomEvent(s1, { type: 'message', from: 'a', text: '안녕', round: 1, seq: 1, at: 't2' });
  assert.equal(dup, s1, '중복 seq는 무시한다');
  const many = { ...s0, messages: Array.from({ length: 400 }, (_v, i) => ({ from: 'a', text: String(i), seq: i + 1 })) };
  const capped = applyRoomEvent(many, { type: 'message', from: 'b', text: '401번째', seq: 401 });
  assert.equal(capped.messages.length, 400);
  assert.equal(capped.messages[0].seq, 2, '오래된 것부터 버린다');
  assert.equal(capped.messages[399].seq, 401);
  const noSeq = applyRoomEvent(s0, { type: 'message', from: 'a', text: 'seq 없음' });
  assert.equal(noSeq.messages.length, 1, 'seq 없는 메시지는 중복 검사 없이 넣는다');
});

test('applyRoomEvent: state 반영·reason 정리', () => {
  const s0 = snap({});
  const paused = applyRoomEvent(s0, { type: 'state', state: 'paused', turn: null, round: 3, maxRounds: 8 });
  assert.equal(paused.state, 'paused');
  assert.equal(paused.reason, null);
  const done = applyRoomEvent(paused, { type: 'state', state: 'done', reason: 'limit', turn: null, round: 8, maxRounds: 8 });
  assert.equal(done.reason, 'limit');
  const again = applyRoomEvent(done, { type: 'state', state: 'running', turn: 'b', round: 9, maxRounds: 8 });
  assert.equal(again.state, 'running');
  assert.equal(again.reason, null, '다시 시작하면 사유를 지운다');
  assert.equal(again.turn, 'b');
  const partial = applyRoomEvent(s0, { type: 'state', state: 'paused' });
  assert.equal(partial.round, 3, 'ev에 없는 round는 유지');
  assert.equal(partial.turn, null);
});

test('applyRoomEvent: request·request-done으로 pending 갱신', () => {
  const s0 = snap({});
  const s1 = applyRoomEvent(s0, { type: 'request', from: 'b', requestId: 'q1', kind: 'permission', tool: 'Bash', input: { cmd: 'ls' }, summary: 'ls 실행', canAlways: true });
  assert.deepEqual(s1.pending, [{ requestId: 'q1', from: 'b', kind: 'permission', tool: 'Bash', input: { cmd: 'ls' }, summary: 'ls 실행', canAlways: true }]);
  const s2 = applyRoomEvent(s1, { type: 'request', from: 'a', requestId: 'q1', kind: 'permission', tool: 'Edit' });
  assert.equal(s2.pending.length, 1, '같은 requestId는 덮어쓴다');
  assert.equal(s2.pending[0].from, 'a');
  const s3 = applyRoomEvent(s2, { type: 'request-done', requestId: 'q1', outcome: 'allow' });
  assert.deepEqual(s3.pending, []);
  assert.equal(applyRoomEvent(s2, { type: 'request-done', requestId: '없음' }), s2, '모르는 요청이면 그대로');
  assert.equal(applyRoomEvent(s0, { type: 'request', from: 'b' }), s0, 'requestId 없는 요청은 무시');
});

test('applyRoomEvent: closed·모르는 type·못 쓰는 입력', () => {
  const s0 = snap({ pending: [{ requestId: 'q1' }] });
  const closed = applyRoomEvent(s0, { type: 'closed' });
  assert.equal(closed.state, 'closed');
  assert.deepEqual(closed.pending, [], '닫히면 대기 중 요청도 없어진다');
  assert.equal(applyRoomEvent(s0, { type: 'delta', from: 'a', text: 'x' }), s0, 'delta는 스냅숏을 바꾸지 않는다');
  assert.equal(applyRoomEvent(s0, { type: 'activity', from: 'a', text: 'x' }), s0);
  assert.equal(applyRoomEvent(s0, { type: 'error', message: 'x' }), s0);
  assert.equal(applyRoomEvent(s0, { type: 'opened', snapshot: snap() }), s0);
  assert.equal(applyRoomEvent(s0, { type: '모름' }), s0);
  assert.equal(applyRoomEvent(s0, null), s0);
  assert.equal(applyRoomEvent(s0, {}), s0);
  assert.equal(applyRoomEvent(null, { type: 'message' }), null, '스냅숏이 없으면 null');
});

// ── 참가자 배지 표기 ──
test('participantBadge: 이어받음 표식·툴팁(복사본 구분)·다른 폴더', () => {
  assert.deepEqual(participantBadge({ key: 'a', name: '알파' }, 'p1', '이름'),
    { label: '알파', mark: '', tooltip: '' }, '새 세션 참가자');
  assert.deepEqual(participantBadge({ key: 'a', name: '알파', projectId: 'p1', resume: 'u1', fork: true, sourceTitle: '계산서 점검' }, 'p1', ''),
    { label: '알파', mark: '↪', tooltip: '이어받은 대화: 계산서 점검 (복사본)' }, '복사본 참가');
  assert.deepEqual(participantBadge({ key: 'b', name: '베타', projectId: 'p1', resume: 'u1', fork: false, sourceTitle: '취소리스트' }, 'p1', ''),
    { label: '베타', mark: '↪', tooltip: '이어받은 대화: 취소리스트' }, '원본 그대로 참가');
  assert.deepEqual(participantBadge({ key: 'b', name: '베타', projectId: 'p2' }, 'p1', 'tax'),
    { label: '베타', mark: '', tooltip: '폴더: tax' }, '폴더만 다른 참가자');
  assert.deepEqual(participantBadge({ key: 'a', name: '알파', projectId: 'p2', resume: 'u1', fork: true, sourceTitle: '제목' }, 'p1', 'tax'),
    { label: '알파', mark: '↪', tooltip: '이어받은 대화: 제목 (복사본)\n폴더: tax' }, '이어받음 + 다른 폴더');
  assert.equal(participantBadge({ key: 'a', name: '알파', resume: 'u1', fork: undefined, sourceTitle: '' }, 'p1', '').tooltip,
    '이어받은 대화: (제목 없음) (복사본)', 'fork/sourceTitle이 없으면 복사본·(제목 없음)');
  assert.equal(participantBadge({ key: 'b' }, 'p1', '').label, 'B', '이름이 비었으면 key 이름');
  assert.equal(participantBadge({ name: '이름' }, 'p1', '').mark, '', 'projectId 없으면 폴더 툴팁 없음');
  assert.deepEqual(participantBadge(null, 'p1', 'x'), { label: '', mark: '', tooltip: '' }, '못 쓰는 입력');
});

// ── 방 열기 양식 검증 ──
test('validateRoomForm: 문제 비었음·왕복 상한 범위·같은 대화 이중 원본', () => {
  const form = over => ({
    projectId: 'p1', problem: '문제', rounds: 8,
    participants: [{ key: 'a', name: 'A', resume: '', fork: true }, { key: 'b', name: 'B', resume: '', fork: true }],
    ...over,
  });
  assert.deepEqual(validateRoomForm(form()), { ok: true });
  assert.deepEqual(validateRoomForm(form({ problem: '  ' })), { ok: false, error: '문제를 입력하세요' });
  assert.deepEqual(validateRoomForm(null), { ok: false, error: '문제를 입력하세요' });
  assert.equal(validateRoomForm(form({ problem: undefined })).ok, false, '문제 없음');
  for (const bad of [0, -1, 31, 4.5]) {
    assert.equal(validateRoomForm(form({ rounds: bad })).ok, false, `rounds ${bad}는 거부`);
    assert.match(validateRoomForm(form({ rounds: bad })).error, /왕복 상한/);
  }
  assert.equal(validateRoomForm(form({ rounds: 1 })).ok, true, '경계 1');
  assert.equal(validateRoomForm(form({ rounds: 30 })).ok, true, '경계 30');
  assert.equal(validateRoomForm(form({ rounds: NaN })).ok, true, '비었으면(NaN) 기본값으로 통과');
  assert.equal(validateRoomForm(form({ rounds: '8' })).ok, true, '문자열 숫자도 숫자로 본다');
  assert.equal(validateRoomForm(form({ participants: [{ resume: 'u1', fork: false }, { resume: 'u1', fork: false }] })).ok, false, '같은 대화 둘 다 원본');
  assert.match(validateRoomForm(form({ participants: [{ resume: 'u1', fork: false }, { resume: 'u1', fork: false }] })).error, /같은 원본 대화/);
  assert.equal(validateRoomForm(form({ participants: [{ resume: 'u1', fork: false }, { resume: 'u1', fork: true }] })).ok, true, '하나라도 fork면 허용');
  assert.equal(validateRoomForm(form({ participants: [{ resume: 'u1' }, { resume: 'u2', fork: false }] })).ok, true, '다른 대화 조합은 허용');
  assert.equal(validateRoomForm(form({ participants: [{ resume: 'u1', fork: false }, {}] })).ok, true, '한쪽만 이어받음');
});

// ── 방 열기 요청 조립 ──
test('buildRoomRequest: 새 세션은 resume·fork 생략, 참가자 폴더는 방 폴더와 같으면 생략', () => {
  const form = {
    projectId: 'p1', problem: '  문제  ', rounds: 8,
    participants: [
      { key: 'a', name: '알파', projectId: 'p1', model: '', role: '', resume: '', fork: true },
      { key: 'b', name: '베타', projectId: 'p2', model: 'opus', role: '반례 찾기', resume: 'u1', fork: false },
    ],
  };
  assert.deepEqual(buildRoomRequest(form), {
    projectId: 'p1', problem: '문제', maxRounds: 8,
    participants: [
      { name: '알파' },
      { name: '베타', projectId: 'p2', model: 'opus', role: '반례 찾기', resume: 'u1', fork: false },
    ],
  });
  // 이어받으면 fork 기본 true
  const f2 = { projectId: 'p1', problem: 'x', rounds: 3, participants: [{ name: 'A', resume: 'u1', fork: true }, { name: 'B' }] };
  assert.deepEqual(buildRoomRequest(f2).participants, [{ name: 'A', resume: 'u1', fork: true }, { name: 'B' }]);
  // rounds: 비면 8, 범위 밖은 안쪽으로 모은다, 참가자가 없어도 모양은 유지
  assert.equal(buildRoomRequest({ projectId: 'p1', problem: 'x', participants: [] }).maxRounds, 8);
  assert.equal(buildRoomRequest({ projectId: 'p1', problem: 'x', rounds: 99, participants: [] }).maxRounds, 30);
  assert.equal(buildRoomRequest({ projectId: 'p1', problem: 'x', rounds: 0, participants: [] }).maxRounds, 1);
  assert.equal(buildRoomRequest({ projectId: 'p1', problem: 'x', rounds: 4.4, participants: [] }).maxRounds, 4);
  assert.deepEqual(buildRoomRequest(null), { projectId: '', problem: '', maxRounds: 8, participants: [] }, '못 쓰는 입력');
  // 세 참가자가 와도 두 개만
  assert.equal(buildRoomRequest({ projectId: 'p1', problem: 'x', participants: [{ name: '1' }, { name: '2' }, { name: '3' }] }).participants.length, 2);
});
