'use strict';
/* global api */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MODE = { split: '분담(등급 배정)', claude: 'Claude만(위임 안 함)', glm: 'GLM만(비상구)' };
  const MODE_SHORT = { split: '분담', claude: 'Claude만', glm: 'GLM만' }; // 목록 행의 좁은 모드 선택용
  const OPENW = { inapp: '런처 안', chat: '채팅(런처 안)', tab: '터미널 탭', window: '새 창', vscode: 'VS Code' };
  const CHAT_OK = typeof api.chatOpen === 'function' && typeof api.onChatEvent === 'function' && typeof api.chatSend === 'function';
  const ICON = { ok: '✓', warn: '!', error: '✕', info: 'i' };
  const dlg = $('#dlg'), dlgOut = $('#dlg-out');
  let S = null;
  const selected = new Set();
  const opening = new Set(); // 열기 진행 중(원격 준비 1–3초)인 프로젝트 id. 중복 클릭 방지
  let dismissedKey = '';
  let toastTimer = null;

  const errMsg = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  async function call(fn, ...args) {
    try { return await fn(...args); } catch (e) { toast(errMsg(e), 'err'); throw e; }
  }
  function toast(text, level = 'info') {
    const t = $('#toast');
    t.textContent = text;
    t.className = `toast ${level}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, level === 'err' ? 7000 : 3500);
  }

  // ── 모델·effort
  const models = kind => (S.catalog[kind] && S.catalog[kind].models) || [];
  function effortsFor(kind, id) {
    const m = models(kind).find(x => x.id === id);
    return m ? (m.efforts || []) : kind === 'glm' ? ['low', 'high', 'max'] : ['low', 'medium', 'high', 'max'];
  }
  function pickEffort(list, cur) {
    if (cur === 'off' || list.includes(cur)) return cur;
    if (!list.length) return 'off';
    return list.includes('high') ? 'high' : list[list.length - 1];
  }
  function modelLabel(kind, id) { const m = models(kind).find(x => x.id === id); return m ? m.label || m.id : id; }
  function effortOptions(list, cur) {
    const opts = list.slice();
    if (cur && cur !== 'off' && !opts.includes(cur)) opts.unshift(cur);
    return opts.map(e => `<option value="${esc(e)}"${e === cur ? ' selected' : ''}>${esc(e)}</option>`).join('')
      + `<option value="off"${cur === 'off' ? ' selected' : ''}>기본</option>`;
  }
  function pairHTML(kind, key, v) {
    const ms = models(kind);
    let mo = ms.map(m => `<option value="${esc(m.id)}"${m.id === v.model ? ' selected' : ''}>${esc(m.label || m.id)}</option>`).join('');
    if (!ms.some(m => m.id === v.model)) mo = `<option value="${esc(v.model)}" selected>${esc(v.model)} (목록에 없음)</option>${mo}`;
    const who = key === 'main' ? '메인' : '작업자';
    return `<div class="pair"><select data-f="${key}.model" aria-label="${who} 모델">${mo}</select>`
      + `<select data-f="${key}.effort" aria-label="${who} effort">${effortOptions(effortsFor(kind, v.model), v.effort)}</select></div>`;
  }
  const options = (map, cur) => Object.entries(map).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v}</option>`).join('');
  // 원격 프로젝트는 VS Code·채팅으로 열 수 없다. 저장값이 그 값이어도 화면에는 런처 안(터미널)으로 보여 준다.
  // 채팅 API가 없는 앱 버전에서도 같다(기능이 비활성).
  const openWithShown = p => (p.remote || !CHAT_OK) && (p.openWith === 'vscode' || p.openWith === 'chat') ? 'inapp' : p.openWith;
  const openWithOpts = p => Object.entries(OPENW).map(([k, v]) => `<option value="${k}"${k === openWithShown(p) ? ' selected' : ''}${(p.remote || !CHAT_OK) && k === 'chat' ? ' disabled' : ''}${p.remote && k === 'vscode' ? ' disabled' : ''}>${v}</option>`).join('');
  // ── 등급 배정표(난이도 등급 → 모델·effort). 순수 로직은 lib/tiers.js(TIERUI)
  const tierDefaults = () => (S && S.tierDefaults) || undefined;
  const tierPresets = () => (S && S.tierPresets) || [];
  const tiersOf = d => TIERUI.normalizeTiers(d && d.tiers, tierDefaults());
  const tierEfforts = model => TIERUI.effortsForModel(model, models('glm'), models('claude'));
  function tierEffortOptions(list, cur) {
    const opts = list.slice();
    if (cur && !opts.includes(cur)) opts.unshift(cur);
    return `<option value=""${cur ? '' : ' selected'}>기본</option>` + opts.map(e => `<option value="${esc(e)}"${e === cur ? ' selected' : ''}>${esc(e)}</option>`).join('');
  }
  function tierModelOptions(groups, cur) {
    const opt = o => `<option value="${esc(o.id)}"${o.id === cur ? ' selected' : ''}>${esc(o.label)}${o.missing ? ' (목록에 없음)' : ''}</option>`;
    return groups.filter(g => g.options.length).map(g => `<optgroup label="${esc(g.label)}">${g.options.map(opt).join('')}</optgroup>`).join('');
  }
  function tierRowsHTML(d) {
    const t = tiersOf(d);
    const groups = TIERUI.modelGroups(models('glm'), models('claude'), TIERUI.TIER_IDS.map(id => t[id].model));
    const ch = TIERUI.presetChoices(tierPresets(), t, tierDefaults());
    const rows = TIERUI.TIER_IDS.map(id => {
      const info = TIERUI.TIER_INFO[id], v = t[id];
      return `<div class="tier-row" data-tier="${id}"><div class="tier-name"><b>${info.n} ${esc(info.name)}</b><span class="muted">${esc(info.desc)}</span></div>
<div class="pair"><select data-f="tiers.${id}.model" aria-label="${info.n}등급 ${esc(info.name)} 모델">${tierModelOptions(groups, v.model)}</select>`
        + `<select data-f="tiers.${id}.effort" aria-label="${info.n}등급 ${esc(info.name)} effort">${tierEffortOptions(tierEfforts(v.model), v.effort)}</select></div></div>`;
    }).join('');
    return `<div class="tiers" data-sec="tiers"${TIERUI.sectionsFor(d.mode).tiers ? '' : ' hidden'}>
<div class="tier-head"><span>등급 배정 (일의 난이도별로 맡을 모델)</span><label class="tier-preset"><span>프리셋</span><select data-f="preset" aria-label="등급 프리셋">${ch.list.map(c => `<option value="${esc(c.id)}"${c.id === ch.selected ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label></div>
${rows}</div>`;
  }
  /** 등급 한 줄 요약·툴팁·일치하는 프리셋. 모델 라벨은 카탈로그 라벨을 쓴다 */
  function tierSumInfo(d) {
    const t = tiersOf(d);
    const lab = id => modelLabel(TIERUI.isGlm(id) ? 'glm' : 'claude', id);
    return { text: TIERUI.tierSummary(t, tierDefaults()), title: TIERUI.tierSummaryLong(t, tierDefaults(), lab), preset: TIERUI.matchPresetId(t, tierPresets(), tierDefaults()) };
  }
  function profileText(d) {
    const e = x => (!x || x === 'off' ? '' : ` ${x}`);
    if (d.mode === 'glm') return `GLM만(비상구), ${modelLabel('glm', d.worker.model)}${e(d.worker.effort)}`;
    const main = `${modelLabel('claude', d.main.model)}${e(d.main.effort)}`;
    if (d.mode === 'claude') return `Claude만, ${main}`;
    return `분담, 메인 ${main} / 등급 ${tierSumInfo(d).text}`;
  }
  function profileHTML(d, opts = {}) {
    const sec = TIERUI.sectionsFor(d.mode);
    return `<div class="prof">
<div class="grid2">
<label class="field"><span>모드</span><select data-f="mode" aria-label="모드">${options(MODE, d.mode)}</select></label>
<label class="field"><span>열기 방식</span><select data-f="openWith" aria-label="열기 방식">${openWithOpts(d)}</select></label>
<div class="field" data-sec="main"${sec.main ? '' : ' hidden'}><span>메인 모델과 effort (Claude 구독)</span>${pairHTML('claude', 'main', d.main)}</div>
<div class="field" data-sec="worker"${sec.worker ? '' : ' hidden'}><span>작업자 모델과 effort (GLM, z.ai — 구독 한도가 바닥났을 때)</span>${pairHTML('glm', 'worker', d.worker)}</div>
</div>
${tierRowsHTML(d)}
${opts.studio ? `<label class="check"><input type="checkbox" data-f="ext.studio"${d.ext && d.ext.studio ? ' checked' : ''}${sec.studio ? '' : ' disabled'}> 확장: 게임 스튜디오 조직도</label>
<p class="muted" data-note="studio-off"${sec.studio ? ' hidden' : ''}>조직도는 분담 모드에서만 씁니다</p>
<p class="muted">켜면 이 폴더를 열 때 조직도 파일(.studio/, .claude/agents/, CLAUDE.md 구간)을 만듭니다. 역할이 일하는 모델은 위 등급 배정표가 정합니다</p>` : ''}</div>`;
  }
  /** 모드에 안 쓰이는 구역(메인·작업자·등급)도 hidden으로 DOM에 남아 있어서 값이 그대로 읽혀 저장된다 = 잃지 않는다 */
  function readProfile(root) {
    const g = f => { const el = root.querySelector(`[data-f="${f}"]`); return el ? el.value : undefined; };
    const out = { mode: g('mode'), openWith: g('openWith'), main: { model: g('main.model'), effort: g('main.effort') }, worker: { model: g('worker.model'), effort: g('worker.effort') } };
    if (root.querySelector('[data-f="tiers.t1.model"]')) out.tiers = readTiers(root);
    const ext = root.querySelector('[data-f="ext.studio"]');
    if (ext) out.ext = { studio: ext.checked }; // 체크칸이 있는 대화상자(프로젝트 편집)에서만 저장한다. 비활성이어도 저장값은 그대로
    return out;
  }
  function readTiers(root) {
    const t = {};
    for (const id of TIERUI.TIER_IDS) {
      const m = root.querySelector(`[data-f="tiers.${id}.model"]`), e = root.querySelector(`[data-f="tiers.${id}.effort"]`);
      t[id] = { model: m ? m.value : '', effort: e ? e.value : '' };
    }
    return t;
  }
  function syncPreset(prof) {
    const sel = prof.querySelector('[data-f="preset"]');
    if (sel) sel.value = TIERUI.presetChoices(tierPresets(), readTiers(prof), tierDefaults()).selected;
  }
  function applyMode(prof) {
    const sec = TIERUI.sectionsFor(prof.querySelector('[data-f="mode"]').value);
    for (const k of ['main', 'tiers', 'worker']) { const el = prof.querySelector(`[data-sec="${k}"]`); if (el) el.hidden = !sec[k]; }
    const st = prof.querySelector('[data-f="ext.studio"]');
    if (st) st.disabled = !sec.studio;
    const note = prof.querySelector('[data-note="studio-off"]');
    if (note) note.hidden = sec.studio;
  }
  function setTierModel(prof, id, model, effort) {
    const sel = prof.querySelector(`[data-f="tiers.${id}.model"]`), eff = prof.querySelector(`[data-f="tiers.${id}.effort"]`);
    if (!sel || !eff) return;
    if (![...sel.options].some(o => o.value === model)) { // 목록에 없는 모델은 선택지로 추가해 잃지 않는다
      const glm = TIERUI.isGlm(model);
      const grp = [...sel.querySelectorAll('optgroup')].find(g => g.label.startsWith('GLM') === glm);
      const o = document.createElement('option');
      o.value = model; o.textContent = `${model} (목록에 없음)`;
      (grp || sel).prepend(o);
    }
    sel.value = model;
    const list = tierEfforts(model);
    eff.innerHTML = tierEffortOptions(list, TIERUI.fixEffort(model, effort, list));
  }
  function wirePairs(root) {
    root.addEventListener('change', e => {
      const f = e.target.dataset && e.target.dataset.f;
      const prof = e.target.closest && e.target.closest('.prof');
      if (!f || !prof) return;
      if (f === 'mode') { applyMode(prof); return; }
      if (f === 'preset') {
        const t = TIERUI.presetTiers(tierPresets(), e.target.value, tierDefaults());
        if (t) for (const id of TIERUI.TIER_IDS) setTierModel(prof, id, t[id].model, t[id].effort);
        return;
      }
      if (f.startsWith('tiers.')) {
        const [, id, part] = f.split('.');
        if (part === 'model') {
          const eff = prof.querySelector(`[data-f="tiers.${id}.effort"]`);
          const list = tierEfforts(e.target.value);
          eff.innerHTML = tierEffortOptions(list, TIERUI.fixEffort(e.target.value, eff.value, list));
        }
        syncPreset(prof);
        return;
      }
      if (!f.endsWith('.model')) return;
      const key = f.split('.')[0];
      const eff = prof.querySelector(`[data-f="${key}.effort"]`);
      const list = effortsFor(key === 'main' ? 'claude' : 'glm', e.target.value);
      eff.innerHTML = effortOptions(list, pickEffort(list, eff.value));
    });
  }

  // ── 화면
  async function refresh() { S = await api.state(); render(); }
  function render() { renderTop(); renderBanner(); renderList(); renderFoot(); WS.refreshProjects(); }
  const chip = (level, label, title) => `<span class="chip ${level}" title="${esc(title)}"><i>${ICON[level] || ''}</i>${esc(label)}</span>`;
  const pendingCount = () => {
    const u = S.update || {};
    return (u.catalog && u.catalog.state === 'available' ? 1 : 0) + (u.app && ['ready', 'downloading'].includes(u.app.state) ? 1 : 0);
  };
  function renderTop() {
    $('#ver').textContent = `v${S.version}`;
    const items = (S.checks && S.checks.items) || [];
    const cl = items.find(i => i.id === 'claude');
    const chips = [cl ? chip(cl.level, cl.label, cl.detail) : chip('info', 'Claude Code 점검 중', '')];
    const node = items.find(i => i.id === 'node');
    if (node && node.level === 'error') chips.push(chip('error', node.label, node.detail));
    chips.push(S.keySaved ? chip('ok', 'z.ai 키', '저장됨') : chip('warn', 'z.ai 키 없음', '설정에서 저장하세요'));
    chips.push(chip(S.rate.peak ? 'warn' : 'info', S.rate.label, S.rate.detail));
    $('#chips').innerHTML = chips.join('');
    const n = pendingCount();
    const b = $('#upd-badge');
    b.hidden = !n;
    b.textContent = n;
  }
  function diffText(diff) {
    const list = diff || [];
    const t = list.slice(0, 4).map(d => (d.type === 'model' ? `${d.kind === 'glm' ? 'GLM' : 'Claude'} 모델 ${d.id}` : d.type === 'effort' ? `${d.id} effort ${d.efforts.join('/')}` : `${d.id} 빠짐`));
    return t.join(', ') + (list.length > 4 ? ` 외 ${list.length - 4}개` : '');
  }
  function renderBanner() {
    const u = S.update || {};
    const parts = [];
    if (u.catalog && u.catalog.state === 'available') parts.push(`<span>새 모델 목록 v${esc(u.catalog.version)}: ${esc(diffText(u.catalog.diff))}</span><button class="btn sm" data-act="apply-catalog">적용</button>`);
    if (u.app && u.app.state === 'ready') parts.push(`<span>앱 v${esc(u.app.version)}을 받아 두었습니다${u.app.notes ? `: ${esc(u.app.notes)}` : ''}</span><button class="btn sm" data-act="install-app">재시작해서 적용</button>`);
    else if (u.app && u.app.state === 'downloading') parts.push(`<span>앱 v${esc(u.app.version || '')} 받는 중 ${u.app.percent || 0}%</span>`);
    const key = JSON.stringify([u.catalog && u.catalog.version, u.catalog && u.catalog.state, u.app && u.app.version, u.app && u.app.state]);
    const el = $('#banner');
    if (!parts.length || dismissedKey === key) { el.hidden = true; return; }
    el.innerHTML = `<div class="banner-items">${parts.map(p => `<div class="bi">${p}</div>`).join('')}</div><button class="btn ghost sm" data-act="dismiss">나중에</button>`;
    el.dataset.key = key;
    el.hidden = false;
  }
  /** 목록 행(분담 모드)의 작업자 칸: 프리셋 선택 하나 + 등급 한 줄 요약(전체 값은 툴팁). 세부 편집은 편집 대화상자 */
  function tierCellHTML(p) {
    const si = tierSumInfo(p);
    const ch = TIERUI.presetChoices(tierPresets(), tiersOf(p), tierDefaults());
    const opts = ch.list.map(c => `<option value="${esc(c.id)}"${c.id === ch.selected ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
    return `<div class="tier-cell" title="${esc(si.title)}"><select class="preset" data-f="preset" aria-label="등급 프리셋">${opts}</select><span class="tier-text">${esc(si.text)}</span></div>`;
  }
  function rowHTML(p) {
    const main = p.mode === 'glm' ? '<div class="na">z.ai 단독 세션</div>' : pairHTML('claude', 'main', p.main);
    const work = p.mode === 'claude' ? '<div class="na">위임 안 함</div>' : p.mode === 'glm' ? pairHTML('glm', 'worker', p.worker) : tierCellHTML(p);
    const busy = opening.has(p.id);
    const pathBtn = p.remote
      ? `<button class="path" type="button" disabled title="${esc(p.remoteLabel || p.path)}">${esc(p.remoteLabel || p.path)}<span class="rbadge">원격</span></button>`
      : `<button class="path" data-act="reveal" title="탐색기에서 열기">${esc(p.path)}</button>`;
    const studio = p.ext && p.ext.studio ? '<span class="studio-badge" title="게임 스튜디오 조직도 확장 켜짐">스튜디오</span>' : '';
    return `<div class="row ${esc(p.mode)}" data-id="${esc(p.id)}">
<input type="checkbox" class="sel"${selected.has(p.id) ? ' checked' : ''} aria-label="${esc(p.name)} 선택">
<div class="proj"><div class="name-line"><span class="name" title="${esc(p.name)}">${esc(p.name)}</span>${studio}<select class="mode" data-f="mode" aria-label="모드">${options(MODE_SHORT, p.mode)}</select></div>
${pathBtn}</div>
${main}${work}
<div class="open"><button class="btn open-btn" data-act="open"${busy ? ' disabled' : ''}>${busy ? '연결 중…' : '열기'}</button><select data-f="openWith" aria-label="열기 방식">${openWithOpts(p)}</select></div>
<button class="icon-btn" data-act="edit" aria-label="${esc(p.name)} 편집" title="이름·폴더·추가 인자">⋯</button>
</div>`;
  }
  function renderList() {
    const ids = new Set(S.config.projects.map(p => p.id));
    for (const id of [...selected]) if (!ids.has(id)) selected.delete(id);
    const list = $('#list');
    if (!S.config.projects.length) {
      list.innerHTML = `<div class="empty"><p class="empty-title">작업할 폴더를 추가하세요</p>
<p class="muted">저장소 폴더를 고르거나 이 창으로 끌어다 놓으면 새 폴더 기본값(${esc(profileText(S.config.defaults))})으로 등록됩니다.</p>
<button class="btn" data-act="add">폴더 추가</button></div>`;
    } else list.innerHTML = S.config.projects.map(rowHTML).join('');
    renderSelCount();
  }
  function renderSelCount() { $('#sel-count').textContent = selected.size ? `${selected.size}개 선택` : ''; }
  function renderFoot() {
    $('#foot').innerHTML = `<span>새 폴더 기본값: ${esc(profileText(S.config.defaults))}</span><button class="btn ghost sm" data-act="defaults">바꾸기</button>`;
  }

  // ── 목록 조작
  async function openIds(ids, layout, force = false) {
    const requested = [...new Set(ids || [])].filter(id => force || !opening.has(id)); // force = 런처 안 실패 시 wt 탭 폴백처럼 진행 중이어도 다시 열어야 하는 호출
    if (!requested.length) return;
    for (const id of requested) opening.add(id);
    render(); // 원격 준비(1–3초) 동안 '연결 중…'으로 보여 주고 중복 클릭을 막는다
    try {
      await openRequested(requested, layout);
    } finally {
      for (const id of requested) opening.delete(id);
      render();
    }
  }
  async function openRequested(ids, layout) {
    if (!layout) { // 여는 방식별로: 채팅·런처 안은 앱 안에서, 나머지는 외부 터미널로
      const profs = ids.map(id => S.config.projects.find(p => p.id === id)).filter(Boolean);
      for (const p of profs.filter(p => p.openWith === 'chat')) {
        if (CHAT_OK) WS.openChat(p);
        else await TermUI.open(p); // 채팅을 못 쓰는 버전이면 런처 안(터미널)으로
      }
      const done = new Set(profs.filter(p => p.openWith === 'chat').map(p => p.id));
      const inapp = profs.filter(p => p.openWith === 'inapp' && !done.has(p.id));
      for (const p of inapp) await TermUI.open(p);
      const seen = new Set([...done, ...inapp.map(p => p.id)]);
      ids = ids.filter(id => !seen.has(id));
      if (!ids.length) return;
    }
    const r = await call(api.open, ids, layout);
    if (!r.ok) { toast(r.message || '열지 못했습니다', 'err'); return; }
    if (r.warn) toast(r.warn, 'warn');
    else toast(r.fallback ? 'Windows Terminal이 없어 기본 콘솔 창으로 열었습니다' : '열었습니다', r.fallback ? 'warn' : 'ok');
  }
  async function addFolders() { S = await call(api.addProjects); render(); }
  $('#list').addEventListener('change', async e => {
    const row = e.target.closest('.row');
    if (!row) return;
    const p = S.config.projects.find(x => x.id === row.dataset.id);
    if (!p) return;
    if (e.target.classList.contains('sel')) {
      if (e.target.checked) selected.add(p.id); else selected.delete(p.id);
      renderSelCount();
      return;
    }
    const f = e.target.dataset.f;
    if (!f) return;
    const next = JSON.parse(JSON.stringify(p));
    if (f === 'preset') {
      const t = TIERUI.presetTiers(tierPresets(), e.target.value, tierDefaults());
      if (!t) { render(); return; } // '직접 설정'은 값을 바꾸지 않는다. 세부 편집은 편집 대화상자에서
      next.tiers = t;
    } else if (f.includes('.')) {
      const [a, b] = f.split('.');
      next[a][b] = e.target.value;
      if (b === 'model') next[a].effort = pickEffort(effortsFor(a === 'main' ? 'claude' : 'glm', next[a].model), next[a].effort);
    } else next[f] = e.target.value;
    S = await call(api.saveProject, next);
    render();
  });
  $('#list').addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'add') { addFolders(); return; }
    const row = btn.closest('.row');
    const p = row && S.config.projects.find(x => x.id === row.dataset.id);
    if (!p) return;
    if (act === 'open') openIds([p.id]);
    else if (act === 'reveal') call(api.reveal, p.id);
    else if (act === 'edit') openProjectDialog(p);
  });
  $('#list').addEventListener('dblclick', e => {
    const row = e.target.closest('.row');
    if (row && !e.target.closest('select, button, input')) openIds([row.dataset.id]);
  });
  $('#btn-add').addEventListener('click', addFolders);
  $('#btn-add-remote').addEventListener('click', () => openRemoteAddDialog());
  $('#btn-split').addEventListener('click', () => {
    const ids = S.config.projects.filter(p => selected.has(p.id)).map(p => p.id);
    if (ids.length < 2) { toast('분할 창으로 열 폴더를 2개 이상 선택하세요', 'warn'); return; }
    openIds(ids, 'split');
  });
  $('#btn-settings').addEventListener('click', () => openSettings());
  $('#foot').addEventListener('click', e => { if (e.target.closest('[data-act="defaults"]')) openSettings(); });
  $('#btn-update').addEventListener('click', async () => {
    toast('업데이트를 확인하는 중…');
    dismissedKey = '';
    S = await call(api.checkUpdates, true);
    render();
    const c = S.update.catalog || {};
    if (pendingCount()) return;
    if (c.state === 'error') toast(`모델 목록 확인 실패: ${c.message}`, 'warn');
    else toast(`모델 목록은 최신입니다 (v${S.catalog.version})`, 'ok');
  });
  $('#banner').addEventListener('click', async e => {
    const act = e.target.dataset && e.target.dataset.act;
    if (act === 'apply-catalog') { S = await call(api.applyCatalog); render(); toast('모델 목록을 업데이트했습니다', 'ok'); }
    else if (act === 'install-app') { toast('업데이트를 설치하고 다시 시작합니다'); await call(api.installApp); }
    else if (act === 'dismiss') { dismissedKey = $('#banner').dataset.key; renderBanner(); }
  });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async e => {
    e.preventDefault();
    const paths = [...((e.dataTransfer && e.dataTransfer.files) || [])].map(f => api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    S = await call(api.addPaths, paths);
    render();
  });

  // ── 대화상자
  function openDialog(html, onMount, lock = false) {
    dlg.dataset.lock = lock ? '1' : '0';
    dlg.innerHTML = html;
    if (!dlg.open) dlg.showModal();
    if (onMount) onMount(dlg.firstElementChild);
  }
  function closeDialog() { dlg.dataset.lock = '0'; if (dlg.open) dlg.close(); }
  dlg.addEventListener('cancel', e => { if (dlg.dataset.lock === '1') e.preventDefault(); });
  async function runTool(title, fn) {
    dlgOut.innerHTML = `<div class="dlg-body"><div class="dlg-head"><h2>${esc(title)}</h2></div><pre class="out">실행 중…</pre><div class="actions"><span class="grow"></span><button class="btn" data-act="close-out">닫기</button></div></div>`;
    dlgOut.showModal();
    dlgOut.querySelector('[data-act="close-out"]').addEventListener('click', () => dlgOut.close());
    const pre = dlgOut.querySelector('pre');
    try {
      const r = await fn();
      pre.textContent = String((r && r.output) || '').trim() || '(출력 없음)';
      pre.classList.toggle('bad', !r || r.code !== 0);
    } catch (e) { pre.textContent = errMsg(e); pre.classList.add('bad'); }
  }
  function checksHTML() {
    const items = S.checks && S.checks.items;
    if (!items) return '<p class="muted">환경을 점검하는 중…</p>';
    return `<ul class="checks">${items.map(i => `<li class="${esc(i.level)}"><i>${ICON[i.level] || ''}</i><b>${esc(i.label)}</b><span>${esc(i.detail || '')}</span></li>`).join('')}</ul>`;
  }
  function openSetup() {
    openDialog(`<form class="dlg-body" id="setup" autocomplete="off">
<h2>Claude 런처 시작하기</h2>
<p class="muted">폴더마다 메인(Claude 구독)과 난이도 등급별 작업 모델(GLM·Claude 하위 모델)을 정해 두고, 클릭 한 번으로 그 설정의 Claude Code를 엽니다.</p>
<h3>1. 환경 점검</h3><div id="setup-checks">${checksHTML()}</div>
<h3>2. z.ai API 키</h3>
<label class="field"><span>GLM 위임과 GLM 전용 세션에 씁니다. Windows 계정으로 암호화해 저장합니다. 나중에 설정에서 넣어도 됩니다.</span>
<input type="password" id="setup-key" placeholder="z.ai API 키"></label>
<h3>3. 새 폴더 기본값</h3>
<div id="setup-prof">${profileHTML(S.config.defaults)}</div>
<label class="check"><input type="checkbox" id="setup-md" checked> 전역 CLAUDE.md(~/.claude/CLAUDE.md)에 분담 규칙 추가</label>
<p class="muted">시작하면 GLM 위임 스킬을 ~/.claude/skills/glm-delegate에 설치합니다.</p>
<div class="actions"><button type="button" class="btn" id="setup-recheck">다시 점검</button><span class="grow"></span><button type="submit" class="btn primary">시작하기</button></div>
</form>`, root => {
      wirePairs(root);
      root.querySelector('#setup-recheck').addEventListener('click', async () => {
        $('#setup-checks').innerHTML = '<p class="muted">점검하는 중…</p>';
        S = await call(api.runChecks);
        $('#setup-checks').innerHTML = checksHTML();
        renderTop();
      });
      root.addEventListener('submit', async e => {
        e.preventDefault();
        const d = { key: root.querySelector('#setup-key').value.trim(), defaults: readProfile(root.querySelector('#setup-prof')), claudeMd: root.querySelector('#setup-md').checked };
        S = await call(api.completeSetup, d);
        closeDialog();
        render();
        toast('준비됐습니다. 작업할 폴더를 추가하세요', 'ok');
      });
    }, true);
  }
  function appStateText() {
    const a = (S.update && S.update.app) || {};
    return { dev: '개발 모드', idle: '확인 전', checking: '확인 중', latest: '최신', downloading: `v${a.version} 받는 중 ${a.percent || 0}%`, ready: `v${a.version} 설치 대기`, error: `오류: ${a.message || ''}` }[a.state] || a.state || '';
  }
  function userModelsHTML() {
    const rows = ['claude', 'glm'].flatMap(k => (S.config.userModels[k] || []).map(m => `<li><code>${esc(m.id)}</code><span class="muted">${k === 'glm' ? 'GLM' : 'Claude'}, effort ${esc((m.efforts || []).join('/') || '기본')}</span><button type="button" class="btn ghost sm" data-act="rm-model" data-kind="${k}" data-id="${esc(m.id)}">빼기</button></li>`));
    return rows.length ? `<ul class="user-models">${rows.join('')}</ul>` : '';
  }
  function openSettings() {
    const st = S.config.settings;
    const repo = S.repo ? `${S.repo.owner}/${S.repo.repo}` : '설정 안 된 빌드';
    openDialog(`<div class="dlg-body" id="settings">
<div class="dlg-head"><h2>설정</h2><button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button></div>
<section><h3>z.ai 키</h3>
<p class="muted">${S.keySaved ? '저장되어 있습니다 (Windows 계정 암호화).' : '저장된 키가 없습니다.'}</p>
<div class="inline"><input type="password" id="key" placeholder="${S.keySaved ? '새 키로 바꾸기' : 'z.ai API 키'}" autocomplete="off"><button type="button" class="btn" data-act="save-key">저장</button>${S.keySaved ? '<button type="button" class="btn ghost danger" data-act="del-key">삭제</button>' : ''}<button type="button" class="btn" data-act="glm-check">위임 연결 점검</button></div></section>
<section><h3>새 폴더 기본값</h3><div id="defaults">${profileHTML(S.config.defaults)}</div>
<div class="actions"><button type="button" class="btn" data-act="save-defaults">기본값 저장</button><button type="button" class="btn ghost" data-act="apply-open-all">이 열기 방식을 모든 폴더에 적용</button></div></section>
<section><h3>터미널</h3>
<label class="check"><input type="checkbox" id="keepShell"${st.keepShell ? ' checked' : ''}> Claude Code가 끝나도 그 폴더의 PowerShell을 열어 둠</label>
<label class="field"><span>여는 프로그램</span><select id="terminal"><option value="wt"${st.terminal === 'wt' ? ' selected' : ''}>Windows Terminal</option><option value="console"${st.terminal === 'console' ? ' selected' : ''}>기본 콘솔 창</option></select></label>
<label class="check"><input type="checkbox" id="claudeMd"${st.claudeMd ? ' checked' : ''}> 전역 CLAUDE.md에 분담 규칙 유지</label></section>
<section><h3>업데이트</h3>
<p class="muted">저장소 ${esc(repo)}, 앱 <span id="app-state">${esc(appStateText())}</span>, 모델 목록 v${esc(S.catalog.version)}</p>
<label class="check"><input type="checkbox" id="autoUpdate"${st.autoUpdate ? ' checked' : ''}> 시작할 때 자동으로 확인하고 받기</label>
<label class="field"><span>비공개 저장소 토큰 (공개 저장소면 비워 두기)</span><input type="password" id="ghToken" value="${esc(st.githubToken)}" autocomplete="off" placeholder="github_pat_..."></label>
<div class="actions"><button type="button" class="btn" data-act="save-settings">설정 저장</button><span class="grow"></span><button type="button" class="btn ghost" data-act="claude-update">Claude Code 업데이트</button><button type="button" class="btn ghost" data-act="reinstall">위임 스킬 다시 설치</button></div></section>
<section><h3>모델 직접 추가</h3>
<p class="muted">목록에 아직 없는 모델을 이 PC에서 먼저 쓸 때. 나중에 모델 목록에 같은 이름이 들어오면 그쪽 정보를 씁니다.</p>
<div class="inline"><select id="m-kind"><option value="glm">GLM (z.ai)</option><option value="claude">Claude (구독)</option></select><input id="m-id" placeholder="glm-5.4"><input id="m-eff" placeholder="effort, 예: low,high,max"><button type="button" class="btn" data-act="add-model">추가</button></div>
${userModelsHTML()}</section>
</div>`, root => {
      wirePairs(root);
      root.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const v = id => root.querySelector(`#${id}`);
        switch (b.dataset.act) {
          case 'close': closeDialog(); break;
          case 'save-key': {
            const k = v('key').value.trim();
            if (!k) { toast('키를 입력하세요', 'warn'); return; }
            S = await call(api.saveKey, k); render(); openSettings(); toast('z.ai 키를 저장했습니다', 'ok'); break;
          }
          case 'del-key':
            if (!confirm('저장된 z.ai 키를 삭제할까요?')) return;
            S = await call(api.deleteKey); render(); openSettings(); break;
          case 'glm-check': runTool('위임 연결 점검', () => api.glmCheck()); break;
          case 'save-defaults': S = await call(api.saveDefaults, readProfile(v('defaults'))); render(); toast('새 폴더 기본값을 저장했습니다', 'ok'); break;
          case 'apply-open-all': {
            const ow = readProfile(v('defaults')).openWith;
            S = await call(api.applyOpenWithAll, ow); render(); toast(`모든 폴더를 '${OPENW[ow]}'(으)로 열도록 바꿨습니다`, 'ok'); break;
          }
          case 'save-settings':
            S = await call(api.saveSettings, { keepShell: v('keepShell').checked, terminal: v('terminal').value, claudeMd: v('claudeMd').checked, autoUpdate: v('autoUpdate').checked, githubToken: v('ghToken').value });
            render(); toast('설정을 저장했습니다', 'ok'); break;
          case 'claude-update': runTool('Claude Code 업데이트', () => api.claudeUpdate()); break;
          case 'reinstall': runTool('위임 스킬 다시 설치', () => api.reinstall()); break;
          case 'add-model': {
            const id = v('m-id').value.trim();
            if (!id) { toast('모델 이름을 입력하세요', 'warn'); return; }
            S = await call(api.addModel, v('m-kind').value, { id, efforts: v('m-eff').value }); render(); openSettings(); toast(`${id}을(를) 추가했습니다`, 'ok'); break;
          }
          case 'rm-model': S = await call(api.removeModel, b.dataset.kind, b.dataset.id); render(); openSettings(); break;
          default: break;
        }
      });
    });
  }
  // ── 원격(SSH) 폴더 추가·연결 확인·찾아보기
  function remoteFormErr(f, { needPath = true } = {}) {
    if (!f.host) return '호스트를 입력하세요';
    if (/\s/.test(f.host)) return '호스트에 공백이 들어가면 안 됩니다';
    if (f.user && /\s/.test(f.user)) return '사용자 이름에 공백이 들어가면 안 됩니다';
    if (f.port && (!/^\d+$/.test(f.port) || !(Number(f.port) >= 1 && Number(f.port) <= 65535))) return '포트는 1–65535의 숫자입니다';
    if (needPath && !f.path) return '원격 폴더 경로를 입력하세요';
    return '';
  }
  const remoteConn = f => ({ host: f.host, user: f.user, port: f.port ? Number(f.port) : 22 });
  function lastRemoteConn() {
    for (let i = S.config.projects.length - 1; i >= 0; i--) { const r = S.config.projects[i].remote; if (r && r.host) return r; }
    return null;
  }
  function showFormErr(root, msg) {
    const el = root.querySelector('.form-err');
    if (el) { el.textContent = msg; el.hidden = false; }
  }
  const checkItemsHTML = items => `<ul class="checks">${items.map(i => `<li class="${i.ok ? 'ok' : 'error'}"><i>${i.ok ? '✓' : '✕'}</i><b>${esc(i.label)}</b><span>${esc(i.detail || '')}</span></li>`).join('')}</ul>`;
  /** 연결 확인 버튼(data-act="check-remote"). ids = 입력 필드별 셀렉터 { host, user, port, path } */
  function wireRemoteCheck(root, ids) {
    root.addEventListener('click', async e => {
      const btn = e.target.closest('[data-act="check-remote"]');
      if (!btn || btn.disabled) return;
      const f = { host: '', user: '', port: '', path: '' };
      for (const k of Object.keys(f)) { const el = root.querySelector(ids[k]); f[k] = el ? String(el.value || '').trim() : ''; }
      const out = root.querySelector('.rc-out'), state = root.querySelector('.rc-state');
      const err = remoteFormErr(f, { needPath: false });
      if (err) { out.innerHTML = `<p class="form-err">${esc(err)}</p>`; return; }
      btn.disabled = true; state.textContent = '확인 중…';
      let r;
      try { r = await api.remoteCheck(f); } catch (er) { r = { ok: false, error: errMsg(er) }; }
      btn.disabled = false; state.textContent = '';
      out.innerHTML = r && r.ok ? checkItemsHTML(r.items || []) : `<p class="form-err">${esc((r && r.error) || '확인하지 못했습니다')}</p>`;
    });
  }
  /** 찾아보기 패널(data-act="browse-remote"로 열고닫음). 경로가 비어 있으면 드라이브 목록부터 */
  function wireRemoteBrowse(root, ids) {
    const panel = root.querySelector('.browse');
    const st = { path: '', parent: null, dirs: [], error: '', busy: false };
    function paint() {
      panel.hidden = false;
      panel.innerHTML = `<div class="browse-bar"><span class="path-code">${esc(st.path || '(드라이브 목록)')}</span><span class="grow"></span>
<button type="button" class="btn sm" data-b="up"${st.parent == null || st.busy ? ' disabled' : ''}>위로</button>
<button type="button" class="btn sm primary" data-b="pick"${!st.path || st.busy ? ' disabled' : ''}>이 폴더 선택</button></div>
<div class="dirs">${st.busy ? '<p class="muted">불러오는 중…</p>'
        : st.error ? `<p class="form-err">${esc(st.error)}</p>`
          : (st.dirs.map(d => `<button type="button" class="dir" data-b="dir" data-dir="${esc(d)}" title="${esc(d)}"><span class="dir-ico" aria-hidden="true">📁</span>${esc(d)}</button>`).join('') || '<p class="muted">하위 폴더가 없습니다</p>')}</div>`;
    }
    async function load(path) {
      if (st.busy) return;
      st.busy = true; st.error = ''; paint();
      const f = { host: '', user: '', port: '' };
      for (const k of Object.keys(f)) { const el = root.querySelector(ids[k]); f[k] = el ? String(el.value || '').trim() : ''; }
      let r;
      try { r = await api.remoteList({ host: f.host, user: f.user, port: f.port, path }); }
      catch (er) { r = { ok: false, error: errMsg(er) }; }
      st.busy = false;
      if (!r || !r.ok) { st.error = (r && r.error) || '폴더 목록을 가져오지 못했습니다'; paint(); return; }
      st.path = r.path || ''; st.parent = r.parent == null ? null : r.parent; st.dirs = Array.isArray(r.dirs) ? r.dirs : [];
      paint();
    }
    root.addEventListener('click', e => {
      const open = e.target.closest('[data-act="browse-remote"]');
      if (open) {
        if (panel.hidden) { const el = root.querySelector(ids.path); load(el ? String(el.value || '').trim() : ''); }
        else panel.hidden = true;
        return;
      }
      const b = e.target.closest('[data-b]');
      if (!b || !panel.contains(b) || b.disabled) return;
      if (b.dataset.b === 'up') load(st.parent || '');
      else if (b.dataset.b === 'pick') { const el = root.querySelector(ids.path); if (el) el.value = st.path; panel.hidden = true; }
      else if (b.dataset.b === 'dir') {
        const d = b.dataset.dir || '';
        load(st.path ? `${st.path.replace(/[\\/]+$/, '')}\\${d}` : (/[\\/]$/.test(d) ? d : `${d}\\`));
      }
    });
  }
  function openRemoteAddDialog() {
    const last = lastRemoteConn() || {};
    openDialog(`<form class="dlg-body" id="radd" autocomplete="off">
<div class="dlg-head"><h2>원격 폴더 추가</h2><button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button></div>
<p class="muted">미니PC(OpenSSH)의 폴더를 SSH로 엽니다. 호스트는 테일스케일 이름이나 IP를 씁니다. 처음 열 때 원격 준비에 1–3초 걸립니다.</p>
<div class="grid2">
<label class="field"><span>호스트 (필수)</span><input id="r-host" value="${esc(last.host || '')}" placeholder="mini-pc"></label>
<label class="field"><span>사용자 (선택)</span><input id="r-user" value="${esc(last.user || '')}" placeholder="예: user1"></label>
<label class="field"><span>포트 (선택, 기본 22)</span><input id="r-port" value="${esc(last.port ? String(last.port) : '')}" inputmode="numeric" placeholder="22"></label>
<label class="field"><span>이름 (선택)</span><input id="r-name" placeholder="비워 두면 경로에서 정합니다"></label>
</div>
<label class="field"><span>원격 폴더 경로 (필수)</span><div class="inline"><input id="r-path" placeholder="C:\\dev\\project"><button type="button" class="btn sm" data-act="browse-remote">찾아보기</button></div></label>
<div class="inline"><button type="button" class="btn sm" data-act="check-remote">연결 확인</button><span class="rc-state muted"></span></div>
<div class="rc-out"></div>
<div class="browse" hidden></div>
<p class="form-err" hidden></p>
<div class="actions"><span class="grow"></span><button type="button" class="btn" data-act="add-more">추가하고 계속</button><button type="submit" class="btn primary">추가</button></div>
</form>`, root => {
      const ids = { host: '#r-host', user: '#r-user', port: '#r-port', path: '#r-path' };
      wireRemoteCheck(root, ids);
      wireRemoteBrowse(root, ids);
      const values = () => ({
        host: root.querySelector('#r-host').value.trim(),
        user: root.querySelector('#r-user').value.trim(),
        port: root.querySelector('#r-port').value.trim(),
        path: root.querySelector('#r-path').value.trim(),
        name: root.querySelector('#r-name').value.trim(),
      });
      const resetAfterAdd = () => { // 이어서 추가: 연결 값은 유지하고 경로만 비운다
        root.querySelector('#r-path').value = '';
        root.querySelector('.rc-out').innerHTML = '';
        root.querySelector('.browse').hidden = true;
        const fe = root.querySelector('.form-err');
        fe.textContent = '';
        fe.hidden = true;
      };
      async function add(keep) {
        const f = values();
        const err = remoteFormErr(f);
        if (err) { showFormErr(root, err); return; }
        let r;
        try { r = await api.addRemote({ ...remoteConn(f), path: f.path, name: f.name || undefined }); }
        catch (er) { showFormErr(root, errMsg(er)); return; }
        if (r && r.error) { showFormErr(root, r.error); return; }
        S = r; render();
        if (!keep) { closeDialog(); toast('원격 폴더를 추가했습니다', 'ok'); return; }
        resetAfterAdd();
        toast('추가했습니다. 다음 경로를 입력하세요', 'ok');
      }
      root.addEventListener('submit', e => { e.preventDefault(); add(false); });
      root.addEventListener('click', e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        if (b.dataset.act === 'close') closeDialog();
        else if (b.dataset.act === 'add-more') add(true);
      });
    });
  }

  function openProjectDialog(p) {
    const connField = p.remote
      ? `<div class="grid2">
<label class="field"><span>호스트</span><input id="p-host" value="${esc(p.remote.host || '')}"></label>
<label class="field"><span>사용자 (선택)</span><input id="p-user" value="${esc(p.remote.user || '')}"></label>
<label class="field"><span>포트 (선택, 기본 22)</span><input id="p-port" value="${esc(p.remote.port && p.remote.port !== 22 ? String(p.remote.port) : '')}" inputmode="numeric" placeholder="22"></label>
<label class="field"><span>원격 폴더 경로</span><input id="p-rpath" value="${esc(p.path || '')}" placeholder="C:\\dev\\project"></label>
</div>
<div class="inline"><button type="button" class="btn sm" data-act="check-remote">연결 확인</button><span class="rc-state muted"></span></div>
<div class="rc-out"></div>
<p class="form-err" hidden></p>`
      : `<div class="field"><span>폴더</span><div class="inline"><span class="path-code">${esc(p.path)}</span><button type="button" class="btn sm" data-act="change-path">바꾸기</button></div></div>`;
    openDialog(`<form class="dlg-body" id="proj" autocomplete="off">
<div class="dlg-head"><h2>${esc(p.name)}</h2><button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button></div>
<label class="field"><span>이름</span><input id="p-name" value="${esc(p.name)}"></label>
${connField}
<div id="p-prof">${profileHTML(p, { studio: true })}</div>
<label class="field"><span>claude 추가 인자 (선택)</span><input id="p-extra" value="${esc(p.extraArgs || '')}" placeholder="--permission-mode plan"></label>
<p class="muted">크롬 연동(Claude in Chrome)은 기본으로 켜집니다. 끄려면 --no-chrome을 적으세요.</p>
<div class="actions"><button type="button" class="btn ghost danger" data-act="remove">목록에서 빼기</button><button type="button" class="btn ghost" data-act="up">위로</button><button type="button" class="btn ghost" data-act="down">아래로</button><span class="grow"></span><button type="submit" class="btn primary">저장</button></div>
</form>`, root => {
      wirePairs(root);
      if (p.remote) wireRemoteCheck(root, { host: '#p-host', user: '#p-user', port: '#p-port', path: '#p-rpath' });
      root.addEventListener('submit', async e => {
        e.preventDefault();
        const next = { ...p, ...readProfile(root.querySelector('#p-prof')), name: root.querySelector('#p-name').value.trim() || p.name, extraArgs: root.querySelector('#p-extra').value.trim() };
        if (p.remote) {
          const f = { host: root.querySelector('#p-host').value.trim(), user: root.querySelector('#p-user').value.trim(), port: root.querySelector('#p-port').value.trim(), path: root.querySelector('#p-rpath').value.trim() };
          const err = remoteFormErr(f);
          if (err) { showFormErr(root, err); return; } // 잘못된 값이면 저장하지 않고 기존 값을 유지
          next.path = f.path;
          next.remote = remoteConn(f);
        }
        S = await call(api.saveProject, next); render(); closeDialog(); toast('저장했습니다', 'ok');
      });
      root.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const act = b.dataset.act;
        if (act === 'close') closeDialog();
        else if (act === 'change-path') {
          S = await call(api.changePath, p.id); render();
          const np = S.config.projects.find(x => x.id === p.id);
          if (np) openProjectDialog(np);
        } else if (act === 'remove') {
          if (!confirm(`${p.name}을(를) 목록에서 뺄까요? 폴더와 파일은 그대로 남습니다.`)) return;
          S = await call(api.removeProject, p.id); selected.delete(p.id); render(); closeDialog();
        } else if (act === 'up' || act === 'down') { S = await call(api.moveProject, p.id, act === 'up' ? -1 : 1); render(); }
      });
    });
  }

  // ── 이벤트·시작
  api.onEvent(ev => {
    if (ev.type === 'toast') { toast(ev.text, ev.level); return; }
    if (!S) return;
    if (ev.type === 'update') {
      S.update = ev.update; renderTop(); renderBanner();
      const el = $('#app-state'); if (el) el.textContent = appStateText();
    } else if (ev.type === 'checks') {
      S.checks = ev.checks; renderTop();
      const el = $('#setup-checks'); if (el) el.innerHTML = checksHTML();
    }
  });
  setInterval(async () => {
    try { const st = await api.state(); S.rate = st.rate; S.keySaved = st.keySaved; renderTop(); } catch { /* 무시 */ }
  }, 60000);
  // ── 작업 공간(사이드바·채팅·패널) 연결
  TermUI.init({ esc, toast, errMsg, openFallback: id => openIds([id], 'wt', true), onTabs: () => WS.syncTerms(), onActivate: sid => WS.onTermActivate(sid), onRestore: sid => WS.onTermRestore(sid) });
  ChatUI.init({
    esc, toast, errMsg,
    models: kind => models(kind),
    onSession: id => WS.addChat(id),
    onActivate: id => WS.addChat(id),
    onClosed: id => WS.removeChat(id),
    onState: (c, t) => { WS.chatState(c, t); if (t === 'result') WS.onChatResult(); },
    openTerm: (p, sid) => WS.openTerm(p, sid),
    toggleRuns: () => WS.toggleDrawer(), // 채팅 헤더의 위임 현황 버튼 → 가운데 서랍
  });
  RoomUI.init({
    esc, toast, errMsg,
    models: kind => models(kind),
    projects: () => (S && S.config ? S.config.projects : []),
    onSession: id => WS.addRoom(id),
    onClosed: id => WS.removeRoom(id),
    onState: () => WS.roomState(), // 방 상태(발언 중·권한 대기)가 바뀌면 탭 표시도 바꾼다
  });
  WS.init({ esc, toast, errMsg, projects: () => (S && S.config ? S.config.projects : []) });
  $('#view-switch').addEventListener('click', e => {
    const b = e.target.closest('[data-v]');
    if (b) WS.setView(b.dataset.v);
  });
  // 마크다운 결과물 안: 코드 복사 버튼과 http(s) 링크(외부 브라우저로)
  document.addEventListener('click', e => {
    const cp = e.target.closest('.md-copy');
    if (cp) {
      const box = cp.closest('.md-code');
      const pre = box && box.querySelector('pre');
      if (pre) navigator.clipboard.writeText(pre.textContent).then(() => toast('복사했습니다')).catch(() => {});
      return;
    }
    const a = e.target.closest('.md a[href]');
    if (a) {
      e.preventDefault();
      const href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) call(api.openExternal, href);
    }
  });
  refresh().then(() => { if (S.firstRun) openSetup(); return TermUI.restore(); })
    .then(() => RoomUI.restore()) // 창 새로고침 대비: 이미 열려 있는 대화방을 탭으로 되살린다
    .catch(e => toast(errMsg(e), 'err'));
})();
