'use strict';
// 런처 IPC 본문(대화 기록·GLM 실행 기록·스튜디오 조직도·채팅·대화방): main.js의 핸들러를 얇게 유지하는
// 검증·조립 계층. Electron 없이 도는 순수 Node 모듈이고 모든 의존(설정·history·runs·채팅 호스트·대화방
// 호스트·스튜디오 도구·claude 실행 파일 찾기·키)은 주입받는다. 모든 메서드는 던지지 않고 { ok:false, error }를 돌려준다.
const fs = require('node:fs');
const path = require('node:path');
const { sessionData, isSessionId } = require('./launch');
const tiers = require('./tiers');
const { createRoomHost } = require('./room');

const CHAT_ID_RE = /^c[0-9a-z]{8}$/;
const ROOM_ID_RE = /^r[0-9a-z]{8}$/;
const MODEL_RE = /^[A-Za-z0-9._:\[\]\/-]+$/;
const EFFORT_RE = /^[a-z]+$/;
const msg = e => String((e && e.message) || e || '').slice(0, 300);
const validModel = m => typeof m === 'string' && m.length <= 200 && MODEL_RE.test(m);
const validEffort = e => typeof e === 'string' && e.length <= 20 && EFFORT_RE.test(e);
/** 참가자 지침에 쓸 폴더 표기: 경로의 마지막 두 마디(예: cuboerp\src). */
function folderLabel(p) {
  const segs = String(p || '').replace(/[\\/]+$/, '').split(/[\\/]+/).filter(Boolean);
  return segs.slice(-2).join('\\') || String(p || '');
}

function createBridge(deps) {
  const {
    getConfig,        // () => 설정 객체(projects·settings 포함)
    history,          // { listSessions, readTranscript, searchSessions, projectDir }
    runs,             // { listRuns, readRun, watchRuns, isRunId }
    chatHost,         // createChatHost() 결과
    getStudio,        // async () => { ensureStudio, validateOrg } (runtime/studio.mjs)
    getBuildChat,     // async () => buildChatSession (runtime/start-session.mjs)
    sessionExtra,     // (project) => 세션 부가 정보(keyFile·glmConfigDir 등)
    resolveClaudeExe, // () => SDK가 직접 띄울 수 있는 claude 경로 | null
    loadKey,          // () => 평문 z.ai 키(비밀값 — env로만 나간다)
    hasKey,           // () => boolean
    newChatId,        // () => 'c' + 랜덤 8자
    envBase,          // 채팅 환경의 바탕(정리된 process.env 사본)
    home,             // os.homedir()
    notifyRuns,       // ({ projectId }) => void — runs:changed 알림
    warn,             // (string) => void — 본 프로세스 경고 로그
    existsSync = fs.existsSync,
    watchOpts,        // watchRuns에 그대로 넘길 옵션(테스트용 디바운스 등)
    roomHost,         // createRoomHost() 결과(없으면 여기서 만든다 — 테스트가 가짜를 넣는다)
    onRoomEvent,      // (ev) => void — 방 이벤트 송출(main.js가 sendRaw('room:event')로 연결)
    now,              // () => ms — 대화방 시각 주입(테스트용)
  } = deps;

  const findProject = id => {
    const c = getConfig();
    return c && Array.isArray(c.projects) ? c.projects.find(p => p && p.id === id) || null : null;
  };
  /** 대화 기록 위치: glm 모드면 GLM 설정 폴더, 아니면 기본(CLAUDE_CONFIG_DIR 또는 ~/.claude) */
  const historyConfigDir = p => {
    if (p.mode === 'glm') {
      const c = getConfig();
      return (c.settings && c.settings.glmConfigDir) || path.join(home, '.claude-glm');
    }
    return envBase.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  };
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

  // ── 일상 대화(kind:'everyday') 공통 ──
  const isEv = p => !!(p && p.kind === 'everyday');
  const clock = typeof now === 'function' ? now : Date.now; // 주입 가능한 시계(없으면 실제 시각)
  const pad2 = n => String(n).padStart(2, '0');
  /** 로컬 날짜(YYYY-MM-DD) — 일상 대화 프롬프트의 오늘 날짜 */
  const localToday = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  /** 일상 대화 작업 폴더 보장: 없으면 만든다(recursive라 있으면 그대로). 실패는 기존 "폴더가 없습니다" 형식으로. */
  function ensureEverydayDir(p) {
    try { fs.mkdirSync(p.path, { recursive: true }); return { ok: true }; }
    catch { return { ok: false, error: `폴더가 없습니다: ${p.path}` }; }
  }

  // ── 대화 기록 ──
  async function historyList(projectId, opts = {}) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote) return { ok: true, remote: true, sessions: [] };
    try {
      const sessions = await history.listSessions(historyConfigDir(p), p.path, obj(opts));
      return { ok: true, remote: false, sessions: sessions.map(({ file, ...s }) => s) }; // 파일 절대 경로는 렌더러에 주지 않는다
    } catch (e) { return { ok: false, error: msg(e) }; }
  }
  async function historyRead(projectId, sessionId, opts = {}) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote) return { ok: false, error: '원격 프로젝트는 대화 기록을 읽을 수 없습니다' };
    if (!isSessionId(sessionId)) return { ok: false, error: '세션 id가 UUID 형식이 아닙니다' };
    try {
      const file = path.join(history.projectDir(historyConfigDir(p), p.path), `${sessionId}.jsonl`);
      if (!existsSync(file)) return { ok: false, error: '세션 기록 파일을 찾을 수 없습니다' };
      const r = await history.readTranscript(file, obj(opts));
      return { ok: true, messages: r.messages, total: r.total, truncated: r.truncated };
    } catch (e) { return { ok: false, error: msg(e) }; }
  }
  async function historySearch(projectId, query) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote) return { ok: true, hits: [] };
    try {
      return { ok: true, hits: await history.searchSessions(historyConfigDir(p), p.path, String(query ?? '')) };
    } catch (e) { return { ok: false, error: msg(e) }; }
  }

  // ── GLM 실행 기록 ──
  async function runsList(projectId) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote || isEv(p)) return { ok: true, runs: [] }; // .glm/runs는 원격 폴더에 있다. 일상 대화에는 위임 기록이 없다
    try { return { ok: true, runs: await runs.listRuns(p.path) }; } catch (e) { return { ok: false, error: msg(e) }; }
  }
  /** resume 사슬을 따라 올라가 맨 처음 실행을 찾는다(순환·끊긴 사슬에도 멈춘다) */
  async function rootRun(projectPath, firstParent) {
    const seen = new Set([firstParent]);
    let cur = firstParent;
    for (let depth = 0; depth < 10 && runs.isRunId(cur); depth++) {
      const r = await runs.readRun(projectPath, cur);
      if (!r) return null;
      if (!r.resumeOf || seen.has(r.resumeOf)) return r;
      seen.add(cur);
      cur = r.resumeOf;
    }
    return null;
  }
  async function runsRead(projectId, runId) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote || isEv(p)) return { ok: true, run: null };
    if (!runs.isRunId(runId)) return { ok: false, error: '실행 id 형식이 올바르지 않습니다' };
    try {
      const run = await runs.readRun(p.path, runId);
      if (!run) return { ok: true, run: null };
      if (run.resumeOf) {
        const origin = await rootRun(p.path, run.resumeOf);
        if (origin) run.origin = { id: origin.id, title: origin.title, spec: origin.spec, prompt: origin.prompt };
      }
      return { ok: true, run };
    } catch (e) { return { ok: false, error: msg(e) }; }
  }
  const watchers = new Map(); // projectId → watchRuns 핸들
  function runsWatch(projectId) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (watchers.has(projectId) || p.remote || isEv(p)) return { ok: true }; // 일상 대화는 감시할 위임 기록이 없다
    try {
      watchers.set(projectId, runs.watchRuns(p.path, () => { if (notifyRuns) notifyRuns({ projectId }); }, watchOpts));
      return { ok: true };
    } catch (e) { return { ok: false, error: msg(e) }; }
  }
  function runsUnwatch(projectId) {
    const w = watchers.get(projectId);
    if (w) {
      watchers.delete(projectId);
      try { w.close(); } catch { /* 이미 닫힘 */ }
    }
    return { ok: true };
  }

  // ── 스튜디오 조직도 ──
  async function studioOrg(projectId) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (isEv(p)) return { ok: true, enabled: false, org: null, warnings: [] }; // 일상 대화에는 조직도가 없다
    const enabled = !!(p.ext && p.ext.studio === true);
    if (!enabled || p.remote) return { ok: true, enabled, org: null, warnings: [] };
    let raw;
    try { raw = fs.readFileSync(path.join(p.path, '.studio', 'org.json'), 'utf8'); } catch { return { ok: true, enabled, org: null, warnings: [] }; }
    let org;
    try { org = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); } // BOM 허용
    catch (e) { return { ok: true, enabled, org: null, error: `org.json을 해석하지 못했습니다: ${msg(e)}`, warnings: [] }; }
    let error = null;
    const warnings = [];
    try {
      const st = await getStudio();
      if (st && typeof st.validateOrg === 'function') {
        const v = st.validateOrg(org) || {};
        if (Array.isArray(v.errors) && v.errors.length) error = `조직도 오류 ${v.errors.length}건: ${v.errors.slice(0, 3).join(' · ')}`;
        if (Array.isArray(v.warnings)) warnings.push(...v.warnings);
      }
    } catch (e) { warn(`스튜디오 조직도 검증 실패: ${msg(e)}`); }
    return { ok: true, enabled, org, error, warnings };
  }

  // ── 채팅 ──
  const chatProject = new Map(); // chatId → projectId (chatList가 projectId를 채우는 데 쓴다)
  /** 프로젝트 검증(채팅 공통): 원격 금지·폴더 존재·glm 모드 키. 일상 대화는 폴더를 없으면 만들고 키 검사를 건너뛴다. */
  function chatProjectOk(projectId) {
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote) return { ok: false, error: '원격 프로젝트는 채팅을 아직 지원하지 않습니다. 터미널로 여세요' };
    if (isEv(p)) {
      const made = ensureEverydayDir(p);
      if (!made.ok) return made;
    } else if (!existsSync(p.path)) return { ok: false, error: `폴더가 없습니다: ${p.path}` };
    if (!isEv(p) && p.mode === 'glm' && !hasKey()) return { ok: false, error: 'GLM만 모드는 z.ai 키가 필요합니다. 설정에서 z.ai 키를 저장하세요' };
    return { ok: true, p };
  }
  /** 세션 조립·open 공통 본문: chatOpen과 대화방 참가자가 같은 검증·환경 경로를 쓴다.
   *  over = { model, effort, appendExtra, forkSession }는 폴더 설정값을 덮어쓴다(안 주면 폴더 값 그대로).
   *  forkSession은 resume과 함께일 때만 의미가 있다(원본을 복사해 새 세션 id로 참가).
   *  z.ai 키 유무(hasKey)를 조립에 넘긴다 — 분담 모드에서 키가 없으면 GLM 등급이 Claude 하위 모델로 대체되고
   *  조직도 역할도 대체된 배정표로 푼다. 키 평문은 glm 모드에서만 읽는다(불필요하게 복호화하지 않는다). */
  async function openChatSession(p, { id, resume, model, effort, appendExtra, forkSession } = {}) {
    const keyOk = typeof hasKey === 'function' ? !!hasKey() : true;
    if (isEv(p)) { // 일상 대화: 작업 폴더를 보장하고(없으면 만든다) 조직도·z.ai 키 경로를 건너뛴다
      const made = ensureEverydayDir(p);
      if (!made.ok) return made;
    } else if (p.ext && p.ext.studio === true) {
      if (p.mode !== 'split') warn('조직도는 분담 모드에서만 씁니다 — 이번 세션에는 심지 않았습니다.');
      else {
        // 키가 없으면 GLM이 배정된 등급을 '품질' 프리셋 값으로 바꿔 넘긴다(역할이 GLM persona로 풀리지 않게)
        const st = keyOk ? p.tiers : tiers.withoutGlm(tiers.normalizeTiers(p.tiers, undefined, p.tiers ? null : p.worker)).tiers;
        try { const studio = await getStudio(); await studio.ensureStudio(p.path, { tiers: st, mainModel: p.main && p.main.model }); } // 실패는 경고로만 — 채팅은 계속 연다
        catch (e) { warn(`스튜디오 조직도 심기 실패(${p.name}): ${msg(e)}`); }
      }
    }
    let b;
    try {
      const buildChat = await getBuildChat();
      const extra = { ...sessionExtra(p) };
      if (resume) extra.resume = resume;
      const over = { model, effort, appendExtra };
      if (isEv(p)) over.today = localToday(new Date(clock())); // 오늘 날짜는 주입 가능한 시계에서(없으면 실제 시각)
      // 키(비밀값)는 여기서 환경으로만 흘러 들어가고, 반환값·이벤트·로그에는 나가지 않는다.
      b = buildChat(sessionData(p, extra), { env: envBase, key: p.mode === 'glm' ? loadKey() : '', home, hasKey: keyOk }, over);
    } catch (e) { return { ok: false, error: msg(e) }; }
    if (!b || b.error) return { ok: false, error: (b && b.error) || '채팅 세션을 만들지 못했습니다' };
    const claudePath = resolveClaudeExe();
    if (!claudePath) return { ok: false, error: 'claude 실행 파일을 찾을 수 없습니다. Claude Code(네이티브 설치)를 확인하세요' };
    const chatId = id || newChatId();
    let r;
    try {
      r = await chatHost.open({
        id: chatId, cwd: p.path, env: b.env, model: b.model, effort: b.effort, resume: b.resume || undefined,
        forkSession: b.resume && forkSession ? true : undefined,
        permissionMode: b.permissionMode || undefined, claudePath, extraArgs: b.extraArgs, appendSystemPrompt: b.appendSystemPrompt || undefined,
        systemPrompt: typeof b.systemPrompt === 'string' && b.systemPrompt ? b.systemPrompt : undefined, // 일상 대화 프롬프트
        settingSources: Array.isArray(b.settingSources) ? b.settingSources : undefined, // 빈 배열도 준 것으로 본다
        kind: p.kind || undefined, // 세션 정보에 실어 나간다(일상 대화 식별)
      });
    } catch (e) { return { ok: false, error: msg(e) }; }
    if (!r || r.ok !== true) return { ok: false, error: (r && r.error) || '채팅 세션을 열지 못했습니다' };
    chatProject.set(chatId, p.id);
    return { ok: true, chatId, model: b.model, effort: b.effort };
  }
  async function chatOpen(d) {
    const projectId = d && typeof d === 'object' ? d.projectId : null;
    const wantResume = d && typeof d === 'object' ? d.resume : undefined;
    const p = findProject(projectId);
    if (!p) return { ok: false, error: '프로젝트를 찾을 수 없습니다' };
    if (p.remote) return { ok: false, error: '원격 프로젝트는 채팅을 아직 지원하지 않습니다. 터미널로 여세요' };
    if (isEv(p)) { // 일상 대화: 폴더가 없으면 만든다(실패는 기존 오류 형식으로)
      const made = ensureEverydayDir(p);
      if (!made.ok) return made;
    } else if (!existsSync(p.path)) return { ok: false, error: `폴더가 없습니다: ${p.path}` };
    let resume;
    if (wantResume !== undefined && wantResume !== null && wantResume !== '') {
      if (!isSessionId(wantResume)) return { ok: false, error: '이어하기 세션 id가 UUID 형식이 아닙니다' };
      resume = wantResume;
    }
    if (!isEv(p) && p.mode === 'glm' && !hasKey()) return { ok: false, error: 'GLM만 모드는 z.ai 키가 필요합니다. 설정에서 z.ai 키를 저장하세요' }; // 일상 대화는 키 없이도 연다
    const r = await openChatSession(p, { resume });
    return r.ok ? { ok: true, chatId: r.chatId } : { ok: false, error: r.error };
  }
  const chatIdOk = id => CHAT_ID_RE.test(String(id || ''));
  function chatSend(chatId, d) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    const m = obj(d);
    return chatHost.send(chatId, { text: m.text, images: Array.isArray(m.images) ? m.images : undefined });
  }
  function chatRespond(chatId, requestId, answer) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    if (typeof requestId !== 'string' || !requestId) return { ok: false, error: '요청 id가 올바르지 않습니다' };
    return chatHost.respond(chatId, requestId, answer && typeof answer === 'object' ? answer : {});
  }
  function chatInterrupt(chatId) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    return chatHost.interrupt(chatId);
  }
  function chatClose(chatId) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    const closed = chatHost.close(chatId);
    chatProject.delete(chatId);
    return closed ? { ok: true } : { ok: false, error: '세션을 찾을 수 없습니다' };
  }
  async function chatSetModel(chatId, model) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    if (typeof model !== 'string' || !model.trim()) return { ok: false, error: '모델 이름이 올바르지 않습니다' };
    return chatHost.setModel(chatId, model.trim());
  }
  async function chatSetPermissionMode(chatId, mode) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다' };
    if (typeof mode !== 'string' || !mode.trim()) return { ok: false, error: '권한 모드가 올바르지 않습니다' };
    return chatHost.setPermissionMode(chatId, mode.trim());
  }
  async function chatCommands(chatId) {
    if (!chatIdOk(chatId)) return { ok: false, error: '채팅 id 형식이 올바르지 않습니다', commands: [] };
    try { return { ok: true, commands: await chatHost.commands(chatId) }; }
    catch (e) { return { ok: false, error: msg(e), commands: [] }; }
  }
  function chatList() {
    const live = chatHost.list().filter(s => !room.owns(s.id)); // 방 참가자 세션은 일반 채팅에 내보내지 않는다
    const ids = new Set(live.map(s => s.id));
    for (const id of [...chatProject.keys()]) if (!ids.has(id) && !room.owns(id)) chatProject.delete(id); // 저절로 닫힌 세션 정리
    return { ok: true, chats: live.map(s => ({ ...s, projectId: chatProject.get(s.id) || null })) };
  }

  // ── 대화방 ──
  /** 참가자 세션 열기(roomHost에 주입): 폴더 설정으로 세션을 조립해 chatHost.open까지 한다.
   *  roomHost가 bridge 안쪽을 필요로 하므로, 순환은 이 클로저 주입으로 푼다(roomHost는 bridge를 모른다). */
  async function openParticipant(d) {
    const m = d && typeof d === 'object' ? d : {};
    const v = chatProjectOk(m.projectId);
    if (!v.ok) return v;
    if (m.model !== undefined && m.model !== null && !validModel(m.model)) return { ok: false, error: '참가자 모델 이름이 올바르지 않습니다' };
    if (m.effort !== undefined && m.effort !== null && !validEffort(m.effort)) return { ok: false, error: '참가자 effort가 올바르지 않습니다' };
    const resume = typeof m.resume === 'string' && m.resume ? m.resume : undefined;
    const r = await openChatSession(v.p, {
      id: typeof m.chatId === 'string' && m.chatId ? m.chatId : newChatId(),
      model: m.model || undefined, effort: m.effort || undefined,
      appendExtra: typeof m.appendSystemPrompt === 'string' && m.appendSystemPrompt ? m.appendSystemPrompt : undefined,
      resume,
      forkSession: resume && m.fork !== false ? true : undefined, // fork 기본값 true: 원본을 복사해 참가
    });
    if (!r.ok) return r;
    return { ok: true, model: r.model, effort: r.effort };
  }
  const room = roomHost || createRoomHost({
    chatHost,
    openParticipant,
    onEvent: typeof onRoomEvent === 'function' ? onRoomEvent : () => {},
    newChatId,
    ...(typeof now === 'function' ? { now } : {}),
  });
  const roomIdOk = id => ROOM_ID_RE.test(String(id || ''));
  /** 참가자 정의의 표시 이름(오류 문구에 쓴다): 정한 이름 또는 A/B. */
  const partWho = (o, i) => (o && typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 20) : (i === 0 ? 'A' : 'B'));
  async function roomOpen(d) {
    const m = d && typeof d === 'object' ? d : {};
    const raw = Array.isArray(m.participants) ? m.participants : [];
    for (const p of raw) { // 모델 override는 세션을 열기 전에 미리 검증한다
      const o = p && typeof p === 'object' ? p : {};
      if (o.model !== undefined && o.model !== null && !validModel(o.model)) return { ok: false, error: '참가자 모델 이름이 올바르지 않습니다' };
      if (o.effort !== undefined && o.effort !== null && !validEffort(o.effort)) return { ok: false, error: '참가자 effort가 올바르지 않습니다' };
    }
    // 참가자별 폴더·이어받기: 세션을 열기 전에 전부 검증하고 표시 정보(folder·sourceTitle)를 채운다
    const parts = [];
    for (let i = 0; i < Math.min(raw.length, 2); i++) {
      const o = raw[i] && typeof raw[i] === 'object' ? raw[i] : {};
      const who = partWho(o, i);
      const pid = typeof o.projectId === 'string' && o.projectId.trim() ? o.projectId.trim()
        : (typeof m.projectId === 'string' ? m.projectId : '');
      const v = chatProjectOk(pid);
      if (!v.ok) return { ok: false, error: `${who}: ${v.error}` };
      const out = { ...o, projectId: pid, folder: folderLabel(v.p.path) };
      if (o.resume !== undefined && o.resume !== null && o.resume !== '') {
        if (!isSessionId(o.resume)) return { ok: false, error: `${who}: 이어하기 세션 id가 UUID 형식이 아닙니다` };
        let ses = null;
        try { ses = await history.getSession(historyConfigDir(v.p), v.p.path, o.resume); } catch { /* 없는 것으로 본다 */ }
        if (!ses) return { ok: false, error: `${who}가 고른 대화를 찾을 수 없습니다` };
        out.resume = o.resume;
        out.sourceTitle = String(ses.title || '').slice(0, 60) || null;
      } else {
        delete out.resume;
        delete out.fork; // 새 세션 참가자는 fork를 보내지 않는다
      }
      parts.push(out);
    }
    // 두 참가자가 같은 원본 대화를 모두 그대로(fork 없이) 이어 쓰는 조합은 거부한다
    if (parts.length === 2 && parts[0].resume && parts[0].resume === parts[1].resume && parts[0].fork === false && parts[1].fork === false) {
      return { ok: false, error: '두 참가자가 같은 원본 대화를 그대로 이어 쓰려고 합니다. 한쪽은 복사본으로 참가하세요' };
    }
    const r = await room.open(parts.length ? { ...m, participants: parts } : m);
    if (!r || r.ok !== true) return { ok: false, error: (r && r.error) || '방을 열지 못했습니다' };
    return { ok: true, room: r.room, snapshot: room.get(r.room) };
  }
  function roomSend(d) {
    const m = d && typeof d === 'object' ? d : {};
    if (!roomIdOk(m.room)) return { ok: false, error: '방 id 형식이 올바르지 않습니다' };
    if (typeof m.text !== 'string') return { ok: false, error: '보낼 내용이 없습니다' };
    return room.send(m.room, { text: m.text });
  }
  const roomIdErr = { ok: false, error: '방 id 형식이 올바르지 않습니다' };
  function roomPause(d) { const m = obj(d); return roomIdOk(m.room) ? room.pause(m.room) : { ...roomIdErr }; }
  function roomResume(d) { const m = obj(d); return roomIdOk(m.room) ? room.resume(m.room) : { ...roomIdErr }; }
  function roomStop(d) { const m = obj(d); return roomIdOk(m.room) ? room.stop(m.room) : { ...roomIdErr }; }
  function roomClose(d) { const m = obj(d); return roomIdOk(m.room) ? room.close(m.room) : { ...roomIdErr }; }
  function roomRespond(d) {
    const m = d && typeof d === 'object' ? d : {};
    if (!roomIdOk(m.room)) return { ...roomIdErr };
    if (typeof m.requestId !== 'string' || !m.requestId) return { ok: false, error: '요청 id가 올바르지 않습니다' };
    return room.respond(m.room, m);
  }
  function roomList() { return { ok: true, rooms: room.list() }; }

  /** 앱 종료·창 닫힘: 모든 채팅 세션과 실행 기록 감시를 닫는다 */
  function closeAll() {
    try { chatHost.closeAll(); } catch { /* 이미 닫힘 */ }
    for (const id of [...watchers.keys()]) runsUnwatch(id);
  }

  return {
    historyList, historyRead, historySearch, runsList, runsRead, runsWatch, runsUnwatch,
    studioOrg, chatOpen, chatSend, chatRespond, chatInterrupt, chatClose, chatSetModel,
    chatSetPermissionMode, chatCommands, chatList, closeAll,
    roomOpen, roomSend, roomPause, roomResume, roomStop, roomClose, roomRespond, roomList,
    roomHost: room,
  };
}

module.exports = { createBridge, CHAT_ID_RE };
