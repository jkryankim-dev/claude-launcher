#!/usr/bin/env node
/**
 * start-session.mjs — Claude 런처 세션 시작기
 * Windows Terminal 탭(또는 콘솔 창) 안에서 실행된다. 런처가 열기 직전에 써 둔
 * <런처 폴더>/sessions/<projectId>.json을 읽어 환경을 만들고, 그 폴더에서 claude를 띄운다.
 *   node start-session.mjs --project <id> [--home <런처 폴더>] [--dry-run]
 * 런처가 %APPDATA%\claude-launcher\runtime\ 에 설치·갱신한다.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const IS_WIN = process.platform === 'win32';
const ZAI_URL = 'https://api.z.ai/api/anthropic';
const STRIP = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_)/i;
const STRIP_EXACT = new Set(['CLAUDECODE', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_ALWAYS_ENABLE_EFFORT', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'GLM_WORKER', 'GLM_DELEGATE', 'GLM_MODEL', 'GLM_EFFORT', 'GLM_TIERS', 'GLM_KEY_FILE', 'GLM_BASE_URL', 'GLM_FAST_MODEL']);
const MODE_NAME = { split: '분담', claude: 'Claude만', glm: 'GLM만(비상구)' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = v => typeof v === 'string' && UUID_RE.test(v);
const useEffort = e => !!e && e !== 'off';

// ── 등급 배정표(src/core/tiers.js와 같은 기본값 — 런타임은 core를 require할 수 없어 최소한만 복제) ──
const TIER_IDS = ['t1', 't2', 't3', 't4'];
const TIER_DEFAULTS = {
  t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
  t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
};
const TIER_LABEL = { t1: '단순', t2: '일반', t3: '판단', t4: '심층' };
const isGlm = m => /^glm/i.test(String(m == null ? '' : m).trim());
/** Agent 도구 model 인자로 쓸 별칭. glm이면 null */
export function claudeAlias(m) {
  const v = String(m == null ? '' : m).toLowerCase();
  if (isGlm(v)) return null;
  return ['haiku', 'sonnet', 'opus', 'fable'].find(a => v.includes(a)) || null;
}
/** 세션 JSON의 tiers → 정규화된 t1–t4. tiers가 없으면(옛 세션) 기본값 + worker가 GLM이면 t2←worker */
export function resolveTiers(s) {
  const x = s && s.tiers && typeof s.tiers === 'object' && !Array.isArray(s.tiers) ? s.tiers : null;
  const out = {};
  for (const id of TIER_IDS) {
    const t = x && x[id] && typeof x[id] === 'object' ? x[id] : {};
    out[id] = {
      model: typeof t.model === 'string' && t.model.trim() ? t.model.trim() : TIER_DEFAULTS[id].model,
      effort: typeof t.effort === 'string' ? t.effort.trim() : TIER_DEFAULTS[id].effort,
    };
  }
  const w = s && s.worker;
  if (!x && w && typeof w.model === 'string' && isGlm(w.model)) {
    out.t2 = { model: w.model.trim(), effort: typeof w.effort === 'string' ? w.effort.trim() : out.t2.effort };
  }
  return out;
}
const dot = t => (t.effort ? `${t.model} · ${t.effort}` : t.model);

// ── z.ai 키가 없을 때의 등급 대체(src/core/tiers.js withoutGlm과 같은 규칙 — 런타임은 core를 require할 수 없어 복제) ──
const TIER_NO_KEY = {
  t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' },
  t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' },
};
/** GLM이 배정된 등급을 '품질' 프리셋 값으로 바꾼 새 배정표. GLM이 아닌 등급은 그대로(입력 불변).
 *  → { tiers, replaced } — replaced는 바뀐 등급 id 목록. 객체 아닌 등급은 결과에서 빠진다(호출처는 resolveTiers를 거친 값을 넣는다). */
export function withoutGlmTiers(tiers) {
  const t = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? tiers : {};
  const out = {}, replaced = [];
  for (const id of TIER_IDS) {
    const cur = t[id] && typeof t[id] === 'object' ? t[id] : null;
    if (!cur) continue;
    if (isGlm(cur.model)) { out[id] = { ...TIER_NO_KEY[id] }; replaced.push(id); }
    else out[id] = { model: cur.model, effort: cur.effort };
  }
  return { tiers: out, replaced };
}
const tierNums = ids => ids.map(id => TIER_IDS.indexOf(id) + 1).join('·');

/** 분담(split) 세션에서 메인에게 줄 등급 배정 지침(한국어 마크다운). split이 아니면 ''.
 *  Claude인데 별칭을 모르는 등급은 '메인이 직접'으로 쓰고 warnings(배열)에 한 줄 남긴다. 순수 함수 */
export function renderTierBrief(s, warnings = []) {
  if (!s || s.mode !== 'split') return '';
  const tiers = resolveTiers(s);
  const mainAlias = claudeAlias(s.main && s.main.model);
  const WHAT = {
    t1: '일괄 치환·목록·문서·목업 데이터',
    t2: '명세로 적을 수 있는 구현·테스트·전수 조사(파일 3개 이상 읽는 조사 포함)',
    t3: '명세가 애매한 구현·리뷰·글·기획 초안',
    t4: '설계 검토·원인 불명 버그·까다로운 리팩터링',
  };
  let anyGlm = false, anyAgent = false;
  const rows = TIER_IDS.map((id, i) => {
    const t = tiers[id];
    let where, how;
    if (isGlm(t.model)) {
      anyGlm = true;
      where = dot(t);
      how = `glm-delegate 명세 머리말에 \`tier: ${i + 1}\``;
    } else {
      const alias = claudeAlias(t.model);
      if (!alias) {
        warnings.push(`${i + 1}등급 모델 "${t.model}"의 Claude 별칭(haiku·sonnet·opus·fable)을 알 수 없어 메인이 직접 맡는 것으로 적었습니다.`);
        where = how = '메인이 직접';
      } else if (alias === mainAlias) {
        where = how = '메인이 직접';
      } else {
        anyAgent = true;
        where = alias;
        how = `Agent 도구 \`model: ${alias}\`${t.effort ? `, \`effort: ${t.effort}\`` : ''}`;
      }
    }
    return `| ${i + 1} ${TIER_LABEL[id]} | ${WHAT[id]} | ${where} | ${how} |`;
  });
  const lim = [];
  if (anyGlm) lim.push('GLM 작업자는 최대 5개');
  if (anyAgent) lim.push('Claude 하위 모델(Agent)은 최대 2개까지(구독 한도를 메인과 함께 쓴다)');
  const L = [
    '## 작업 배정표 (이 세션)',
    '메인(너)은 요구 정리·작업 분할·명세 작성·결과 리뷰·최종 판단만 맡는다. 일을 받으면 먼저 등급을 정하고 아래 표대로 맡긴다. 애매하면 낮은 등급부터 맡긴다.',
    '',
    '| 등급 | 어떤 일 | 맡길 곳 | 방법 |',
    '|---|---|---|---|',
    ...rows,
    '',
    '- 직접 처리: 인증·결제·세금 로직, 비밀값이 얽힌 작업, 파일 1개의 몇 줄짜리 수정, 최종 판단.',
    '- 같은 등급에서 2번 실패하면 한 등급 올려 맡긴다. 4등급도 실패하면 직접 한다.',
  ];
  if (lim.length) L.push(`- 동시에 ${lim.join(', ')} 돌린다.`);
  if (anyAgent) {
    L.push('- Agent 도구로 맡길 때는 프롬프트 첫 줄에 "너는 N등급 작업자다. 다시 위임하지 말고 직접 끝낸 뒤, 한 일과 바뀐 파일을 요약해 보고한다."를 넣는다.'
      + (anyGlm ? ' 범위가 넓은 구현은 Agent가 아니라 2등급 명세로 보낸다(범위 제한·검증·되돌리기가 있다).' : ''));
  }
  L.push('- 조직도 역할이 있는 폴더에서는 역할을 고르되, 모델은 그 역할의 등급이 정한다.');
  L.push('- 마치면 "1등급 a건 · 2등급 b건 · 3등급 c건 · 4등급 d건 · 직접 m건"을 한 줄로 보고한다.');
  return L.join('\n');
}

// ── 일상 대화 프롬프트(src/core/everyday.js와 같은 문안 — 런타임은 core를 require할 수 없어 복제) ──
/** 일상 대화의 시스템 프롬프트 전체 문자열. cwd가 없으면 폴더 문단을, today가 없으면 날짜 줄을 뺀다. */
export function everydayPrompt({ cwd, today } = {}) {
  const folder = typeof cwd === 'string' && cwd.trim()
    ? `이 대화의 작업 폴더는 ${cwd} 이다. 사용자가 파일로 저장해 달라고 하면 이 폴더에 저장하고, 저장한 파일 이름을 알려 준다. 사용자가 요청하지 않으면 파일을 만들거나 컴퓨터의 다른 곳을 건드리지 않는다.`
    : null;
  const date = typeof today === 'string' && today.trim() ? `오늘 날짜는 ${today} 이다.` : null;
  return [
    '너는 Claude다. 이 대화에서는 사용자의 일상적인 일을 돕는 개인 비서로 일한다. 질문에 답하기, 글 쓰기와 고치기, 번역, 요약, 자료 조사, 계획 세우기, 생각 정리 같은 일이다.',
    '사용자는 개발자가 아닐 수 있다. 사용자가 먼저 꺼내지 않는 한 코드, 터미널, 파일 경로 이야기를 하지 않는다. 전문 용어는 풀어서 쓴다.',
    '사용자가 쓴 언어로 답한다. 먼저 답을 말하고, 필요한 만큼만 설명을 붙인다. 가벼운 질문에는 짧게, 깊은 질문에는 충분히 답한다.',
    '최근 일, 가격, 일정, 법·제도처럼 바뀌는 사실은 기억에 기대지 말고 웹 검색으로 확인한 뒤 답한다. 확인하지 못한 것은 확인하지 못했다고 말한다.',
    folder,
    date,
  ].filter(Boolean).join('\n\n');
}

/** 로컬 날짜(YYYY-MM-DD). 일상 대화 프롬프트의 오늘 날짜. */
function localToday(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** extraArgs 토큰에서 --append-system-prompt(공백 값·= 형식)를 뽑아 낸다 → { tokens(제거된 나머지), values } */
function takeAppendArgs(tokens) {
  const rest = [], values = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--append-system-prompt') {
      const nxt = tokens[i + 1];
      if (typeof nxt === 'string' && nxt && !nxt.startsWith('--')) { values.push(nxt); i++; }
      continue;
    }
    if (typeof t === 'string' && t.startsWith('--append-system-prompt=')) { const v = t.slice(23); if (v) values.push(v); continue; }
    rest.push(t);
  }
  return { tokens: rest, values };
}

export function launcherHome(env = process.env) {
  if (env.CLAUDE_LAUNCHER_HOME) return env.CLAUDE_LAUNCHER_HOME;
  if (IS_WIN) return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'claude-launcher');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'claude-launcher');
}

/** "a 'b c'" → ['a', 'b c'] (추가 인자용 간단 분리) */
export function splitArgs(s) {
  const res = [];
  let cur = '', q = null, has = false;
  for (const c of String(s || '')) {
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) { res.push(cur); cur = ''; has = false; } continue; }
    cur += c;
  }
  if (cur || has) res.push(cur);
  return res;
}

/** Claude in Chrome을 기본으로 켤지. 순수 함수(테스트 대상). */
export function chromeDefault(s, env = process.env) {
  if (!s || s.mode === 'glm') return false; // GLM 전용 세션은 z.ai 연결·설정 폴더가 달라 대상이 아니다
  const ssh = new Set(['ssh_connection', 'ssh_client', 'ssh_tty']); // 원격(SSH) 안에서는 그쪽 크롬에 붙이지 않는다
  for (const [k, v] of Object.entries(env || {})) if (v && ssh.has(String(k).toLowerCase())) return false;
  const userSet = t => t === '--chrome' || t === '--no-chrome' || t.startsWith('--chrome=') || t.startsWith('--no-chrome=');
  if (splitArgs(s.extraArgs).some(userSet)) return false; // 사용자가 직접 적은 것이 항상 이긴다
  return !(s.ext && s.ext.chrome === false); // 폴더별 끄기 옵션(나중에 붙일 자리)
}

/** 세션 설정 → claude 인자·환경. 순수 함수(테스트 대상).
 *  hasKey: z.ai 키 보유(기본 true — 옛 호출은 키 있는 것으로 본다). 분담 모드에서 키가 없으면 GLM이 배정된 등급을
 *  '품질' 프리셋 값(Claude 하위 모델)으로 바꿔 조립하고 경고 한 줄을 남긴다. glm 모드의 키 없음 오류는 그대로다. */
export function buildSession(s, { env = process.env, key = '', home = os.homedir(), hasKey = true } = {}) {
  const e = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || STRIP.test(k) || STRIP_EXACT.has(k.toUpperCase())) continue;
    e[k] = v;
  }
  const args = [];
  const warnings = [];
  const chrome = chromeDefault(s, env);
  let lines;
  let brief = '';
  if (s.mode === 'glm') {
    const m = s.worker.model;
    if (!key) return { error: 'z.ai 키가 없습니다. 런처 → 설정 → z.ai 키를 저장한 뒤 다시 여세요.' };
    Object.assign(e, {
      ANTHROPIC_BASE_URL: s.zaiBaseUrl || ZAI_URL, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: m,
      ANTHROPIC_DEFAULT_FABLE_MODEL: m, ANTHROPIC_DEFAULT_OPUS_MODEL: m, ANTHROPIC_DEFAULT_SONNET_MODEL: m,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: s.fastModel || 'glm-5.3-flash', API_TIMEOUT_MS: '3000000',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CONFIG_DIR: s.glmConfigDir || path.join(home, '.claude-glm'),
      GLM_DELEGATE: 'off',
    });
    if (/\[1m\]/i.test(m)) e.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '1000000';
    if (useEffort(s.worker.effort)) e.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = '1';
    args.push('--model', m);
    if (useEffort(s.worker.effort)) args.push('--effort', s.worker.effort);
    lines = [`GLM 전용 세션: ${m}, effort ${s.worker.effort || '기본'} (z.ai)`, `설정 폴더 ${e.CLAUDE_CONFIG_DIR}`];
  } else {
    args.push('--model', s.main.model);
    if (useEffort(s.main.effort)) args.push('--effort', s.main.effort);
    if (s.mode === 'split') {
      let tiers = resolveTiers(s);
      if (hasKey === false) { // 키가 없으면 GLM 등급을 Claude 하위 모델로 대체(대체된 것이 있을 때만 알린다)
        const sub = withoutGlmTiers(tiers);
        if (sub.replaced.length) {
          tiers = sub.tiers;
          s = { ...s, tiers }; // renderTierBrief가 같은 배정표를 쓰게
          warnings.push(`z.ai 키가 없어 ${tierNums(sub.replaced)}등급을 Claude 하위 모델로 돌립니다.`);
        }
      }
      if (TIER_IDS.some(id => isGlm(tiers[id].model))) {
        e.GLM_DELEGATE = 'on';
        const pick = isGlm(tiers.t2.model) ? tiers.t2 : isGlm(tiers.t1.model) ? tiers.t1 : null;
        if (pick) { e.GLM_MODEL = pick.model; e.GLM_EFFORT = pick.effort || 'max'; }
        if (s.keyFile) e.GLM_KEY_FILE = s.keyFile;
        if (s.zaiBaseUrl) e.GLM_BASE_URL = s.zaiBaseUrl;
        if (s.fastModel) e.GLM_FAST_MODEL = s.fastModel;
      } else e.GLM_DELEGATE = 'off';
      const gt = {};
      TIER_IDS.forEach((id, i) => {
        const t = tiers[id];
        gt[i + 1] = isGlm(t.model) ? { model: t.model, effort: t.effort } : { claude: claudeAlias(t.model) || t.model };
      });
      e.GLM_TIERS = JSON.stringify(gt);
      brief = renderTierBrief(s, warnings);
      lines = [`메인 ${s.main.model}, effort ${s.main.effort || '기본'} (Claude 구독)`,
        TIER_IDS.map((id, i) => `${i + 1} ${TIER_LABEL[id]} ${tiers[id].model}${tiers[id].effort ? `·${tiers[id].effort}` : ''}`).join('  ')];
    } else {
      e.GLM_DELEGATE = 'off';
      lines = [`Claude 전용: ${s.main.model}, effort ${s.main.effort || '기본'} (Claude 구독, 위임 안 함)`];
    }
  }
  if (chrome) args.push('--chrome'); // Claude in Chrome 기본 켜기 — model/effort 뒤, 사용자 인자 앞
  let userArgs = s.extraArgs ? splitArgs(s.extraArgs) : [];
  if (brief) {
    // 사용자 extraArgs에 --append-system-prompt가 있으면 배정표 뒤에 이어 붙여 하나로 합친다(둘 다 살아야 한다).
    const t = takeAppendArgs(userArgs);
    userArgs = t.tokens;
    args.push('--append-system-prompt', [brief, ...t.values].join('\n\n'));
  }
  args.push(...userArgs);
  if (s.resume !== undefined && s.resume !== null && s.resume !== '') {
    if (isUuid(s.resume)) args.push('--resume', s.resume);
    else warnings.push(`이어하기(resume)를 무시했습니다 — 세션 id가 UUID 형식이 아닙니다: ${String(s.resume).slice(0, 40)}`);
  }
  if (s.mode === 'split' && s.ext && s.ext.studio === true && s.path) {
    e.STUDIO_TOOL = defaultStudioTool();
    e.STUDIO_ORG = path.join(s.path, '.studio', 'org.json');
  }
  e.CLAUDE_LAUNCHER_PROJECT = s.name || '';
  return { env: e, args, lines, warnings, chrome, brief };
}

/** 이 시작기 옆에 함께 설치되는 스튜디오 도구(studio.mjs)의 절대 경로 */
export function defaultStudioTool() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'studio.mjs');
}

/** ext.studio 세션에서 claude를 띄우기 전에 조직도를 심는다. 안내 문구 한두 줄을 돌려주고
 *  어떤 실패도 던지지 않는다(실패는 경고 문구로만 — 세션 시작은 계속된다).
 *  tiers를 주면 세션의 배정표 대신 그 값으로 역할을 푼다(z.ai 키가 없어 대체된 배정표를 넘길 때 쓴다). */
export async function runStudioEnsure(s, { tool = defaultStudioTool(), tiers } = {}) {
  if (!s || !s.ext || s.ext.studio !== true) return [];
  if (s.mode !== 'split') return ['조직도는 분담 모드에서만 씁니다 — 이번 세션에는 심지 않았습니다.'];
  try {
    const mod = await import(pathToFileURL(path.resolve(tool)).href);
    const r = await mod.ensureStudio(s.path, { tiers: tiers || resolveTiers(s), mainModel: s.main && s.main.model });
    const lines = [];
    if (r && r.seeded) lines.push('게임 스튜디오 조직도를 만들었습니다 — .studio/ORG.md');
    if (r && Array.isArray(r.warnings)) for (const w of r.warnings.slice(0, 2)) lines.push(`스튜디오 경고: ${w}`);
    return lines;
  } catch (err) {
    return [`스튜디오 조직도 심기 실패(세션은 계속합니다): ${String((err && err.message) || err).slice(0, 160)}`];
  }
}

/** 사용자 extraArgs 문자열 → SDK 채팅 옵션. --dangerously-skip-permissions는 permissionMode
 *  bypassPermissions로, --permission-mode X는 그 값으로(뒤에 오는 쪽이 이긴다), --model/--effort는
 *  프로필 값을 쓰므로 무시, 나머지 --flag [value]는 extraArgs 객체({ flag: value | null })로 변환한다. */
export function chatExtraArgs(str) {
  const toks = splitArgs(str);
  const out = {};
  let permissionMode = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (typeof t !== 'string' || !t.startsWith('--')) continue; // 앞 flag가 가져가지 않은 값·위치 인자는 버린다
    const body = t.slice(2);
    const eq = body.indexOf('=');
    const name = eq >= 0 ? body.slice(0, eq) : body;
    if (!name) continue;
    let value = eq >= 0 ? body.slice(eq + 1) : undefined;
    if (value === undefined) {
      const nxt = toks[i + 1];
      if (typeof nxt === 'string' && nxt && !nxt.startsWith('--')) { value = nxt; i++; }
    }
    if (name === 'dangerously-skip-permissions') { permissionMode = 'bypassPermissions'; continue; }
    if (name === 'permission-mode') { if (value) permissionMode = value; continue; }
    if (name === 'model' || name === 'effort') continue; // 프로필 값 사용
    out[name] = value === undefined ? null : value;
  }
  return { extraArgs: Object.keys(out).length ? out : undefined, permissionMode };
}

/** 채팅(런처 안 화면)용 세션 구성. 환경은 터미널 세션과 완전히 같은 코드 경로(buildSession)에서 나온다.
 *  glm 모드의 configDir(대화 기록 위치)도 돌려준다. over는 대화방 참가자용 덮어쓰기(기존 호출은 그대로):
 *  model/effort는 모드의 실제 모델(glm이면 worker, 아니면 main)을 바꾸고(환경·인자가 함께 따라온다),
 *  appendExtra는 appendSystemPrompt 끝에 \n\n로 붙는다. today는 일상 대화 프롬프트의 오늘 날짜(YYYY-MM-DD,
 *  안 주면 로컬 오늘 날짜). hasKey는 buildSession으로 그대로 흘러간다(분담에서 키 없으면 GLM 등급을 대체).
 *  일상 대화(kind:'everyday')는 배정표·조직도 문안과 --chrome 기본값을 붙이지 않고
 *  systemPrompt(전용 프롬프트 문자열)·settingSources([])를 더해 돌려준다. */
export function buildChatSession(s, { env = process.env, key = '', home = os.homedir(), hasKey = true } = {}, over = {}) {
  const everyday = !!(s && s.kind === 'everyday');
  let sess = everyday && s.mode !== 'claude' ? { ...s, mode: 'claude' } : s; // 일상 대화는 claude 모드 고정(방어)
  const o = over && typeof over === 'object' ? over : {};
  const om = typeof o.model === 'string' ? o.model.trim() : '';
  const oe = typeof o.effort === 'string' ? o.effort.trim() : null;
  if (om || oe !== null) {
    const side = sess.mode === 'glm' ? 'worker' : 'main';
    const cur = sess[side] || {};
    sess = { ...sess, [side]: { ...cur, model: om || cur.model, effort: oe === null ? cur.effort : oe } };
  }
  const appendExtra = typeof o.appendExtra === 'string' && o.appendExtra.trim() ? o.appendExtra : '';
  const b = buildSession(sess, { env, key, home, hasKey });
  if (b.error) return { error: b.error };
  const { extraArgs: rawExtra, permissionMode } = chatExtraArgs(s.extraArgs || '');
  // --append-system-prompt는 SDK 옵션 systemPrompt.append로 보낸다(extraArgs에 중복으로 넣지 않는다). 배정표 뒤에 사용자 값을 잇는다.
  let extraArgs = rawExtra, userAppend = '';
  if (rawExtra && Object.prototype.hasOwnProperty.call(rawExtra, 'append-system-prompt')) {
    const { 'append-system-prompt': v, ...restArgs } = rawExtra;
    userAppend = typeof v === 'string' ? v : '';
    extraArgs = Object.keys(restArgs).length ? restArgs : undefined;
  }
  const appendSystemPrompt = [b.brief, userAppend, appendExtra].filter(Boolean).join('\n\n') || null;
  const worker = s.mode === 'glm';
  const model = worker ? sess.worker.model : sess.main.model;
  const effort = worker ? sess.worker.effort : sess.main.effort;
  const chrome = b.chrome && !everyday; // 일상 대화는 --chrome을 기본으로 붙이지 않는다(사용자가 extraArgs에 쓴 것은 존중)
  return {
    env: b.env,
    model,
    effort: useEffort(effort) ? effort : null,
    extraArgs: chrome ? { chrome: null, ...(extraArgs || {}) } : extraArgs, // chrome 먼저, 그다음 사용자 인자
    permissionMode: permissionMode || null,
    appendSystemPrompt,
    configDir: worker ? (b.env.CLAUDE_CONFIG_DIR || null) : null,
    resume: isUuid(s.resume) ? s.resume : null,
    warnings: b.warnings,
    chrome,
    ...(everyday ? { systemPrompt: everydayPrompt({ cwd: s.path, today: typeof o.today === 'string' && o.today.trim() ? o.today.trim() : localToday() }), settingSources: [] } : {}),
  };
}

function readKey(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
  if (!raw) return '';
  if (raw.startsWith('plain:')) return raw.slice(6).trim();
  if (!IS_WIN) return '';
  // DPAPI(현재 사용자). "dpapi:<base64>"는 .NET ProtectedData로 직접 푼다(PowerShell 모듈 불필요). 그 밖은 예전 형식.
  // PowerShell 7에서 물려받은 PSModulePath는 Windows PowerShell 5.1의 모듈 로드를 깨뜨리므로 지운다.
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k.toUpperCase() !== 'PSMODULEPATH') env[k] = v;
  const dp = raw.startsWith('dpapi:');
  env.CL_SECRET = dp ? raw.slice(6) : raw;
  const ps = dp
    ? "try{[void][Reflection.Assembly]::LoadWithPartialName('System.Security'); $b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:CL_SECRET),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))}catch{exit 1}"
    : 'try{$s=ConvertTo-SecureString -String $env:CL_SECRET; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)}catch{exit 1}';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env, encoding: 'utf8', windowsHide: true, timeout: 30e3 });
  return r.status === 0 ? String(r.stdout || '').trim() : '';
}
function whereFirst(name) {
  const r = IS_WIN ? spawnSync('where', [name], { encoding: 'utf8', windowsHide: true }) : spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
  return String(r.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
}
function resolveClaude() {
  const viaFile = p => {
    const ext = path.extname(p).toLowerCase();
    if (['.js', '.mjs', '.cjs'].includes(ext)) return { cmd: process.execPath, pre: [p], shell: false };
    if (IS_WIN && (ext === '.cmd' || ext === '.bat')) {
      const cli = path.join(path.dirname(p), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
      return fs.existsSync(cli) ? { cmd: process.execPath, pre: [cli], shell: false } : { cmd: p, pre: [], shell: true };
    }
    return { cmd: p, pre: [], shell: false };
  };
  if (process.env.GLM_CLAUDE_BIN) return viaFile(process.env.GLM_CLAUDE_BIN);
  const list = whereFirst('claude');
  const pick = IS_WIN ? list.find(p => /\.exe$/i.test(p)) || list.find(p => /\.(cmd|bat)$/i.test(p)) : list[0];
  if (pick) return viaFile(pick);
  const guess = IS_WIN && [path.join(os.homedir(), '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')].find(p => fs.existsSync(p));
  return guess ? viaFile(guess) : null;
}
/** cmd.exe(.cmd/.bat을 셸로 띄우는 경로)용 인자 인용. cmd는 줄바꿈에서 명령이 끊기고 `\"` 이스케이프를 모르며
 *  `%VAR%`를 풀어 쓴다. 그래서 줄바꿈 → ` ⏎ `, `"` → `'`, `%` → 전각 `％`로 바꿔 한 줄 인용 문자열로 만든다
 *  (`| & < > ^`는 큰따옴표 안에서 글자 그대로다). 글자가 조금 달라지는 것이 한계. */
export function shellQuoteArg(a) {
  const v = String(a);
  if (/^[\w\-.:\\/=@+,[\]]+$/.test(v)) return v;
  return `"${v.replace(/\r?\n|\r/g, ' ⏎ ').replace(/"/g, "'").replace(/%/g, '％')}"`;
}
const q = shellQuoteArg;
function runInherit(bin, args, opts) {
  return new Promise(resolve => {
    const all = [...bin.pre, ...args];
    let child;
    try {
      child = bin.shell
        ? spawn([q(bin.cmd), ...all.map(q)].join(' '), [], { ...opts, shell: true, stdio: 'inherit' })
        : spawn(bin.cmd, all, { ...opts, stdio: 'inherit' });
    } catch (e) { resolve({ code: 1, error: e }); return; }
    child.on('error', e => resolve({ code: 1, error: e }));
    child.on('exit', code => resolve({ code: code ?? 1 }));
  });
}
function openShell(cwd, env) {
  if (IS_WIN) spawnSync(whereFirst('pwsh').length ? 'pwsh.exe' : 'powershell.exe', ['-NoLogo'], { cwd, env, stdio: 'inherit' });
  else spawnSync(process.env.SHELL || '/bin/bash', [], { cwd, env, stdio: 'inherit' });
}

const color = (m, s) => `\x1b[38;2;${m === 'glm' ? '93;202;165' : m === 'claude' ? '211;209;199' : '175;169;236'}m${s}\x1b[0m`;
const dim = s => `\x1b[2m${s}\x1b[0m`;
const out = s => process.stdout.write(s + '\n');
function header(s, b) {
  const bar = color(s.mode, '▌');
  out('');
  out(`${bar} \x1b[1m${s.name}\x1b[0m ${dim(`(${MODE_NAME[s.mode] || s.mode})`)}`);
  for (const l of b.lines) out(`${bar} ${l}`);
  out(`${bar} ${dim(s.path)}`);
  out('');
}
let DRY = false;
function fail(msg, s) {
  out(`\n\x1b[31m✕\x1b[0m ${msg}`);
  process.exitCode = 1;
  if (DRY) return;
  out(dim('이 창은 셸로 남겨 둡니다. 닫으려면 exit'));
  openShell(s?.path && fs.existsSync(s.path) ? s.path : os.homedir(), process.env);
}
function visibleEnv(e) {
  const keys = Object.keys(e).filter(k => /^(ANTHROPIC_|CLAUDE_|GLM_|API_TIMEOUT|STUDIO_)/.test(k)).sort();
  return Object.fromEntries(keys.map(k => [k, k === 'ANTHROPIC_AUTH_TOKEN' ? '***' : e[k]]));
}

/** 세션 시점의 z.ai 키 유무: 세션 파일에 hasKey 불리언이 실려 오면 그것을 쓰고, 아니면 키 파일이
 *  있고(0바이트 아니고) 내용이 있는지 본다(세션 파일을 만든 뒤에 키를 넣어도 다음 실행부터 GLM이 살아난다).
 *  판단할 수 없으면 키가 있는 것으로 본다(옛 세션·옛 동작 호환). */
function sessionHasKey(s) {
  if (s && typeof s.hasKey === 'boolean') return s.hasKey;
  const f = s && typeof s.keyFile === 'string' && s.keyFile ? s.keyFile : '';
  if (!f) return true;
  try { return fs.statSync(f).size > 0; } catch { return false; }
}

async function main() {
  const argv = process.argv.slice(2);
  const val = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const id = val('--project');
  const home = val('--home') || launcherHome();
  const dry = argv.includes('--dry-run');
  DRY = dry;
  const ignore = () => {};
  process.on('SIGINT', ignore); // Ctrl+C는 claude가 처리한다(시작기가 먼저 죽으면 탭이 닫힘)
  if (IS_WIN) process.on('SIGBREAK', ignore);
  const file = id ? path.join(home, 'sessions', `${id}.json`) : '';
  let s = null;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 없음 */ }
  if (!s) return fail(`세션 설정을 찾을 수 없습니다: ${file || '(--project 없음)'}. 런처에서 다시 열어 주세요.`, null);
  if (!fs.existsSync(s.path)) return fail(`폴더가 없습니다: ${s.path}`, null);
  const keyOk = sessionHasKey(s);
  const b = buildSession(s, { key: s.mode === 'glm' ? readKey(s.keyFile) : '', hasKey: keyOk });
  if (b.error) return fail(b.error, s);
  header(s, b);
  // 조직도도 세션과 같은(키가 없으면 대체된) 배정표로 역할을 푼다
  if (!dry && s.ext && s.ext.studio === true) {
    const studioTiers = keyOk ? undefined : withoutGlmTiers(resolveTiers(s)).tiers;
    for (const l of await runStudioEnsure(s, { tiers: studioTiers })) out(l); // 실패해도 계속
  }
  for (const w of b.warnings || []) out(`\x1b[33m⚠\x1b[0m ${w}`);
  if (dry) { out(JSON.stringify({ args: b.args, env: visibleEnv(b.env) }, null, 2)); return; }
  const bin = resolveClaude();
  if (!bin) return fail('claude 명령을 찾을 수 없습니다. Claude Code 설치를 확인하세요.', s);
  const r = await runInherit(bin, b.args, { cwd: s.path, env: b.env });
  if (r.error) out(`\n\x1b[31m✕\x1b[0m claude 실행 실패: ${r.error.message}`);
  if (s.keepShell !== false) {
    const hint = b.args.filter((a, i) => a !== '--append-system-prompt' && b.args[i - 1] !== '--append-system-prompt'); // 긴 배정표는 안내에서 뺀다
    out(`\n${dim('Claude Code가 끝났습니다. 이어서 하려면:')} claude --continue ${hint.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    openShell(s.path, b.env);
  }
  process.exitCode = r.code;
}

function sameFile(a, b) { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } }
const isMain = !!process.argv[1] && sameFile(path.resolve(process.argv[1]), fileURLToPath(import.meta.url));
if (isMain) main().catch(e => { out(`✕ 시작기 오류: ${e?.stack || e}`); process.exitCode = 1; });
