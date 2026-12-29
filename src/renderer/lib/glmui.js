'use strict';
// z.ai 키가 없는 사용자를 위한 화면 판단(의존성 없는 순수 함수): 무엇을 숨기고 비활성화할지.
// 브라우저(window.GLMUI)와 Node(module.exports) 둘 다에서 쓴다. 판단 기준은 화면이 이미 받는 keySaved뿐 —
// 키가 있으면 언제나 지금 화면과 같다(숨김·잠금 없음).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GLMUI = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const GLM_RE = /^glm/i;
  const TIER_IDS = ['t1', 't2', 't3', 't4'];
  const NO_KEY_TITLE = 'z.ai 키가 필요합니다';
  const TIER_NOTE = 'z.ai 키가 없어 GLM 등급은 Claude 하위 모델로 돌립니다.';
  const WARN_PREFIX = 'z.ai 키가 없어'; // 조립 경고 판별은 문구 전체가 아니라 앞부분으로 한다

  const hasKey = keySaved => keySaved === true;
  /** GLM 관련 선택를 잠그는지(모드·모델). 키가 있으면 언제나 거짓 */
  const glmLocked = keySaved => !hasKey(keySaved);
  /** 잠긴 GLM 선택에 붙일 툴팁 문구. 키가 있으면 빈 문자열 */
  const glmDisabledTitle = keySaved => (hasKey(keySaved) ? '' : NO_KEY_TITLE);
  /** 모델 목록의 GLM 그룹 라벨 */
  const glmGroupLabel = keySaved => (hasKey(keySaved) ? 'GLM (z.ai)' : 'GLM (z.ai 키 필요)');
  /** 상단 범례·목록 헤더의 "GLM은 z.ai" 류 문구를 숨길지 */
  const glmNoteHidden = keySaved => !hasKey(keySaved);
  /** 모델 선택 항목 하나가 잠기는지: 키가 없을 때 GLM(id가 glm으로 시작)만. 값 자체는 바꾸지 않는다 */
  const optionLocked = (keySaved, id) => !hasKey(keySaved) && GLM_RE.test(String(id == null ? '' : id).trim());
  /** 상단 칩 중 z.ai 관련(키·요금)을 보여 줄지 */
  const zaiChips = keySaved => ({ key: hasKey(keySaved), rate: hasKey(keySaved) });
  /** 배정표에 GLM 등급이 하나라도 있는지(빌드가 깨진 입력은 없는 것으로 본다) */
  function hasGlmTier(tiers) {
    const t = tiers && typeof tiers === 'object' && !Array.isArray(tiers) ? tiers : {};
    return TIER_IDS.some(id => t[id] && typeof t[id] === 'object' && GLM_RE.test(String(t[id].model == null ? '' : t[id].model).trim()));
  }
  /** 등급 배정표 편집 화면의 한 줄 안내: 키가 없고 GLM 등급이 있을 때만 문구, 아니면 빈 문자열 */
  function tierNote(keySaved, tiers) {
    return hasKey(keySaved) ? '' : (hasGlmTier(tiers) ? TIER_NOTE : '');
  }
  /** 터미널 열기가 돌려준 경고를 토스트로 보여 줄지: 키 없는 사용자의 조립 경고("z.ai 키가 없어"로 시작)는 숨긴다 */
  function warnVisible(warn, keySaved) {
    if (hasKey(keySaved)) return true;
    return !String(warn == null ? '' : warn).trim().startsWith(WARN_PREFIX);
  }

  return { glmLocked, glmDisabledTitle, glmGroupLabel, glmNoteHidden, optionLocked, zaiChips, hasGlmTier, tierNote, warnVisible, NO_KEY_TITLE, TIER_NOTE, WARN_PREFIX };
});
