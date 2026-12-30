'use strict';
// 런처 설정(config.json): 새 폴더 기본값, 프로젝트 목록, 앱 설정, 직접 추가한 모델
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const remote = require('./remote');
const tiers = require('./tiers');

const MODES = ['split', 'claude', 'glm'];
const OPEN_WITH = ['inapp', 'tab', 'window', 'vscode', 'chat'];
// 기본 메인 모델은 sonnet — 요금제에 Fable이 없으면 rate_limit(크레딧 없음) 오류가 난다. 저장된 값은 normalize가 바꾸지 않는다.
const DEFAULTS = { mode: 'split', main: { model: 'sonnet', effort: 'medium' }, worker: { model: 'glm-5.3', effort: 'max' }, tiers: tiers.TIER_DEFAULTS, openWith: 'inapp', extraArgs: '', ext: { studio: false } };
const SETTINGS = { autoUpdate: true, terminal: 'wt', keepShell: true, claudeMd: true, githubToken: '', catalogUrl: '', zaiBaseUrl: 'https://api.z.ai/api/anthropic', glmConfigDir: '' };

// 일상 대화(코딩이 아닌 개인 비서 세션) 고정 특수 프로젝트: id·kind가 'everyday'이고 mode·openWith·ext가 고정이다.
const EVERYDAY_ID = 'everyday';
const isEveryday = p => !!(p && p.kind === 'everyday');
// 일상 대화 새 항목의 main: 가벼운 용도라 저장된 기본값·DEFAULTS와 무관하게 sonnet으로 고정한다(이미 있는 항목은 그대로 둔다).
const EVERYDAY_MAIN = { model: 'sonnet', effort: 'medium' };

const str = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d);
const clone = o => JSON.parse(JSON.stringify(o));
const newId = () => crypto.randomBytes(4).toString('hex');

function readJSON(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJSON(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const s = JSON.stringify(o, null, 2);
  try { fs.writeFileSync(f + '.tmp', s); fs.renameSync(f + '.tmp', f); } catch { fs.writeFileSync(f, s); }
}
// worker는 이제 "GLM만(비상구) 모드"의 모델이다. 분담 모드의 작업자 모델은 tiers(등급 배정표)가 정한다.
// legacy=true(파일에서 읽을 때): tiers 없는 옛 형식이면 worker(GLM)를 t2로 옮겨 사용자가 고른 모델을 잃지 않게 한다.
// legacy=false(updateProject): tiers가 안 온 갱신은 기존 등급을 그대로 둔다.
function profile(x, base, legacy = true) {
  x = x && typeof x === 'object' ? x : {};
  const hasTiers = x.tiers && typeof x.tiers === 'object' && !Array.isArray(x.tiers);
  return {
    mode: MODES.includes(x.mode) ? x.mode : base.mode,
    main: { model: str(x.main?.model, base.main.model), effort: str(x.main?.effort, base.main.effort) },
    worker: { model: str(x.worker?.model, base.worker.model), effort: str(x.worker?.effort, base.worker.effort) },
    tiers: tiers.normalizeTiers(x.tiers, base.tiers, !hasTiers && legacy && x.worker && typeof x.worker === 'object' ? x.worker : null),
    openWith: OPEN_WITH.includes(x.openWith) ? x.openWith : base.openWith,
    extraArgs: typeof x.extraArgs === 'string' ? x.extraArgs.trim() : base.extraArgs,
    ext: { studio: typeof x.ext?.studio === 'boolean' ? x.ext.studio : base.ext.studio }, // 모르는 ext 키는 버린다
  };
}
function models(list) {
  return (Array.isArray(list) ? list : [])
    .filter(m => m && typeof m.id === 'string' && m.id.trim())
    .map(m => ({ id: m.id.trim(), label: str(m.label, m.id.trim()), efforts: Array.isArray(m.efforts) ? m.efforts.filter(e => typeof e === 'string') : [] }));
}
function normalize(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const defaults = profile(raw.defaults, DEFAULTS);
  const settings = { ...SETTINGS };
  for (const k of Object.keys(SETTINGS)) if (raw.settings && typeof raw.settings[k] === typeof SETTINGS[k]) settings[k] = raw.settings[k];
  const seen = new Set(), projects = [];
  let everydaySeen = false; // 일상 대화 항목은 정확히 하나만 남긴다(첫 번째 것)
  for (const p of Array.isArray(raw.projects) ? raw.projects : []) {
    if (!p || typeof p.path !== 'string' || !p.path.trim()) continue;
    // id가 'everyday'인데 kind가 없는 항목, kind는 everyday인데 id가 다른 항목도 일상 대화로 본다(하나로 정리).
    const ev = p.kind === 'everyday' || p.id === EVERYDAY_ID;
    if (ev && everydaySeen) continue;
    // 원격 프로젝트: remote가 있으면 정규화하고, 유효하지 않으면 버린다(로컬 경로로 오해하면 안 된다). 일상 대화는 remote를 쓰지 않는다.
    const r = !ev && p.remote ? remote.normalizeRemote(p.remote) : null;
    if (!ev && p.remote && !r) continue;
    const rp = r ? remote.cleanPath(p.path) : p.path;
    if (r && !rp) continue;
    let id = ev ? EVERYDAY_ID : (typeof p.id === 'string' && /^[a-z0-9]{4,16}$/.test(p.id) ? p.id : newId());
    if (!ev) while (seen.has(id)) id = newId(); // 'everyday' id는 위에서 하나로 정리했으므로 겹치지 않는다
    seen.add(id);
    const proj = { id, name: str(p.name, r ? remote.baseName(rp) : path.basename(p.path) || p.path), path: rp, ...profile(p, defaults) };
    if (r) proj.remote = r; // remote 없는 옛 형식 프로젝트에는 이 키를 만들지 않는다
    if (ev) {
      everydaySeen = true;
      // 일상 대화 고정 필드: 저장된 값이 달라도 정규화하면 표대로 돌아온다. main.model·main.effort·extraArgs만 사용자 값.
      Object.assign(proj, { kind: 'everyday', id: EVERYDAY_ID, name: '일상 대화', mode: 'claude', openWith: 'chat', ext: { studio: false } });
    }
    projects.push(proj);
  }
  return { version: 1, setupDone: raw.setupDone === true, defaults, settings, projects, userModels: { claude: models(raw.userModels?.claude), glm: models(raw.userModels?.glm) } };
}
const load = f => normalize(readJSON(f));
const save = (f, c) => writeJSON(f, normalize(c));
function samePath(a, b) {
  const x = path.resolve(a), y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
function addProject(c, dir) {
  const abs = path.resolve(dir);
  const hit = c.projects.find(p => !p.remote && samePath(p.path, abs)); // 원격 프로젝트와는 비교하지 않는다(같은 경로 문자열이어도 다른 프로젝트)
  if (hit) return hit;
  // 스튜디오 조직도는 남의 폴더에 파일을 심는 기능이다 — 기본값이 켜져 있어도 새 폴더는 항상 꺼진 상태로 시작한다.
  const p = { id: newId(), name: path.basename(abs) || abs, path: abs, ...clone(c.defaults), ext: { studio: false } };
  c.projects.push(p);
  return p;
}
/** 원격 프로젝트 추가. 중복은 같은 대상 + 같은 원격 경로(대소문자·구분자 무시). 잘못된 host/path면 null */
function addRemoteProject(c, { host, user, port, path: remotePath, name } = {}) {
  const r = remote.normalizeRemote({ host, user, port });
  if (!r) return null;
  const rp = remote.cleanPath(remotePath);
  if (!rp) return null;
  const evHit = c.projects.find(isEveryday);
  if (evHit && samePath(evHit.path, rp)) return evHit; // 일상 대화 폴더와 같은 경로면 새 항목을 만들지 않는다
  const norm = s => String(s).replace(/\\/g, '/').toLowerCase();
  const hit = c.projects.find(p => p.remote && remote.sameTarget(p.remote, r) && norm(p.path) === norm(rp));
  if (hit) return hit;
  const p = { id: newId(), name: str(name, remote.baseName(rp)), path: rp, ...clone(c.defaults), ext: { studio: false }, remote: r };
  c.projects.push(p);
  return p;
}
function updateProject(c, p) {
  const i = c.projects.findIndex(x => x.id === p?.id);
  if (i < 0) return null;
  const cur = c.projects[i];
  if (isEveryday(cur)) {
    // 일상 대화는 main.model·main.effort·extraArgs만 바꿀 수 있다. path·mode·openWith·remote·ext·kind·name 변경은 무시한다.
    const patch = p && typeof p === 'object' ? p : {};
    const base = { ...cur, mode: 'claude', openWith: 'chat', ext: { studio: false } };
    const next = { id: EVERYDAY_ID, kind: 'everyday', name: '일상 대화', path: cur.path, ...profile({ main: patch.main, extraArgs: patch.extraArgs }, base, false) };
    c.projects[i] = next;
    return next;
  }
  let r = cur.remote || null;
  let nextPath = r ? cur.path : str(p.path, cur.path); // 로컬은 기존처럼 path 수정 허용
  if (r) {
    // 원격 프로젝트: path·remote(host/user/port) 수정을 받는다(정규화·검증 후, 잘못된 값은 무시).
    if (p.remote && typeof p.remote === 'object') {
      const n = remote.normalizeRemote({
        host: p.remote.host !== undefined ? p.remote.host : r.host,
        user: p.remote.user !== undefined ? p.remote.user : r.user,
        port: p.remote.port !== undefined ? p.remote.port : r.port,
      });
      if (n) r = n;
    }
    if (typeof p.path === 'string' && p.path.trim()) {
      const cp = remote.cleanPath(p.path);
      if (cp) nextPath = cp;
    }
  } // 로컬 프로젝트에 remote를 붙이거나 원격에서 떼는 변경은 무시한다.
  const next = { id: cur.id, name: str(p.name, cur.name), path: nextPath, ...profile(p, cur, false) };
  if (r) next.remote = r;
  c.projects[i] = next;
  return next;
}
function removeProject(c, id) {
  if (id === EVERYDAY_ID) return; // 일상 대화는 지우지 않는다(조용히 무시)
  c.projects = c.projects.filter(p => p.id !== id);
}
function moveProject(c, id, delta) {
  const i = c.projects.findIndex(p => p.id === id), j = i + delta;
  if (i < 0 || j < 0 || j >= c.projects.length) return;
  const [p] = c.projects.splice(i, 1);
  c.projects.splice(j, 0, p);
}
/** 일상 대화 항목 보장: 없으면 path = <런처 홈>\everyday로 만들어 목록 맨 앞에 넣는다.
 *  있으면 런처 홈이 바뀌어 path가 어긋날 때 고친다. 바꾼 것이 있으면 true, 없으면 false.
 *  homeDir이 비어 있으면 아무것도 하지 않는다. 항목을 새로 만들지는 않는다(normalize의 일이 아니다). */
function ensureEveryday(c, homeDir) {
  if (!c || typeof c !== 'object' || typeof homeDir !== 'string' || !homeDir.trim()) return false;
  if (!Array.isArray(c.projects)) c.projects = [];
  const want = path.join(homeDir, 'everyday');
  const i = c.projects.findIndex(isEveryday);
  if (i < 0) {
    c.projects.unshift({ id: EVERYDAY_ID, kind: 'everyday', name: '일상 대화', path: want, ...profile({}, { ...DEFAULTS, main: EVERYDAY_MAIN }), mode: 'claude', openWith: 'chat', ext: { studio: false } });
    return true;
  }
  const cur = c.projects[i];
  if (typeof cur.path !== 'string' || !samePath(cur.path, want)) { cur.path = want; return true; }
  return false;
}
/** 전역 심기 판단(z.ai 키 없는 사용자에게 GLM 지침이 들어가지 않게): 설정을 마친 뒤에도
 *  z.ai 키가 있어야만 위임 스킬(~/.claude/skills/glm-delegate)과 CLAUDE.md 분담 구간을 심는다.
 *  claudeMdEnabled는 CLAUDE.md 구간에만 적용되는 추가 토글이고, 키가 없으면 둘 다 심지 않는다
 *  (이미 심어 있는 것을 지우는 일은 호출부가 원래 하지 않는다). 순수 함수(테스트 대상). */
function shouldPlantGlm({ setupDone, hasKey, claudeMdEnabled } = {}) {
  const base = setupDone === true && hasKey === true;
  return { skill: base, claudeMd: base && claudeMdEnabled === true };
}

/** 첫 실행 설정 완료의 기본값: z.ai 키가 없으면 GLM을 쓰지 않는 배정표로 바꾼다(키를 나중에 넣으면 다음부터 살아난다).
 *  사용자가 설정 화면에서 배정표를 직접 고쳐 보낸 값(tiers 객체)이 있으면 그 값에서 GLM이 배정된 등급만
 *  '품질' 프리셋 값으로 대체하고, 없으면 '품질' 프리셋 그대로다. 키가 있으면 정규화만 한다. mode 등 다른 필드는 그대로. */
function setupDefaults(raw, hasKey) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const d = profile(x, DEFAULTS);
  if (hasKey === false) {
    const userTiers = x.tiers && typeof x.tiers === 'object' && !Array.isArray(x.tiers);
    d.tiers = userTiers ? tiers.normalizeTiers(tiers.withoutGlm(d.tiers).tiers) : clone(tiers.TIER_PRESETS.quality.tiers);
  }
  return d;
}

module.exports = { MODES, OPEN_WITH, DEFAULTS, SETTINGS, EVERYDAY_ID, isEveryday, normalize, load, save, addProject, addRemoteProject, updateProject, removeProject, moveProject, ensureEveryday, shouldPlantGlm, setupDefaults, readJSON, writeJSON, newId };
