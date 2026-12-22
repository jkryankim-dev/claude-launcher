'use strict';
// 대화방 호스트(src/core/room.js) 테스트. 실제 채팅 세션·SDK는 부르지 않는다: 가짜 chatHost를 주입하고
// 테스트가 onChatEvent로 채팅 이벤트를 밀어 넣어 상태 기계(릴레이·합의·상한·pause/stop·권한)를 검증한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRoomHost, participantBrief, hasAgreeMark } = require('../src/core/room');

// ── 이벤트 수집기(chat.test.js와 같은 모양) ──
function collector() {
  const c = { list: [] };
  c.push = ev => { c.list.push(ev); };
  c.of = type => c.list.filter(e => e.type === type);
  c.last = type => [...c.of(type)].pop();
  return c;
}

// ── 가짜 chatHost: 호출 기록 + 살아 있는 세션 집합(room.js는 send/respond/interrupt/close만 쓴다) ──
function fakeChatHost() {
  const calls = { send: [], respond: [], interrupt: [], close: [] };
  const live = new Set();
  return {
    calls, live,
    open: async o => { live.add(o.id); return { ok: true }; },
    send(id, d) { calls.send.push([id, d]); return live.has(id) ? { ok: true } : { ok: false, error: '닫힌 세션입니다' }; },
    respond(id, rid, a) { calls.respond.push([id, rid, a]); return live.has(id) ? { ok: true } : { ok: false, error: '세션이 없습니다' }; },
    interrupt(id) { calls.interrupt.push(id); return live.has(id) ? { ok: true } : { ok: false, error: '닫힌 세션입니다' }; },
    close(id) { calls.close.push(id); return live.delete(id); },
    closeAll() { for (const id of [...live]) this.close(id); },
    list: () => [...live].map(id => ({ id, cwd: 'C:/w', sessionId: 's-' + id, model: 'm', busy: false, pending: 0 })),
  };
}

// ── 대화방 호스트 조립 ──
function makeRoom(over = {}) {
  const chatHost = over.chatHost || fakeChatHost();
  const events = collector();
  const opened = []; // openParticipant 인자 기록
  let chatN = 0, roomN = 0;
  const openParticipant = over.openParticipant || (async d => {
    opened.push(d);
    chatHost.live.add(d.chatId);
    return { ok: true, model: d.model || 'base-model' };
  });
  const host = createRoomHost({
    chatHost,
    openParticipant,
    onEvent: events.push,
    newChatId: () => `c${String(++chatN).padStart(8, '0')}`,
    newRoomId: () => `r${String(++roomN).padStart(8, '0')}`,
    now: () => 1700000000000,
  });
  return { host, chatHost, events, opened };
}

/** 방을 열고 참가자 chatId를 돌려준다. */
async function openRoom(h, d = {}) {
  const r = await h.host.open({ projectId: 'p1', problem: d.problem || '이 버그를 잡아라', ...d });
  assert.equal(r.ok, true, `open 실패: ${JSON.stringify(r)}`);
  const snap = h.host.get(r.room);
  return { id: r.room, a: snap.participants[0].chatId, b: snap.participants[1].chatId, snap };
}
const feed = (h, chatId, ev) => h.host.onChatEvent({ chat: chatId, ...ev });
/** 한 턴: assistant text 블록(들) → result. */
function say(h, chatId, texts, resultText = '요약') {
  for (const t of texts) feed(h, chatId, { type: 'assistant', parent: null, blocks: [{ kind: 'text', text: t }] });
  feed(h, chatId, { type: 'result', isError: false, text: resultText });
}
const sentTexts = h => h.chatHost.calls.send.map(([, d]) => d.text);

// ── 순수 함수 ──
test('hasAgreeMark: 마지막 줄의 [합의]만 인정(강조·백틱·공백 허용)', () => {
  assert.equal(hasAgreeMark('결론이다.\n[합의]'), true);
  assert.equal(hasAgreeMark('[합의]  \n\n'), true, '뒤 빈 줄·공백');
  assert.equal(hasAgreeMark('**[합의]**'), true);
  assert.equal(hasAgreeMark('`[합의]`'), true);
  assert.equal(hasAgreeMark('`**[합의]**`'), true);
  assert.equal(hasAgreeMark('[합의]\n덧붙임'), false, '뒤에 줄이 더 있으면');
  assert.equal(hasAgreeMark('가운데 [합의] 끝'), false);
  assert.equal(hasAgreeMark('[합의] 아님'), false);
  assert.equal(hasAgreeMark(''), false);
  assert.equal(hasAgreeMark('\n\n'), false);
  assert.equal(hasAgreeMark(null), false);
});

test('participantBrief: 이름·상대 이름·머리표·합의 규칙·역할', () => {
  const b = participantBrief({ key: 'a', name: '알파', otherName: '베타', role: '반례를 찾는 쪽' });
  assert.ok(b.includes('알파'));
  assert.ok(b.includes('베타'));
  assert.ok(b.includes('[문제]'));
  assert.ok(b.includes('[베타의 발언]'));
  assert.ok(b.includes('[사용자]'));
  assert.ok(b.includes('[합의]'));
  assert.ok(b.includes('사용자 확인 필요:'));
  assert.ok(b.includes('너의 역할: 반례를 찾는 쪽'));
  const noRole = participantBrief({ key: 'b', name: '베타', otherName: '알파' });
  assert.ok(!noRole.includes('너의 역할'));
  assert.ok(noRole.includes('[알파의 발언]'));
});

// ── open 검증 ──
test('open: 빈 문제·너무 긴 문제 거부, projectId 검증', async () => {
  const h = makeRoom();
  assert.equal((await h.host.open({ projectId: 'p1', problem: '' })).ok, false);
  assert.equal((await h.host.open({ projectId: 'p1', problem: '   ' })).ok, false);
  assert.equal((await h.host.open({ projectId: 'p1', problem: '가'.repeat(20001) })).ok, false);
  assert.equal((await h.host.open({ problem: '문제' })).ok, false, 'projectId 없음');
  const r = await h.host.open({ projectId: 'p1', problem: '가'.repeat(20000) });
  assert.equal(r.ok, true, '20000자는 딱 허용');
});

test('open: maxRounds clamp(정수 1–30, 범위 밖·숫자 아님은 기본값 8)', async () => {
  const h = makeRoom();
  for (const bad of [0, -1, 31, 4.5, '5', null, NaN, Infinity]) {
    const { id } = await openRoom(h, { maxRounds: bad });
    assert.equal(h.host.get(id).maxRounds, 8, `maxRounds ${bad} → 8`);
  }
  const { id } = await openRoom(h, { maxRounds: 3 });
  assert.equal(h.host.get(id).maxRounds, 3);
  const { id: id2 } = await openRoom(h, {});
  assert.equal(h.host.get(id2).maxRounds, 8, '기본값');
});

test('open: 참가자 하나라도 실패하면 이미 연 쪽을 닫고 실패', async () => {
  const h = makeRoom({
    openParticipant: async d => {
      if (d.key === 'b') return { ok: false, error: '폴더가 없습니다: C:/x' };
      h.chatHost.live.add(d.chatId);
      h.opened.push(d);
      return { ok: true, model: 'm' };
    },
  });
  const r = await h.host.open({ projectId: 'p1', problem: '문제' });
  assert.deepEqual([r.ok, r.error], [false, '폴더가 없습니다: C:/x']);
  assert.deepEqual(h.chatHost.calls.close, [h.opened[0].chatId], 'a만 열었으니 a만 닫는다');
  assert.deepEqual(h.host.list(), []);
});

test('open: openParticipant가 던져도 {ok:false}', async () => {
  const h = makeRoom({ openParticipant: async () => { throw new Error('폭발'); } });
  const r = await h.host.open({ projectId: 'p1', problem: '문제' });
  assert.equal(r.ok, false);
  assert.match(r.error, /폭발/);
});

test('open: 두 참가자의 appendSystemPrompt(이름·상대·역할)와 스냅숏', async () => {
  const h = makeRoom();
  const { id, a, b, snap } = await openRoom(h, {
    title: '내가 정한 제목',
    participants: [{ name: '알파', role: '해결안 제시', model: 'opus', effort: 'low' }, { name: '베타' }],
  });
  assert.equal(snap.title, '내가 정한 제목');
  assert.equal(a, 'c00000001');
  assert.equal(b, 'c00000002');
  assert.equal(h.opened[0].key, 'a');
  assert.match(h.opened[0].appendSystemPrompt, /알파/);
  assert.match(h.opened[0].appendSystemPrompt, /베타의 발언/);
  assert.match(h.opened[0].appendSystemPrompt, /너의 역할: 해결안 제시/);
  assert.equal(h.opened[1].key, 'b');
  assert.match(h.opened[1].appendSystemPrompt, /알파의 발언/);
  assert.ok(!h.opened[1].appendSystemPrompt.includes('너의 역할'), 'b는 역할 없음');
  const parts = h.host.get(id).participants;
  assert.deepEqual(parts.map(p => p.key), ['a', 'b']);
  assert.equal(parts[0].model, 'opus', 'openParticipant가 알려준 모델');
  assert.equal(parts[0].effort, 'low');
  assert.equal(parts[1].model, 'base-model', '요청이 없으면 세션 조립 결과');
  assert.ok(h.host.owns(a) && h.host.owns(b));
  assert.equal(snap.state, 'running');
  assert.equal(snap.problem, '이 버그를 잡아라');
});

test('open: title 기본값은 문제 첫 줄 40자', async () => {
  const h = makeRoom();
  const long = '첫줄'.repeat(30); // 60자
  const { id } = await openRoom(h, { problem: long + '\n둘째줄' });
  assert.equal(h.host.get(id).title, long.slice(0, 40));
});

// ── 문면·릴레이 ──
test('첫 메시지·b 첫 메시지·이후 릴레이 문면이 명세와 같다', async () => {
  const h = makeRoom();
  const problem = '로그인이 새로고침하면 풀린다';
  const { a, b } = await openRoom(h, { problem });
  assert.deepEqual(sentTexts(h), [`[문제]\n${problem}\n\n먼저 발언한다.`], 'a 첫 메시지');
  say(h, a, ['원인은 쿠키 sameSite다.']);
  assert.deepEqual(sentTexts(h).slice(1), [`[문제]\n${problem}\n\n[A의 발언]\n원인은 쿠키 sameSite다.`], 'b 첫 메시지');
  say(h, b, ['아니, 세션 저장 경로가 문제다.']);
  assert.deepEqual(sentTexts(h).slice(2), ['[B의 발언]\n아니, 세션 저장 경로가 문제다.'], '릴레이');
  say(h, a, ['둘 다 고치자.']);
  assert.deepEqual(sentTexts(h).slice(3), ['[A의 발언]\n둘 다 고치자.']);
});

test('result 전에는 상대에게 보내지 않는다', async () => {
  const h = makeRoom();
  const { a } = await openRoom(h);
  feed(h, a, { type: 'assistant', parent: null, blocks: [{ kind: 'text', text: '생각 중' }] });
  feed(h, a, { type: 'delta', text: '조각' });
  assert.equal(h.chatHost.calls.send.length, 1, '아직 a 첫 메시지뿐');
  say(h, a, ['끝']);
  assert.equal(h.chatHost.calls.send.length, 2);
});

test('발언 원문: 블록 누적(빈 줄 구분)·parent 제외·result.text 대체', async () => {
  const h = makeRoom();
  const { a, b } = await openRoom(h);
  feed(h, a, { type: 'assistant', parent: 'p1', blocks: [{ kind: 'text', text: '서브에이전트 말' }] });
  feed(h, a, { type: 'assistant', parent: null, blocks: [{ kind: 'text', text: '첫 블록' }, { kind: 'tool', name: 'Read', summary: 'C:/a.js' }] });
  feed(h, a, { type: 'assistant', parent: null, blocks: [{ kind: 'text', text: '둘째 블록' }] });
  feed(h, a, { type: 'result', isError: false, text: '무시될 요약' });
  const m1 = h.events.last('message');
  assert.equal(m1.from, 'a');
  assert.equal(m1.text, '첫 블록\n\n둘째 블록', 'parent 없는 text 블록만, 빈 줄 하나로');
  say(h, b, [], 'result 텍스트만 있는 발언');
  const m2 = h.events.of('message').find(e => e.from === 'b');
  assert.equal(m2.text, 'result 텍스트만 있는 발언', '블록이 비면 result.text');
});

test('발언 원문이 비면 (발언 없음), 릴레이 본문은 30000자에서 절단', async () => {
  const h = makeRoom();
  const { a, b } = await openRoom(h);
  feed(h, a, { type: 'result', isError: false, text: '' });
  const m1 = h.events.last('message');
  assert.equal(m1.text, '(발언 없음)');
  const long = '나'.repeat(30010);
  say(h, b, [long]);
  const tail = '\n…(이하 생략, 전체 30010자)';
  assert.equal(sentTexts(h).at(-1), `[B의 발언]\n${long.slice(0, 30000)}${tail}`);
});

// ── 합의 ──
test('합의: 양쪽 연속 → agreed로 끝, 한쪽만 → 계속', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  say(h, a, ['다 정리됐다.\n[합의]']);
  let snap = h.host.get(id);
  assert.equal(snap.state, 'running', '한쪽만 합의면 계속');
  say(h, b, ['동의한다.\n[합의]']);
  snap = h.host.get(id);
  assert.equal(snap.state, 'done');
  assert.equal(snap.reason, 'agreed');
  const doneEv = h.events.last('state');
  assert.equal(doneEv.reason, 'agreed');
  assert.equal(h.chatHost.calls.send.length, 2, '합의 뒤에는 릴레이하지 않는다');
  const agrees = h.events.of('message').map(m => m.agree);
  assert.deepEqual(agrees, [true, true]);
});

test('합의: 본문 중간 [합의]는 무시, **[합의]**는 인정', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  say(h, a, ['[합의]\n그런데 덧붙이자.']);
  assert.equal(h.host.get(id).messages.at(-1).agree, false, '중간 표시는 합의 아님');
  say(h, b, ['좋다.\n**[합의]**']);
  const snap = h.host.get(id);
  assert.equal(snap.messages.at(-1).agree, true, '**[합의]**는 표시로 인정');
  assert.equal(snap.state, 'running', '한쪽만 표시했으므로 계속 진행');
});

// ── 라운드 상한 ──
test('maxRounds=1이면 a·b 한 번씩 뒤 limit, 라운드는 b 턴 끝에 올라간다', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h, { maxRounds: 1 });
  assert.equal(h.host.get(id).round, 1);
  say(h, a, ['시작']);
  assert.equal(h.host.get(id).round, 1, 'a 턴에는 그대로');
  say(h, b, ['끝']);
  const snap = h.host.get(id);
  assert.equal(snap.state, 'done');
  assert.equal(snap.reason, 'limit');
  assert.equal(h.chatHost.calls.send.length, 2, '1라운드만');
});

// ── pause·resume·stop ──
test('pause 중 result는 릴레이를 미루고 resume이 전달한다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  assert.deepEqual(h.host.pause(id), { ok: true });
  assert.equal(h.events.last('state').state, 'paused');
  say(h, a, ['내 의견은 이렇다.']);
  assert.equal(h.chatHost.calls.send.length, 1, '멈춘 방에서는 상대에게 보내지 않는다');
  assert.deepEqual(h.host.pause(id), { ok: false, error: '진행 중인 방만 멈출 수 있습니다' }, '두 번 pause');
  assert.deepEqual(h.host.resume(id), { ok: true });
  assert.deepEqual(sentTexts(h).slice(1), ['[문제]\n이 버그를 잡아라\n\n[A의 발언]\n내 의견은 이렇다.'], 'resume이 미룬 릴레이를 보낸다(b의 첫 수신이라 문제도 함께)');
  assert.equal(h.host.get(id).state, 'running');
  assert.deepEqual(h.host.resume(id), { ok: false, error: '멈춘 방만 계속할 수 있습니다' });
});

test('stop: 발언 중 참가자 interrupt, 뒤늦은 result는 무시, 세션은 남는다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  assert.deepEqual(h.host.stop(id), { ok: true });
  assert.deepEqual(h.chatHost.calls.interrupt, [a]);
  const snap = h.host.get(id);
  assert.equal(snap.state, 'done');
  assert.equal(snap.reason, 'stopped');
  say(h, a, ['뒤늦은 결과']); // interrupt 뒤에 오는 result
  assert.equal(h.chatHost.calls.send.length, 1, '릴레이가 일어나지 않는다');
  assert.equal(h.events.of('message').filter(m => m.from === 'a').length, 0, '메시지로도 남지 않는다');
  assert.deepEqual(h.chatHost.calls.close, [], '세션을 닫지 않는다');
  assert.deepEqual(h.host.stop(id), { ok: false, error: '진행 중인 방만 멈출 수 있습니다' });
});

// ── 사용자 한마디 ──
test('사용자 한마디(발언 중): 즉시 message, 다음 릴레이 앞에 붙고 합의는 무효', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  say(h, a, ['정리 완료.\n[합의]']);
  assert.deepEqual(h.host.send(id, { text: '로그도 확인했어?' }), { ok: true });
  const um = h.events.last('message');
  assert.equal(um.from, 'user');
  assert.equal(um.text, '로그도 확인했어?');
  say(h, b, ['로그 문제 맞다.\n[합의]']);
  const snap = h.host.get(id);
  assert.equal(snap.state, 'running', '사용자가 말했으면 합의해도 계속');
  assert.deepEqual(sentTexts(h).at(-1), '[사용자]\n로그도 확인했어?\n\n[B의 발언]\n로그 문제 맞다.\n[합의]', '사용자 블록이 릴레이 앞에');
});

test('사용자 한마디 여러 개는 순서대로 붙는다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  h.host.send(id, { text: '첫마디' });
  h.host.send(id, { text: '둘째마디' });
  say(h, a, ['답변']);
  assert.deepEqual(sentTexts(h).at(-1), '[문제]\n이 버그를 잡아라\n\n[사용자]\n첫마디\n\n[사용자]\n둘째마디\n\n[A의 발언]\n답변');
});

test('사용자 한마디(paused): 쌓여 있다가 resume 전달에 합쳐진다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  h.host.pause(id);
  assert.deepEqual(h.host.send(id, { text: '멈춘 사이 한마디' }), { ok: true });
  say(h, a, ['발언 완료']); // 멈춘 동안 턴이 끝났다 → 릴레이 보류
  h.host.resume(id);
  assert.deepEqual(sentTexts(h).at(-1), '[문제]\n이 버그를 잡아라\n\n[사용자]\n멈춘 사이 한마디\n\n[A의 발언]\n발언 완료');
});

test('사용자 한마디(stopped 뒤): 상대에게 못 닿은 발언도 앞에 실어 재시작한다', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  h.host.pause(id);
  say(h, a, ['멈추기 직전 발언']); // 릴레이가 보류된 상태에서
  h.host.stop(id); // 멈춘 채로 중지 → 발언이 b에게 전달되지 않았다
  assert.equal(h.host.get(id).reason, 'stopped');
  assert.deepEqual(h.host.send(id, { text: '이렇게 수정하고 계속하자' }), { ok: true });
  const snap = h.host.get(id);
  assert.equal(snap.state, 'running');
  assert.equal(snap.round, 1);
  assert.deepEqual(sentTexts(h).at(-1), '[문제]\n이 버그를 잡아라\n\n[A의 발언]\n멈추기 직전 발언\n\n[사용자]\n이렇게 수정하고 계속하자');
  assert.equal(h.chatHost.calls.send.at(-1)[0], b, '발언을 못 받은 b가 다음 차례');
});

test('멈춘 방에서 b의 턴이 상한에 닿으면 limit으로 끝난다(보류 아님)', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h, { maxRounds: 1 });
  say(h, a, ['시작']); // 릴레이되어 b의 턴이 진행 중
  h.host.pause(id); // b 발언 중에 멈춘다
  say(h, b, ['마지막']);
  const snap = h.host.get(id);
  assert.equal(snap.state, 'done');
  assert.equal(snap.reason, 'limit');
  assert.equal(h.chatHost.calls.send.length, 2, 'b의 발언은 상대에게 가지 않는다');
});

test('사용자 한마디(done): 방을 다시 돌린다(라운드 초기화·합의 기록 초기화)', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h, { maxRounds: 1 });
  say(h, a, ['한 번 말했다.']);
  say(h, h.host.get(id).participants[1].chatId, ['끝.']);
  assert.equal(h.host.get(id).state, 'done');
  assert.deepEqual(h.host.send(id, { text: '이어서 하자' }), { ok: true });
  const snap = h.host.get(id);
  assert.equal(snap.state, 'running');
  assert.equal(snap.round, 1, '라운드 예산을 새로 준다');
  assert.deepEqual(sentTexts(h).at(-1), '[B의 발언]\n끝.\n\n[사용자]\n이어서 하자', 'limit으로 끝난 b의 마지막 발언도 a에게 실어 보낸다');
  assert.equal(h.chatHost.calls.send.at(-1)[0], a, '마지막 발언자(b)의 상대인 a가 다음 차례');
  say(h, a, ['다시 합의하자\n[합의]']);
  const b2 = h.host.get(id).participants[1].chatId;
  say(h, b2, ['좋아\n[합의]']);
  assert.equal(h.host.get(id).reason, 'agreed', '재시작 뒤에도 합의로 끝난다');
});

test('사용자 한마디 검증: 빈 텍스트·너무 김·오류로 끝난 방', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  assert.equal(h.host.send(id, { text: '' }).ok, false);
  assert.equal(h.host.send(id, { text: '  ' }).ok, false);
  assert.equal(h.host.send(id, { text: '가'.repeat(20001) }).ok, false);
  feed(h, a, { type: 'error', message: '죽음' });
  assert.equal(h.host.get(id).reason, 'error');
  assert.equal(h.host.send(id, { text: '다시' }).ok, false, '오류로 끝난 방은 거부');
});

// ── 권한·질문·계획 ──
test('권한 요청: request 이벤트·pending·respond 라우팅·request-done', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  feed(h, a, { type: 'permission', requestId: 'req1', parent: null, tool: 'Bash', input: { command: 'npm test' }, summary: 'npm test', canAlways: true });
  const req = h.events.last('request');
  assert.deepEqual(req, { room: id, type: 'request', at: 1700000000000, from: 'a', requestId: 'req1', kind: 'permission', tool: 'Bash', input: { command: 'npm test' }, summary: 'npm test', canAlways: true });
  assert.equal(h.host.get(id).pending.length, 1);
  assert.deepEqual(h.host.respond(id, { requestId: 'req1', allow: true, always: true }), { ok: true });
  assert.deepEqual(h.chatHost.calls.respond, [[a, 'req1', { allow: true, always: true }]]);
  feed(h, a, { type: 'request-done', requestId: 'req1', outcome: 'always' });
  const done = h.events.last('request-done');
  assert.deepEqual({ from: done.from, requestId: done.requestId, outcome: done.outcome }, { from: 'a', requestId: 'req1', outcome: 'always' });
  assert.equal(h.host.get(id).pending.length, 0);
  assert.equal(h.host.respond(id, { requestId: '없는요청', allow: true }).ok, false);
  assert.equal(h.host.respond(id, { requestId: '' }).ok, false);
});

test('question·plan은 자동 거절하고 activity로 알린다', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  feed(h, a, { type: 'question', requestId: 'q1', parent: null, questions: [{ question: '어떻게?', header: 'h', multiSelect: false, options: [] }] });
  assert.deepEqual(h.chatHost.calls.respond, [[a, 'q1', { cancel: true }]], '질문은 cancel로 거절');
  assert.deepEqual(h.events.last('activity'), { room: id, type: 'activity', at: 1700000000000, from: 'a', text: '질문을 자동 거절함' });
  feed(h, b, { type: 'plan', requestId: 'p1', parent: null, plan: '1단계' });
  const [cid, rid, ans] = h.chatHost.calls.respond[1];
  assert.deepEqual([cid, rid], [b, 'p1']);
  assert.equal(ans.allow, false);
  assert.match(ans.message, /대화방에서는 사용자에게 질문하거나 계획 승인을 받을 수 없다/);
  assert.equal(h.events.last('activity').text, '계획 승인 요청을 자동 거절함');
  assert.equal(h.host.get(id).pending.length, 0, '자동 거절한 요청은 pending에 남지 않는다');
});

// ── 참가자 세션 이상 ──
test('참가자 error → done(error)·상대 interrupt, 예상 밖 closed도 오류', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  feed(h, a, { type: 'error', message: '인증 실패' });
  const ev = h.events.last('error');
  assert.equal(ev.from, 'a');
  assert.match(ev.message, /인증 실패/);
  const snap = h.host.get(id);
  assert.equal(snap.state, 'done');
  assert.equal(snap.reason, 'error');
  assert.deepEqual(h.chatHost.calls.interrupt, [b], '다른 참가자를 interrupt');

  const h2 = makeRoom();
  const r2 = await openRoom(h2);
  feed(h2, r2.b, { type: 'closed', reason: 'ended' });
  assert.equal(h2.host.get(r2.id).reason, 'error', '방이 닫는 중이 아닌 closed는 오류');
  const err2 = h2.events.last('error');
  assert.equal(err2.from, 'b');
});

test('result.isError → done(error)', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  feed(h, a, { type: 'result', isError: true, text: '턴 한도 초과' });
  assert.equal(h.host.get(id).reason, 'error');
  assert.match(h.events.last('error').message, /턴 한도 초과/);
});

test('close: 두 세션 close·closed 이벤트·목록에서 제거, 뒤늦은 참가자 closed는 오류 아님', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  assert.deepEqual(h.host.close(id), { ok: true });
  assert.deepEqual(h.chatHost.calls.close, [a, b]);
  assert.deepEqual(h.events.last('closed'), { room: id, type: 'closed', at: 1700000000000 });
  assert.deepEqual(h.host.list(), []);
  assert.equal(h.host.get(id), null);
  assert.equal(h.host.owns(a), false);
  const before = h.events.list.length;
  feed(h, a, { type: 'closed', reason: 'closed' });
  feed(h, a, { type: 'error', message: '늦은 오류' });
  assert.equal(h.events.list.length, before, '닫힌 방에는 어떤 이벤트도 내보내지 않는다');
  assert.deepEqual(h.host.close(id), { ok: false, error: '방을 찾을 수 없습니다' });
});

test('closeAll이 모든 방을 닫는다', async () => {
  const h = makeRoom();
  await openRoom(h);
  await openRoom(h);
  assert.equal(h.host.list().length, 2);
  h.host.closeAll();
  assert.deepEqual(h.host.list(), []);
  assert.equal(h.chatHost.calls.close.length, 4);
});

// ── 잘못된 조작 ──
test('모르는 roomId·맞지 않는 상태의 조작이 예외 없이 {ok:false}', async () => {
  const h = makeRoom();
  const { id } = await openRoom(h);
  const nope = 'r99999999';
  for (const r of [
    h.host.send(nope, { text: 'x' }),
    h.host.pause(nope),
    h.host.resume(nope),
    h.host.stop(nope),
    h.host.close(nope),
    h.host.respond(nope, { requestId: 'r1', allow: true }),
    h.host.send(id, {}),
    h.host.send(id, null),
  ]) assert.equal(r.ok, false);
  assert.equal(h.host.get(nope), null);
  assert.doesNotThrow(() => h.host.onChatEvent(null));
  assert.doesNotThrow(() => h.host.onChatEvent({ chat: '모르는', type: 'result' }));
  assert.doesNotThrow(() => h.host.onChatEvent({ type: 'result' }));
});

// ── 스트리밍·활동 ──
test('delta·activity 이벤트가 참가자 발언으로 흘러간다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h);
  feed(h, a, { type: 'delta', text: '스트리밍 조각', parent: null });
  assert.deepEqual(h.events.last('delta'), { room: id, type: 'delta', at: 1700000000000, from: 'a', text: '스트리밍 조각' });
  feed(h, a, { type: 'assistant', parent: null, blocks: [
    { kind: 'tool', name: 'Read', summary: 'src/core/room.js' },
    { kind: 'tool', name: 'Grep', summary: null },
  ] });
  const acts = h.events.of('activity').map(e => e.text);
  assert.deepEqual(acts, ['Read src/core/room.js', 'Grep']);
  const long = '설'.repeat(90);
  feed(h, a, { type: 'assistant', parent: null, blocks: [{ kind: 'tool', name: 'Bash', summary: long }] });
  const last = h.events.of('activity').at(-1);
  assert.ok(last.text.length <= 80 && last.text.endsWith('…'), '80자 안으로');
});

// ── 스냅숏·목록 ──
test('스냅숏 모양(opened 이벤트·message seq 증가·messages 400개 상한)', async () => {
  const h = makeRoom();
  const { id } = await openRoom(h, { problem: '문제', participants: [{ name: '알파', role: 'R' }, { name: '베타' }] });
  const opened = h.events.last('opened');
  assert.equal(opened.snapshot.room, id);
  assert.deepEqual(Object.keys(opened.snapshot).sort(),
    ['createdAt', 'maxRounds', 'messages', 'participants', 'pending', 'problem', 'projectId', 'reason', 'room', 'round', 'state', 'title', 'turn']);
  assert.deepEqual(opened.snapshot.participants.map(p => ({ key: p.key, name: p.name, role: p.role })),
    [{ key: 'a', name: '알파', role: 'R' }, { key: 'b', name: '베타', role: null }]);
  for (let i = 0; i < 401; i++) h.host.send(id, { text: `한마디 ${i}` }); // 발언 중이라 보류로 쌓인다
  const snap = h.host.get(id);
  assert.equal(snap.messages.length, 400, '최근 400개만 보관');
  assert.equal(snap.messages[0].seq, 2, '맨 처음(사용자 아님)부터 세는 seq 1은 밀려났다');
  assert.equal(snap.messages[0].from, 'user');
  assert.deepEqual(h.host.list().map(s => s.room), [id]);
});

test('state 이벤트는 상태·턴·라운드를 실어 보낸다', async () => {
  const h = makeRoom();
  const { a, id } = await openRoom(h, { maxRounds: 5 });
  const states = h.events.of('state');
  assert.equal(states[0].state, 'running');
  assert.equal(states[0].turn, 'a');
  assert.equal(states[0].round, 1);
  assert.equal(states[0].maxRounds, 5);
  say(h, a, ['발언']);
  const st = h.events.last('state');
  assert.equal(st.turn, 'b');
  assert.equal(st.round, 1, 'b의 차례도 같은 라운드');
  h.host.stop(id);
  const done = h.events.last('state');
  assert.equal(done.state, 'done');
  assert.equal(done.reason, 'stopped');
  assert.equal(done.turn, null);
});

// ── 동시성 ──
test('방 2개가 동시에 돌아도 서로 섞이지 않는다', async () => {
  const h = makeRoom();
  const r1 = await openRoom(h, { problem: '문제1' });
  const r2 = await openRoom(h, { problem: '문제2' });
  assert.notEqual(r1.id, r2.id);
  say(h, r1.a, ['1번 답']);
  say(h, r2.a, ['2번 답']);
  assert.deepEqual(sentTexts(h), [
    `[문제]\n문제1\n\n먼저 발언한다.`,
    `[문제]\n문제2\n\n먼저 발언한다.`,
    `[문제]\n문제1\n\n[A의 발언]\n1번 답`,
    `[문제]\n문제2\n\n[A의 발언]\n2번 답`,
  ]);
  say(h, r1.b, ['1-B']);
  say(h, r2.b, ['2-B']);
  assert.equal(h.chatHost.calls.send.at(-1)[0], r2.a);
  assert.deepEqual(h.host.list().map(s => s.state), ['running', 'running']);
  h.host.close(r1.id);
  assert.equal(h.host.list().length, 1);
  say(h, r2.a, ['계속']);
  assert.equal(h.host.get(r2.id).state, 'running', '한 방을 닫아도 다른 방은 계속');
});

test('합의로 끝난 뒤 사용자 한마디: 상대에게 못 닿은 마지막 발언을 앞에 싣는다', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h);
  say(h, a, ['결론이다\n[합의]']);
  say(h, b, ['동의한다\n[합의]']);
  assert.equal(h.host.get(id).reason, 'agreed');
  assert.equal(h.chatHost.calls.send.length, 2, '합의 발언은 릴레이되지 않는다');
  assert.deepEqual(h.host.send(id, { text: '하나 더' }), { ok: true });
  assert.equal(h.chatHost.calls.send.at(-1)[0], a);
  assert.equal(sentTexts(h).at(-1), '[B의 발언]\n동의한다\n[합의]\n\n[사용자]\n하나 더');
});

test('open: 참가자 b 열기 실패 시 a의 소유 기록도 지운다', async () => {
  const h = makeRoom({
    openParticipant: async d => {
      if (d.key === 'b') return { ok: false, error: 'x' };
      h.chatHost.live.add(d.chatId);
      return { ok: true };
    },
  });
  // makeRoom이 반환하기 전에는 h를 못 쓰므로 live는 지연 참조
  const r = await h.host.open({ projectId: 'p1', problem: '문제' });
  assert.equal(r.ok, false);
  assert.equal(h.host.owns('c00000001'), false);
});

// ── 참가자별 폴더·이어받기(fork) ──
const UUID_A = '11111111-2222-3333-4444-555555555555';
const UUID_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('open: 참가자별 projectId·resume·fork가 openParticipant에 그대로 전달(fork 기본값 true)', async () => {
  const h = makeRoom();
  await openRoom(h, { participants: [
    { name: '알파', projectId: 'pa', resume: UUID_A },
    { name: '베타', projectId: 'pb', resume: UUID_B, fork: false },
  ] });
  assert.equal(h.opened[0].projectId, 'pa');
  assert.equal(h.opened[0].resume, UUID_A);
  assert.equal(h.opened[0].fork, true, 'fork 기본값');
  assert.equal(h.opened[1].projectId, 'pb');
  assert.equal(h.opened[1].resume, UUID_B);
  assert.equal(h.opened[1].fork, false);
  // 참가자 projectId가 없으면 방 폴더로 연다
  const h2 = makeRoom();
  await openRoom(h2, { participants: [{ name: 'A' }, { projectId: 'p2' }] });
  assert.equal(h2.opened[0].projectId, 'p1', 'a는 방 폴더');
  assert.equal(h2.opened[1].projectId, 'p2');
  assert.equal(h2.opened[0].resume, null);
  assert.equal(h2.opened[0].fork, true);
});

test('open: 스냅숏 참가자 새 필드(projectId·resume·fork·sessionId·sourceTitle)', async () => {
  const h = makeRoom();
  const { snap } = await openRoom(h, { participants: [
    { name: '알파', projectId: 'pa', resume: UUID_A, sourceTitle: '계산서 목록 점검' },
    {},
  ] });
  const [p0, p1] = snap.participants;
  assert.equal(p0.projectId, 'pa');
  assert.equal(p0.resume, UUID_A);
  assert.equal(p0.fork, true);
  assert.equal(p0.sourceTitle, '계산서 목록 점검');
  assert.equal(p0.sessionId, null, 'init 이벤트 전에는 null');
  assert.equal(p1.projectId, 'p1', '참가자 폴더가 없으면 방 폴더');
  assert.equal(p1.resume, null);
  assert.equal(p1.fork, true);
  assert.equal(p1.sourceTitle, null);
});

test('init 이벤트로 참가자의 실제 Claude 세션 id를 기록한다', async () => {
  const h = makeRoom();
  const { a, b, id } = await openRoom(h, { participants: [{ resume: UUID_A }, {}] });
  feed(h, a, { type: 'init', sessionId: 'forked-1', model: 'm', permissionMode: 'default', tools: [] });
  feed(h, b, { type: 'init', sessionId: 'fresh-1', model: 'm', permissionMode: 'default', tools: [] });
  const parts = h.host.get(id).participants;
  assert.equal(parts[0].sessionId, 'forked-1');
  assert.equal(parts[1].sessionId, 'fresh-1');
  assert.equal(parts[0].resume, UUID_A, '원본 id는 그대로');
  assert.equal(h.events.list.filter(e => e.type === 'init').length, 0, 'init은 방 이벤트로 새지 않는다');
});

test('이어받은 참가자의 첫 메시지 머리줄(문면 그대로), 새 세션 참가자에게는 없다', async () => {
  const h = makeRoom();
  const problem = '로그인이 새로고침하면 풀린다';
  const { a, b } = await openRoom(h, { problem, participants: [{ name: '알파', resume: UUID_A }, { name: '베타' }] });
  const head = '[대화방 시작] 지금부터 상대 참가자(베타)와 함께 아래 문제를 푼다. 이전 대화의 맥락을 활용한다.\n\n';
  assert.deepEqual(sentTexts(h), [`${head}[문제]\n${problem}\n\n먼저 발언한다.`], '이어받은 a의 첫 메시지');
  say(h, a, ['원인은 쿠키 sameSite다.']);
  assert.deepEqual(sentTexts(h).slice(1), [`[문제]\n${problem}\n\n[알파의 발언]\n원인은 쿠키 sameSite다.`], '새 세션 b에게는 머리줄 없음');
  say(h, b, ['세션 저장 경로 문제다.']);
  assert.deepEqual(sentTexts(h).slice(2), ['[베타의 발언]\n세션 저장 경로 문제다.'], '그 뒤 릴레이는 머리줄 없음');
});

test('b가 이어받은 경우 b 첫 메시지 순서: [대화방 시작] → [문제] → [A의 발언]', async () => {
  const h = makeRoom();
  const { a } = await openRoom(h, { participants: [{}, { resume: UUID_B }] });
  say(h, a, ['첫 발언']);
  assert.deepEqual(sentTexts(h).slice(1), [
    `[대화방 시작] 지금부터 상대 참가자(A)와 함께 아래 문제를 푼다. 이전 대화의 맥락을 활용한다.\n\n[문제]\n이 버그를 잡아라\n\n[A의 발언]\n첫 발언`,
  ]);
});

test('participantBrief: resumed 단락·다른 폴더 문구(같은 폴더 문장과 교체)', () => {
  const resumedOther = participantBrief({ key: 'a', name: '알파', otherName: '베타', resumed: true, otherFolder: 'cuboerp\\src' });
  assert.ok(resumedOther.includes('너는 이전 대화의 맥락을 가진 채 이 대화방에 참가했다'));
  assert.ok(resumedOther.includes('상대는 다른 폴더(`cuboerp\\src`)에서 일한다'));
  assert.ok(resumedOther.includes('상대 폴더의 파일을 네가 직접 고치지 말고'));
  assert.ok(!resumedOther.includes('같은 폴더에서 둘이 번갈아 일하므로'), '다른 폴더면 같은 폴더 문장은 뺀다');
  const same = participantBrief({ key: 'a', name: '알파', otherName: '베타' });
  assert.ok(same.includes('같은 폴더에서 둘이 번갈아 일하므로'));
  assert.ok(!same.includes('이전 대화의 맥락을 가진 채'), '이어받지 않았으면 맥락 단락 없음');
  assert.ok(!same.includes('상대는 다른 폴더'));
  const noLabel = participantBrief({ key: 'b', name: '베타', otherName: '알파', otherFolder: '' });
  assert.ok(noLabel.includes('상대는 다른 폴더(`상대 폴더`)에서 일한다'), '표기가 비었으면 기본 문구');
});

test('open: 폴더가 다른 참가자의 지침에 상대 폴더 표기가 들어간다', async () => {
  const h = makeRoom();
  await openRoom(h, { participants: [
    { name: '알파', projectId: 'pa', folder: 'cuboerp\\src' },
    { name: '베타', projectId: 'pb', folder: 'tax\\cancel' },
  ] });
  assert.match(h.opened[0].appendSystemPrompt, /상대는 다른 폴더\(`tax\\cancel`\)/);
  assert.match(h.opened[1].appendSystemPrompt, /상대는 다른 폴더\(`cuboerp\\src`\)/);
  // 같은 폴더(둘 다 방 폴더)면 지금 문구
  const h2 = makeRoom();
  await openRoom(h2, { participants: [{ name: '알파' }, { name: '베타' }] });
  assert.ok(h2.opened[0].appendSystemPrompt.includes('같은 폴더에서 둘이 번갈아 일하므로'));
});

test('여는 중 참가자 error/closed가 오면 방 열기가 실패로 끝난다(멈춘 방이 남지 않는다)', async () => {
  // makeRoom이 반환하기 전에는 h를 못 쓰므로 box를 거쳐 늦게 결합한다
  const run = kind => {
    const box = {};
    box.h = makeRoom({
      openParticipant: async d => {
        box.h.chatHost.live.add(d.chatId);
        box.h.opened.push(d);
        if (d.key === 'b') box.h.host.onChatEvent({ chat: box.h.opened[0].chatId, ...(kind === 'closed' ? { type: 'closed', reason: 'error' } : { type: 'error', message: 'resume 대상 없음' }) });
        return { ok: true, model: 'm' };
      },
    });
    return box.h;
  };
  for (const [kind, want] of [['error', /resume 대상 없음/], ['closed', /닫혔다/]]) {
    const h = run(kind);
    const r = await h.host.open({ projectId: 'p1', problem: '문제' });
    assert.equal(r.ok, false, `${kind}: 열기 실패`);
    assert.match(r.error, want);
    assert.match(r.error, /참가자 A/);
    assert.deepEqual(h.host.list(), [], `${kind}: 방이 남지 않는다`);
    assert.equal(h.host.owns(h.opened[0].chatId), false, '소유 기록 정리');
    assert.deepEqual(h.chatHost.calls.close, [h.opened[0].chatId, h.opened[1].chatId], '이미 연 참가자를 닫는다');
    assert.equal(h.events.list.length, 0, 'opened 이벤트는 나가지 않는다');
  }
});
