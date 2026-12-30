'use strict';
// 확인 창: 네이티브 confirm()을 대신한다. Electron(Windows)에서는 네이티브 confirm/alert을 닫은 뒤
// 렌더러가 포커스를 돌려받지 못해 입력 칸이 클릭되지 않는다. 렌더러에서는 네이티브 대화상자를 쓰지 않는다.
// 브라우저에서는 window.askConfirm(문구) → Promise<boolean>, Node에서는 테스트용으로 내보낸다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.askConfirm = factory(root.document);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (document) {
  let open = false; // 이미 묻는 중이면 겹쳐 띄우지 않는다(새 요청은 취소로 본다)
  function button(text, cls, r) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.dataset.r = r;
    b.textContent = text;
    return b;
  }
  return function askConfirm(message, { ok = '확인', cancel = '취소' } = {}) {
    if (open) return Promise.resolve(false);
    open = true;
    return new Promise(resolve => {
      const d = document.createElement('dialog');
      d.className = 'dlg';
      const body = document.createElement('div');
      body.className = 'dlg-body';
      const p = document.createElement('p');
      p.textContent = message;
      const actions = document.createElement('div');
      actions.className = 'actions';
      const grow = document.createElement('span');
      grow.className = 'grow';
      const no = button(cancel, 'btn', '0');
      const yes = button(ok, 'btn primary', '1');
      actions.append(grow, no, yes);
      body.append(p, actions);
      d.append(body);
      let answer = false;
      yes.addEventListener('click', () => { answer = true; d.close(); });
      no.addEventListener('click', () => d.close());
      d.addEventListener('close', () => { open = false; d.remove(); resolve(answer); }); // Esc도 여기로 온다(취소)
      document.body.append(d);
      d.showModal();
      yes.focus();
    });
  };
});
