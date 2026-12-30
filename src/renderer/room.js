'use strict';
/* global api, MD, FMT, ROOMVIEW, TIERUI, GLMUI */
// 런처 안 대화방: 탭 하나가 방 하나. 문제를 두 채팅 참가자(A·B)가 번갈아 발언하며 함께 푼다.
// 실제 방은 메인 프로세스의 대화방 호스트가 돌리고 이벤트(api.onRoomEvent)를 받아 그린다.
// 탭 줄·사이드바는 workspace.js가 담당한다. 방 참가자의 chat:event는 ChatUI가 그리지 않는다(모르는 chatId 무시).
window.RoomUI = (() => {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const md = t => (window.MD ? MD.renderMarkdown(t) : esc(t));
  const el = (tag, cls) => { const d = document.createElement(tag); if (cls) d.className = cls; return d; };
  const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  const NEAR_BOTTOM = 80; // 이 안쪽에 있을 때만 새 발언을 따라간다
  const PROBLEM_OPEN = 300; // 문제가 이보다 길면 접어 놓는다
  const rooms = new Map(); // roomId → 방 화면 상태
  let deps = null;

  const hasApi = n => typeof api[n] === 'function';
  const canRoom = () => hasApi('roomOpen') && hasApi('onRoomEvent') && hasApi('roomSend');
  async function safe(fn, fallback) {
    try { return await fn(); } catch (e) { deps.toast(deps.errMsg(e), 'err'); return fallback; }
  }

  // ── 방 열기 대화상자(#dlg는 app.js 대화상자와 같은 요소·관례)
  function openDlg(html, onMount) {
    const d = $('#dlg');
    d.dataset.lock = '0';
    d.innerHTML = html;
    if (!d.open) d.showModal();
    if (onMount) onMount(d.firstElementChild);
  }
  function closeDlg() { const d = $('#dlg'); d.dataset.lock = '0'; if (d.open) d.close(); }
  function showErr(root, msg) {
    const e = $('.form-err', root);
    if (e) { e.textContent = msg; e.hidden = false; }
  }

  const sessLoadN = { a: 0, b: 0 }; // 참가자별 세션 목록 불러오기 차례 번호(옛 응답 무시용)

  function open(project) {
    if (!canRoom()) { deps.toast('이 앱 버전에서는 대화방을 쓸 수 없습니다 (앱 업데이트 필요)', 'warn'); return; }
    if (project && project.remote) { deps.toast('원격 폴더에서는 대화방을 쓸 수 없습니다', 'warn'); return; }
    const projects = (deps.projects() || []).filter(p => p && p.id && !p.remote);
    if (!projects.length) { deps.toast('참가자로 쓸 수 있는 로컬 폴더가 없습니다', 'warn'); return; }
    const defPid = projects.some(p => p.id === (project && project.id)) ? project.id : projects[0].id;
    // 폴더 이름 표기는 앱의 다른 곳과 같은 관례(프로젝트 이름)를 쓴다
    const folderOpts = pid => projects.map(p => `<option value="${esc(p.id)}"${p.id === pid ? ' selected' : ''}>${esc(p.name || p.id)}</option>`).join('');
    // 모델 선택지는 그 참가자 폴더의 모드에 맞춰 거른다: GLM만 폴더는 GLM 그룹, 그 밖은 Claude 그룹.
    // z.ai 키가 없으면 GLM 그룹 라벨을 바꾸고 항목을 잠근다.
    const keySaved = deps.keySaved ? deps.keySaved() : true;
    const modelOpts = pid => {
      const p = projects.find(x => x.id === pid) || null;
      const wantGlm = !!(p && p.mode === 'glm');
      const groups = window.TIERUI ? TIERUI.modelGroups(deps.models('glm'), deps.models('claude'), [],
        { glmLabel: GLMUI.glmGroupLabel(keySaved), glmDisabled: GLMUI.glmLocked(keySaved) }).filter((g, i) => (i === 0) === wantGlm) : [];
      return '<option value="">폴더 기본값</option>'
        + groups.filter(g => g.options.length).map(g => `<optgroup label="${esc(g.label)}">${g.options.map(o => `<option value="${esc(o.id)}"${o.locked ? ' disabled' : ''}>${esc(o.label)}${o.missing ? ' (목록에 없음)' : ''}</option>`).join('')}</optgroup>`).join('');
    };
    const part = (key, label) => `<fieldset class="ro-p"><legend>참가자 ${label}</legend>
<label class="field"><span>이름</span><input type="text" class="ro-name" data-p="${key}" value="${label}" maxlength="20"></label>
<label class="field"><span>폴더</span><select class="ro-project" data-p="${key}" aria-label="참가자 ${label} 폴더">${folderOpts(defPid)}</select></label>
<label class="field"><span>모델</span><select class="ro-model" data-p="${key}" aria-label="참가자 ${label} 모델">${modelOpts(defPid)}</select></label>
<label class="field"><span>세션</span><select class="ro-session" data-p="${key}" aria-label="참가자 ${label} 세션"><option value="">새 세션</option><option value="" disabled>불러오는 중…</option></select></label>
<label class="ro-fork" data-p="${key}" hidden><input type="checkbox" class="ro-forkbox" data-p="${key}" checked><span>원본 대화는 그대로 두고 복사본으로 참가 (권장)</span></label>
<p class="ro-fork-warn" data-p="${key}" hidden>원본 대화에 방의 발언이 이어 쓰입니다. 그 대화가 다른 곳에서 열려 있으면 닫고 시작하세요.</p>
<p class="ro-sess-err" data-p="${key}" hidden></p>
<label class="field"><span>역할 (선택)</span><input type="text" class="ro-role" data-p="${key}" placeholder="예: 해결안을 내는 쪽 / 반례를 찾는 쪽"></label>
</fieldset>`;
    /** 참가자 세션 목록: 그 폴더의 지난 대화(최근 순, 최대 50개)를 기존 historyList로 불러온다.
     *  폴더를 빠르게 바꾸면 늦게 온 옛 응답이 새 목록을 덮어쓰지 않게 차례 번호로 가린다. */
    const loadSessions = async (root, key, pid) => {
      const sel = $(`.ro-session[data-p="${key}"]`, root);
      const errEl = $(`.ro-sess-err[data-p="${key}"]`, root);
      const n = ++sessLoadN[key];
      sel.innerHTML = '<option value="">새 세션</option><option value="" disabled>불러오는 중…</option>';
      errEl.textContent = '';
      errEl.hidden = true;
      let r = null;
      try { r = await api.historyList(pid, { limit: 50 }); }
      catch (e) { r = { ok: false, error: deps.errMsg(e) }; }
      if (n !== sessLoadN[key]) return; // 이미 다음 불러오기가 시작됐다
      if (!r || !r.ok) { // 실패하면 "새 세션"만 남기고 한 줄 오류
        sel.innerHTML = '<option value="">새 세션</option>';
        errEl.textContent = (r && r.error) || '지난 대화를 불러오지 못했습니다';
        errEl.hidden = false;
        return;
      }
      const now = Date.now();
      const opts = (Array.isArray(r.sessions) ? r.sessions : [])
        .map(s => `<option value="${esc(s.id)}">${esc(clip(s.title || '(제목 없음)', 60))} · ${esc(window.FMT ? FMT.relTime(s.updatedAt, now) : '')}</option>`).join('');
      sel.innerHTML = `<option value="">새 세션</option>${opts}`;
    };
    openDlg(`<form class="dlg-body" id="room-open" autocomplete="off">
<div class="dlg-head"><h2>대화방 열기</h2><button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button></div>
<p class="muted">문제 하나를 적으면 두 참가자가 번갈아 발언하며 함께 해결합니다. 지켜보다가 한마디 끼어들 수 있습니다.</p>
<label class="field"><span>문제 (필수)</span><textarea id="ro-problem" rows="4" placeholder="무엇을 해결할지 적으세요 — Ctrl+Enter로 시작"></textarea></label>
<div class="ro-grid">${part('a', 'A')}${part('b', 'B')}</div>
<label class="field"><span>왕복 상한 (1–30, 기본 8)</span><input type="number" id="ro-rounds" min="1" max="30" step="1" value="8" inputmode="numeric" class="ro-rounds"></label>
<p class="form-err" hidden></p>
<div class="actions"><span class="grow"></span><button type="button" class="btn" data-act="close">취소</button><button type="submit" class="btn primary">시작</button></div>
</form>`, root => {
      const ta = $('#ro-problem', root);
      ta.focus();
      ta.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); root.requestSubmit(); }
      });
      root.addEventListener('click', e => { if (e.target.closest('[data-act="close"]')) closeDlg(); });
      for (const key of ['a', 'b']) {
        const projSel = $(`.ro-project[data-p="${key}"]`, root);
        const modelSel = $(`.ro-model[data-p="${key}"]`, root);
        const sessSel = $(`.ro-session[data-p="${key}"]`, root);
        const forkRow = $(`.ro-fork[data-p="${key}"]`, root);
        const forkBox = $(`.ro-forkbox[data-p="${key}"]`, root);
        const warnEl = $(`.ro-fork-warn[data-p="${key}"]`, root);
        const syncForkUi = () => {
          forkRow.hidden = !sessSel.value;
          warnEl.hidden = !sessSel.value || forkBox.checked;
        };
        projSel.addEventListener('change', () => { // 폴더를 바꾸면 모델 목록과 지난 대화 목록을 다시 채운다
          modelSel.innerHTML = modelOpts(projSel.value);
          sessSel.value = '';
          syncForkUi();
          loadSessions(root, key, projSel.value);
        });
        sessSel.addEventListener('change', syncForkUi);
        forkBox.addEventListener('change', syncForkUi);
        loadSessions(root, key, projSel.value);
      }
      root.addEventListener('submit', async e => {
        e.preventDefault();
        const form = {
          projectId: defPid,
          problem: ta.value,
          rounds: Number.parseInt($('#ro-rounds', root).value, 10),
          participants: ['a', 'b'].map(k => ({
            key: k,
            name: $(`.ro-name[data-p="${k}"]`, root).value.trim(),
            projectId: $(`.ro-project[data-p="${k}"]`, root).value,
            model: $(`.ro-model[data-p="${k}"]`, root).value,
            role: $(`.ro-role[data-p="${k}"]`, root).value.trim(),
            resume: $(`.ro-session[data-p="${k}"]`, root).value,
            fork: $(`.ro-forkbox[data-p="${k}"]`, root).checked,
          })),
        };
        const v = ROOMVIEW.validateRoomForm(form);
        if (!v.ok) { showErr(root, v.error); return; }
        const req = ROOMVIEW.buildRoomRequest(form);
        const btn = $('button[type="submit"]', root);
        btn.disabled = true;
        let r;
        try { r = await api.roomOpen(req); }
        catch (er) { btn.disabled = false; showErr(root, deps.errMsg(er)); return; }
        btn.disabled = false;
        if (!r || !r.ok) { showErr(root, (r && r.error) || '대화방을 열지 못했습니다'); return; }
        closeDlg();
        if (r.room && !rooms.has(r.room)) {
          const snap = r.snapshot || { room: r.room, projectId: req.projectId, title: '', problem: req.problem, state: 'opening', reason: null, turn: null, round: 0, maxRounds: req.maxRounds, createdAt: 0, participants: [], messages: [], pending: [] };
          createView(project, snap);
          deps.onSession(r.room);
        }
      });
    });
  }

  // ── 방 화면 만들기
  const VIEW_HTML = `
<div class="room-head">
  <span class="room-title"></span>
  <span class="room-badge a"><i class="rb-live" aria-hidden="true"></i><b class="rb-name"></b><span class="rb-mark" aria-hidden="true"></span><span class="rb-model"></span></span>
  <span class="room-badge b"><i class="rb-live" aria-hidden="true"></i><b class="rb-name"></b><span class="rb-mark" aria-hidden="true"></span><span class="rb-model"></span></span>
  <span class="room-status muted"></span>
  <span class="room-round"></span>
  <span class="grow"></span>
  <button type="button" class="btn sm room-pause">일시정지</button>
  <button type="button" class="btn sm room-resume" hidden>재개</button>
  <button type="button" class="btn sm danger room-stop">중지</button>
  <button type="button" class="btn ghost sm room-copy">결론 복사</button>
</div>
<details class="room-problem"><summary></summary><div class="md rp-md"></div></details>
<div class="room-list" role="log" aria-live="polite"></div>
<div class="room-pend"></div>
<div class="room-bottom">
  <div class="room-inputrow">
    <textarea class="room-ta" rows="1" placeholder="방에 한마디…" aria-label="방에 한마디 보내기"></textarea>
    <button type="button" class="btn primary room-send">보내기</button>
  </div>
</div>`;

  function createView(project, snapshot) {
    const root = el('div', 'room');
    root.dataset.room = snapshot.room;
    root.hidden = true;
    $('#ws-body').appendChild(root);
    root.innerHTML = VIEW_HTML;
    const v = {
      id: snapshot.room,
      projectId: snapshot.projectId || (project && project.id) || '',
      project: project || null, deleted: false,
      el: root,
      titleEl: $('.room-title', root), badgeA: $('.room-badge.a', root), badgeB: $('.room-badge.b', root),
      statusEl: $('.room-status', root), roundEl: $('.room-round', root),
      pauseBtn: $('.room-pause', root), resumeBtn: $('.room-resume', root), stopBtn: $('.room-stop', root), copyBtn: $('.room-copy', root),
      probEl: $('.room-problem', root), probSum: $('.room-problem > summary', root), probMd: $('.rp-md', root),
      list: $('.room-list', root), pendBox: $('.room-pend', root), ta: $('.room-ta', root), sendBtn: $('.room-send', root),
      snap: snapshot, streams: { a: null, b: null }, endEl: null,
    };
    wire(v);
    rooms.set(v.id, v);
    paintSnapshot(v);
    return v;
  }

  // ── 머리줄·문제 카드
  /** 참가자 폴더의 표시 이름(프로젝트 목록에서). 못 찾으면 id 그대로. */
  const projectNameOf = pid => {
    const p = (deps.projects() || []).find(x => x && x.id === pid);
    return p ? (p.name || pid) : pid;
  };
  function renderHead(v) {
    const s = v.snap;
    v.titleEl.textContent = s.title || clip(s.problem, 24) || '대화방';
    v.titleEl.title = s.title || s.problem || '';
    for (const [k, badge] of [['a', v.badgeA], ['b', v.badgeB]]) {
      badge.classList.toggle('on', s.state === 'running' && s.turn === k);
      const p = (Array.isArray(s.participants) ? s.participants : []).find(x => x && x.key === k) || {};
      const b = ROOMVIEW.participantBadge(p, s.projectId, projectNameOf(p.projectId));
      $('.rb-name', badge).textContent = b.label;
      $('.rb-mark', badge).textContent = b.mark; // 이어받은 참가자 표식(↪)
      badge.title = b.tooltip; // 이어받은 대화 제목·다른 폴더 이름
      $('.rb-model', badge).textContent = window.FMT ? FMT.shortModel(p.model || '') : (p.model || '');
    }
    v.statusEl.textContent = ROOMVIEW.roomStatusText(s);
    v.roundEl.textContent = Number.isFinite(s.round) && Number.isFinite(s.maxRounds) ? `${s.round} / ${s.maxRounds}` : '';
    const c = ROOMVIEW.roomControls(s);
    v.pauseBtn.hidden = !c.canPause;
    v.resumeBtn.hidden = !c.canResume;
    v.stopBtn.disabled = !c.canStop;
    v.copyBtn.disabled = !c.canCopy;
    v.ta.disabled = !c.canSend;
    v.sendBtn.disabled = !c.canSend;
    if (deps.onState) deps.onState();
  }
  function paintProblem(v) {
    const text = String(v.snap.problem || '');
    v.probEl.open = text.length <= PROBLEM_OPEN;
    v.probSum.textContent = `문제 — ${clip(text, 80) || '(없음)'}`;
    v.probMd.innerHTML = md(text);
  }

  // ── 타임라인
  const nearBottom = v => v.list.scrollHeight - v.list.scrollTop - v.list.clientHeight < NEAR_BOTTOM;
  const scrollEnd = v => { v.list.scrollTop = v.list.scrollHeight; };
  function append(v, node) {
    const stick = nearBottom(v);
    v.list.appendChild(node);
    if (stick) scrollEnd(v);
  }
  function msgNode(v, m) {
    if (m.from === 'user') {
      const d = el('div', 'rmsg user');
      const b = el('div', 'bubble');
      b.textContent = m.text || '';
      d.appendChild(b);
      return d;
    }
    const d = el('div', `rmsg ${m.from === 'b' ? 'b' : 'a'}`);
    const head = el('div', 'rm-head');
    const name = el('b', 'rm-name');
    name.textContent = ROOMVIEW.participantName(v.snap, m.from);
    head.appendChild(name);
    if (Number.isFinite(m.round)) {
      const r = el('span', 'rm-round');
      r.textContent = `${m.round}라운드`;
      head.appendChild(r);
    }
    if (m.agree) {
      const a = el('span', 'rm-agree');
      a.textContent = '✓ 합의';
      head.appendChild(a);
    }
    const b = el('div', 'bubble md');
    b.innerHTML = md(ROOMVIEW.stripAgreeMark(m.text || ''));
    d.append(head, b);
    return d;
  }
  function addEndLine(v) {
    if (v.endEl) v.endEl.remove();
    const d = el('div', 'hist-sep');
    const s = el('span', '');
    s.textContent = ROOMVIEW.roomStatusText(v.snap) || '끝남';
    d.appendChild(s);
    append(v, d);
    v.endEl = d;
  }

  // ── 스트리밍: 참가자별 "작성 중" 말풍선. delta로 쌓고 message가 오면 완성본으로 바꾼다
  function ensureStream(v, from) {
    if (v.streams[from]) return v.streams[from];
    const d = el('div', `rmsg ${from} stream`);
    d.innerHTML = '<div class="rm-head"><b class="rm-name"></b><span class="rm-round">작성 중…</span></div><div class="bubble md stream"></div><div class="rm-acts"></div>';
    $('.rm-name', d).textContent = ROOMVIEW.participantName(v.snap, from);
    v.list.appendChild(d);
    if (nearBottom(v)) scrollEnd(v);
    v.streams[from] = { buf: '', el: $('.bubble', d), node: d, acts: $('.rm-acts', d), raf: 0 };
    return v.streams[from];
  }
  function paintStream(v, s) {
    if (s.raf) return;
    s.raf = requestAnimationFrame(() => {
      s.raf = 0;
      s.el.innerHTML = md(s.buf);
      if (nearBottom(v)) scrollEnd(v);
    });
  }
  function onDelta(v, ev) {
    if (ev.from !== 'a' && ev.from !== 'b') return;
    const s = ensureStream(v, ev.from);
    s.buf += ev.text || '';
    paintStream(v, s);
  }
  function onActivity(v, ev) {
    if (ev.from !== 'a' && ev.from !== 'b') return;
    const s = ensureStream(v, ev.from);
    const line = el('div', 'rm-act');
    line.textContent = clip(ev.text || '', 120);
    s.acts.appendChild(line);
    while (s.acts.children.length > 3) s.acts.firstChild.remove();
    if (nearBottom(v)) scrollEnd(v);
  }
  function settleStream(v, from) {
    const s = v.streams[from];
    if (!s) return;
    if (s.raf) cancelAnimationFrame(s.raf);
    s.node.remove();
    v.streams[from] = null;
  }

  // ── 권한 카드(타임라인 아래 고정 영역)
  function addRequestCard(v, req) {
    for (const c of [...v.pendBox.children]) if (c.dataset.req === req.requestId) c.remove(); // 같은 요청은 덮어 쓴다
    const card = el('div', 'card perm');
    card.dataset.req = req.requestId;
    card.innerHTML = `
<div class="card-title"><b class="ct-tool"></b><span class="ct-sum"></span></div>
<div class="card-actions">
<button type="button" class="btn sm primary" data-a="allow">허용</button>
${req.canAlways ? '<button type="button" class="btn sm" data-a="always">항상 허용</button>' : ''}
<button type="button" class="btn sm" data-a="deny">거부</button>
</div>`;
    $('.ct-tool', card).textContent = `${ROOMVIEW.participantName(v.snap, req.from)} · ${req.tool || '도구'} 승인 요청`;
    $('.ct-sum', card).textContent = req.summary || '';
    card.addEventListener('click', e => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'allow') respond(v, req.requestId, { allow: true });
      else if (b.dataset.a === 'always') respond(v, req.requestId, { allow: true, always: true });
      else if (b.dataset.a === 'deny') respond(v, req.requestId, { allow: false });
    });
    v.pendBox.appendChild(card);
  }
  function respond(v, requestId, answer) {
    if (hasApi('roomRespond')) api.roomRespond({ room: v.id, requestId, ...answer }).catch(() => {});
  }

  // ── 이벤트 적용(스냅숏 갱신은 ROOMVIEW.applyRoomEvent 단일 진입점)
  function onMessage(v, ev) {
    const next = ROOMVIEW.applyRoomEvent(v.snap, ev);
    if (next === v.snap) return; // 중복 seq
    v.snap = next;
    if (ev.from === 'a' || ev.from === 'b') settleStream(v, ev.from);
    append(v, msgNode(v, { from: ev.from, text: ev.text, round: ev.round, agree: !!ev.agree }));
    renderHead(v);
  }
  function onState(v, ev) {
    const next = ROOMVIEW.applyRoomEvent(v.snap, ev);
    if (next !== v.snap) v.snap = next;
    renderHead(v);
    for (const k of ['a', 'b']) if (k !== v.snap.turn) settleStream(v, k); // 턴이 넘어가면 임시 글은 치운다(발언 중인 쪽은 pause 등 state 이벤트에도 유지)
    if (v.snap.state === 'done') addEndLine(v);
    else if (v.endEl) { v.endEl.remove(); v.endEl = null; }
  }
  function onRequest(v, ev) {
    const next = ROOMVIEW.applyRoomEvent(v.snap, ev);
    if (next === v.snap) return;
    v.snap = next;
    addRequestCard(v, ev);
    renderHead(v);
  }
  function onRequestDone(v, ev) {
    const next = ROOMVIEW.applyRoomEvent(v.snap, ev);
    if (next === v.snap) return;
    v.snap = next;
    for (const c of [...v.pendBox.children]) if (c.dataset.req === ev.requestId) c.remove();
    renderHead(v);
  }
  function onError(v, ev) {
    const d = el('div', 'room-err');
    d.textContent = clip(ev.message || '오류', 300);
    append(v, d);
  }
  function onClosedEv(v) {
    v.snap = ROOMVIEW.applyRoomEvent(v.snap, { type: 'closed' });
    for (const k of ['a', 'b']) settleStream(v, k);
    renderHead(v);
  }
  function resync(v, snapshot) {
    v.snap = snapshot;
    paintSnapshot(v);
  }

  /** 스냅숏 하나로 방 화면을 처음부터 그린다(열기·복원·opened 재수신) */
  function paintSnapshot(v) {
    for (const k of ['a', 'b']) settleStream(v, k);
    v.list.replaceChildren();
    v.pendBox.replaceChildren();
    v.endEl = null;
    for (const m of (Array.isArray(v.snap.messages) ? v.snap.messages : [])) v.list.appendChild(msgNode(v, m));
    for (const req of (Array.isArray(v.snap.pending) ? v.snap.pending : [])) if (req && req.requestId) addRequestCard(v, req);
    paintProblem(v);
    renderHead(v);
    if (v.snap.state === 'done') addEndLine(v);
    requestAnimationFrame(() => scrollEnd(v));
  }

  // ── 입력·버튼
  function autosize(v) {
    v.ta.style.height = 'auto';
    const max = Math.max(80, Math.round(v.el.clientHeight * 0.4));
    const need = v.ta.scrollHeight + 2;
    v.ta.style.height = `${Math.min(need, max)}px`;
    v.ta.style.overflowY = need > max ? 'auto' : 'hidden';
  }
  async function send(v) {
    if (v.ta.disabled) return;
    const text = v.ta.value.replace(/\s+$/, '');
    if (!text.trim()) return;
    const r = await safe(() => api.roomSend({ room: v.id, text }));
    if (!r || !r.ok) { deps.toast((r && r.error) || '보내지 못했습니다', 'err'); return; }
    v.ta.value = '';
    autosize(v);
  }
  function wire(v) {
    v.ta.addEventListener('input', () => autosize(v));
    v.ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(v); }
    });
    v.sendBtn.addEventListener('click', () => send(v));
    v.pauseBtn.addEventListener('click', () => safe(() => api.roomPause({ room: v.id })));
    v.resumeBtn.addEventListener('click', () => safe(() => api.roomResume({ room: v.id })));
    v.stopBtn.addEventListener('click', () => safe(() => api.roomStop({ room: v.id })));
    v.copyBtn.addEventListener('click', () => {
      const text = ROOMVIEW.conclusionText(v.snap);
      if (!text) { deps.toast('복사할 발언이 없습니다', 'warn'); return; }
      navigator.clipboard.writeText(text).then(() => deps.toast('결론을 복사했습니다')).catch(() => {});
    });
  }

  // ── 이벤트 배분
  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    const v = rooms.get(ev.room);
    if (v) {
      switch (ev.type) {
        case 'opened': if (ev.snapshot && ev.snapshot.room) resync(v, ev.snapshot); break;
        case 'state': onState(v, ev); break;
        case 'message': onMessage(v, ev); break;
        case 'delta': onDelta(v, ev); break;
        case 'activity': onActivity(v, ev); break;
        case 'request': onRequest(v, ev); break;
        case 'request-done': onRequestDone(v, ev); break;
        case 'error': onError(v, ev); break;
        case 'closed': onClosedEv(v); break;
        default: break; // 모르는 type은 조용히 무시
      }
      return;
    }
    // 모르는 방: opened면 뷰를 만들고(창 새로고침 뒤 복원 등), 그 밖은 무시한다
    if (ev.type === 'opened' && ev.snapshot && ev.snapshot.room) {
      const p = deps.projects().find(x => x.id === ev.snapshot.projectId) || null;
      createView(p, ev.snapshot);
      deps.onSession(ev.snapshot.room);
    }
  }

  // ── 공개 API
  async function close(id) {
    const v = rooms.get(id);
    if (!v) return true;
    const s = v.snap.state;
    if ((s === 'running' || s === 'paused') && !await askConfirm('대화방을 닫으면 두 참가자 세션이 끝납니다. 닫을까요?')) return false;
    if (!rooms.has(id)) return true; // 묻는 사이 이미 닫혔다
    if (hasApi('roomClose')) { try { await api.roomClose({ room: id }); } catch { /* 이미 닫힘 */ } }
    discard(id);
    return true;
  }
  function discard(id) {
    const v = rooms.get(id);
    if (!v) return;
    for (const k of ['a', 'b']) if (v.streams[k] && v.streams[k].raf) cancelAnimationFrame(v.streams[k].raf);
    v.el.remove();
    rooms.delete(id);
    deps.onClosed(id);
  }
  /** 창 새로고침 대비: 이미 있는 방을 모두 뷰로 만든다 */
  async function restore() {
    if (!canRoom() || !hasApi('roomList')) return;
    let r;
    try { r = await api.roomList(); } catch { return; }
    const list = r && r.ok && Array.isArray(r.rooms) ? r.rooms : [];
    for (const s of list) {
      if (!s || !s.room || rooms.has(s.room)) continue;
      const p = deps.projects().find(x => x.id === s.projectId) || null;
      createView(p, s);
      deps.onSession(s.room);
    }
  }
  /** 프로젝트 목록이 바뀌면 열린 방의 project 객체를 갈아 끼운다(참가자 표시는 스냅숏 값이라 영향 없음) */
  function syncProjects(projects) {
    const list = Array.isArray(projects) ? projects : [];
    for (const v of rooms.values()) {
      const p = list.find(x => x && x.id === v.projectId);
      if (p) { v.project = p; v.deleted = false; } else v.deleted = true;
    }
  }
  const show = id => { for (const v of rooms.values()) v.el.hidden = v.id !== id; };
  const info = v => ({
    id: v.id, projectId: v.projectId,
    title: v.snap.title || clip(v.snap.problem, 20) || '대화방',
    state: v.snap.state, reason: v.snap.reason, turn: v.snap.turn,
    busy: v.snap.state === 'running',
    pending: (Array.isArray(v.snap.pending) ? v.snap.pending : []).length,
  });
  /** 활성 방(화면에 보이는 것)의 입력창 커서 자리에 텍스트를 끼워 넣는다. 없으면 false */
  function insertToActive(text) {
    const s = String(text ?? '');
    if (!s) return false;
    const v = [...rooms.values()].find(x => !x.el.hidden && !x.ta.disabled);
    if (!v) return false;
    const start = v.ta.selectionStart == null ? v.ta.value.length : v.ta.selectionStart;
    const end = v.ta.selectionEnd == null ? start : v.ta.selectionEnd;
    v.ta.value = v.ta.value.slice(0, start) + s + v.ta.value.slice(end);
    v.ta.selectionStart = v.ta.selectionEnd = start + s.length;
    autosize(v);
    v.ta.focus();
    return true;
  }
  function init(d) {
    deps = d;
    if (hasApi('onRoomEvent')) api.onRoomEvent(onEvent);
  }
  const titleOf = id => { const v = rooms.get(id); return v ? info(v).title : ''; };
  const projectOf = id => { const v = rooms.get(id); return v ? v.projectId : null; };
  return { init, restore, open, close, show, views: () => [...rooms.values()].map(info), has: id => rooms.has(id), projectOf, titleOf, syncProjects, insertToActive, count: () => rooms.size };
})();
