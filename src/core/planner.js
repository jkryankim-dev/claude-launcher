'use strict';
// 플래너(할 일·메모) 저장: <런처홈>/planner.json 한 파일을 읽고 고치는 순수 Node 모듈(Electron 의존 없음).
// - 상태는 항상 normalize를 거친 형식({version, tasks[], memos[]})으로 다룬다. 파일 입출력은 load/save뿐.
// - add/update/remove/toggle/markNotified는 원본을 고치지 않고 새 state를 돌려준다.
// - 시간 비교·기록에 쓰는 '지금'은 호출자가 인자(now, Date)로 넘긴다(테스트 가능하게).
//   load의 백업 파일 이름과 인자가 빠진 now의 대체값에만 실제 시각을 쓴다.
// - due는 시간대 없는 로컬 벽시각 문자열 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:mm'.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

const emptyState = () => ({ version: 1, tasks: [], memos: [] });

/** 인자로 받은 now를 Date로. 못 쓰는 값이면 실제 지금(기록용 필드라 결정성이 필요 없다). */
function toDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  const d = new Date(now);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}
const iso = now => toDate(now).toISOString();

/** 항목 id. prefix는 't'/'m'처럼 짧은 문자열. */
function newId(prefix) {
  const p = String(prefix == null ? '' : prefix).trim() || 'id';
  return `${p}_${crypto.randomBytes(6).toString('hex')}`;
}

function daysInMonth(y, mo) { return new Date(y, mo, 0).getDate(); }

/** due 문자열 검증·정리. 형식·달력상 날짜가 틀리면 null. */
function normalizeDue(v) {
  if (typeof v !== 'string') return null;
  const m = DUE_RE.exec(v.trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12) return null;
  if (d < 1 || d > daysInMonth(y, mo)) return null;
  if (m[4] != null && (+m[4] > 23 || +m[5] > 59)) return null;
  return v.trim();
}

/** due의 로컬 날짜·시각 조각. due가 정상 형식일 때만 부른다. */
function dueParts(due) {
  const m = DUE_RE.exec(due);
  return { y: +m[1], mo: +m[2], d: +m[3], h: m[4] != null ? +m[4] : null, mi: m[5] != null ? +m[5] : null };
}

const normScope = v => (typeof v === 'string' && v.trim() ? v.trim() : 'global');
const validTs = v => typeof v === 'string' && v.trim() && Number.isFinite(Date.parse(v));

/** 구글 캘린더 등록 부기. eventId가 없으면(등록 안 됨·깨진 값) null. */
function normGcal(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
  const eventId = typeof g.eventId === 'string' ? g.eventId.trim() : '';
  if (!eventId) return null;
  return { eventId, htmlLink: typeof g.htmlLink === 'string' ? g.htmlLink : '', addedAt: validTs(g.addedAt) ? g.addedAt : null };
}

function normTask(t) {
  if (!t || typeof t !== 'object') return null;
  const title = typeof t.title === 'string' ? t.title.trim() : '';
  if (!title) return null; // 제목 없는 할 일은 버린다
  const done = t.done === true;
  return {
    id: typeof t.id === 'string' && t.id.trim() ? t.id.trim() : newId('t'),
    scope: normScope(t.scope),
    title,
    notes: typeof t.notes === 'string' ? t.notes : '',
    due: normalizeDue(t.due),
    remind: t.remind === true,
    done,
    doneAt: done && validTs(t.doneAt) ? t.doneAt : null, // 안 끝낸 항목의 doneAt는 못 믿는다
    createdAt: validTs(t.createdAt) ? t.createdAt : null,
    updatedAt: validTs(t.updatedAt) ? t.updatedAt : null,
    notified: t.notified === true,
    gcal: normGcal(t.gcal),
  };
}

function normMemo(m) {
  if (!m || typeof m !== 'object') return null;
  const text = typeof m.text === 'string' ? m.text : '';
  if (!text.trim()) return null; // 빈 메모는 저장할 게 없다
  return {
    id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : newId('m'),
    scope: normScope(m.scope),
    text,
    pinned: m.pinned === true,
    createdAt: validTs(m.createdAt) ? m.createdAt : null,
    updatedAt: validTs(m.updatedAt) ? m.updatedAt : null,
  };
}

/** 깨진 값·모르는 키·잘못된 타입을 고쳐 받아들이고, 살아남은 항목만 정해진 순서의 키로 다시 만든다.
 *  id 없는 항목엔 id를 만들고, 중복 id는 앞의 것을 남긴다. raw가 null·문자열·배열이면 빈 상태. */
function normalize(raw) {
  const out = emptyState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const seen = new Set();
  for (const t of Array.isArray(raw.tasks) ? raw.tasks : []) {
    const n = normTask(t);
    if (!n || seen.has(n.id)) continue; // 중복 id는 뒤의 것을 버린다
    seen.add(n.id);
    out.tasks.push(n);
  }
  const seenM = new Set();
  for (const m of Array.isArray(raw.memos) ? raw.memos : []) {
    const n = normMemo(m);
    if (!n || seenM.has(n.id)) continue;
    seenM.add(n.id);
    out.memos.push(n);
  }
  return out;
}

/** 파일이 없으면 빈 상태. JSON이 깨졌으면 <file>.bak-<로컬 타임스탬프>로 옮겨 보존하고 빈 상태. */
function load(file, opts = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return emptyState(); }
  let raw;
  try { raw = JSON.parse(text); } catch {
    const now = toDate(opts.now);
    const p = n => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${p(now.getMilliseconds())}`;
    try { fs.renameSync(file, `${file}.bak-${stamp}`); } catch { /* 옮기지 못해도 빈 상태로 시작 */ }
    return emptyState();
  }
  return normalize(raw);
}

/** normalize 후 임시 파일에 쓰고 rename(원자적 저장). 실패하면 임시 파일을 지우고 예외를 그대로 올린다. */
function save(file, state) {
  const n = normalize(state);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(n, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 이미 없음 */ }
    throw e;
  }
  return n;
}

/** 할 일 추가. 제목이 비면 예외(호출자가 입력을 검사하게 티를 낸다). */
function addTask(state, input = {}, now = new Date()) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) throw new Error('할 일 제목이 필요합니다');
  const t = {
    id: newId('t'),
    scope: normScope(input.scope),
    title,
    notes: typeof input.notes === 'string' ? input.notes : '',
    due: normalizeDue(input.due),
    remind: input.remind === true,
    done: false, doneAt: null,
    createdAt: iso(now), updatedAt: iso(now),
    notified: false,
    gcal: null,
  };
  return { ...state, tasks: [...state.tasks, t] };
}

function updateTask(state, id, patch, now = new Date()) {
  const i = state.tasks.findIndex(t => t.id === id);
  const tasks = state.tasks.slice();
  if (i >= 0) {
    const cur = tasks[i];
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...cur };
    if ('scope' in p) next.scope = normScope(p.scope);
    if ('title' in p) { const v = typeof p.title === 'string' ? p.title.trim() : ''; if (v) next.title = v; } // 빈 제목으로는 못 바꾼다
    if ('notes' in p) next.notes = typeof p.notes === 'string' ? p.notes : '';
    if ('due' in p) {
      next.due = normalizeDue(p.due);
      if (next.due !== cur.due) next.notified = false; // 기한이 바뀌면 알림 상태를 되돌린다
    }
    if ('remind' in p) next.remind = p.remind === true;
    if ('gcal' in p) next.gcal = normGcal(p.gcal); // 구글 캘린더 등록 부기(한 번만 붙는다)
    if ('done' in p && typeof p.done === 'boolean' && p.done !== cur.done) {
      next.done = p.done;
      next.doneAt = p.done ? iso(now) : null;
    }
    next.updatedAt = iso(now);
    tasks[i] = next;
  }
  return { ...state, tasks };
}

const removeTask = (state, id) => ({ ...state, tasks: state.tasks.filter(t => t.id !== id) });

/** 완료 토글. true가 되면 doneAt=now, false면 null. */
function toggleTask(state, id, now = new Date()) {
  const tasks = state.tasks.map(t => {
    if (t.id !== id) return t;
    const done = !t.done;
    return { ...t, done, doneAt: done ? iso(now) : null, updatedAt: iso(now) };
  });
  return { ...state, tasks };
}

/** 메모 추가. 빈 메모는 예외(빈 메모는 지우는 것으로 표현한다). */
function addMemo(state, input = {}, now = new Date()) {
  const text = typeof input.text === 'string' ? input.text : '';
  if (!text.trim()) throw new Error('메모 내용이 필요합니다');
  const m = {
    id: newId('m'),
    scope: normScope(input.scope),
    text,
    pinned: input.pinned === true,
    createdAt: iso(now), updatedAt: iso(now),
  };
  return { ...state, memos: [...state.memos, m] };
}

function updateMemo(state, id, patch, now = new Date()) {
  const i = state.memos.findIndex(m => m.id === id);
  const memos = state.memos.slice();
  if (i >= 0) {
    const next = { ...memos[i] };
    const p = patch && typeof patch === 'object' ? patch : {};
    if ('scope' in p) next.scope = normScope(p.scope);
    if ('text' in p) { if (typeof p.text === 'string' && p.text.trim()) next.text = p.text; } // 빈 문자열로는 못 바꾼다(지우기는 removeMemo)
    if ('pinned' in p) next.pinned = p.pinned === true;
    next.updatedAt = iso(now);
    memos[i] = next;
  }
  return { ...state, memos };
}

const removeMemo = (state, id) => ({ ...state, memos: state.memos.filter(m => m.id !== id) });

/** scope별로 볼 범위를 정한다. scope 'global'이면 전역만, projectId면 includeGlobal에 따라 전역을 섞는다. */
function scopeFilter(opts = {}) {
  const scope = typeof opts.scope === 'string' && opts.scope.trim() ? opts.scope.trim() : 'global';
  const want = scope === 'global' ? ['global'] : opts.includeGlobal === true ? ['global', scope] : [scope];
  return t => want.includes(t.scope);
}

const tsMs = v => { const x = Date.parse(v); return Number.isFinite(x) ? x : 0; };

/** 할 일 정렬: 미완료(due 있는 것 이른 순 → due 없는 것 생성 순) 먼저, 완료는 doneAt 최근 순. */
function listTasks(state, opts = {}) {
  return state.tasks.filter(scopeFilter(opts)).slice().sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.done) {
      if (a.due && b.due) return a.due < b.due ? -1 : a.due > b.due ? 1 : 0; // 'YYYY-MM-DD[T]..' 문자열 비교가 곧 시간순
      if (a.due) return -1;
      if (b.due) return 1;
      return tsMs(a.createdAt) - tsMs(b.createdAt);
    }
    return tsMs(b.doneAt) - tsMs(a.doneAt);
  });
}

/** 메모 정렬: 고정(pinned) 먼저, 그 안에서 updatedAt 최근 순. */
function listMemos(state, opts = {}) {
  return state.memos.filter(scopeFilter(opts)).slice().sort((a, b) =>
    (b.pinned === true) - (a.pinned === true) || tsMs(b.updatedAt) - tsMs(a.updatedAt));
}

/** 로컬 날짜 기준으로 due를 분류. 시각을 가진 due도 날짜로만 가른다(그날이 지나야 overdue). */
function classifyDue(task, now) {
  const due = normalizeDue(task && task.due);
  if (!due) return 'none';
  const p = dueParts(due);
  const n = toDate(now);
  const dayDiff = Math.round((Date.UTC(p.y, p.mo - 1, p.d) - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  if (dayDiff < 0) return 'overdue';
  if (dayDiff === 0) return 'today';
  if (dayDiff === 1) return 'tomorrow';
  if (dayDiff <= 7) return 'week';
  return 'later';
}

/** 알림 대상: remind=true·미완료·notified=false이고 due가 지났거나 due 날짜의 09:00이 지난 할 일(due 순). */
function dueReminders(state, now) {
  const n = toDate(now).getTime();
  const dueMs = due => {
    const p = dueParts(due);
    return p.h != null ? new Date(p.y, p.mo - 1, p.d, p.h, p.mi).getTime() : new Date(p.y, p.mo - 1, p.d, 9, 0).getTime();
  };
  return state.tasks
    .filter(t => t.remind === true && t.done === false && t.notified === false && t.due)
    .map(t => ({ t, at: dueMs(t.due) }))
    .filter(x => x.at <= n)
    .sort((a, b) => a.at - b.at)
    .map(x => x.t);
}

/** 알림 보냄 표시. notified는 기록 부기라 updatedAt은 건드리지 않는다. ids는 목록 또는 id 하나. */
function markNotified(state, ids) {
  const list = Array.isArray(ids) ? ids : ids == null ? [] : [ids];
  const set = new Set(list.map(String));
  if (!set.size) return { ...state, tasks: state.tasks.slice() };
  const tasks = state.tasks.map(t => (set.has(t.id) && t.notified !== true ? { ...t, notified: true } : t));
  return { ...state, tasks };
}

module.exports = {
  normalize, load, save, newId,
  addTask, updateTask, removeTask, toggleTask,
  addMemo, updateMemo, removeMemo,
  listTasks, listMemos, classifyDue, dueReminders, markNotified,
};
