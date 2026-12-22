'use strict';
// 대화방 호스트: 채팅 세션 두 개(참가자 a·b)가 번갈아 발언하며 사용자가 낸 문제 하나를 공동으로
// 해결하는 방의 상태 기계(opening → running ⇄ paused → done, closed). Electron 없이 도는 순수
// Node 모듈 — 채팅 호스트(send/respond/interrupt/close만 씀)·참가자 세션 열기(bridge가 조립)·
// 이벤트 송출은 모두 주입받는다(테스트는 가짜로 대체). 모든 조작은 던지지 않고 { ok:false, error }를
// 돌려주고, onChatEvent도 절대 밖으로 예외를 던지지 않는다.
const crypto = require('node:crypto');

const PROBLEM_MAX = 20000;   // 문제 본문 상한
const USER_TEXT_MAX = 20000; // 사용자 한마디 상한
const NAME_MAX = 20;
const ROLE_MAX = 500;
const TITLE_MAX = 120;
const RELAY_MAX = 30000;     // 상대에게 넘기는 발언 본문 상한
const MESSAGES_KEEP = 400;   // 방마다 보관하는 메시지 수
const ACTIVITY_MAX = 80;     // 도구 사용 한 줄 요약 상한
const ROUNDS_MIN = 1;
const ROUNDS_MAX = 30;
const ROUNDS_DEFAULT = 8;
const ERR_MAX = 2000;
const NO_UTTERANCE = '(발언 없음)';
// question·plan 자동 거절 사유(chat.js의 plan respond는 message를 받는다)
const AUTO_DENY_MSG = '대화방에서는 사용자에게 질문하거나 계획 승인을 받을 수 없다. 상대 참가자와 상의하고, 사용자 판단이 필요한 것은 발언에 \'사용자 확인 필요:\'로 적어라.';

const msg = e => String((e && e.message) || e || '알 수 없는 오류').slice(0, 300);

/** 참가자 지침: appendSystemPrompt 끝에 붙는다(순수 함수, 테스트 대상).
 *  resumed면 이전 대화 맥락 안내 단락을, otherFolder(상대 폴더 표기)가 있으면 폴더가 다르다는
 *  주의문을 같은 폴더 문장 대신 넣는다. */
function participantBrief({ key, name, otherName, role, resumed, otherFolder } = {}) {
  // otherFolder: null/undefined면 같은 폴더, 문자열(비어 있어도)이면 다른 폴더(표기가 없으면 기본 문구)
  const diff = otherFolder !== undefined && otherFolder !== null;
  const folder = String(otherFolder || '').trim() || '상대 폴더';
  const lines = [
    '## 대화방 참가 지침',
    `너는 대화방의 참가자 \`${name}\`이고 상대 참가자는 \`${otherName}\`이다. 사용자가 낸 문제 하나를 둘이 공동으로 해결한다.`,
    '',
    `- 너에게 오는 메시지는 \`[문제]\`, \`[${otherName}의 발언]\`, \`[사용자]\` 머리표로 구분되어 들어온다.`,
    '- 상대의 말을 그대로 받아들이지 말고 검증하라. 근거를 들어 반박하거나 보완하고 같은 말을 반복하지 않는다. 한 번의 발언은 요점 위주로 쓴다.',
    diff
      ? `- 상대는 다른 폴더(\`${folder}\`)에서 일한다. 상대 폴더의 파일을 네가 직접 고치지 말고 발언으로 요청한다.`
      : '- 같은 폴더에서 둘이 번갈아 일하므로, 파일을 바꿨으면 무엇을 바꿨는지 발언에 적는다.',
    '- 사용자에게 되묻지 않는다(AskUserQuestion·계획 모드 금지). 사용자 판단이 필요한 것은 발언에 "사용자 확인 필요:"로 적는다.',
    '- 문제가 해결됐고 더 보탤 것이 없다고 판단하면 발언의 **마지막 줄에 `[합의]` 만** 적는다. 상대가 `[합의]`를 적었더라도 동의하지 않으면 적지 말고 이유를 말한다. 양쪽이 연속으로 `[합의]`를 적으면 방이 끝난다. 합의할 때는 최종 결론을 그 발언에 정리해 넣는다.',
  ];
  if (resumed) {
    lines.push(
      '',
      '너는 이전 대화의 맥락을 가진 채 이 대화방에 참가했다. 그 대화에서 알게 된 사실·결정·파일 상태를 근거로 발언하되, 상대는 그 대화를 보지 못했으므로 필요한 배경은 발언에 직접 적어 준다.',
    );
  }
  if (role) lines.push('', `너의 역할: ${role}`);
  return lines.join('\n');
}

/** 마지막 비어 있지 않은 줄이 [합의] 표시인지(앞뒤 공백·마크다운 강조·백틱 허용).
 *  본문 중간에 나온 [합의]는 인정하지 않는다. 순수 함수(테스트 대상). */
function hasAgreeMark(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let last = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (t) { last = t; break; }
  }
  if (!last) return false;
  return last.replace(/^[`*]+/, '').replace(/[`*]+$/, '').trim() === '[합의]';
}

function createRoomHost({ chatHost, openParticipant, onEvent = () => {}, newChatId, newRoomId, now = Date.now } = {}) {
  if (!chatHost || typeof chatHost.send !== 'function') throw new Error('createRoomHost: chatHost가 필요합니다');
  if (typeof openParticipant !== 'function') throw new Error('createRoomHost: openParticipant가 필요합니다');
  if (typeof onEvent !== 'function') throw new Error('createRoomHost: onEvent 콜백이 필요합니다');
  const mkChatId = typeof newChatId === 'function' ? newChatId : () => 'c' + crypto.randomBytes(4).toString('hex');
  const mkRoomId = typeof newRoomId === 'function' ? newRoomId : () => 'r' + crypto.randomBytes(4).toString('hex');
  const at = () => now();

  const rooms = new Map();      // roomId → room
  const chatOwners = new Map(); // 참가자 chatId → roomId

  function emit(room, ev) {
    try { onEvent({ room: room.id, at: at(), ...ev }); } catch { /* 이벤트 소비자의 실패가 방을 죽이지 않는다 */ }
  }
  function emitState(room) {
    const ev = { type: 'state', state: room.state, turn: room.turn, round: room.round, maxRounds: room.maxRounds };
    if (room.state === 'done') ev.reason = room.reason;
    emit(room, ev);
  }
  function pushMessage(room, from, text, agree) {
    room.seq += 1;
    const m = { from, text, round: room.round, agree: !!agree, seq: room.seq, at: at() };
    room.msgs.push(m);
    if (room.msgs.length > MESSAGES_KEEP) room.msgs.splice(0, room.msgs.length - MESSAGES_KEEP);
    emit(room, { type: 'message', from, text, round: m.round, agree: m.agree, seq: m.seq });
  }
  function snapshot(room) {
    return {
      room: room.id, projectId: room.projectId, title: room.title, problem: room.problem,
      state: room.state, reason: room.reason, turn: room.turn, round: room.round, maxRounds: room.maxRounds,
      createdAt: room.createdAt,
      participants: ['a', 'b'].map(k => ({
        key: k, name: room.parts[k].name, role: room.parts[k].role || null, chatId: room.parts[k].chatId,
        model: room.parts[k].model, effort: room.parts[k].effort,
        projectId: room.parts[k].projectId, resume: room.parts[k].resume || null, fork: !!room.parts[k].fork,
        sessionId: room.parts[k].sessionId || null, sourceTitle: room.parts[k].sourceTitle || null,
      })),
      messages: room.msgs.map(m => ({ ...m })),
      pending: room.pending.map(p => ({ ...p })),
    };
  }

  /** 상대에게 넘길 발언 본문(상한 초과면 앞 30000자 + 생략 안내). */
  function relayBody(text) {
    const s = String(text);
    if (s.length <= RELAY_MAX) return s;
    return s.slice(0, RELAY_MAX) + `\n…(이하 생략, 전체 ${s.length}자)`;
  }
  /** b가 처음 받는 메시지에는 문제 본문을 앞에 실어 준다(b는 대화 시작을 못 봤으므로).
   *  이어받은 참가자면 맨 앞에 대화방 시작 머리줄이 붙는다. */
  function deliverTo(room, to, text) {
    if (to !== 'b' || !room.firstToB) return text;
    room.firstToB = false;
    return startHead(room, 'b') + `[문제]\n${room.problem}\n\n${text}`;
  }
  /** 보류 중인 사용자 메시지를 순서대로 [사용자] 머리표 묶음으로(릴레이 문서 맨 앞에 붙는다). */
  const userBlocks = texts => texts.map(t => `[사용자]\n${t}\n\n`).join('');
  const relay = (room, from, utterance) => `[${room.parts[from].name}의 발언]\n${relayBody(utterance)}`;
  /** 이어받은 참가자가 받는 첫 메시지의 머리줄(새 세션 참가자는 빈 문자열). */
  const startHead = (room, key) => room.parts[key].resume
    ? `[대화방 시작] 지금부터 상대 참가자(${room.parts[key === 'a' ? 'b' : 'a'].name})와 함께 아래 문제를 푼다. 이전 대화의 맥락을 활용한다.\n\n`
    : '';

  /** 방을 done으로 끝낸다. 진행 중 턴은 무효화한다(뒤늦은 result 무시). */
  function finish(room, reason) {
    if (room.state === 'done') return;
    room.state = 'done';
    room.reason = reason;
    room.turn = null;
    room.awaitSeq = null;
    room.turnSeq += 1;
    emitState(room);
  }
  /** 오류로 방을 끝낸다: 상대 참가자를 interrupt하고 error 이벤트를 낸다. */
  function failRoom(room, from, message) {
    if (room.closing || room.state === 'done' || room.state === 'opening') return;
    for (const k of ['a', 'b']) {
      if (k === from) continue;
      const chatId = room.parts[k].chatId;
      if (chatId) { try { chatHost.interrupt(chatId); } catch { /* 이미 닫힘 */ } }
    }
    emit(room, { type: 'error', ...(from ? { from } : {}), message: String(message || '참가자 세션 오류').slice(0, ERR_MAX) });
    finish(room, 'error');
  }

  /** 참가자 한 명의 턴을 시작한다. 세대 번호(turnSeq)를 올려 앞선 턴의 result와 구분한다. */
  function startTurn(room, key, text) {
    room.turn = key;
    room.awaitSeq = ++room.turnSeq;
    room.turnTexts = [];
    emitState(room);
    let r;
    try { r = chatHost.send(room.parts[key].chatId, { text }); }
    catch (e) { r = { ok: false, error: msg(e) }; }
    if (!r || r.ok !== true) {
      room.turn = null;
      room.awaitSeq = null;
      failRoom(room, key, (r && r.error) || '발언을 보내지 못했습니다');
    }
  }

  /** 턴 종료(result): 발언 확정 → 합의·상한 판정 → 상대에게 릴레이(멈춘 방은 미룬다). */
  function onResult(room, key, ev) {
    if ((room.state !== 'running' && room.state !== 'paused') || room.turn !== key) return; // 뒤늦은 result는 버린다
    room.turn = null;
    room.awaitSeq = null;
    if (ev.isError) { failRoom(room, key, (typeof ev.text === 'string' && ev.text) || '참가자 처리가 오류로 끝났습니다'); return; }
    const texts = room.turnTexts.filter(Boolean);
    const utterance = texts.length ? texts.join('\n\n')
      : (typeof ev.text === 'string' && ev.text.trim() ? ev.text.trim() : NO_UTTERANCE);
    const agree = hasAgreeMark(utterance);
    pushMessage(room, key, utterance, agree);
    const other = key === 'a' ? 'b' : 'a';
    const prev = room.lastUtter;
    room.lastUtter = { from: key, agree };
    // 사용자가 새 말을 했으면 직전·방금 발언의 합의 표시는 무효다(계속 진행)
    // 끝나는 발언은 상대에게 닿지 않는다 — 다시 시작할 때 앞에 실어 보내도록 보류해 둔다(restart가 쓴다)
    if (!room.userQueue.length && prev && prev.from === other && prev.agree && agree) { room.deferred = { to: other, text: relay(room, key, utterance) }; finish(room, 'agreed'); return; }
    if (key === 'b' && room.round >= room.maxRounds) { room.deferred = { to: other, text: relay(room, key, utterance) }; finish(room, 'limit'); return; }
    let text = relay(room, key, utterance);
    if (room.userQueue.length) text = userBlocks(room.userQueue.splice(0)) + text;
    if (key === 'b') room.round += 1;
    text = deliverTo(room, other, text);
    if (room.state === 'paused') { // 멈춘 방에서는 릴레이를 미뤄 둔다(resume이 보낸다)
      room.deferred = { to: other, text };
      emitState(room);
      return;
    }
    startTurn(room, other, text);
  }

  /** 끝난 방을 사용자 한마디로 다시 진행시킨다: 라운드 예산·합의 기록 초기화. */
  function restart(room, text) {
    const prevFrom = room.lastUtter ? room.lastUtter.from : null;
    const deferred = room.deferred;
    room.deferred = null;
    room.state = 'running';
    room.reason = null;
    room.round = 1;
    room.lastUtter = null;
    let to = 'a';
    let head = '';
    if (deferred) { to = deferred.to; head = deferred.text + '\n\n'; } // 아직 상대에게 못 닿은 발언부터
    else if (prevFrom) to = prevFrom === 'a' ? 'b' : 'a'; // 마지막 발언자의 상대
    const queued = userBlocks(room.userQueue.splice(0));
    emitState(room);
    startTurn(room, to, deliverTo(room, to, head + queued + `[사용자]\n${text}`));
  }

  // ── 채팅 이벤트 → 방 이벤트 ──
  function activityText(b) {
    const s = [b.name, typeof b.summary === 'string' ? b.summary : ''].filter(Boolean).join(' ').trim();
    const t = s || String(b.name || '도구');
    return t.length > ACTIVITY_MAX ? t.slice(0, ACTIVITY_MAX - 1) + '…' : t;
  }
  /** question·plan은 방이 자동으로 거절한다(참가자는 사용자에게 묻지 못한다). */
  function autoDeny(room, key, ev, type) {
    try {
      if (type === 'plan') chatHost.respond(room.parts[key].chatId, ev.requestId, { allow: false, message: AUTO_DENY_MSG });
      else chatHost.respond(room.parts[key].chatId, ev.requestId, { cancel: true });
    } catch { /* 이미 정리된 요청 */ }
    emit(room, { type: 'activity', from: key, text: type === 'plan' ? '계획 승인 요청을 자동 거절함' : '질문을 자동 거절함' });
  }
  function handleChatEvent(room, chatId, ev) {
    const key = room.parts.a.chatId === chatId ? 'a' : 'b';
    const type = ev.type;
    const live = room.state === 'running' || room.state === 'paused';
    if (type === 'init') { // 분기·이어받기로 생긴 실제 Claude 세션 id를 참가자에 기록한다
      if (typeof ev.sessionId === 'string' && ev.sessionId) room.parts[key].sessionId = ev.sessionId;
      return;
    }
    if (type === 'assistant') {
      if (!live) return;
      for (const b of Array.isArray(ev.blocks) ? ev.blocks : []) {
        if (!b || typeof b !== 'object') continue;
        if (b.kind === 'tool') emit(room, { type: 'activity', from: key, text: activityText(b) });
        else if (b.kind === 'text' && typeof b.text === 'string' && room.turn === key && room.awaitSeq !== null && !ev.parent) {
          room.turnTexts.push(b.text); // 발언 원문은 parent 없는 text 블록만
        }
      }
      return;
    }
    if (type === 'delta') {
      if (live && !ev.parent && typeof ev.text === 'string') emit(room, { type: 'delta', from: key, text: ev.text });
      return;
    }
    if (type === 'result') { onResult(room, key, ev); return; }
    if (type === 'permission') {
      const req = { from: key, requestId: ev.requestId, kind: 'permission', tool: ev.tool, input: ev.input, summary: ev.summary, canAlways: !!ev.canAlways };
      room.pending.push(req);
      emit(room, { type: 'request', ...req });
      return;
    }
    if (type === 'question' || type === 'plan') { autoDeny(room, key, ev, type); return; }
    if (type === 'request-done') {
      const i = room.pending.findIndex(p => p.requestId === ev.requestId);
      if (i >= 0) room.pending.splice(i, 1);
      emit(room, { type: 'request-done', from: key, requestId: ev.requestId, outcome: ev.outcome });
      return;
    }
    if (type === 'error' || type === 'closed') {
      if (room.closing || room.state === 'done') return;
      if (room.state === 'opening') { // 여는 중에 죽은 참가자: 열기 실패로 처리한다(open이 마무리에서 확인)
        if (!room.pendingFail) room.pendingFail = { from: key, message: type === 'error' ? (ev.message || '참가자 세션 오류') : '참가자 세션이 닫혔다' };
        return;
      }
      if (type === 'error') failRoom(room, key, ev.message || '참가자 세션 오류');
      else failRoom(room, key, '참가자 세션이 닫혔다');
      return;
    }
  }

  /** main.js가 chatHost의 모든 이벤트를 먼저 넘긴다. 방 참가자의 chatId가 아니면 아무 일도 하지 않는다. */
  function onChatEvent(ev) {
    try {
      const chatId = ev && typeof ev === 'object' ? ev.chat : null;
      if (!chatId) return;
      const roomId = chatOwners.get(chatId);
      if (!roomId) return;
      const room = rooms.get(roomId);
      if (room) handleChatEvent(room, chatId, ev);
    } catch { /* 대화방이 채팅 이벤트 때문에 죽지 않는다 */ }
  }

  // ── 참가자 정규화 ──
  function defPart(v, defName, roomProjectId) {
    const o = v && typeof v === 'object' ? v : {};
    return {
      name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, NAME_MAX) : defName,
      role: typeof o.role === 'string' && o.role.trim() ? o.role.trim().slice(0, ROLE_MAX) : null,
      model: typeof o.model === 'string' && o.model.trim() ? o.model.trim() : null,
      effort: typeof o.effort === 'string' && o.effort.trim() ? o.effort.trim() : null,
      projectId: typeof o.projectId === 'string' && o.projectId.trim() ? o.projectId.trim() : roomProjectId,
      resume: typeof o.resume === 'string' && o.resume.trim() ? o.resume.trim() : null,
      fork: o.fork === false ? false : true, // 기본: 원본 대화를 복사(분기)해 참가
      folder: typeof o.folder === 'string' && o.folder.trim() ? o.folder.trim().slice(0, 80) : null, // 지침용 폴더 표기(bridge가 채운다)
      sourceTitle: typeof o.sourceTitle === 'string' && o.sourceTitle.trim() ? o.sourceTitle.trim().slice(0, 60) : null,
    };
  }
  /** 정수 1–30만 받고, 범위 밖·숫자 아님은 기본값으로 고정한다. */
  function clampRounds(v) {
    return typeof v === 'number' && Number.isInteger(v) && v >= ROUNDS_MIN && v <= ROUNDS_MAX ? v : ROUNDS_DEFAULT;
  }

  // ── 조작 ──
  /** 방 열기 실패 정리: 이미 연 참가자 세션을 닫고 소유 기록·방을 지운다(opened 이벤트는 아직 나가지 않았다). */
  function abortOpen(room) {
    for (const kk of ['a', 'b']) {
      const cid = room.parts[kk].chatId;
      if (cid) { try { chatHost.close(cid); } catch { /* 이미 닫힘 */ } }
    }
    for (const kk of ['a', 'b']) { const cid = room.parts[kk].chatId; if (cid) chatOwners.delete(cid); }
    rooms.delete(room.id);
  }
  async function open(d) {
    const o = d && typeof d === 'object' ? d : {};
    if (typeof o.projectId !== 'string' || !o.projectId.trim()) return { ok: false, error: '프로젝트 id가 필요합니다' };
    const problem = typeof o.problem === 'string' ? o.problem.trim() : '';
    if (!problem) return { ok: false, error: '문제를 입력하세요' };
    if (problem.length > PROBLEM_MAX) return { ok: false, error: `문제가 너무 깁니다 (최대 ${PROBLEM_MAX}자)` };
    const roomPid = o.projectId.trim();
    const defs = [defPart((Array.isArray(o.participants) ? o.participants : [])[0], 'A', roomPid), defPart((Array.isArray(o.participants) ? o.participants : [])[1], 'B', roomPid)];
    const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, TITLE_MAX)
      : problem.split(/\r?\n/)[0].slice(0, 40);
    const room = {
      id: mkRoomId(), projectId: roomPid, title, problem,
      state: 'opening', reason: null, turn: null, round: 1, maxRounds: clampRounds(o.maxRounds), createdAt: at(), seq: 0,
      parts: {
        a: { key: 'a', ...defs[0], chatId: null, sessionId: null },
        b: { key: 'b', ...defs[1], chatId: null, sessionId: null },
      },
      msgs: [], pending: [], userQueue: [], turnTexts: [],
      turnSeq: 0, awaitSeq: null, lastUtter: null, deferred: null, firstToB: true, closing: false, pendingFail: null,
    };
    while (rooms.has(room.id)) room.id = mkRoomId();
    rooms.set(room.id, room);
    for (const k of ['a', 'b']) {
      const part = room.parts[k];
      const other = room.parts[k === 'a' ? 'b' : 'a'];
      const chatId = mkChatId();
      const brief = participantBrief({
        key: k, name: part.name, otherName: other.name, role: part.role,
        resumed: !!part.resume, otherFolder: part.projectId === other.projectId ? null : (other.folder || ''),
      });
      let r;
      try { r = await openParticipant({ chatId, projectId: part.projectId, key: k, model: part.model, effort: part.effort, appendSystemPrompt: brief, resume: part.resume, fork: part.fork }); }
      catch (e) { r = { ok: false, error: msg(e) }; }
      if (!r || r.ok !== true) {
        abortOpen(room);
        return { ok: false, error: (r && r.error) || '참가자 세션을 열지 못했습니다' };
      }
      part.chatId = chatId;
      if (typeof r.model === 'string' && r.model) part.model = r.model;
      if (typeof r.effort === 'string') part.effort = r.effort;
      chatOwners.set(chatId, room.id);
    }
    if (room.pendingFail) { // 여는 동안 참가자 세션이 죽었다(resume 대상 없음 등) — 열기 실패로 끝낸다
      const pf = room.pendingFail;
      abortOpen(room);
      return { ok: false, error: `참가자 ${room.parts[pf.from].name}: ${pf.message}` };
    }
    room.state = 'running';
    emit(room, { type: 'opened', snapshot: snapshot(room) });
    startTurn(room, 'a', startHead(room, 'a') + `[문제]\n${room.problem}\n\n먼저 발언한다.`);
    // 첫 메시지 전송이 실패해도 방은 이미 opened 이벤트로 화면에 나갔다 — error 상태의 방으로 돌려준다(실패로 돌리면 화면에 방만 남는다)
    return { ok: true, room: room.id };
  }

  function send(roomId, d) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    const m = d && typeof d === 'object' ? d : {};
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    if (!text) return { ok: false, error: '보낼 내용이 없습니다' };
    if (text.length > USER_TEXT_MAX) return { ok: false, error: `메시지가 너무 깁니다 (최대 ${USER_TEXT_MAX}자)` };
    if (room.state === 'opening') return { ok: false, error: '방을 여는 중입니다' };
    if (room.state === 'done' && room.reason === 'error') return { ok: false, error: '오류로 끝난 방에는 더 보낼 수 없습니다' };
    if (room.state === 'running' || room.state === 'paused') {
      // 발언 중이면 다음 릴레이 메시지 맨 앞에 붙는다(합의 판정도 무효로 만든다)
      room.userQueue.push(text);
      pushMessage(room, 'user', text, false);
      return { ok: true };
    }
    // done(agreed|limit|stopped) — 한마디로 방을 다시 돌린다
    pushMessage(room, 'user', text, false);
    restart(room, text);
    return { ok: true };
  }

  function pause(roomId) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    if (room.state !== 'running') return { ok: false, error: '진행 중인 방만 멈출 수 있습니다' };
    room.state = 'paused'; // 진행 중인 턴은 끝까지 돌아간다(중단하지 않는다). result가 와도 릴레이는 미룬다.
    emitState(room);
    return { ok: true };
  }
  function resume(roomId) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    if (room.state !== 'paused') return { ok: false, error: '멈춘 방만 계속할 수 있습니다' };
    room.state = 'running';
    emitState(room);
    if (room.deferred && !room.turn) { // 미뤄 둔 릴레이를 보낸다(멈춘 동안 쌓인 사용자 메시지를 앞에 붙인다)
      const d = room.deferred;
      room.deferred = null;
      startTurn(room, d.to, userBlocks(room.userQueue.splice(0)) + d.text);
    }
    return { ok: true };
  }
  function stop(roomId) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    if (room.state !== 'running' && room.state !== 'paused') return { ok: false, error: '진행 중인 방만 멈출 수 있습니다' };
    if (room.turn) { // 발언 중인 참가자를 끊는다(대기 중인 권한 요청도 interrupt가 정리한다)
      try { chatHost.interrupt(room.parts[room.turn].chatId); } catch { /* 이미 닫힘 */ }
    }
    finish(room, 'stopped'); // 세션은 닫지 않는다 — 사용자가 다시 말을 걸어 이어갈 수 있다
    return { ok: true };
  }
  function closeRoom(room) {
    room.closing = true;
    for (const k of ['a', 'b']) {
      const chatId = room.parts[k].chatId;
      if (chatId && chatOwners.get(chatId) === room.id) chatOwners.delete(chatId);
      if (chatId) { try { chatHost.close(chatId); } catch { /* 이미 닫힘 */ } }
    }
    rooms.delete(room.id);
    emit(room, { type: 'closed' });
  }
  function close(roomId) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    closeRoom(room);
    return { ok: true };
  }
  function closeAll() {
    for (const room of [...rooms.values()]) closeRoom(room);
  }

  /** 권한 요청 응답: requestId가 어느 참가자 것인지 찾아 chatHost.respond로 넘긴다(나머지 필드 그대로). */
  function respond(roomId, d) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, error: '방을 찾을 수 없습니다' };
    const m = d && typeof d === 'object' ? d : {};
    if (typeof m.requestId !== 'string' || !m.requestId) return { ok: false, error: '요청 id가 올바르지 않습니다' };
    const found = room.pending.find(p => p.requestId === m.requestId);
    if (!found) return { ok: false, error: '대기 중인 요청을 찾을 수 없습니다' };
    const { room: _room, requestId, ...answer } = m;
    return chatHost.respond(room.parts[found.from].chatId, requestId, answer);
  }

  function list() { return [...rooms.values()].map(snapshot); }
  function get(roomId) { const room = rooms.get(roomId); return room ? snapshot(room) : null; }
  function owns(chatId) { return chatOwners.has(chatId); }

  return { open, send, pause, resume, stop, close, closeAll, respond, list, get, onChatEvent, owns };
}

module.exports = { createRoomHost, participantBrief, hasAgreeMark };
