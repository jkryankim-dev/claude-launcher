'use strict';
// 대화방 화면용 순수 함수(의존성 없음): 상태 문구, 버튼 활성 조건, 합의 표시 제거, 결론 텍스트,
// 이벤트 적용(스냅숏 갱신의 단일 진입점), 방 열기 양식 검증·요청 조립, 참가자 배지 표기.
// 브라우저(window.ROOMVIEW)와 Node(module.exports) 둘 다에서 쓴다.
// 스냅숏 형식은 코어의 대화방 호스트와 맞춘다:
//   { room, projectId, title, problem, state('opening'|'running'|'paused'|'done'|'closed'), reason, turn('a'|'b'|null),
//     round, maxRounds, createdAt,
//     participants:[{key:'a'|'b',name,role,chatId,model,effort,projectId,resume,fork,sessionId,sourceTitle}],
//     messages:[{from('user'|'a'|'b'),text,round,agree,seq,at}], pending:[request] }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ROOMVIEW = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MSG_CAP = 400; // messages 상한(오래된 것부터 버린다)
  const DONE_REASON = { agreed: '합의로 끝남', stopped: '중지됨 — 한마디 하면 이어집니다', error: '오류로 멈춤' };

  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const nameOf = (key) => (key === 'a' ? 'A' : key === 'b' ? 'B' : String(key || ''));

  /** 참가자 key → 화면에 쓸 이름. 스냅숏 참가자의 name을 우선하고 없으면 A/B로 부른다 */
  function participantName(snapshot, key) {
    if (!isObj(snapshot)) return nameOf(key);
    const p = (Array.isArray(snapshot.participants) ? snapshot.participants : []).find(x => x && x.key === key);
    return (p && String(p.name || '').trim()) || nameOf(key);
  }

  /** 머리줄 상태 문구. pending(권한 요청)이 있으면 이것이 우선한다 */
  function roomStatusText(snapshot) {
    if (!isObj(snapshot)) return '';
    if (Array.isArray(snapshot.pending) && snapshot.pending.length) return '권한 승인을 기다리는 중';
    const r = Number.isFinite(snapshot.maxRounds) ? snapshot.maxRounds : 0;
    const rounds = Number.isFinite(snapshot.round) && r ? ` · ${snapshot.round}/${r}` : '';
    switch (snapshot.state) {
      case 'opening': return '여는 중…';
      case 'running':
        return snapshot.turn ? `${participantName(snapshot, snapshot.turn)} 발언 중${rounds}` : `진행 중${rounds}`;
      case 'paused': return '일시정지';
      case 'done':
        if (snapshot.reason === 'limit') return `왕복 상한(${r || '?'}회)에 닿음 — 한마디 하면 이어집니다`;
        return DONE_REASON[snapshot.reason] || '끝남';
      case 'closed': return '닫힘';
      default: return '';
    }
  }

  /** 머리줄 버튼 활성 조건. send는 오류로 끝난 방·닫힘·여는 중이 아닐 때(끼어들기·이어하기) */
  function roomControls(snapshot) {
    if (!isObj(snapshot)) return { canPause: false, canResume: false, canStop: false, canSend: false, canCopy: false };
    const st = snapshot.state;
    return {
      canPause: st === 'running',
      canResume: st === 'paused',
      canStop: st === 'running' || st === 'paused',
      canSend: st !== 'closed' && st !== 'opening' && !(st === 'done' && snapshot.reason === 'error'),
      canCopy: (Array.isArray(snapshot.messages) ? snapshot.messages : []).length > 0,
    };
  }

  /** 합의 표시 줄(`[합의]`, `**[합의]**`, 백틱 감싼 것)이 마지막 비어 있지 않은 줄일 때만 그 줄을 뺀다.
   *  본문 중간의 [합의]는 그대로 둔다 */
  const AGREE_LINE_RE = /^\s*(?:\*\*\s*)?(?:`+)?\s*\[합의\]\s*(?:`+)?(?:\s*\*\*)?\s*$/;
  function stripAgreeMark(text) {
    const lines = String(text ?? '').split('\n');
    let last = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim()) { last = i; break; }
    }
    if (last < 0 || !AGREE_LINE_RE.test(lines[last])) return String(text ?? '');
    lines.splice(last, 1);
    return lines.join('\n').replace(/\s+$/, '');
  }

  /** 결론 복사 대상 텍스트. 합의로 끝났으면 마지막 발언 하나, 그 밖엔 A·B의 마지막 발언(시간 순) */
  function conclusionText(snapshot) {
    if (!isObj(snapshot)) return '';
    const msgs = (Array.isArray(snapshot.messages) ? snapshot.messages : [])
      .filter(m => m && (m.from === 'a' || m.from === 'b'));
    if (!msgs.length) return '';
    const pick = snapshot.state === 'done' && snapshot.reason === 'agreed'
      ? [msgs[msgs.length - 1]]
      : ['a', 'b'].map(k => { for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].from === k) return msgs[i]; return null; }).filter(Boolean);
    return pick.map(m => `${participantName(snapshot, m.from)}: ${stripAgreeMark(m.text)}`).join('\n\n');
  }

  /** 이벤트를 스냅숏에 적용해 새 스냅숏을 돌려준다(불변). 모르는 type은 스냅숏을 그대로 돌려준다 */
  function applyRoomEvent(snapshot, ev) {
    if (!isObj(snapshot) || !isObj(ev) || !ev.type) return snapshot;
    switch (ev.type) {
      case 'message': {
        const msgs = Array.isArray(snapshot.messages) ? snapshot.messages.slice() : [];
        const seq = Number.isFinite(ev.seq) ? ev.seq : null;
        if (seq != null && msgs.some(m => m && Number.isFinite(m.seq) && m.seq === seq)) return snapshot; // 중복 seq 무시
        const m = { from: ev.from, text: ev.text, round: ev.round, agree: !!ev.agree, seq, at: ev.at };
        msgs.push(m);
        msgs.sort((x, y) => (Number.isFinite(x.seq) ? x.seq : Infinity) - (Number.isFinite(y.seq) ? y.seq : Infinity));
        if (msgs.length > MSG_CAP) msgs.splice(0, msgs.length - MSG_CAP);
        return { ...snapshot, messages: msgs };
      }
      case 'state':
        return {
          ...snapshot,
          state: ev.state || snapshot.state,
          reason: ev.reason != null ? ev.reason : null,
          turn: ev.turn !== undefined ? ev.turn : null,
          round: Number.isFinite(ev.round) ? ev.round : snapshot.round,
          maxRounds: Number.isFinite(ev.maxRounds) ? ev.maxRounds : snapshot.maxRounds,
        };
      case 'request': {
        if (!ev.requestId) return snapshot;
        const pend = (Array.isArray(snapshot.pending) ? snapshot.pending : []).filter(p => !p || p.requestId !== ev.requestId);
        pend.push({
          requestId: ev.requestId, from: ev.from, kind: ev.kind || 'permission',
          tool: ev.tool, input: ev.input, summary: ev.summary, canAlways: !!ev.canAlways,
        });
        return { ...snapshot, pending: pend };
      }
      case 'request-done': {
        const before = Array.isArray(snapshot.pending) ? snapshot.pending : [];
        const pend = before.filter(p => p && p.requestId !== ev.requestId);
        if (pend.length === before.length) return snapshot; // 없는 요청이면 그대로
        return { ...snapshot, pending: pend };
      }
      case 'closed':
        return { ...snapshot, state: 'closed', pending: [] };
      default:
        return snapshot;
    }
  }

  /** 참가자 배지 표기: 이어받은 참가자는 이름 옆 ↪ 표식과 "이어받은 대화" 툴팁(복사본이면 "(복사본)"),
   *  폴더가 방 폴더와 다르면 폴더 이름도 툴팁에. projectName은 그 참가자 폴더의 표시 이름. */
  function participantBadge(p, roomProjectId, projectName) {
    const o = isObj(p) ? p : {};
    const lines = [];
    if (o.resume) lines.push(`이어받은 대화: ${String(o.sourceTitle || '').trim() || '(제목 없음)'}${o.fork === false ? '' : ' (복사본)'}`);
    const pid = typeof o.projectId === 'string' ? o.projectId : '';
    if (pid && roomProjectId && pid !== roomProjectId) lines.push(`폴더: ${String(projectName || '').trim() || pid}`);
    return {
      label: (String(o.name || '').trim()) || nameOf(o.key),
      mark: o.resume ? '↪' : '',
      tooltip: lines.join('\n'),
    };
  }

  /** 방 열기 양식 검증: 문제 비었음·왕복 상한 범위·같은 대화를 둘 다 원본 그대로 고른 조합.
   *  rounds는 숫자로 주어질 때만 범위를 검사한다(비었으면 기본값 8). */
  function validateRoomForm(form) {
    const f = isObj(form) ? form : {};
    const problem = typeof f.problem === 'string' ? f.problem.trim() : '';
    if (!problem) return { ok: false, error: '문제를 입력하세요' };
    if (Number.isFinite(f.rounds) && (!Number.isInteger(f.rounds) || f.rounds < 1 || f.rounds > 30)) {
      return { ok: false, error: '왕복 상한은 1–30 사이의 정수여야 합니다' };
    }
    const parts = Array.isArray(f.participants) ? f.participants.filter(isObj) : [];
    const [a, b] = parts;
    if (a && b && a.resume && a.resume === b.resume && a.fork === false && b.fork === false) {
      return { ok: false, error: '두 참가자가 같은 원본 대화를 그대로 이어 쓰려고 합니다. 한쪽은 복사본으로 참가하세요' };
    }
    return { ok: true };
  }

  /** 방 열기 양식 → roomOpen 인자. 새 세션 참가자에게는 resume·fork를 넣지 않고,
   *  참가자 폴더가 방 폴더와 같으면 projectId도 넣지 않는다. */
  function buildRoomRequest(form) {
    const f = isObj(form) ? form : {};
    const roomId = String(f.projectId ?? '').trim();
    const rounds = Number.isFinite(f.rounds) ? Math.min(30, Math.max(1, Math.round(f.rounds))) : 8;
    const participants = (Array.isArray(f.participants) ? f.participants : []).slice(0, 2).map(v => {
      const p = isObj(v) ? v : {};
      const out = { name: String(p.name ?? '').trim().slice(0, 20) };
      const pid = String(p.projectId ?? '').trim();
      if (pid && pid !== roomId) out.projectId = pid;
      if (typeof p.model === 'string' && p.model.trim()) out.model = p.model.trim();
      if (typeof p.role === 'string' && p.role.trim()) out.role = p.role.trim().slice(0, 500);
      const resume = String(p.resume ?? '').trim();
      if (resume) {
        out.resume = resume;
        out.fork = p.fork !== false;
      }
      return out;
    });
    return { projectId: roomId, problem: typeof f.problem === 'string' ? f.problem.trim() : '', maxRounds: rounds, participants };
  }

  return { MSG_CAP, participantName, roomStatusText, roomControls, stripAgreeMark, conclusionText, applyRoomEvent, participantBadge, validateRoomForm, buildRoomRequest };
});
