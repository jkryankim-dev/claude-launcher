'use strict';
// 난이도 등급 배정표의 화면용 순수 함수(의존성 없음): 선택지 구성, effort 보정, 프리셋 일치, 요약 문자열.
// 브라우저(window.TIERUI)와 Node(module.exports) 둘 다에서 쓴다. 데이터 출처는 src/core/tiers.js와 getState()의 tierPresets·tierDefaults.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TIERUI = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TIER_IDS = ['t1', 't2', 't3', 't4'];
  const FALLBACK_DEFAULTS = {
    t1: { model: 'glm-5.3-flash', effort: 'low' },
    t2: { model: 'glm-5.3', effort: 'max' },
    t3: { model: 'sonnet', effort: '' },
    t4: { model: 'opus', effort: '' },
  };
  /** 화면에 보이는 등급 이름과 그 등급이 맡는 일(runtime/start-session.mjs의 renderTierBrief와 같은 뜻) */
  const TIER_INFO = {
    t1: { n: 1, name: '단순', desc: '일괄 치환·목록·문서·목업 데이터' },
    t2: { n: 2, name: '일반', desc: '명세로 적을 수 있는 구현·테스트·전수 조사' },
    t3: { n: 3, name: '판단', desc: '명세가 애매한 구현·리뷰·글·기획 초안' },
    t4: { n: 4, name: '심층', desc: '설계 검토·원인 불명 버그·까다로운 리팩터링' },
  };
  const GLM_EFFORTS = ['low', 'high', 'max'];
  const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'max'];

  const isGlm = model => /^glm/i.test(String(model == null ? '' : model).trim());
  const str = v => (typeof v === 'string' ? v : '');
  const clone = o => JSON.parse(JSON.stringify(o));

  /** 등급 값 보정: 항상 t1–t4 네 개. 없거나 이상한 등급은 defaults(없으면 내장 기본)로 채운다. 순수·멱등 */
  function normalizeTiers(tiers, defaults) {
    const d = defaults && typeof defaults === 'object' ? defaults : FALLBACK_DEFAULTS;
    const x = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? tiers : {};
    const out = {};
    for (const id of TIER_IDS) {
      const base = d[id] && typeof d[id] === 'object' ? d[id] : FALLBACK_DEFAULTS[id];
      const t = x[id] && typeof x[id] === 'object' ? x[id] : {};
      const model = str(t.model).trim() || str(base.model).trim() || FALLBACK_DEFAULTS[id].model;
      let effort = typeof t.effort === 'string' ? t.effort.trim() : (typeof base.effort === 'string' ? base.effort.trim() : '');
      if (effort === 'off') effort = '';
      out[id] = { model, effort };
    }
    return out;
  }

  /** 모델 id로 effort 후보를 구한다. 목록(glmModels·claudeModels: [{id, efforts}])에 있으면 그 efforts(빈 배열도 그대로),
   *  없으면 GLM은 low/high/max, Claude는 low/medium/high/max */
  function effortsForModel(model, glmModels, claudeModels) {
    const find = list => (Array.isArray(list) ? list.find(m => m && m.id === model) : null);
    const m = find(glmModels) || find(claudeModels);
    if (m) return Array.isArray(m.efforts) ? m.efforts.slice() : [];
    return (isGlm(model) ? GLM_EFFORTS : CLAUDE_EFFORTS).slice();
  }

  /** 모델을 바꾼 뒤의 effort 보정. ''(기본)은 항상 유지, 새 모델에 있는 값도 유지.
   *  그 밖이면 GLM은 그 모델의 가장 높은 effort(목록 마지막, 없으면 ''), Claude는 '' */
  function fixEffort(model, effort, list) {
    const e = effort === 'off' || effort == null ? '' : String(effort);
    if (e === '' || (list || []).includes(e)) return e;
    return isGlm(model) && list && list.length ? list[list.length - 1] : '';
  }

  /** 모델 선택지 구성: [{ label: 'GLM (z.ai)', options: [{id,label,missing,locked}] }, { label: 'Claude 하위 모델 (구독)', ... }].
   *  current(현재 값들)가 어느 목록에도 없으면 모델 id의 종류(glm 여부)에 따라 해당 그룹 맨 앞에 missing:true로 추가한다.
   *  opts = { glmLabel, glmDisabled }: z.ai 키가 없을 때 GLM 그룹 라벨을 바꾸고 항목에 locked:true를 붙인다
   *  (선택은 못 하지만 이미 골라 저장된 값은 그대로 보여 준다 — 값 자체는 바꾸지 않는다). */
  function modelGroups(glmModels, claudeModels, current, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const glmLabel = typeof o.glmLabel === 'string' && o.glmLabel ? o.glmLabel : 'GLM (z.ai)';
    const glmDisabled = o.glmDisabled === true;
    const conv = list => (Array.isArray(list) ? list : []).filter(m => m && m.id).map(m => ({ id: m.id, label: m.label || m.id, missing: false }));
    const glm = conv(glmModels), claude = conv(claudeModels);
    const known = new Set([...glm, ...claude].map(x => x.id));
    for (const c of [].concat(current == null ? [] : current)) {
      const id = str(c).trim();
      if (!id || known.has(id)) continue;
      known.add(id);
      (isGlm(id) ? glm : claude).unshift({ id, label: id, missing: true });
    }
    const glmOut = glmDisabled ? glm.map(x => ({ ...x, locked: true })) : glm;
    return [{ label: glmLabel, options: glmOut }, { label: 'Claude 하위 모델 (구독)', options: claude }];
  }

  /** 현재 등급 값과 같은 프리셋 id(presets: [{id,label,tiers}]) 또는 null. 일부 등급만 있으면 defaults로 채워 비교한다 */
  function matchPresetId(tiers, presets, defaults) {
    if (!tiers || typeof tiers !== 'object' || !Array.isArray(presets)) return null;
    const n = normalizeTiers(tiers, defaults);
    for (const p of presets) {
      const pt = normalizeTiers(p && p.tiers, defaults);
      if (TIER_IDS.every(id => n[id].model === pt[id].model && n[id].effort === pt[id].effort)) return p.id;
    }
    return null;
  }

  /** 모델 id를 요약용으로 줄인다: glm-5.3-flash → flash, claude-opus-4-7 → opus-4-7, 그 밖은 그대로 */
  function shortTierModel(id) {
    const s = String(id == null ? '' : id).trim();
    const m = /^glm-[\d.]+-([a-z][\w.-]*)$/i.exec(s);
    if (m) return m[1];
    return s.replace(/^claude-/i, '');
  }

  /** 한 줄 요약 "1 flash·low  2 glm-5.3·max  3 sonnet  4 opus" */
  function tierSummary(tiers, defaults) {
    const n = normalizeTiers(tiers, defaults);
    return TIER_IDS.map(id => `${TIER_INFO[id].n} ${shortTierModel(n[id].model)}${n[id].effort ? `·${n[id].effort}` : ''}`).join('  ');
  }
  /** 툴팁용 긴 요약: 등급 이름과 전체 모델 라벨(labelOf(id)가 있으면 사용) */
  function tierSummaryLong(tiers, defaults, labelOf) {
    const n = normalizeTiers(tiers, defaults);
    return TIER_IDS.map(id => {
      const lab = typeof labelOf === 'function' ? (labelOf(n[id].model) || n[id].model) : n[id].model;
      return `${TIER_INFO[id].n} ${TIER_INFO[id].name}: ${lab}${n[id].effort ? ` · ${n[id].effort}` : ''}`;
    }).join('\n');
  }

  /** 모드별로 폼의 어느 구역이 보이는지 */
  function sectionsFor(mode) {
    return { main: mode === 'split' || mode === 'claude', tiers: mode === 'split', worker: mode === 'glm', studio: mode === 'split' };
  }

  /** 프리셋 선택지: [{ id, label }] + 마지막에 { id: 'custom', label: '직접 설정' }. selected = 일치하는 프리셋 id 또는 'custom' */
  function presetChoices(presets, tiers, defaults) {
    const list = (Array.isArray(presets) ? presets : []).map(p => ({ id: p.id, label: p.label || p.id }));
    list.push({ id: 'custom', label: '직접 설정' });
    return { list, selected: matchPresetId(tiers, presets, defaults) || 'custom' };
  }

  /** 프리셋 id → 등급 값 복사본(없으면 null) */
  function presetTiers(presets, id, defaults) {
    const p = (Array.isArray(presets) ? presets : []).find(x => x && x.id === id);
    return p ? clone(normalizeTiers(p.tiers, defaults)) : null;
  }

  /** 조직도 역할의 실제 모델: 고정 모델(role.model)이 있으면 그것, 없고 tier(1–4 정수)가 있으면 배정표 값. 못 구하면 null */
  function roleTierModel(role, tiers, defaults) {
    if (!role || typeof role !== 'object') return null;
    const tier = Number.isInteger(role.tier) && role.tier >= 1 && role.tier <= 4 ? role.tier : null;
    if (role.model) return { tier, model: String(role.model), effort: typeof role.effort === 'string' ? role.effort : '', pinned: true };
    if (!tier) return null;
    const t = normalizeTiers(tiers, defaults)[`t${tier}`];
    return { tier, model: t.model, effort: t.effort, pinned: false };
  }

  return { TIER_IDS, TIER_INFO, isGlm, normalizeTiers, effortsForModel, fixEffort, modelGroups, matchPresetId, shortTierModel, tierSummary, tierSummaryLong, sectionsFor, presetChoices, presetTiers, roleTierModel };
});
