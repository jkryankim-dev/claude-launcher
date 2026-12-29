'use strict';
// 작업 공간 탭·서랍 표시용 순수 함수(의존성 없음): 탭 제목·툴팁, 모드 표기, 서랍 요약 문자열, 동기화 대상 탭 고르기.
// 브라우저(window.WSTAB)와 Node(module.exports) 둘 다에서 쓴다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WSTAB = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /** 프로젝트 모드 표기(app.js의 MODE_SHORT와 같은 글자). 모르는 값은 그대로 보여 준다 */
  const MODE_LABEL = { split: '분담', claude: 'Claude만', glm: 'GLM만' };
  const EVERYDAY_LABEL = '일상 대화';
  const modeLabel = mode => MODE_LABEL[mode] || String(mode || '');
  /** 채팅 머리의 모드 표기: 일상 대화 프로젝트면 모드 대신 '일상 대화' */
  const headModeLabel = (mode, everyday) => (everyday ? EVERYDAY_LABEL : modeLabel(mode));

  const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  /** 탭 제목: "[폴더] 제목". 폴더가 길면 maxFolder 글자(코드 포인트)로 줄인다. 폴더가 없으면 제목만 */
  function tabTitle(folder, title, maxFolder = 14) {
    const f = clip(folder, maxFolder);
    const t = String(title ?? '').trim();
    return f ? (t ? `[${f}] ${t}` : `[${f}]`) : t;
  }

  /** 탭 툴팁(여러 줄): 1줄 "폴더 — 제목", 2줄 경로, 3줄 모드·원격·모델·effort. 있는 값만.
   *  일상 대화(everyday) 탭은 폴더 경로 줄을 빼고 모드 대신 '일상 대화'를 찍는다. */
  function tabTooltip(d) {
    const x = d && typeof d === 'object' ? d : {};
    const folder = String(x.folder ?? '').trim();
    const title = String(x.title ?? '').trim();
    const out = [];
    if (folder && title) out.push(`${folder} — ${title}`);
    else if (folder || title) out.push(folder || title);
    if (x.path && !x.everyday) out.push(String(x.path));
    const meta = [];
    if (x.everyday) meta.push(EVERYDAY_LABEL);
    else {
      if (x.room) meta.push('대화방');
      if (x.mode) meta.push(modeLabel(x.mode));
    }
    if (x.remote) meta.push('원격');
    if (x.model) meta.push(`모델 ${String(x.model)}`);
    if (x.effort) meta.push(`effort ${String(x.effort)}`);
    if (meta.length) out.push(meta.join(' · '));
    return out.join('\n');
  }

  /** 서랍 요약 한 줄: "위임 진행 2 · 완료 5 · 에이전트 1". 0인 항목은 빼고, 전부 0이면 "위임 없음" */
  function drawerSummary(counts) {
    const c = counts && typeof counts === 'object' ? counts : {};
    const n = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    const parts = [];
    if (n(c.running)) parts.push(`위임 진행 ${n(c.running)}`);
    if (n(c.done)) parts.push(`완료 ${n(c.done)}`);
    if (n(c.agents)) parts.push(`에이전트 ${n(c.agents)}`);
    return parts.length ? parts.join(' · ') : '위임 없음';
  }

  /** 동기화 대상 탭: projectId가 같은 탭 중 가장 최근에 활성화된(last 값이 가장 큰) 것의 key.
   *  같은 last면 배열에서 앞쪽 것. 없으면 null. tabs는 [{ key, projectId, last }] 모양 */
  function pickProjectTab(tabs, projectId) {
    if (!projectId) return null;
    let best = null;
    for (const t of Array.isArray(tabs) ? tabs : []) {
      if (!t || t.projectId !== projectId || !t.key) continue;
      const last = Number.isFinite(t.last) ? t.last : 0;
      if (!best || last > best.last) best = { key: t.key, last };
    }
    return best ? best.key : null;
  }

  return { MODE_LABEL, EVERYDAY_LABEL, modeLabel, headModeLabel, tabTitle, tabTooltip, drawerSummary, pickProjectTab };
});
