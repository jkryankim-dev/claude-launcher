'use strict';
// 확인 창(askConfirm) 테스트 + 렌더러에 네이티브 대화상자가 다시 들어오지 않는지 확인
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const factory = require('./confirm');

function fakeDoc() {
  const mk = tag => {
    const n = {
      tag, dataset: {}, kids: [], on: {}, parent: null, opened: false,
      append(...xs) { for (const x of xs) { x.parent = n; n.kids.push(x); } },
      remove() { n.parent.kids = n.parent.kids.filter(x => x !== n); },
      addEventListener(t, fn) { n.on[t] = fn; },
      showModal() { n.opened = true; }, close() { n.opened = false; n.on.close(); }, focus() {},
      find: r => (n.dataset.r === r ? n : n.kids.map(k => k.find(r)).find(Boolean)),
    };
    return n;
  };
  return { createElement: mk, body: mk('body') };
}

test('askConfirm: 확인은 true, 취소·Esc는 false, 닫히면 요소를 지운다', async () => {
  const doc = fakeDoc();
  const ask = factory(doc);
  for (const [act, want] of [[d => d.find('1').on.click(), true], [d => d.find('0').on.click(), false], [d => d.close(), false]]) {
    const p = ask('계속할까요?');
    const d = doc.body.kids[0];
    assert.equal(d.opened, true);
    act(d);
    assert.equal(await p, want);
    assert.equal(doc.body.kids.length, 0);
  }
});

test('askConfirm: 묻는 중 겹친 요청은 창을 더 띄우지 않고 false', async () => {
  const doc = fakeDoc();
  const ask = factory(doc);
  const p = ask('하나');
  assert.equal(await ask('둘'), false);
  assert.equal(doc.body.kids.length, 1);
  doc.body.kids[0].find('1').on.click();
  assert.equal(await p, true);
});

test('렌더러는 네이티브 confirm·alert·prompt를 쓰지 않는다(닫은 뒤 입력 칸이 포커스를 못 받는 Electron 문제)', () => {
  const root = path.join(__dirname, '..');
  const files = [root, __dirname].flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.js') && !f.endsWith('.test.js')).map(f => path.join(d, f)));
  assert.ok(files.length > 5);
  const bad = [];
  for (const f of files) {
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      const code = line.replace(/(^|\s)\/\/.*$/, '');
      if (/(^|[^\w.$])(window\.)?(confirm|alert|prompt)\(/.test(code)) bad.push(`${path.basename(f)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});
