'use strict';
/* global api, PlannerView */
// 우측 패널 플래너(일정·메모). 데이터와 저장은 메인 프로세스(src/core/planner.js, <런처홈>/planner.json)에 있고
// preload API로 주고받는다:
//   api.plannerGet() → { ok, state: { tasks, memos } }  — 항목 형식은 core/planner.js normTask/normMemo와 같다
//     할 일 { id, scope('global'|프로젝트 id), title, notes, due, remind, done, doneAt, createdAt, updatedAt, notified }
//     메모 { id, scope, text, pinned, createdAt, updatedAt }
//   api.plannerApply(op, ...args) → { ok, state } — op는 core 함수 이름과 같다:
//     addTask(input) · updateTask(id, patch) · toggleTask(id) [완료 뒤집기] · removeTask(id)
//     addMemo(input) [빈 text면 실패] · updateMemo(id, patch) [patch.text가 빈 문자열이면 무시] · removeMemo(id)
//   api.onPlannerChanged(state => void) · api.onPlannerFocusTask(taskId => void)
//   api.calendarStatus() → { configured, fetchedAt(ISO|null), error } · calendarSetUrl(url|null) → { ok, error? }
//   api.calendarEvents({from,to}) → { ok, events: [{uid, summary, start·end: ISO, allDay}], fetchedAt(ISO|null), error }
//   api.calendarRefresh() → calendarEvents와 같은 형식
//   api.calendarAddTask(taskId) → { ok, summary?, error? } — 헤드리스 claude가 일정을 만든다(수십 초 걸림)
// 파싱·묶음 같은 순수 로직은 lib/planner-view.js(PlannerView). 사용자 문자열은 escapeHtml로만 innerHTML에 넣는다.
window.Planner = (() => {
  const $ = (s, r) => (r || st.root).querySelector(s);
  const $$ = (s, r) => [...(r || st.root).querySelectorAll(s)];
  const esc = s => PlannerView.escapeHtml(s);
  const LS = { tab: 'planner.tab', scope: 'planner.scope', calOpen: 'planner.calOpen', doneOpen: 'planner.doneOpen' };
  const STAT_TXT = { idle: '', typing: '…', saving: '저장 중…', saved: '저장됨' };
  const CAL_AUTO_MS = 10 * 60 * 1000; // 캘린더 자동 갱신 주기

  const st = {
    mounted: false, root: null, api: null, curFn: null, project: null, insertToChat: null,
    scope: 'global', tab: 'tasks', na: false, loadErr: '',
    tasks: [], memos: [],
    editingTaskId: null, doneOpen: false, menuEl: null, menuId: null,
    editingMemoId: null, memoDraft: '', memoBase: '', memoStat: 'idle', memoTimer: 0, search: '',
    cal: { supported: true, connected: false, lastRefresh: 0, lastSync: 0, error: '', events: [], fetching: false },
    calAddId: null, // 구글 캘린더 등록이 진행 중인 할 일 id(동시에 하나만)
    calTimer: 0, toastTimer: 0, docClick: null, docKey: null, unsubChanged: null, unsubFocus: null,
  };
  const qaManual = { date: false, time: false }; // 사용자가 직접 날짜·시간 칸을 고쳤으면 미리 채우기를 덮어쓰지 않는다

  // ── 공통 도구
  const has = n => !!(st.api && typeof st.api[n] === 'function');
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 저장 거부 */ } };
  const errText = e => String((e && e.message) || e || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const normProj = p => (p && typeof p === 'object' && p.id ? { id: String(p.id), name: String(p.name || p.id), path: p.path || '', remote: !!p.remote } : null);
  const cur = () => (st.curFn ? normProj(st.curFn()) : st.project);
  const pad2 = n => String(n).padStart(2, '0');
  const localDayKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fmtClock = ts => { const d = new Date(ts); return Number.isFinite(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ''; };
  const relTime = ts => (window.FMT ? String(FMT.relTime(ts, Date.now())) : (ts ? fmtClock(ts) : ''));
  /** 캘린더 응답의 시각 필드는 밀리초 숫자 또는 ISO 문자열(fetchedAt) — 둘 다 받아 밀리초로. 못 읽으면 0 */
  const tsOfField = v => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const p = Date.parse(String(v ?? ''));
    return Number.isFinite(p) ? p : 0;
  };

  function toast(text, level) {
    const t = $('.pl-toast');
    if (!t) return;
    t.textContent = text;
    t.className = `pl-toast ${level || ''}`.trim();
    t.hidden = false;
    clearTimeout(st.toastTimer);
    st.toastTimer = setTimeout(() => { t.hidden = true; }, level === 'err' ? 6000 : 3000);
  }

  async function call(name, ...args) {
    if (!has(name)) return null;
    try { return await st.api[name](...args); } catch (e) { toast(errText(e), 'err'); return null; }
  }

  /** 응답에서 {tasks, memos} 상태를 꺼낸다(state 없이 바로 배열을 주는 형태도 받는다) */
  function stateOf(r) {
    if (!r || typeof r !== 'object') return null;
    if (r.state && typeof r.state === 'object' && !Array.isArray(r.state)) return r.state;
    if (Array.isArray(r.tasks) || Array.isArray(r.memos)) return { tasks: r.tasks || [], memos: r.memos || [] };
    return null;
  }
  /** 구글 캘린더 등록 부기 정리. eventId가 없으면 null(core normGcal과 같은 규칙) */
  const normGcal = g => (g && typeof g === 'object' && typeof g.eventId === 'string' && g.eventId.trim()
    ? { eventId: g.eventId.trim(), htmlLink: typeof g.htmlLink === 'string' ? g.htmlLink : '' }
    : null);
  const normTasks = list => (Array.isArray(list) ? list : []).filter(t => t && typeof t === 'object' && t.id != null).map(t => ({
    ...t, id: String(t.id),
    scope: typeof t.scope === 'string' && t.scope ? t.scope : 'global',
    title: typeof t.title === 'string' ? t.title : '',
    notes: typeof t.notes === 'string' ? t.notes : '',
    due: typeof t.due === 'string' && t.due ? t.due : null,
    done: !!t.done, remind: !!t.remind, gcal: normGcal(t.gcal),
  }));
  const normMemos = list => (Array.isArray(list) ? list : []).filter(m => m && typeof m === 'object' && m.id != null).map(m => ({
    ...m, id: String(m.id),
    scope: typeof m.scope === 'string' && m.scope ? m.scope : 'global',
    text: typeof m.text === 'string' ? m.text : '',
    pinned: !!m.pinned,
    updatedAt: (() => { const t = Date.parse(m.updatedAt); return Number.isFinite(t) ? t : 0; })(),
  }));

  function adoptState(s) {
    st.tasks = normTasks(s && s.tasks);
    st.memos = normMemos(s && s.memos);
    if (st.editingTaskId && !st.tasks.some(t => t.id === st.editingTaskId)) st.editingTaskId = null;
    renderGroups();
    renderMemoList();
    renderMemoEditor();
  }

  async function apply(op, ...args) {
    if (!has('plannerApply')) { toast('이 앱 버전에서는 플래너를 고칠 수 없습니다', 'warn'); return null; }
    const r = await call('plannerApply', op, ...args);
    if (!r) return null;
    if (r.ok === false) { toast(r.error || '저장하지 못했습니다', 'err'); return r; }
    const s = stateOf(r);
    if (s) adoptState(s);
    return r;
  }

  async function load() {
    if (!has('plannerGet')) { st.na = true; renderChrome(); return; }
    const r = await call('plannerGet');
    if (!r) st.loadErr = '플래너 데이터를 읽지 못했습니다';
    else if (r.ok === false) st.loadErr = r.error || '플래너 데이터를 읽지 못했습니다';
    else {
      const s = stateOf(r);
      if (s) { st.loadErr = ''; adoptState(s); return; }
      st.loadErr = '플래너 데이터 형식이 올바르지 않습니다';
    }
    renderGroups();
    renderMemoList();
    renderMemoEditor(true);
  }

  // ── 상단 탭(범위·기능)
  function renderChrome() {
    if (!st.root) return;
    const p = cur();
    if (st.scope === 'project' && !p) { st.scope = 'global'; lsSet(LS.scope, 'global'); }
    const g = $('.pl-scope[data-scope="global"]');
    const f = $('.pl-scope[data-scope="project"]');
    f.textContent = p ? p.name : '이 폴더';
    f.disabled = !p;
    f.title = p ? `이 폴더 (${p.name})` : '열린 폴더가 없습니다';
    g.classList.toggle('on', st.scope === 'global');
    f.classList.toggle('on', st.scope === 'project');
    g.setAttribute('aria-selected', String(st.scope === 'global'));
    f.setAttribute('aria-selected', String(st.scope === 'project'));
    $$('.pl-ftab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.ftab === st.tab)));
    const na = $('.pl-na');
    na.hidden = !st.na;
    if (st.na) na.textContent = '이 앱 버전에서는 플래너를 쓸 수 없습니다 (앱 업데이트 필요)';
    $('.pl-tasks').hidden = st.na || st.tab !== 'tasks';
    $('.pl-memos').hidden = st.na || st.tab !== 'memos';
  }

  function setScope(scope) {
    if (scope !== 'project' && scope !== 'global') scope = 'global';
    if (scope === 'project' && !cur()) return;
    if (st.scope === scope) return;
    st.scope = scope;
    lsSet(LS.scope, scope);
    closeMenu();
    st.editingTaskId = null;
    if (st.tab === 'memos') {
      flushMemo();
      const p = cur();
      const m = st.memos.find(x => x.id === st.editingMemoId);
      const visible = m && (scope === 'global' ? m.scope === 'global' : (m.scope === 'global' || m.scope === (p && p.id)));
      if (!visible) { st.editingMemoId = null; st.memoDraft = ''; st.memoBase = ''; }
      renderMemoList();
      renderMemoEditor(true);
    }
    renderChrome();
    renderGroups();
  }

  function setTab(tab) {
    if (tab !== 'tasks' && tab !== 'memos') tab = 'tasks';
    if (st.tab === tab) return;
    if (st.tab === 'memos') flushMemo();
    closeMenu();
    st.editingTaskId = null;
    st.tab = tab;
    lsSet(LS.tab, tab);
    renderChrome();
    if (tab === 'memos') { renderMemoList(); renderMemoEditor(); return; }
    renderGroups();
    if (st.cal.connected && Date.now() - (st.cal.lastSync || 0) > CAL_AUTO_MS) calRefreshNow();
  }

  // ── 일정 탭: 할 일 목록
  function itemHTML(g, it) {
    if (it.kind === 'event') {
      return `<div class="pl-item event" data-kind="event">`
        + `<span class="pl-ev-ico" title="캘린더 일정(읽기 전용)">▦</span>`
        + `<span class="pl-title" title="${esc(it.title)}">${esc(it.title)}</span>`
        + `<span class="pl-due">${esc(PlannerView.formatDue(it.start, new Date()))}</span></div>`;
    }
    if (st.editingTaskId === it.id) return editFormHTML(it);
    const icons = `${it.notes ? `<i class="pl-ico" title="메모 있음">▤</i>` : ''}${it.remind ? `<i class="pl-ico" title="알림">⏰</i>` : ''}${it.gcal ? `<i class="pl-ico" title="구글 캘린더에 등록됨">📅</i>` : ''}`;
    const badge = st.scope === 'project' && it.scope === 'global' ? '<span class="pl-badge">전역</span>' : '';
    const busy = it.id === st.calAddId ? '<span class="pl-busy" title="구글 캘린더에 등록 중"><span class="pl-spin" aria-hidden="true"></span>등록 중…</span>' : '';
    return `<div class="pl-item${it.done ? ' done' : ''}${g.key === 'overdue' && !it.done ? ' over' : ''}" data-id="${esc(it.id)}" data-kind="task">`
      + `<input type="checkbox" class="pl-chk"${it.done ? ' checked' : ''} aria-label="완료">`
      + `<span class="pl-title" title="${esc(it.title)}">${esc(it.title)}</span>`
      + badge + icons
      + `<span class="pl-due">${esc(PlannerView.formatDue(it.due, new Date()))}</span>`
      + busy
      + `<button type="button" class="pl-more" data-menu="${esc(it.id)}" aria-label="항목 메뉴" title="항목 메뉴">⋯</button>`
      + `</div>`;
  }

  function editFormHTML(t) {
    const sd = PlannerView.splitDue(t.due);
    const p = cur();
    const scopeOpts = '<option value="global">전역</option>'
      + (p ? `<option value="${esc(p.id)}"${t.scope === p.id ? ' selected' : ''}>${esc(p.name)} (이 폴더)</option>` : '');
    // 구글 캘린더: 등록했으면 열기로 대신. 등록 API가 없는 앱 버전에서는 등록됨 일정의 열기만 보여준다
    let gcalBtn = '';
    if (t.gcal) {
      gcalBtn = `<button type="button" class="btn ghost sm" data-e="opengcal" title="구글 캘린더 일정 열기">캘린더에서 열기</button>`;
    } else if (has('calendarAddTask')) {
      gcalBtn = `<button type="button" class="btn ghost sm" data-e="gcal"${t.due ? '' : ' aria-disabled="true"'}`
        + ` title="${t.due ? '구글 캘린더에 일정을 만듭니다 — Claude 구독 사용량을 조금 씁니다' : '날짜를 먼저 정하세요'}"`
        + `${st.calAddId ? ' disabled' : ''}>구글 캘린더에 등록</button>`;
    }
    return `<form class="pl-edit" data-edit="${esc(t.id)}">`
      + `<input type="text" class="pl-e-title" value="${esc(t.title)}" placeholder="제목" aria-label="제목">`
      + `<textarea class="pl-e-note" rows="2" placeholder="메모" aria-label="메모">${esc(t.notes)}</textarea>`
      + `<div class="pl-e-row">`
      + `<input type="date" class="pl-e-date" value="${esc(sd.date)}" aria-label="마감 날짜">`
      + `<input type="time" class="pl-e-time" value="${esc(sd.time)}" aria-label="마감 시간">`
      + `<label><input type="checkbox" class="pl-e-remind"${t.remind ? ' checked' : ''}>알림</label>`
      + `</div>`
      + `<select class="pl-e-scope" aria-label="범위">${scopeOpts}</select>`
      + `<div class="pl-e-btns">`
      + `<button type="submit" class="btn primary sm">저장</button>`
      + `<button type="button" class="btn ghost sm" data-e="chat">채팅에 붙이기</button>`
      + `<button type="button" class="btn ghost sm" data-e="cancel">취소</button>`
      + gcalBtn
      + `<span class="grow"></span>`
      + `<button type="button" class="btn ghost sm pl-del" data-e="del">삭제</button>`
      + `</div></form>`;
  }

  function renderGroups() {
    if (!st.root) return;
    const box = $('.pl-groups');
    if (!box) return;
    if (st.na) { box.innerHTML = ''; return; }
    if (st.loadErr) { box.innerHTML = `<p class="pl-form-err">${esc(st.loadErr)}</p>`; return; }
    const p = cur();
    // 전역 탭은 전역 할 일만, 이 폴더 탭은 폴더 + 전역 할 일을 함께(전역 항목엔 표시를 붙인다)
    const scoped = st.tasks.filter(t => (st.scope === 'global' ? t.scope === 'global' : (t.scope === 'global' || t.scope === (p && p.id))));
    const groups = PlannerView.groupTasks(scoped, st.cal.connected ? st.cal.events : [], new Date());
    if (!groups.length) { box.innerHTML = '<p class="pl-note muted">할 일이 없습니다. 위에 입력해 추가하세요</p>'; return; }
    let html = '';
    for (const g of groups) {
      if (g.key === 'done') {
        html += `<div class="pl-g-h"><button type="button" class="pl-g-toggle" data-done="1">완료 (${g.items.length})${st.doneOpen ? ' ▾' : ' ▸'}</button></div>`;
        if (st.doneOpen) html += g.items.map(it => itemHTML(g, it)).join('');
        continue;
      }
      html += `<div class="pl-g-h${g.key === 'overdue' ? ' overdue' : ''}">${esc(g.label)}</div>`;
      html += g.items.map(it => itemHTML(g, it)).join('');
    }
    box.innerHTML = html;
  }

  // ── 일정 탭: 빠른 추가
  function previewQuick() {
    const di = $('.pl-qa-date'), tmi = $('.pl-qa-time');
    const ti = $('.pl-qa-title');
    if (!ti || !di || !tmi) return;
    const pd = PlannerView.splitDue(PlannerView.parseQuickAdd(ti.value, new Date()).due || '');
    if (!qaManual.date) di.value = pd.date;
    if (!qaManual.time) tmi.value = pd.time;
  }

  async function quickAdd() {
    const ti = $('.pl-qa-title'), di = $('.pl-qa-date'), tmi = $('.pl-qa-time'), ri = $('.pl-qa-remind-chk');
    if (!ti) return;
    const parsed = PlannerView.parseQuickAdd(ti.value, new Date());
    const pd = PlannerView.splitDue(parsed.due || '');
    const date = di.value || pd.date;   // 직접 고른 값이 우선, 없으면 파싱한 값
    const time = tmi.value || pd.time;
    if (!parsed.title) { toast('제목을 입력하세요', 'warn'); ti.focus(); return; }
    const p = cur();
    const r = await apply('addTask', {
      title: parsed.title,
      notes: '',
      due: PlannerView.mergeDue(date, time),
      remind: !!(ri && ri.checked),
      scope: st.scope === 'project' && p ? p.id : 'global',
    });
    if (r && r.ok !== false) {
      ti.value = ''; di.value = ''; tmi.value = ''; if (ri) ri.checked = false;
      qaManual.date = false; qaManual.time = false;
      ti.focus();
    }
  }

  // ── 일정 탭: 항목 편집·삭제·메뉴
  function startEdit(id) {
    if (!st.tasks.some(t => t.id === id)) return;
    closeMenu();
    st.editingTaskId = id;
    renderGroups();
    const input = $('.pl-edit .pl-e-title');
    if (input) { input.focus(); input.select(); }
  }
  function endEdit() { st.editingTaskId = null; renderGroups(); }

  /** 편집 폼을 저장한다. 성공하면 true(폼을 닫는다), 제목이 비었거나 저장에 실패하면 false */
  async function saveEdit(form) {
    const id = st.editingTaskId;
    if (!id) return false;
    const title = $('.pl-e-title', form).value.trim();
    if (!title) { toast('제목을 입력하세요', 'warn'); return false; }
    const patch = {
      title,
      notes: $('.pl-e-note', form).value,
      due: PlannerView.mergeDue($('.pl-e-date', form).value, $('.pl-e-time', form).value),
      remind: $('.pl-e-remind', form).checked,
      scope: $('.pl-e-scope', form).value || 'global',
    };
    const r = await apply('updateTask', id, patch);
    if (r && r.ok !== false) { st.editingTaskId = null; renderGroups(); return true; }
    return false;
  }

  function openMenu(row) {
    if (!row || !row.dataset.id) return;
    closeMenu();
    const t = st.tasks.find(x => x.id === row.dataset.id);
    const m = document.createElement('div');
    m.className = 'pl-menu';
    for (const [act, label] of [['edit', '편집'], ['chat', '채팅에 붙이기']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.m = act;
      b.textContent = label;
      m.appendChild(b);
    }
    // 구글 캘린더: 등록했으면 열기로 대신, due가 없으면 비활성(누르면 안내), 등록 중에는 못 누른다.
    // 등록 API가 없는 앱 버전에서는 등록됨 일정의 열기만 보여준다.
    if (has('calendarAddTask') || (t && t.gcal)) {
      const gb = document.createElement('button');
      gb.type = 'button';
      if (t && t.gcal) {
        gb.dataset.m = 'opengcal';
        gb.textContent = '캘린더에서 열기';
        gb.title = '구글 캘린더 일정 열기';
      } else {
        gb.dataset.m = 'gcal';
        gb.textContent = '구글 캘린더에 등록';
        if (t && !t.due) {
          gb.setAttribute('aria-disabled', 'true'); // disabled 속성과 달리 툴팁이 보인다
          gb.title = '날짜를 먼저 정하세요';
        } else {
          gb.title = '구글 캘린더에 일정을 만듭니다 — Claude 구독 사용량을 조금 씁니다';
        }
        if (st.calAddId) gb.disabled = true;
      }
      m.appendChild(gb);
    }
    const db = document.createElement('button');
    db.type = 'button';
    db.dataset.m = 'del';
    db.textContent = '삭제';
    m.appendChild(db);
    row.appendChild(m);
    m.scrollIntoView({ block: 'nearest' }); // 목록 끝에서 메뉴가 잘리지 않게
    st.menuEl = m;
    st.menuId = row.dataset.id;
  }
  function closeMenu() {
    if (st.menuEl && st.menuEl.parentNode) st.menuEl.parentNode.removeChild(st.menuEl);
    st.menuEl = null;
    st.menuId = null;
  }

  /** 삭제처럼 되돌릴 수 없는 단추는 두 번 클릭으로 확인한다(브라우저 대화상자 금지) */
  function armDelete(btn, fn) {
    if (btn.dataset.armed === '1') {
      clearTimeout(Number(btn.dataset.t || 0));
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.orig || btn.textContent;
      btn.classList.remove('armed');
      fn();
      return;
    }
    btn.dataset.armed = '1';
    btn.dataset.orig = btn.textContent;
    btn.textContent = '삭제 확인';
    btn.classList.add('armed');
    btn.dataset.t = String(setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.orig;
      btn.classList.remove('armed');
    }, 3000));
  }

  function menuAction(act, btn) {
    const id = st.menuId;
    if (!id) return;
    if (act === 'edit') { startEdit(id); return; }
    if (act === 'gcal') { closeMenu(); addToCalendar(id); return; }
    if (act === 'opengcal') { closeMenu(); openGcal(id); return; }
    if (act === 'chat') {
      closeMenu();
      const t = st.tasks.find(x => x.id === id);
      if (t) insertChat(taskToText(t));
      return;
    }
    if (act === 'del') {
      armDelete(btn, async () => {
        closeMenu();
        if (st.editingTaskId === id) st.editingTaskId = null;
        await apply('removeTask', id);
      });
    }
  }

  function editAction(act, btn) {
    const id = st.editingTaskId;
    if (act === 'cancel') { endEdit(); return; }
    if (act === 'gcal') {
      // 폼에 넣은 마감을 그대로 등록하게 먼저 저장한다. 마감이 없으면 폼을 닫지 않고 알린다
      const form = btn.closest('form.pl-edit');
      const due = form ? PlannerView.mergeDue($('.pl-e-date', form).value, $('.pl-e-time', form).value) : null;
      const saved = st.tasks.find(x => x.id === id);
      if (!due && !(saved && saved.due)) { toast('날짜를 먼저 정하세요', 'warn'); return; }
      (form ? saveEdit(form) : Promise.resolve(true)).then(ok => { if (ok) addToCalendar(id); });
      return;
    }
    if (act === 'opengcal') { openGcal(id); return; }
    if (act === 'chat') {
      const t = st.tasks.find(x => x.id === id);
      if (t) insertChat(taskToText(t));
      return;
    }
    if (act === 'del') armDelete(btn, async () => { st.editingTaskId = null; await apply('removeTask', id); });
  }

  // ── 채팅에 붙이기
  function taskToText(t) {
    const due = t.due ? PlannerView.formatDue(t.due, new Date()) : '';
    const lines = [`- [${t.done ? 'x' : ' '}] ${t.title}${due ? ` (마감: ${due})` : ''}`];
    if (t.notes) for (const line of String(t.notes).split('\n')) lines.push(`  ${line}`);
    return lines.join('\n');
  }
  function insertChat(text) {
    const ok = typeof st.insertToChat === 'function' && st.insertToChat(text);
    if (!ok) toast('열린 채팅이 없습니다', 'warn');
  }

  // ── 구글 캘린더
  const panelVisible = () => !!(st.root && st.root.isConnected && st.root.offsetParent !== null && document.visibilityState === 'visible');

  async function calInit() {
    const det = $('.pl-cal');
    if (!det) return;
    if (!has('calendarStatus')) { st.cal.supported = false; det.hidden = true; return; }
    det.hidden = false;
    det.addEventListener('toggle', () => lsSet(LS.calOpen, det.open ? '1' : '0'));
    await calSync();
    const saved = lsGet(LS.calOpen, null); // 기본: 연결했으면 펼침, 아니면 '연결' 링크만
    det.open = saved != null ? saved === '1' : st.cal.connected;
  }

  async function calSync() {
    const r = await call('calendarStatus');
    if (r && r.ok !== false) {
      st.cal.error = typeof r.error === 'string' ? r.error : '';
      st.cal.connected = !!(r.configured ?? r.connected ?? !!r.url); // 실제 형식은 configured
      const lr = tsOfField(r.fetchedAt ?? r.lastRefresh);            // 실제 형식은 fetchedAt(ISO 문자열)
      if (lr > 0) st.cal.lastRefresh = lr;
    }
    calRender();
    if (st.cal.connected) await calEventsLoad();
  }

  async function calEventsLoad() {
    if (!st.cal.connected || st.cal.fetching || !has('calendarEvents')) return;
    st.cal.fetching = true;
    const now = new Date();
    // from·to는 로컬 날 자정 문자열 — 메인이 new Date()로 읽을 때 UTC 자정이 되어 오늘 새벽 일정이 빠지지 않게 한다
    const from = `${localDayKey(now)}T00:00`;
    const to = `${localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7))}T00:00`;
    let r = null;
    try { r = await st.api.calendarEvents({ from, to }); }
    catch (e) { st.cal.error = errText(e); }
    st.cal.fetching = false;
    if (r) {
      if (r.ok === false) st.cal.error = r.error || '캘린더 일정을 읽지 못했습니다';
      else {
        if (typeof r.error === 'string') st.cal.error = r.error;
        // 실제 형식: {uid, summary, start·end: ISO 문자열, allDay}. start·end는 PlannerView가 로컬로 읽는다
        st.cal.events = (Array.isArray(r.events) ? r.events : [])
          .filter(e => e && typeof e === 'object')
          .map(e => ({ title: String(e.title ?? e.summary ?? ''), start: e.start ?? null, end: e.end ?? null, allDay: !!e.allDay }));
        const lr = tsOfField(r.fetchedAt ?? r.lastRefresh);
        if (lr > 0) st.cal.lastRefresh = lr;
        st.cal.lastSync = Date.now();
      }
    }
    calRender();
    renderGroups();
  }

  async function calRefreshNow() {
    if (has('calendarRefresh')) {
      const r = await call('calendarRefresh');
      if (r && r.ok === false) st.cal.error = r.error || '캘린더를 갱신하지 못했습니다';
      else if (r) {
        const lr = tsOfField(r.fetchedAt ?? r.lastRefresh);
        if (lr > 0) st.cal.lastRefresh = lr;
      }
    }
    await calEventsLoad();
  }

  function calRender() {
    const det = $('.pl-cal');
    if (!det || !st.cal.supported) return;
    const cal = st.cal;
    const when = $('.pl-cal-when', det);
    const body = $('.pl-cal-body', det);
    when.textContent = cal.connected && cal.lastRefresh ? ` · 마지막 갱신 ${fmtClock(cal.lastRefresh)}` : '';
    if (!cal.connected) {
      $('.pl-cal-title', det).textContent = '구글 캘린더 연결';
      const typed = $('.pl-cal-url', body); // 저장에 실패해 다시 그릴 때 입력한 주소를 지우지 않는다
      const prevUrl = typed ? typed.value : '';
      body.innerHTML = `<p class="pl-cal-desc">구글 캘린더 설정 → 캘린더 통합 → 비공개 주소(iCal 형식)를 붙여 넣으세요. 이 주소는 이 PC에만 암호화되어 저장됩니다</p>`
        + `<div class="pl-cal-row"><input type="password" class="pl-cal-url" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" aria-label="비공개 주소(iCal)"><button type="button" class="btn sm" data-cal="save">저장</button></div>`
        + (cal.error ? `<p class="pl-form-err">${esc(cal.error)}</p>` : '');
      const input = $('.pl-cal-url', body);
      if (input && prevUrl) input.value = prevUrl;
      return;
    }
    $('.pl-cal-title', det).textContent = '구글 캘린더';
    const now = new Date();
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const k = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i));
      const evs = cal.events.filter(e => {
        const s = PlannerView.toLocalParts(e.start).date;
        if (!s) return false;
        const en = PlannerView.toLocalParts(e.end || e.start).date || s;
        return s <= k && k <= en;
      });
      if (!evs.length) continue;
      rows.push(`<div class="pl-cal-day">${esc(PlannerView.formatDue(k, now))}</div>`);
      for (const e of evs) {
        const sd = PlannerView.toLocalParts(e.start);
        const lab = e.allDay || sd.date !== k ? '종일' : (sd.time || '종일');
        rows.push(`<div class="pl-cal-ev"><span class="pl-cal-time">${esc(lab)}</span><span class="pl-cal-title" title="${esc(String(e.title ?? ''))}">${esc(String(e.title ?? ''))}</span></div>`);
      }
    }
    body.innerHTML = `<div class="pl-cal-events">${rows.join('') || '<p class="pl-cal-desc">오늘~7일 일정이 없습니다</p>'}</div>`
      + `<div class="pl-cal-actions">`
      + `<button type="button" class="btn ghost sm" data-cal="refresh">새로 고침</button>`
      + `<button type="button" class="btn ghost sm pl-del" data-cal="disconnect">연결 해제</button>`
      + `<span class="muted">${cal.lastRefresh ? `마지막 갱신 ${fmtClock(cal.lastRefresh)}` : ''}</span>`
      + `</div>`
      + (cal.error ? `<p class="pl-form-err">${esc(cal.error)}</p>` : '');
  }

  async function calAction(act, btn) {
    if (act === 'save') {
      const input = $('.pl-cal-url');
      const url = input ? input.value.trim() : '';
      if (!url) { toast('비공개 주소를 입력하세요', 'warn'); return; }
      const r = await call('calendarSetUrl', url);
      if (!r || r.ok === false) { st.cal.error = (r && r.error) || '저장하지 못했습니다'; calRender(); return; }
      st.cal.connected = true;
      st.cal.error = '';
      st.cal.events = [];
      calRender();
      await calRefreshNow();
      toast('구글 캘린더를 연결했습니다', 'ok');
    } else if (act === 'refresh') {
      await calRefreshNow();
    } else if (act === 'disconnect') {
      armDelete(btn, async () => {
        const r = await call('calendarSetUrl', null);
        if (!r || r.ok === false) { st.cal.error = (r && r.error) || '연결을 끊지 못했습니다'; calRender(); return; }
        st.cal.connected = false;
        st.cal.events = [];
        st.cal.lastRefresh = 0;
        st.cal.error = '';
        calRender();
        renderGroups();
      });
    }
  }

  /** 할 일을 구글 캘린더 일정으로 등록한다. 사용자의 Claude 구독으로 헤드리스 claude가 만들어 수십 초 걸릴 수 있다. */
  async function addToCalendar(id) {
    if (st.calAddId) return; // 동시 등록은 하나만(단추도 비활성하지만 못 눌렸을 때의 안전장치)
    const t = st.tasks.find(x => x.id === id);
    if (!t) return;
    if (t.gcal) { openGcal(id); return; } // 이미 등록됨 — 열기로 대신
    if (!t.due) { toast('날짜를 먼저 정하세요', 'warn'); return; }
    if (!has('calendarAddTask')) { toast('이 앱 버전에서는 캘린더 등록을 쓸 수 없습니다 (앱 업데이트 필요)', 'warn'); return; }
    st.calAddId = id;
    renderGroups();
    const r = await call('calendarAddTask', id);
    st.calAddId = null;
    renderGroups();
    if (!r) return; // 호출 자체가 실패(call이 토스트로 알렸다)
    if (r.ok === false) { toast(r.error || '등록하지 못했습니다', 'err'); return; }
    toast(typeof r.summary === 'string' && r.summary ? `구글 캘린더에 등록했습니다: ${r.summary}` : '구글 캘린더에 등록했습니다', 'ok');
    if (st.cal.connected) await calRefreshNow(); // 성공하면 캘린더 섹션을 새로고침(호스트가 캘린더 캐시를 지웠다. 안 읽는 중이면 새로고침할 게 없다)
  }

  /** 등록된 일정의 htmlLink를 외부 브라우저로 연다. 외부 열기 API가 없으면 링크를 토스트로만 보여준다 */
  function openGcal(id) {
    const t = st.tasks.find(x => x.id === id);
    const link = t && t.gcal && typeof t.gcal.htmlLink === 'string' ? t.gcal.htmlLink.trim() : '';
    if (!/^https?:\/\//i.test(link)) { toast('일정 링크가 없습니다', 'warn'); return; }
    if (!has('openExternal')) { toast(link); return; }
    call('openExternal', link);
  }

  // ── 메모 탭
  /** 범위에 맞는 메모를 고정 먼저·최근 수정 순으로(전역 탭은 전역만, 이 폴더 탭은 폴더+전역 — 할 일과 같은 규칙) */
  const scopedMemos = () => {
    const p = cur();
    return st.memos
      .filter(m => (st.scope === 'global' ? m.scope === 'global' : (m.scope === 'global' || m.scope === (p && p.id))))
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  };

  function renderMemoList() {
    if (!st.root) return;
    const box = $('.pl-memo-list');
    if (!box) return;
    if (st.na) { box.innerHTML = ''; return; }
    if (st.loadErr) { box.innerHTML = `<p class="pl-form-err">${esc(st.loadErr)}</p>`; return; }
    const inScope = scopedMemos();
    if (!inScope.length) { box.innerHTML = '<p class="pl-note muted">메모가 없습니다. 새 메모로 시작하세요</p>'; return; }
    const list = PlannerView.filterMemos(inScope, st.search);
    if (!list.length) { box.innerHTML = '<p class="pl-note muted">일치하는 메모가 없습니다</p>'; return; }
    const now = Date.now();
    box.innerHTML = list.map(m => `<button type="button" class="pl-memo-item${m.id === st.editingMemoId ? ' cur' : ''}" data-memo="${esc(m.id)}">`
      + `<span class="pl-memo-title">${m.pinned ? '<span class="pl-pin" title="고정됨">★</span>' : ''}<span class="pl-title-text">${esc(PlannerView.memoTitle(m.text))}</span></span>`
      + `<span class="pl-memo-meta">${esc(m.text ? relTime(m.updatedAt, now) : '빈 메모')}</span></button>`).join('');
  }

  /** 편집 중인 메모의 textarea는 다시 그리지 않는다(커서·로컬 변경 보존). 제목·상태·고정 표시만 갱신 */
  function renderMemoEditor(force) {
    if (!st.root) return;
    const box = $('.pl-memo-edit');
    if (!box) return;
    const m = st.memos.find(x => x.id === st.editingMemoId);
    if (!m) {
      st.editingMemoId = null;
      st.memoDraft = '';
      st.memoBase = '';
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const ta = $('.pl-me-ta', box);
    const keep = !force && ta && (document.activeElement === ta || st.memoDraft !== st.memoBase);
    if (keep && box.dataset.for === m.id) {
      $('.pl-me-title', box).textContent = PlannerView.memoTitle(st.memoDraft);
      const stat = $('.pl-me-stat', box);
      stat.textContent = STAT_TXT[st.memoStat] || '';
      stat.className = `pl-me-stat${st.memoStat === 'saved' ? ' saved' : ''}`;
      const pin = $('[data-me="pin"]', box);
      if (pin) pin.textContent = m.pinned ? '고정 해제' : '고정';
      return;
    }
    if (!keep) { st.memoDraft = m.text; st.memoBase = m.text; }
    box.dataset.for = m.id;
    box.hidden = false;
    box.innerHTML = `<div class="pl-me-head">`
      + `<span class="pl-me-title">${esc(PlannerView.memoTitle(st.memoDraft))}</span>`
      + `<span class="pl-me-stat${st.memoStat === 'saved' ? ' saved' : ''}">${STAT_TXT[st.memoStat] || ''}</span>`
      + `<span class="grow"></span>`
      + `<button type="button" class="btn ghost sm" data-me="pin">${m.pinned ? '고정 해제' : '고정'}</button>`
      + `<button type="button" class="btn ghost sm" data-me="chat">채팅에 붙이기</button>`
      + `<button type="button" class="btn ghost sm pl-del" data-me="del">삭제</button>`
      + `</div>`
      + `<textarea class="pl-me-ta" rows="8" placeholder="메모 내용 — 첫 줄이 제목" aria-label="메모 내용"></textarea>`;
    $('.pl-me-ta', box).value = st.memoDraft;
  }

  function selectMemo(id) {
    if (st.editingMemoId === id) return;
    flushMemo();
    st.editingMemoId = id;
    const m = st.memos.find(x => x.id === id);
    st.memoDraft = m ? m.text : '';
    st.memoBase = st.memoDraft;
    st.memoStat = 'idle';
    renderMemoList();
    renderMemoEditor(true);
    const ta = $('.pl-me-ta');
    if (ta) ta.focus();
  }

  function onMemoInput(ta) {
    st.memoDraft = ta.value;
    st.memoStat = 'typing';
    renderMemoEditor();
    clearTimeout(st.memoTimer);
    st.memoTimer = setTimeout(memoSaveNow, 600);
  }

  async function memoSaveNow() {
    clearTimeout(st.memoTimer);
    st.memoTimer = 0;
    const id = st.editingMemoId;
    if (!id || st.memoDraft === st.memoBase) { renderMemoEditor(); return; }
    if (!st.memoDraft.trim()) { // 빈 메모는 저장소가 안 받는다 — 지우고 싶으면 삭제로. 로컬 초안만 비운 채로 둔다
      st.memoBase = st.memoDraft;
      st.memoStat = 'idle';
      renderMemoEditor();
      return;
    }
    st.memoStat = 'saving';
    renderMemoEditor();
    const text = st.memoDraft;
    const r = await apply('updateMemo', id, { text });
    if (!r || r.ok === false) { st.memoStat = 'idle'; renderMemoEditor(); return; }
    if (st.editingMemoId === id && st.memoDraft === text) st.memoBase = text; // 이후에 또 고쳤으면 초안을 지키고 다음 저장에 반영
    st.memoStat = 'saved';
    renderMemoEditor();
  }
  const flushMemo = () => { if (st.memoTimer) memoSaveNow(); };

  function pickNewMemoId(oldIds, r) {
    const rid = r && (typeof r.memoId === 'string' && r.memoId) || (typeof r.id === 'string' && r.id);
    if (rid) return rid;
    const olds = new Set(oldIds);
    const fresh = st.memos.filter(m => !olds.has(m.id)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return fresh.length ? fresh[0].id : null;
  }

  async function newMemo() {
    flushMemo();
    const oldIds = st.memos.map(m => m.id);
    const p = cur();
    // 저장소는 빈 메모를 못 만든다 — '새 메모'로 만들고 바로 편집해 첫 줄을 제목으로 쓰게 한다
    const r = await apply('addMemo', { text: '새 메모', scope: st.scope === 'project' && p ? p.id : 'global' });
    if (!r || r.ok === false) return;
    const id = pickNewMemoId(oldIds, r);
    if (!id) { toast('새 메모를 만들지 못했습니다', 'err'); return; }
    st.editingMemoId = id;
    const m = st.memos.find(x => x.id === id);
    st.memoDraft = m ? m.text : '';
    st.memoBase = st.memoDraft;
    st.memoStat = 'idle';
    renderMemoList();
    renderMemoEditor(true);
    const ta = $('.pl-me-ta');
    if (ta) { ta.focus(); ta.select(); }
  }

  async function memoAction(act, btn) {
    const id = st.editingMemoId;
    const m = st.memos.find(x => x.id === id);
    if (act === 'pin' && m) {
      flushMemo();
      await apply('updateMemo', id, { pinned: !m.pinned });
    } else if (act === 'chat' && m) {
      insertChat(m.text);
    } else if (act === 'del') {
      armDelete(btn, async () => {
        clearTimeout(st.memoTimer);
        st.memoTimer = 0;
        st.editingMemoId = null;
        st.memoDraft = '';
        st.memoBase = '';
        await apply('removeMemo', id);
        renderMemoList();
        renderMemoEditor(true);
      });
    }
  }

  // ── 항목 포커스(다른 화면에서 지목)
  async function focusTask(taskId) {
    const id = String(taskId || '');
    if (!id) return;
    if (!st.tasks.some(t => t.id === id)) await load();
    const t = st.tasks.find(x => x.id === id);
    if (!t) return;
    if (t.done) { st.doneOpen = true; lsSet(LS.doneOpen, '1'); }
    if (t.scope === 'global') st.scope = 'global';
    else if (t.scope && cur() && cur().id === t.scope) st.scope = 'project';
    lsSet(LS.scope, st.scope);
    if (st.tab !== 'tasks') setTab('tasks');
    closeMenu();
    st.editingTaskId = null;
    renderChrome();
    renderGroups();
    requestAnimationFrame(() => {
      const row = $$('.pl-item').find(r => r.dataset && r.dataset.id === id);
      if (!row) return;
      row.scrollIntoView({ block: 'center' });
      row.classList.add('pl-flash');
      setTimeout(() => row.classList.remove('pl-flash'), 4000);
    });
  }

  // ── 이벤트 연결(위임)
  function onClick(e) {
    const t = e.target;
    const scope = t.closest('[data-scope]');
    if (scope && !scope.disabled) { setScope(scope.dataset.scope); return; }
    const ftab = t.closest('[data-ftab]');
    if (ftab) { setTab(ftab.dataset.ftab); return; }
    if (t.closest('.pl-qa-add')) { quickAdd(); return; }
    const calBtn = t.closest('[data-cal]');
    if (calBtn) { calAction(calBtn.dataset.cal, calBtn); return; }
    if (t.closest('[data-done]')) {
      st.doneOpen = !st.doneOpen;
      lsSet(LS.doneOpen, st.doneOpen ? '1' : '0');
      renderGroups();
      return;
    }
    if (t.closest('.pl-memo-new')) { newMemo(); return; }
    const memo = t.closest('[data-memo]');
    if (memo) { selectMemo(memo.dataset.memo); return; }
    const me = t.closest('[data-me]');
    if (me) { memoAction(me.dataset.me, me); return; }
    const mb = t.closest('.pl-menu [data-m]');
    if (mb) { menuAction(mb.dataset.m, mb); return; }
    const ed = t.closest('[data-e]');
    if (ed) { editAction(ed.dataset.e, ed); return; }
    const more = t.closest('[data-menu]');
    if (more) { e.preventDefault(); openMenu(more.closest('.pl-item')); return; }
    if (t.closest('.pl-chk')) return; // 완료 토글은 change로 처리
    const row = t.closest('.pl-item[data-kind="task"][data-id]');
    if (row) startEdit(row.dataset.id);
  }

  function onInput(e) {
    const c = e.target.classList;
    if (c.contains('pl-qa-title')) previewQuick();
    else if (c.contains('pl-qa-date')) qaManual.date = true;
    else if (c.contains('pl-qa-time')) qaManual.time = true;
    else if (c.contains('pl-memo-search')) { st.search = e.target.value; renderMemoList(); }
    else if (c.contains('pl-me-ta')) onMemoInput(e.target);
  }

  function wire() {
    st.root.addEventListener('click', onClick);
    st.root.addEventListener('input', onInput);
    st.root.addEventListener('change', e => {
      const chk = e.target.closest('.pl-chk');
      if (chk) {
        const row = chk.closest('.pl-item[data-id]');
        if (row) apply('toggleTask', row.dataset.id); // core가 완료를 뒤집는다(인자는 id만)
      }
    });
    st.root.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const c = e.target.classList;
      if (c.contains('pl-qa-title') || c.contains('pl-qa-date') || c.contains('pl-qa-time')) {
        e.preventDefault();
        quickAdd();
      } else if (c.contains('pl-cal-url')) {
        e.preventDefault();
        calAction('save');
      }
    });
    st.root.addEventListener('submit', e => {
      const f = e.target.closest('form.pl-edit');
      if (f) { e.preventDefault(); saveEdit(f); }
    });
    st.docClick = e => {
      if (st.menuEl && !e.target.closest('.pl-menu') && !e.target.closest('[data-menu]')) closeMenu();
    };
    st.docKey = e => { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('click', st.docClick);
    document.addEventListener('keydown', st.docKey);
    st.calTimer = setInterval(() => {
      if (panelVisible() && st.cal.connected && has('calendarEvents')) calRefreshNow();
    }, CAL_AUTO_MS);
    if (has('onPlannerChanged')) {
      const un = st.api.onPlannerChanged(ev => {
        const s = stateOf(ev);
        if (s) adoptState(s);
        else load();
      });
      if (typeof un === 'function') st.unsubChanged = un;
    }
    if (has('onPlannerFocusTask')) {
      const un = st.api.onPlannerFocusTask(id => focusTask(id));
      if (typeof un === 'function') st.unsubFocus = un;
    }
  }

  function teardown() {
    if (!st.mounted) return;
    clearInterval(st.calTimer);
    clearTimeout(st.toastTimer);
    clearTimeout(st.memoTimer);
    if (st.docClick) document.removeEventListener('click', st.docClick);
    if (st.docKey) document.removeEventListener('keydown', st.docKey);
    if (st.unsubChanged) { try { st.unsubChanged(); } catch { /* 이미 없음 */ } st.unsubChanged = null; }
    if (st.unsubFocus) { try { st.unsubFocus(); } catch { /* 이미 없음 */ } st.unsubFocus = null; }
    st.mounted = false;
    st.menuEl = null;
    st.menuId = null;
  }

  // ── 시작
  function mount(rootEl, opts) {
    if (!rootEl || rootEl.nodeType !== 1) return;
    teardown();
    const o = opts || {};
    st.api = o.api || (typeof api !== 'undefined' ? api : null);
    st.curFn = typeof o.currentProject === 'function' ? o.currentProject : null;
    st.project = normProj(o.currentProject);
    st.insertToChat = typeof o.insertToChat === 'function' ? o.insertToChat : null;
    st.root = rootEl;
    rootEl.classList.add('pl-root');
    st.tab = lsGet(LS.tab, 'tasks') === 'memos' ? 'memos' : 'tasks';
    st.scope = lsGet(LS.scope, 'global') === 'project' ? 'project' : 'global';
    st.doneOpen = lsGet(LS.doneOpen, '0') === '1';
    st.tasks = [];
    st.memos = [];
    st.loadErr = '';
    st.na = !has('plannerGet');
    st.editingTaskId = null;
    st.editingMemoId = null;
    st.memoDraft = '';
    st.memoBase = '';
    st.memoStat = 'idle';
    st.search = '';
    qaManual.date = false;
    qaManual.time = false;
    st.cal = { supported: true, connected: false, lastRefresh: 0, lastSync: 0, error: '', events: [], fetching: false };
    st.calAddId = null;
    rootEl.innerHTML = `
<div class="pl-top" role="tablist" aria-label="플래너 범위">
<button type="button" class="pl-scope" data-scope="global" role="tab" aria-selected="true">전역</button>
<button type="button" class="pl-scope" data-scope="project" role="tab" aria-selected="false">이 폴더</button>
</div>
<nav class="pl-ftabs" role="tablist" aria-label="플래너 메뉴">
<button type="button" class="pl-ftab" data-ftab="tasks" role="tab" aria-selected="true">일정</button>
<button type="button" class="pl-ftab" data-ftab="memos" role="tab" aria-selected="false">메모</button>
</nav>
<div class="pl-body">
<p class="pl-note pl-na muted" hidden></p>
<section class="pl-tasks" hidden>
<details class="pl-cal">
<summary><span class="pl-cal-title">구글 캘린더</span><span class="pl-cal-when"></span></summary>
<div class="pl-cal-body"></div>
</details>
<div class="pl-quick">
<input type="text" class="pl-qa-title" placeholder="할 일 추가 — 예: 보고서 제출 내일 15:30" aria-label="할 일 제목">
<input type="date" class="pl-qa-date" aria-label="마감 날짜">
<input type="time" class="pl-qa-time" aria-label="마감 시간">
<label class="pl-qa-remind"><input type="checkbox" class="pl-qa-remind-chk">알림</label>
<button type="button" class="btn primary sm pl-qa-add">추가</button>
</div>
<div class="pl-groups"></div>
</section>
<section class="pl-memos" hidden>
<div class="pl-memo-head">
<button type="button" class="btn sm pl-memo-new">새 메모</button>
<input type="search" class="pl-memo-search" placeholder="메모 검색" aria-label="메모 검색">
</div>
<div class="pl-memo-list" role="list"></div>
<div class="pl-memo-edit" hidden></div>
</section>
</div>
<div class="pl-toast" role="status" hidden></div>`;
    st.mounted = true;
    renderChrome();
    wire();
    load();
    calInit();
  }

  function setProject(project) {
    st.project = normProj(project);
    if (st.scope === 'project' && !cur()) { st.scope = 'global'; lsSet(LS.scope, 'global'); }
    closeMenu();
    st.editingTaskId = null;
    if (st.mounted) {
      if (st.tab === 'memos') {
        flushMemo();
        const p = cur();
        const m = st.memos.find(x => x.id === st.editingMemoId);
        const visible = m && (st.scope === 'global' ? m.scope === 'global' : (m.scope === 'global' || m.scope === (p && p.id)));
        if (!visible) { st.editingMemoId = null; st.memoDraft = ''; st.memoBase = ''; }
        renderMemoList();
        renderMemoEditor(true);
      }
      renderChrome();
      renderGroups();
    }
  }

  return { mount, setProject };
})();
