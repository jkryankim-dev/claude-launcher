'use strict';
// 일상 대화 세션 core 테스트: config 고정 특수 프로젝트·프롬프트(src/core/everyday.js)·
// 세션 조립(runtime/start-session.mjs)와 두 문안의 동기화. 실제 claude 실행·네트워크 호출은 없다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const config = require('../src/core/config');
const everyday = require('../src/core/everyday');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'everyday-'));

let runtimeMod = null;
async function getRuntime() {
  if (!runtimeMod) runtimeMod = await import(pathToFileURL(path.join(ROOT, 'runtime', 'start-session.mjs')).href);
  return runtimeMod;
}

// ── everydayPrompt(순수 함수) ──
test('everydayPrompt: cwd·today를 채운 전체 문안(고정)', () => {
  const cwd = 'C:\\Users\\a b\\AppData\\Roaming\\claude-launcher\\everyday';
  const p = everyday.everydayPrompt({ cwd, today: '2026-12-29' });
  assert.equal(p, [
    '너는 Claude다. 이 대화에서는 사용자의 일상적인 일을 돕는 개인 비서로 일한다. 질문에 답하기, 글 쓰기와 고치기, 번역, 요약, 자료 조사, 계획 세우기, 생각 정리 같은 일이다.',
    '사용자는 개발자가 아닐 수 있다. 사용자가 먼저 꺼내지 않는 한 코드, 터미널, 파일 경로 이야기를 하지 않는다. 전문 용어는 풀어서 쓴다.',
    '사용자가 쓴 언어로 답한다. 먼저 답을 말하고, 필요한 만큼만 설명을 붙인다. 가벼운 질문에는 짧게, 깊은 질문에는 충분히 답한다.',
    '최근 일, 가격, 일정, 법·제도처럼 바뀌는 사실은 기억에 기대지 말고 웹 검색으로 확인한 뒤 답한다. 확인하지 못한 것은 확인하지 못했다고 말한다.',
    `이 대화의 작업 폴더는 ${cwd} 이다. 사용자가 파일로 저장해 달라고 하면 이 폴더에 저장하고, 저장한 파일 이름을 알려 준다. 사용자가 요청하지 않으면 파일을 만들거나 컴퓨터의 다른 곳을 건드리지 않는다.`,
    '오늘 날짜는 2026-12-29 이다.',
  ].join('\n\n'));
});

test('everydayPrompt: cwd·today 유무 네 조합(빈 문자열은 없는 것으로 본다)', () => {
  const full = everyday.everydayPrompt({ cwd: 'C:/x', today: '2026-01-02' });
  assert.ok(full.includes('작업 폴더는 C:/x 이다'));
  assert.ok(full.includes('오늘 날짜는 2026-01-02 이다'));
  const noToday = everyday.everydayPrompt({ cwd: 'C:/x' });
  assert.ok(noToday.includes('작업 폴더는 C:/x 이다'));
  assert.ok(!noToday.includes('오늘 날짜는'), 'today 없으면 날짜 줄을 뺀다');
  assert.ok(noToday.endsWith('건드리지 않는다.'), '폴더 문단이 마지막');
  const noCwd = everyday.everydayPrompt({ today: '2026-01-02' });
  assert.ok(!noCwd.includes('작업 폴더는'), 'cwd 없으면 폴더 문단을 뺀다');
  assert.ok(noCwd.endsWith('오늘 날짜는 2026-01-02 이다.'));
  const none = everyday.everydayPrompt({});
  assert.equal(none.split('\n\n').length, 4, '네 문단만');
  assert.ok(!none.includes('작업 폴더') && !none.includes('오늘 날짜'));
  assert.equal(everyday.everydayPrompt(), none, '인자 없음도 같다');
  assert.equal(everyday.everydayPrompt({ cwd: '  ', today: '' }), none, '빈 문자열은 없는 것으로 본다');
});

test('EVERYDAY_SETTING_SOURCES는 빈 배열(전역·프로젝트 설정을 읽지 않는다)', () => {
  assert.deepEqual(everyday.EVERYDAY_SETTING_SOURCES, []);
});

test('런타임 everydayPrompt가 src/core/everyday.js 문안과 같다(복제 동기화 검증)', async () => {
  const m = await getRuntime();
  for (const args of [{}, { cwd: 'C:/x' }, { today: '2026-12-29' }, { cwd: 'C:\\한글 경로\\everyday', today: '2026-12-29' }]) {
    assert.equal(m.everydayPrompt(args), everyday.everydayPrompt(args), JSON.stringify(args));
  }
});

// ── config: 일상 대화 고정 특수 프로젝트 ──
test('config: 옛 config(일상 대화 없음) → ensureEveryday → normalize 왕복 안정, 두 번째는 false', () => {
  const c = config.normalize({ projects: [{ path: 'C:\\dev\\a' }] });
  assert.equal(c.projects.length, 1);
  assert.ok(!c.projects.some(config.isEveryday), 'normalize만으로 일상 대화를 만들지 않는다');
  const home = path.join(tmp(), '런처 홈');
  assert.equal(config.ensureEveryday(c, home), true);
  assert.equal(c.projects.length, 2);
  const ev = c.projects[0]; // 목록 맨 앞
  assert.equal(ev.id, config.EVERYDAY_ID);
  assert.equal(ev.kind, 'everyday');
  assert.equal(config.isEveryday(ev), true);
  assert.equal(ev.name, '일상 대화');
  assert.equal(ev.path, path.join(home, 'everyday'));
  assert.equal(ev.mode, 'claude');
  assert.equal(ev.openWith, 'chat');
  assert.deepEqual(ev.ext, { studio: false });
  assert.ok(!('remote' in ev));
  assert.deepEqual(ev.main, { model: 'sonnet', effort: 'medium' }, '새 일상 대화의 main은 sonnet으로 고정');
  const again = config.normalize(JSON.parse(JSON.stringify(c)));
  assert.equal(again.projects.filter(config.isEveryday).length, 1);
  assert.deepEqual(again.projects[0], ev, '정규화 왕복 안정');
  assert.equal(config.ensureEveryday(again, home), false, '두 번째는 바꾼 것이 없음');
});

test('config: ensureEveryday — 저장된 기본값이 fable이어도 새 일상 대화는 sonnet, 있는 항목의 fable은 유지', () => {
  const c = config.normalize({ defaults: { main: { model: 'fable', effort: 'high' } } });
  assert.equal(c.defaults.main.model, 'fable', '저장된 새 폴더 기본값은 바꾸지 않는다');
  const home = path.join(tmp(), 'h');
  assert.equal(config.ensureEveryday(c, home), true);
  assert.equal(c.projects[0].main.model, 'sonnet', '일상 대화 새 항목은 기본값과 무관하게 sonnet');
  assert.equal(c.projects[0].main.effort, 'medium');
  assert.equal(config.addProject(c, 'C:\\dev\\new').main.model, 'fable', '새 폴더는 저장된 기본값(fable)을 따른다');
  const home2 = tmp();
  const c2 = config.normalize({ projects: [{ id: 'everyday', kind: 'everyday', path: path.join(home2, 'everyday'), main: { model: 'fable', effort: 'low' } }] });
  assert.equal(config.ensureEveryday(c2, home2), false, 'path가 같으면 바꾼 것이 없음');
  assert.equal(c2.projects[0].main.model, 'fable', '이미 있는 일상 대화의 모델은 유지');
  assert.equal(c2.projects[0].main.effort, 'low');
});

test('config: 저장된 일상 대화가 mode split·openWith wt·ext.studio true·remote·이름이 달라도 표대로 돌아온다', () => {
  const c = config.normalize({
    projects: [{
      id: 'everyday', kind: 'everyday', path: 'C:\\h\\everyday', name: '내 비서', mode: 'split', openWith: 'wt',
      ext: { studio: true }, remote: { host: 'example-host', user: 'me', port: 2222 }, main: { model: 'opus', effort: 'low' }, extraArgs: '--verbose',
    }],
  });
  const ev = c.projects[0];
  assert.equal(ev.mode, 'claude');
  assert.equal(ev.openWith, 'chat');
  assert.deepEqual(ev.ext, { studio: false });
  assert.ok(!('remote' in ev), 'remote는 버린다');
  assert.equal(ev.name, '일상 대화');
  assert.equal(ev.main.model, 'opus', '사용자가 바꾼 main 모델은 유지');
  assert.equal(ev.main.effort, 'low');
  assert.equal(ev.extraArgs, '--verbose', 'extraArgs는 유지');
});

test('config: 일상 대화 중복·id/kind 어긋남은 하나로 정리, 모르는 kind는 버림', () => {
  const c = config.normalize({
    projects: [
      { id: 'everyday', kind: 'everyday', path: 'C:\\h1\\everyday' },
      { kind: 'everyday', path: 'C:\\h2\\everyday' }, // kind만 있고 id 없음(어긋남) → 첫 번째만 살아 남음
      { id: 'everyday', path: 'C:\\h3\\everyday' }, // id만 있고 kind 없음(어긋남) → 중복 버림
      { id: 'abcd1234', kind: 'everyday', path: 'C:\\h4\\everyday' }, // id가 다른 everyday → 중복 버림
      { path: 'C:\\dev\\a', kind: 'weird' }, // 모르는 kind 값은 버린다
      { path: 'C:\\dev\\b' },
    ],
  });
  const evs = c.projects.filter(config.isEveryday);
  assert.equal(evs.length, 1, '일상 대화는 정확히 하나');
  assert.equal(evs[0].path, 'C:\\h1\\everyday');
  assert.equal(c.projects.length, 3, '일반 프로젝트 2개 + 일상 대화 1개');
  assert.ok(!('kind' in c.projects.find(p => p.path === 'C:\\dev\\a')), '모르는 kind는 버림');
  // id만 있고 kind 없는 항목이 먼저 오면 그것이 일상 대화가 된다
  const c2 = config.normalize({ projects: [{ id: 'everyday', path: 'C:\\h3\\everyday' }, { kind: 'everyday', path: 'C:\\h2\\everyday' }] });
  assert.equal(c2.projects.filter(config.isEveryday).length, 1);
  assert.equal(c2.projects[0].path, 'C:\\h3\\everyday');
});

test('config: ensureEveryday — 런처 홈이 바뀌면 path 갱신, 공백·한글 경로, 빈 homeDir은 무시', () => {
  const c = config.normalize({ projects: [{ path: 'C:\\dev\\a' }] });
  assert.equal(config.ensureEveryday(c, ''), false, '빈 homeDir');
  assert.equal(config.ensureEveryday(c, null), false);
  assert.equal(c.projects.length, 1, '아무 일도 하지 않는다');
  const oldHome = path.join(tmp(), 'old 홈');
  config.ensureEveryday(c, oldHome);
  const newHome = path.join(tmp(), '새 환 경');
  assert.equal(config.ensureEveryday(c, newHome), true, '런처 홈이 바뀌면 path 고침');
  assert.equal(c.projects[0].path, path.join(newHome, 'everyday'));
  assert.equal(config.ensureEveryday(c, newHome), false);
  assert.equal(config.ensureEveryday(c, newHome + path.sep), false, '끝 구분자 차이는 같은 경로');
  assert.deepEqual(config.normalize(JSON.parse(JSON.stringify(c))).projects[0].path, path.join(newHome, 'everyday'));
});

test('config: removeProject는 일상 대화를 무시, updateProject는 main·extraArgs만 반영', () => {
  const c = config.normalize({ projects: [{ path: 'C:\\dev\\a' }] });
  const home = path.join(tmp(), 'h');
  config.ensureEveryday(c, home);
  config.removeProject(c, 'everyday');
  assert.ok(c.projects.some(config.isEveryday), '일상 대화는 지워지지 않는다');
  assert.equal(c.projects.length, 2);
  const u = config.updateProject(c, {
    id: 'everyday', mode: 'split', openWith: 'wt', path: 'C:\\x', name: '바꿈', ext: { studio: true },
    main: { model: 'opus', effort: 'low' }, extraArgs: '--verbose',
  });
  assert.equal(u.mode, 'claude', 'mode 변경 무시');
  assert.equal(u.openWith, 'chat', 'openWith 변경 무시');
  assert.equal(u.path, path.join(home, 'everyday'), 'path 변경 무시');
  assert.equal(u.name, '일상 대화', 'name 변경 무시');
  assert.deepEqual(u.ext, { studio: false }, 'ext 변경 무시');
  assert.equal(u.kind, 'everyday');
  assert.deepEqual(u.main, { model: 'opus', effort: 'low' }, 'main.model·main.effort는 반영');
  assert.equal(u.extraArgs, '--verbose', 'extraArgs는 반영');
  const u2 = config.updateProject(c, { id: 'everyday', extraArgs: '   ' });
  assert.equal(u2.extraArgs, '', '빈 extraArgs는 trim해 반영');
  assert.deepEqual(u2.main, { model: 'opus', effort: 'low' }, 'main은 기존 값 유지');
  assert.deepEqual(config.normalize(JSON.parse(JSON.stringify({ ...c }))).projects[0], c.projects[0], '갱신 결과도 정규화 왕복 안정');
});

test('config: addProject·addRemoteProject에 일상 대화 폴더 경로가 들어오면 기존 항목을 돌려준다', () => {
  const c = config.normalize({ projects: [{ path: 'C:\\dev\\a' }] });
  const home = path.join(tmp(), 'h');
  config.ensureEveryday(c, home);
  const ev = c.projects[0];
  assert.equal(config.addProject(c, ev.path).id, 'everyday');
  assert.equal(c.projects.length, 2, '새 항목을 만들지 않는다');
  assert.equal(config.addRemoteProject(c, { host: 'example-host', path: ev.path }).id, 'everyday', '원격 추가도 마찬가지');
  assert.equal(c.projects.length, 2);
  assert.ok(!('remote' in ev), '일상 대화는 원격 항목으로 바뀌지 않는다');
});

test('config: 일상 대화도 moveProject로 옮길 수 있고 저장·읽기 왕복이 같다', () => {
  const c = config.normalize({ projects: [{ path: 'C:\\dev\\a' }, { path: 'C:\\dev\\b' }] });
  config.ensureEveryday(c, path.join(tmp(), 'h'));
  config.moveProject(c, 'everyday', 2);
  assert.equal(c.projects[2].id, 'everyday');
  config.moveProject(c, 'everyday', -2);
  assert.equal(c.projects[0].id, 'everyday');
  const f = path.join(tmp(), 'c.json');
  config.save(f, c);
  assert.deepEqual(config.load(f), c, '저장 → 읽기 왕복 동일');
});

// ── 세션 조립(runtime/start-session.mjs) ──
const BASE = {
  id: 'p1', name: 'cuboerp', path: '/dev/cuboerp',
  main: { model: 'fable', effort: 'high' }, worker: { model: 'glm-5.3', effort: 'max' },
  keyFile: '/k/zai-key.dpapi', zaiBaseUrl: 'https://api.z.ai/api/anthropic', fastModel: 'glm-5.3-flash', glmConfigDir: '/h/.claude-glm',
};
const RENV = { PATH: '/bin', GLM_MODEL: 'old', GLM_TIERS: '{}', GLM_KEY_FILE: '/k', GLM_BASE_URL: 'https://old', GLM_FAST_MODEL: 'old', GLM_EFFORT: 'old' };
const EV = (over = {}) => ({
  id: 'everyday', kind: 'everyday', name: '일상 대화', path: 'C:\\Users\\a b\\런처\\everyday',
  mode: 'claude', openWith: 'chat', extraArgs: '',
  main: { model: 'fable', effort: 'medium' }, worker: { model: 'glm-5.3', effort: 'max' }, ext: { studio: false }, ...over,
});

test('buildChatSession(일상 대화): 배정표 없음·--chrome 기본 없음·GLM env 없음·전용 프롬프트·settingSources []', async () => {
  const { buildChatSession } = await getRuntime();
  const ev = EV();
  const b = buildChatSession(ev, { env: RENV }, { today: '2026-12-29' });
  assert.equal(b.systemPrompt, everyday.everydayPrompt({ cwd: ev.path, today: '2026-12-29' }));
  assert.ok(b.systemPrompt.includes(ev.path), '프롬프트에 작업 폴더');
  assert.ok(b.systemPrompt.includes('2026-12-29'), '프롬프트에 오늘 날짜');
  assert.deepEqual(b.settingSources, []);
  assert.equal(b.appendSystemPrompt, null, '배정표 문안 없음');
  assert.equal(b.chrome, false, '--chrome 기본 없음');
  assert.equal(b.extraArgs, undefined);
  assert.equal(b.env.GLM_DELEGATE, 'off');
  for (const k of ['GLM_MODEL', 'GLM_TIERS', 'GLM_KEY_FILE', 'GLM_BASE_URL', 'GLM_FAST_MODEL', 'GLM_EFFORT']) assert.equal(b.env[k], undefined, k);
  assert.equal(b.model, 'fable');
  assert.equal(b.effort, 'medium');
  const noToday = buildChatSession(ev, { env: RENV });
  assert.match(noToday.systemPrompt, /오늘 날짜는 \d{4}-\d{2}-\d{2} 이다\./, 'today를 안 주면 로컬 오늘 날짜');
});

test('buildChatSession(일상 대화): 사용자 --chrome은 유지, --append-system-prompt는 appendSystemPrompt로, 모델 덮어쓰기도 된다', async () => {
  const { buildChatSession } = await getRuntime();
  const b = buildChatSession(EV({ extraArgs: '--chrome --verbose' }), { env: RENV }, { today: '2026-12-29' });
  assert.deepEqual(b.extraArgs, { chrome: null, verbose: null }, '사용자 --chrome 토큰은 그대로 전달');
  assert.equal(b.chrome, false, '기본 추가는 아니라는 표시');
  const ap = buildChatSession(EV({ extraArgs: '--append-system-prompt "내 지침"' }), { env: RENV }, { today: '2026-12-29' });
  assert.equal(ap.appendSystemPrompt, '내 지침', '사용자 append는 지금처럼 appendSystemPrompt로');
  assert.ok(!ap.extraArgs || !('append-system-prompt' in ap.extraArgs), 'extraArgs에 중복으로 넣지 않는다');
  const over = buildChatSession(EV({ main: { model: 'opus', effort: 'low' } }), { env: RENV }, { model: 'sonnet', effort: 'high', today: '2026-12-29' });
  assert.equal(over.model, 'sonnet');
  assert.equal(over.effort, 'high');
});

test('buildChatSession(일상 대화): mode가 어긋난 세션이 와도 claude 고정(방어)', async () => {
  const { buildChatSession } = await getRuntime();
  const b = buildChatSession(EV({ mode: 'split', ext: { studio: true } }), { env: RENV }, { today: '2026-12-29' });
  assert.equal(b.env.GLM_DELEGATE, 'off', '분담 환경을 만들지 않는다');
  assert.equal(b.env.GLM_TIERS, undefined);
  assert.equal(b.env.STUDIO_ORG, undefined);
  assert.equal(b.appendSystemPrompt, null, '배정표를 붙이지 않는다');
  assert.deepEqual(b.settingSources, []);
});

test('buildChatSession(일반 세션): 반환값에 systemPrompt·settingSources가 없다(회귀)', async () => {
  const { buildChatSession } = await getRuntime();
  for (const mode of ['split', 'claude']) {
    const b = buildChatSession({ ...BASE, mode }, { env: RENV });
    assert.equal('systemPrompt' in b, false, mode);
    assert.equal('settingSources' in b, false, mode);
    assert.equal(b.systemPrompt, undefined, mode);
    assert.equal(b.settingSources, undefined, mode);
  }
  const glm = buildChatSession({ ...BASE, mode: 'glm' }, { env: RENV, key: 'zk' });
  assert.equal('systemPrompt' in glm, false);
  assert.equal('settingSources' in glm, false);
});

test('buildSession(터미널): kind가 everyday여도 claude 모드 일반 세션과 출력이 같다(회귀)', async () => {
  const { buildSession } = await getRuntime();
  const plain = buildSession({ ...BASE, mode: 'claude' }, { env: RENV });
  const ev = buildSession({ ...BASE, kind: 'everyday', mode: 'claude' }, { env: RENV });
  assert.deepEqual(ev.args, plain.args, '인자가 한 글자도 다르지 않다');
  assert.deepEqual(ev.env, plain.env);
  assert.deepEqual(ev.lines, plain.lines);
  assert.ok(ev.args.includes('--chrome'), '터미널 경로는 claude 모드 기본(chrome 켬) 그대로');
});
