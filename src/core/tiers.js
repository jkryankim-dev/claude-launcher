'use strict';
// 난이도 등급 배정표: 일(1 단순 · 2 일반 · 3 판단 · 4 심층)을 어떤 모델에 맡길지의 단일 기준.
// 모델 id가 glm으로 시작하면 z.ai 작업자(glm-delegate), 그 밖이면 Claude 하위 모델(Agent 도구)이다.
// 의존성 없는 순수 모듈(테스트 대상). runtime/start-session.mjs에도 같은 기본값이 한 벌 있다(런타임은 core를 require할 수 없다).

const TIER_IDS = ['t1', 't2', 't3', 't4'];
const TIER_DEFAULTS = {
  t1: { model: 'glm-5.3-flash', effort: 'low' },
  t2: { model: 'glm-5.3', effort: 'max' },
  t3: { model: 'sonnet', effort: '' },
  t4: { model: 'opus', effort: '' },
};
const TIER_PRESETS = {
  save: {
    label: '절약',
    tiers: {
      t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
      t3: { model: 'glm-5.3', effort: 'max' }, t4: { model: 'sonnet', effort: '' },
    },
  },
  balanced: { label: '균형', tiers: TIER_DEFAULTS },
  quality: {
    label: '품질',
    tiers: {
      t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' },
      t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' },
    },
  },
};

const CLAUDE_ALIASES = ['haiku', 'sonnet', 'opus', 'fable'];
const clone = o => JSON.parse(JSON.stringify(o));

/** 'zai'(glm으로 시작) | 'claude' */
function tierProvider(model) { return /^glm/i.test(String(model == null ? '' : model).trim()) ? 'zai' : 'claude'; }

/** Agent 도구의 model 인자로 쓸 별칭. id에 그 단어가 들어 있으면(대소문자 무시) 그 별칭, 없으면 null */
function claudeAlias(model) {
  const s = String(model == null ? '' : model).toLowerCase();
  if (tierProvider(s) === 'zai') return null;
  return CLAUDE_ALIASES.find(a => s.includes(a)) || null;
}

const validModel = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const validEffort = v => (typeof v === 'string' ? v.trim() : null);

/** 등급 배정 정규화. 항상 t1–t4 네 개. 모르는 키는 버리고 잘못된 값은 base로 되돌린다.
 *  x(tiers)가 객체가 아니면 base를 쓰되, 옛 worker가 GLM 모델이면 t2를 worker 값으로 채운다(옛 설정 호환).
 *  base가 비었으면 TIER_DEFAULTS. 멱등. */
function normalizeTiers(x, base, worker) {
  const b = base && typeof base === 'object' ? base : TIER_DEFAULTS;
  const out = {};
  const hasX = x && typeof x === 'object' && !Array.isArray(x);
  for (const id of TIER_IDS) {
    const bd = b[id] && typeof b[id] === 'object' ? b[id] : TIER_DEFAULTS[id];
    const baseModel = validModel(bd.model) || TIER_DEFAULTS[id].model;
    const baseEffort = validEffort(bd.effort);
    const xt = hasX && x[id] && typeof x[id] === 'object' ? x[id] : {};
    out[id] = { model: validModel(xt.model) || baseModel, effort: validEffort(xt.effort) ?? (baseEffort ?? TIER_DEFAULTS[id].effort) };
  }
  if (!hasX && worker && typeof worker === 'object') {
    const wm = validModel(worker.model);
    if (wm && tierProvider(wm) === 'zai') out.t2 = { model: wm, effort: validEffort(worker.effort) ?? out.t2.effort };
  }
  return out;
}

/** 현재 등급 값이 어느 프리셋과 같은지(id) 또는 null */
function matchPreset(tiers) {
  if (!tiers || typeof tiers !== 'object') return null;
  const n = normalizeTiers(tiers, TIER_DEFAULTS);
  for (const [id, p] of Object.entries(TIER_PRESETS)) {
    if (TIER_IDS.every(t => n[t].model === p.tiers[t].model && n[t].effort === p.tiers[t].effort)) return id;
  }
  return null;
}

/** 렌더러용 프리셋 목록 [{ id, label, tiers }] (복사본) */
function presetList() { return Object.entries(TIER_PRESETS).map(([id, p]) => ({ id, label: p.label, tiers: clone(p.tiers) })); }

/** 배정표에 GLM(z.ai)이 배정된 등급이 하나라도 있는지. 깨진 입력은 GLM 없음으로 본다 */
function hasGlmTier(tiers) {
  const t = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? tiers : {};
  return TIER_IDS.some(id => t[id] && typeof t[id] === 'object' && tierProvider(t[id].model) === 'zai');
}

/** GLM이 배정된 등급을 '품질' 프리셋의 같은 등급 값(모델·effort)으로 바꾼 새 배정표.
 *  z.ai 키가 없는 사용자에게 Claude 하위 모델로 그 자리를 맡길 때 쓴다.
 *  GLM이 아닌 등급은 그대로 복사하고 입력은 바꾸지 않는다. 모르는 모델 id·빈 배정표·등급 누락 입력에도 예외 없이:
 *  객체 아닌 등급은 결과에서 빠지고(호출처는 normalizeTiers를 먼저 거친 값을 넣는다), GLM 등급만 대체된다.
 *  → { tiers: 새 배정표, replaced: ['t1', ...] } (replaced는 바뀐 등급 id 목록) */
function withoutGlm(tiers) {
  const t = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? tiers : {};
  const out = {}, replaced = [];
  for (const id of TIER_IDS) {
    const cur = t[id] && typeof t[id] === 'object' ? t[id] : null;
    if (!cur) continue;
    if (tierProvider(cur.model) === 'zai') {
      out[id] = clone(TIER_PRESETS.quality.tiers[id]);
      replaced.push(id);
    } else {
      out[id] = { model: validModel(cur.model) || '', effort: validEffort(cur.effort) ?? '' };
    }
  }
  return { tiers: out, replaced };
}

module.exports = { TIER_IDS, TIER_DEFAULTS, TIER_PRESETS, tierProvider, claudeAlias, normalizeTiers, matchPreset, presetList, hasGlmTier, withoutGlm };
