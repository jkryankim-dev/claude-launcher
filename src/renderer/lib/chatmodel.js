'use strict';
// 폴더 설정과 채팅 모델의 관계를 정하는 순수 함수(의존성 없음): 폴더 설정에서 채팅 모델이 오는 쪽(glm 모드면
// worker, 아니면 main)과, 설정 변경을 열린 채팅이 따라가야 하는지 판단. 브라우저(window.CHATMODEL)와
// Node(module.exports) 둘 다에서 쓴다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CHATMODEL = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const obj = v => (v && typeof v === 'object' ? v : null);
  const str = v => (typeof v === 'string' ? v : '');

  /** 폴더 설정에서 채팅 모델이 오는 쪽: mode가 glm이면 worker, 아니면 main. 값이 깨져 있으면 null */
  function pairOf(p) {
    const x = obj(p);
    if (!x) return null;
    return x.mode === 'glm' ? obj(x.worker) : obj(x.main);
  }
  /** 폴더의 채팅 모델(glm 모드면 worker.model, 아니면 main.model). 없으면 빈 문자열 */
  function chatModelOf(p) {
    const pair = pairOf(p);
    return pair ? str(pair.model) : '';
  }
  /** 폴더 설정 변경을 열린 채팅의 모델이 따라가야 하는지: 모드가 같고 채팅 모델 값이 실제로 바뀌었을 때만 changed.
   *  changed일 때만 model에 적용할 새 모델을 담는다(아니면 빈 문자열). 모드가 바뀌었거나 한쪽이라도 값이
   *  깨져 있으면 따라가지 않는다(모드가 바뀐 세션은 env가 달라 모델만 바꿀 수 없다). */
  function modelFollow(prev, next) {
    const a = obj(prev), b = obj(next);
    if (!a || !b) return { changed: false, model: '' };
    if (str(a.mode) !== str(b.mode)) return { changed: false, model: '' };
    const ma = chatModelOf(a), mb = chatModelOf(b);
    if (!ma || !mb) return { changed: false, model: '' };
    return ma === mb ? { changed: false, model: '' } : { changed: true, model: mb };
  }

  return { chatModelOf, modelFollow };
});
