// runtime/start-session.mjs 테스트: 모드별 claude 인자·환경, --dry-run
import { test } from 'node:test';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSession, buildChatSession, chatExtraArgs, chromeDefault, runStudioEnsure, splitArgs, renderTierBrief, resolveTiers, claudeAlias, shellQuoteArg, withoutGlmTiers } from '../runtime/start-session.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../runtime/start-session.mjs');
const base = {
  id: 'p1', name: 'cuboerp', path: '/dev/cuboerp',
  main: { model: 'fable', effort: 'high' }, worker: { model: 'glm-5.3', effort: 'max' },
  keyFile: '/k/zai-key.dpapi', zaiBaseUrl: 'https://api.z.ai/api/anthropic', fastModel: 'glm-5.3-flash', glmConfigDir: '/h/.claude-glm',
};
const env = { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-ant-x', ANTHROPIC_BASE_URL: 'https://proxy', CLAUDE_CONFIG_DIR: '/other', CLAUDECODE: '1', GLM_MODEL: 'old', GLM_DELEGATE: 'off' };

test('분담: 구독 세션(ANTHROPIC_* 제거) + 작업자 설정 전달', () => {
  const b = buildSession({ ...base, mode: 'split' }, { env });
  assert.deepEqual(b.args.slice(0, 5), ['--model', 'fable', '--effort', 'high', '--chrome']);
  assert.equal(b.args[5], '--append-system-prompt', '분담 모드는 배정표를 시스템 프롬프트에 덧붙인다');
  assert.equal(b.args[6], b.brief);
  assert.equal(b.args.length, 7);
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE']) assert.equal(b.env[k], undefined, k);
  assert.equal(b.env.GLM_MODEL, 'glm-5.3');
  assert.equal(b.env.GLM_EFFORT, 'max');
  assert.equal(b.env.GLM_DELEGATE, 'on');
  assert.equal(b.env.GLM_KEY_FILE, '/k/zai-key.dpapi');
  assert.equal(b.env.GLM_FAST_MODEL, 'glm-5.3-flash');
  assert.equal(b.env.PATH, '/bin');
  assert.equal(b.env.CLAUDE_LAUNCHER_PROJECT, 'cuboerp');
});

test('Claude만: 위임 끔, effort 기본이면 --effort 생략', () => {
  const b = buildSession({ ...base, mode: 'claude', main: { model: 'opus', effort: 'off' } }, { env });
  assert.deepEqual(b.args, ['--model', 'opus', '--chrome']);
  assert.equal(b.env.GLM_DELEGATE, 'off');
  assert.equal(b.env.GLM_MODEL, undefined);
});

test('GLM만: z.ai 환경과 별도 설정 폴더, 키 없으면 오류', () => {
  assert.match(buildSession({ ...base, mode: 'glm' }, { env }).error, /z\.ai 키/);
  const b = buildSession({ ...base, mode: 'glm', extraArgs: '--permission-mode plan "--append x y"' }, { env, key: 'zk' });
  assert.equal(b.env.ANTHROPIC_AUTH_TOKEN, 'zk');
  assert.equal(b.env.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  assert.equal(b.env.ANTHROPIC_MODEL, 'glm-5.3');
  assert.equal(b.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-5.3-flash');
  assert.equal(b.env.CLAUDE_CONFIG_DIR, '/h/.claude-glm');
  assert.equal(b.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT, '1');
  assert.equal(b.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(b.env.GLM_DELEGATE, 'off');
  assert.deepEqual(b.args, ['--model', 'glm-5.3', '--effort', 'max', '--permission-mode', 'plan', '--append x y']);
});

test('splitArgs: 따옴표·빈 인자', () => {
  assert.deepEqual(splitArgs(`a "b c" 'd' ""`), ['a', 'b c', 'd', '']);
  assert.deepEqual(splitArgs('  '), []);
});

test('시작기 --dry-run: 세션 파일을 읽어 실행할 내용을 보여 줌(키는 가림)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(path.join(home, 'sessions', 'p1.json'), JSON.stringify({ ...base, mode: 'glm', path: home, keyFile: path.join(home, 'key') }));
  fs.writeFileSync(path.join(home, 'key'), 'plain:secret-zk');
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p1', '--home', home, '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cuboerp/);
  assert.match(r.stdout, /GLM 전용 세션/);
  assert.match(r.stdout, /"ANTHROPIC_AUTH_TOKEN": "\*\*\*"/);
  assert.doesNotMatch(r.stdout, /secret-zk/);
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
  assert.deepEqual(j.args, ['--model', 'glm-5.3', '--effort', 'max']);
});

test('Windows: 런처가 DPAPI로 저장한 키를 시작기가 읽음 (PowerShell 7 환경 흉내)', { skip: process.platform !== 'win32' }, () => {
  const secrets = createRequire(import.meta.url)('../src/core/secrets.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-dpapi-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  const keyFile = path.join(home, 'zai-key.dpapi');
  secrets.saveKey(keyFile, 'real-key-5678');
  fs.writeFileSync(path.join(home, 'sessions', 'p2.json'), JSON.stringify({ ...base, id: 'p2', mode: 'glm', path: home, keyFile }));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p2', '--home', home, '--dry-run'], { encoding: 'utf8', env: { ...process.env, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\nope\\Modules' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /"ANTHROPIC_AUTH_TOKEN": "\*\*\*"/);
});

test('시작기 --dry-run: 실패하면 셸을 열지 않고 종료 코드 1', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-fail-'));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'nope', '--home', home, '--dry-run'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /세션 설정을 찾을 수 없습니다/);
});

// ── 이어하기(resume) ──
const UUID = '1f0e8d9a-2345-4bc8-8d9a-c0ffee123456';

test('resume: UUID면 --resume 인자, 아니면 무시하고 경고', () => {
  const b = buildSession({ ...base, mode: 'claude', resume: UUID }, { env });
  assert.deepEqual(b.args, ['--model', 'fable', '--effort', 'high', '--chrome', '--resume', UUID]);
  for (const bad of ['not-uuid', '../../../etc/passwd', '1f0e8d9a-2345-4bc8-8d9a-c0ffee12345', 123]) {
    const w = buildSession({ ...base, mode: 'claude', resume: bad }, { env });
    assert.ok(!w.args.includes('--resume'), `${JSON.stringify(bad)} → --resume 없음`);
    assert.ok(w.warnings.some(x => /resume.*UUID/i.test(x)), `${JSON.stringify(bad)} → 경고`);
  }
  const none = buildSession({ ...base, mode: 'claude' }, { env });
  assert.deepEqual(none.warnings, [], 'resume 없으면 경고 없음');
});

test('시작기 --dry-run 출력에도 --resume이 반영된다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-res-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(path.join(home, 'sessions', 'p3.json'), JSON.stringify({ ...base, id: 'p3', mode: 'claude', path: home, resume: UUID }));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p3', '--home', home, '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' } });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
  assert.deepEqual(j.args, ['--model', 'fable', '--effort', 'high', '--chrome', '--resume', UUID]);
});

// ── 스튜디오 조직도 심기 ──
test('ext.studio: STUDIO_TOOL/STUDIO_ORG 환경 — 안 켜면 없음', () => {
  const b = buildSession({ ...base, mode: 'split', ext: { studio: true } }, { env });
  assert.ok(b.env.STUDIO_TOOL.endsWith('studio.mjs'), b.env.STUDIO_TOOL);
  assert.ok(path.isAbsolute(b.env.STUDIO_TOOL));
  assert.equal(b.env.STUDIO_ORG, path.join('/dev/cuboerp', '.studio', 'org.json'));
  const none = buildSession({ ...base, mode: 'split' }, { env });
  assert.equal(none.env.STUDIO_TOOL, undefined);
  assert.equal(none.env.STUDIO_ORG, undefined);
});

test('runStudioEnsure: 실제 폴더에 심기, 두 번째는 조용히, 실패해도 문구만 돌려준다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-run-'));
  const s = { ...base, mode: 'split', path: dir, ext: { studio: true } };
  const lines1 = await runStudioEnsure(s);
  assert.ok(fs.existsSync(path.join(dir, '.studio', 'org.json')), 'org.json 심김');
  assert.ok(fs.existsSync(path.join(dir, '.studio', 'ORG.md')));
  assert.ok(lines1.some(l => l.includes('게임 스튜디오 조직도를 만들었습니다') && l.includes('.studio/ORG.md')), JSON.stringify(lines1));
  const lines2 = await runStudioEnsure(s);
  assert.ok(!lines2.some(l => l.includes('만들었습니다')), '이미 있으면 안내 없음: ' + JSON.stringify(lines2));

  const notDir = path.join(dir, 'afile.txt');
  fs.writeFileSync(notDir, 'x');
  const bad = await runStudioEnsure({ ...s, path: notDir }); // 폴더가 아닌 경로 → 심기 실패
  assert.ok(bad.some(l => /실패|계속/.test(l)), JSON.stringify(bad));
  const still = buildSession({ ...s, path: notDir }, { env }); // 세션 구성은 계속된다
  assert.ok(still.env.STUDIO_ORG.includes('afile.txt'));
  assert.deepEqual(await runStudioEnsure({ ...base, mode: 'claude' }), [], 'ext.studio가 아니면 아무 일 없음');
});

// ── Claude in Chrome 기본 켜기 ──
test('chromeDefault: 모드·SSH 환경·사용자 인자·ext 옵션의 조합', () => {
  assert.equal(chromeDefault({ ...base, mode: 'split' }, env), true);
  assert.equal(chromeDefault({ ...base, mode: 'claude' }, env), true);
  assert.equal(chromeDefault({ ...base, mode: 'glm' }, env), false, 'GLM 전용 세션은 대상이 아니다');
  assert.equal(chromeDefault({ ...base, mode: 'claude' }, { ...env, SSH_CONNECTION: '1.2.3.4 5555 1.2.3.4 22' }), false, 'SSH 안이면 끈다');
  assert.equal(chromeDefault({ ...base, mode: 'claude' }, { ...env, ssh_client: 'x' }), false, '소문자 키도 찾는다');
  assert.equal(chromeDefault({ ...base, mode: 'claude' }, { ...env, SSH_TTY: '', SSH_CLIENT: '' }), true, '빈 문자열 값은 없는 것으로 본다');
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '--no-chrome' }, env), false);
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '--chrome' }, env), false, '사용자가 정했으면 이기지 않는다');
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '--no-chrome=never' }, env), false, '= 꼴도 사용자 지정');
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '--chrome=always' }, env), false);
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '--append "--chrome x"' }, env), true, '따옴표 안 값은 토큰과 정확히 같지 않으므로 자동 추가');
  assert.equal(chromeDefault({ ...base, mode: 'claude', ext: { chrome: false } }, env), false, '폴더별 끄기');
  assert.equal(chromeDefault({ ...base, mode: 'claude', ext: { chrome: true } }, env), true);
  assert.equal(chromeDefault({ ...base, mode: 'claude', ext: { studio: true } }, env), true, 'ext에 chrome이 없으면 켠다');
  assert.equal(chromeDefault({ ...base, mode: 'claude', extraArgs: '' }, env), true);
  assert.equal(chromeDefault(null, env), false, '세션 없음 방어');
});

test('buildSession: chrome이 model/effort 뒤·사용자 인자 앞에 들어가고 chrome 값으로 알려 준다', () => {
  const b = buildSession({ ...base, mode: 'claude', extraArgs: '--verbose --append "x y"', resume: UUID }, { env });
  assert.deepEqual(b.args, ['--model', 'fable', '--effort', 'high', '--chrome', '--verbose', '--append', 'x y', '--resume', UUID]);
  assert.equal(b.chrome, true);
  const glm = buildSession({ ...base, mode: 'glm' }, { env, key: 'zk' });
  assert.equal(glm.chrome, false);
  assert.ok(!glm.args.includes('--chrome'));
  const ssh = buildSession({ ...base, mode: 'split' }, { env: { ...env, SSH_CONNECTION: 'c' } });
  assert.equal(ssh.chrome, false);
  assert.deepEqual(ssh.args.slice(0, 5), ['--model', 'fable', '--effort', 'high', '--append-system-prompt']);
  const off = buildSession({ ...base, mode: 'claude', extraArgs: '--no-chrome' }, { env });
  assert.equal(off.chrome, false);
  assert.deepEqual(off.args, ['--model', 'fable', '--effort', 'high', '--no-chrome'], '사용자 토큰은 그대로 전달');
  const dup = buildSession({ ...base, mode: 'claude', extraArgs: '--chrome --verbose' }, { env });
  assert.deepEqual(dup.args, ['--model', 'fable', '--effort', 'high', '--chrome', '--verbose'], '중복 없이 사용자 것만 한 번');
  const extOff = buildSession({ ...base, mode: 'claude', ext: { chrome: false } }, { env });
  assert.equal(extOff.chrome, false);
  assert.deepEqual(extOff.args, ['--model', 'fable', '--effort', 'high']);
  const lines = buildSession({ ...base, mode: 'claude' }, { env });
  assert.deepEqual(lines.lines, ['Claude 전용: fable, effort high (Claude 구독, 위임 안 함)'], '안내 문구는 바꾸지 않는다');
});

// ── 채팅 세션 구성(buildChatSession) ──
test('buildChatSession: 모드별 환경이 buildSession과 정확히 같고 모델·effort·configDir·resume을 돌려준다', () => {
  for (const mode of ['split', 'claude', 'glm']) {
    const s = { ...base, mode, extraArgs: '--verbose' };
    const term = buildSession(s, { env, key: mode === 'glm' ? 'zk' : '' });
    const chat = buildChatSession(s, { env, key: mode === 'glm' ? 'zk' : '' });
    assert.deepEqual(chat.env, term.env, `${mode} 환경이 같은 코드 경로`);
  }
  assert.match(buildChatSession({ ...base, mode: 'glm' }, { env }).error, /z\.ai 키/);
  const glm = buildChatSession({ ...base, mode: 'glm' }, { env, key: 'zk' });
  assert.equal(glm.model, 'glm-5.3');
  assert.equal(glm.effort, 'max');
  assert.equal(glm.configDir, '/h/.claude-glm');
  const main = buildChatSession({ ...base, mode: 'claude', main: { model: 'opus', effort: 'off' } }, { env });
  assert.equal(main.model, 'opus');
  assert.equal(main.effort, null, "effort 'off'는 null");
  assert.equal(main.configDir, null);
  assert.equal(buildChatSession({ ...base, mode: 'claude', resume: UUID }, { env }).resume, UUID);
  assert.equal(buildChatSession({ ...base, mode: 'claude', resume: 'junk' }, { env }).resume, null);
  assert.equal(buildChatSession({ ...base, mode: 'claude', extraArgs: '--permission-mode plan' }, { env }).permissionMode, 'plan');
});

test('buildChatSession: chrome 기본 — extraArgs에 chrome:null을 앞에 넣고, glm·SSH·--no-chrome은 넣지 않는다', () => {
  const plain = buildChatSession({ ...base, mode: 'claude', extraArgs: '' }, { env });
  assert.deepEqual(plain.extraArgs, { chrome: null }, '사용자 인자가 없어도 { chrome: null }');
  assert.equal(plain.chrome, true);
  const withArgs = buildChatSession({ ...base, mode: 'split', extraArgs: '--verbose' }, { env });
  assert.ok(withArgs.appendSystemPrompt.startsWith('## 작업 배정표'), '분담 채팅은 배정표를 appendSystemPrompt로');
  assert.deepEqual(withArgs.extraArgs, { chrome: null, verbose: null }, '키 순서: chrome 먼저, 그다음 사용자 인자');
  assert.deepEqual(Object.keys(withArgs.extraArgs), ['chrome', 'verbose'], '키 순서 고정');
  assert.equal(withArgs.chrome, true);
  const no = buildChatSession({ ...base, mode: 'claude', extraArgs: '--no-chrome' }, { env });
  assert.deepEqual(no.extraArgs, { 'no-chrome': null }, '사용자 --no-chrome은 그대로');
  assert.equal(no.chrome, false);
  const glm = buildChatSession({ ...base, mode: 'glm' }, { env, key: 'zk' });
  assert.equal(glm.extraArgs, undefined, 'glm은 기존과 동일');
  assert.equal(glm.chrome, false);
  const glmArgs = buildChatSession({ ...base, mode: 'glm', extraArgs: '--verbose' }, { env, key: 'zk' });
  assert.deepEqual(glmArgs.extraArgs, { verbose: null }, 'glm은 사용자 인자만');
  const ssh = buildChatSession({ ...base, mode: 'claude' }, { env: { ...env, ssh_client: '1' } });
  assert.equal(ssh.extraArgs, undefined);
  assert.equal(ssh.chrome, false);
});

test('chatExtraArgs 변환 표: skip-permissions·permission-mode·무시할 model/effort·flag=value·값 붙은 flag·순서', () => {
  assert.deepEqual(chatExtraArgs(''), { extraArgs: undefined, permissionMode: null });
  assert.deepEqual(chatExtraArgs(undefined), { extraArgs: undefined, permissionMode: null });
  assert.deepEqual(chatExtraArgs('--dangerously-skip-permissions'), { extraArgs: undefined, permissionMode: 'bypassPermissions' });
  assert.deepEqual(chatExtraArgs('--permission-mode plan'), { extraArgs: undefined, permissionMode: 'plan' });
  assert.deepEqual(chatExtraArgs('--permission-mode=acceptEdits'), { extraArgs: undefined, permissionMode: 'acceptEdits' });
  assert.deepEqual(chatExtraArgs('--model opus --effort max'), { extraArgs: undefined, permissionMode: null }, '프로필 값을 쓰므로 무시');
  assert.deepEqual(chatExtraArgs('--model'), { extraArgs: undefined, permissionMode: null }, '값 없는 --model');
  assert.deepEqual(chatExtraArgs('--verbose --append "x y"'), { extraArgs: { verbose: null, append: 'x y' }, permissionMode: null });
  assert.deepEqual(chatExtraArgs('--foo=bar pos --flag -5'), { extraArgs: { foo: 'bar', flag: '-5' }, permissionMode: null }, '위치 인자는 버림, '-' 값은 받음');
  assert.deepEqual(chatExtraArgs('--dangerously-skip-permissions --permission-mode plan'), { extraArgs: undefined, permissionMode: 'plan' }, '뒤에 오는 쪽이 이긴다');
  assert.deepEqual(chatExtraArgs('pos -- --flag'), { extraArgs: { flag: null }, permissionMode: null }, '빈 이름(-- alone)·앞 위치 인자 무시');
});

// ── 등급 배정표(tiers) ──
const TIERS_DEFAULT = {
  t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' },
  t3: { model: 'sonnet', effort: '' }, t4: { model: 'opus', effort: '' },
};
const withTiers = (tiers, extra = {}) => ({ ...base, mode: 'split', tiers, ...extra });
const rowOf = (brief, n) => brief.split('\n').find(l => l.startsWith(`| ${n} `));

test('claudeAlias·resolveTiers: 별칭 판별, 옛 세션(tiers 없음)은 기본값 + t2←worker', () => {
  assert.equal(claudeAlias('claude-opus-4-8'), 'opus');
  assert.equal(claudeAlias('Sonnet'), 'sonnet');
  assert.equal(claudeAlias('glm-5.3'), null);
  assert.equal(claudeAlias('claude-xyz'), null);
  assert.deepEqual(resolveTiers({}), TIERS_DEFAULT);
  assert.equal(resolveTiers({ worker: { model: 'glm-5.3[1m]', effort: 'high' } }).t2.model, 'glm-5.3[1m]');
  assert.equal(resolveTiers({ worker: { model: 'glm-5.3[1m]', effort: 'high' } }).t2.effort, 'high');
  assert.equal(resolveTiers({ worker: { model: 'sonnet', effort: '' } }).t2.model, 'glm-5.3', '비 GLM worker는 채우지 않는다');
  assert.equal(resolveTiers({ tiers: { t2: { model: 'glm-5.3-x', effort: 3 } }, worker: { model: 'glm-9' } }).t2.model, 'glm-5.3-x', 'tiers가 있으면 worker는 안 쓴다');
  assert.equal(resolveTiers({ tiers: { t2: { model: '', effort: 3 } } }).t2.effort, 'max', '쓰레기 값은 기본으로');
});

test('renderTierBrief: split만, 기본 표(4행·방법·한도·보고 줄)', () => {
  assert.equal(renderTierBrief({ ...base, mode: 'claude' }), '');
  assert.equal(renderTierBrief({ ...base, mode: 'glm' }), '');
  const b = renderTierBrief(withTiers(TIERS_DEFAULT));
  assert.match(b, /^## 작업 배정표 \(이 세션\)/);
  assert.match(rowOf(b, 1), /glm-5\.3-flash · low .*`tier: 1`/);
  assert.match(rowOf(b, 2), /glm-5\.3 · max .*`tier: 2`/);
  assert.match(rowOf(b, 3), /\| sonnet \| Agent 도구 `model: sonnet` \|/);
  assert.match(rowOf(b, 4), /\| opus \| Agent 도구 `model: opus` \|/);
  assert.match(b, /GLM 작업자는 최대 5개/);
  assert.match(b, /Agent\)은 최대 2개/);
  assert.match(b, /너는 N등급 작업자다\. 다시 위임하지 말고/);
  assert.match(b, /1등급 a건 · 2등급 b건 · 3등급 c건 · 4등급 d건 · 직접 m건/);
  assert.match(b, /2등급 명세로 보낸다/);
});

test('renderTierBrief: 메인과 같은 모델은 메인이 직접, 별칭 없는 Claude id는 직접 + 경고, effort는 Agent 행에 붙는다', () => {
  const warnings = [];
  const b = renderTierBrief(withTiers({ ...TIERS_DEFAULT, t3: { model: 'claude-xyz', effort: '' }, t4: { model: 'fable', effort: '' } }, { main: { model: 'fable', effort: 'medium' } }), warnings);
  assert.match(rowOf(b, 3), /\| 메인이 직접 \| 메인이 직접 \|/);
  assert.match(rowOf(b, 4), /\| 메인이 직접 \| 메인이 직접 \|/, '메인과 같은 별칭');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /3등급.*claude-xyz/);
  assert.doesNotMatch(b, /Agent 도구로 맡길 때는/, 'Agent 등급이 없으면 Agent 문구를 뺀다');
  assert.doesNotMatch(b, /Claude 하위 모델\(Agent\)/);
  const eff = renderTierBrief(withTiers({ ...TIERS_DEFAULT, t3: { model: 'sonnet', effort: 'high' } }));
  assert.match(rowOf(eff, 3), /`model: sonnet`, `effort: high`/);
});

test('renderTierBrief: 네 등급 모두 GLM / 모두 Claude', () => {
  const allGlm = renderTierBrief(withTiers({ t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' }, t3: { model: 'glm-5.3', effort: 'max' }, t4: { model: 'glm-5.3', effort: '' } }));
  assert.match(rowOf(allGlm, 4), /\| glm-5\.3 \| glm-delegate 명세 머리말에 `tier: 4` \|/, 'effort 없으면 모델만');
  assert.match(allGlm, /GLM 작업자는 최대 5개/);
  assert.doesNotMatch(allGlm, /Agent/);
  const allClaude = renderTierBrief(withTiers({ t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' } }));
  assert.doesNotMatch(allClaude, /GLM 작업자는 최대 5개/);
  assert.doesNotMatch(allClaude, /glm-delegate/);
  assert.match(allClaude, /Agent 도구로 맡길 때는/);
  assert.doesNotMatch(allClaude, /2등급 명세로 보낸다/, 'GLM 등급이 없으면 2등급 명세 안내를 뺀다');
});

test('buildSession(split): GLM_TIERS·GLM_MODEL/EFFORT·GLM_DELEGATE 규칙', () => {
  const b = buildSession(withTiers(TIERS_DEFAULT), { env });
  assert.equal(b.env.GLM_DELEGATE, 'on');
  assert.equal(b.env.GLM_MODEL, 'glm-5.3');
  assert.equal(b.env.GLM_EFFORT, 'max');
  assert.deepEqual(JSON.parse(b.env.GLM_TIERS), {
    1: { model: 'glm-5.3-flash', effort: 'low' }, 2: { model: 'glm-5.3', effort: 'max' }, 3: { claude: 'sonnet' }, 4: { claude: 'opus' },
  });
  assert.deepEqual(b.lines, ['메인 fable, effort high (Claude 구독)', '1 단순 glm-5.3-flash·low  2 일반 glm-5.3·max  3 판단 sonnet  4 심층 opus']);
  // t2가 Claude면 t1이 GLM_MODEL
  const t1only = buildSession(withTiers({ ...TIERS_DEFAULT, t2: { model: 'sonnet', effort: '' } }), { env });
  assert.equal(t1only.env.GLM_DELEGATE, 'on');
  assert.equal(t1only.env.GLM_MODEL, 'glm-5.3-flash');
  assert.equal(t1only.env.GLM_EFFORT, 'low');
  // GLM이 t3에만 있으면 위임은 켜되 GLM_MODEL은 넣지 않는다(물려받은 환경의 값도 지운다)
  const t3only = buildSession(withTiers({ t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'glm-5.3', effort: 'max' }, t4: { model: 'opus', effort: '' } }), { env });
  assert.equal(t3only.env.GLM_DELEGATE, 'on');
  assert.equal(t3only.env.GLM_MODEL, undefined);
  // 모두 Claude면 위임 끔
  const none = buildSession(withTiers({ t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' } }), { env });
  assert.equal(none.env.GLM_DELEGATE, 'off');
  assert.equal(none.env.GLM_MODEL, undefined);
  assert.equal(none.env.GLM_KEY_FILE, undefined);
  // 모두 GLM
  const allGlm = buildSession(withTiers({ t1: { model: 'glm-5.3-flash', effort: 'low' }, t2: { model: 'glm-5.3', effort: 'max' }, t3: { model: 'glm-5.3', effort: 'max' }, t4: { model: 'glm-5.3', effort: 'max' } }), { env });
  assert.deepEqual(Object.keys(JSON.parse(allGlm.env.GLM_TIERS)), ['1', '2', '3', '4']);
  assert.ok(Object.values(JSON.parse(allGlm.env.GLM_TIERS)).every(t => t.model));
  // 물려받은 GLM_TIERS는 지운다(claude·glm 모드는 새로 넣지 않는다)
  const claude = buildSession({ ...base, mode: 'claude' }, { env: { ...env, GLM_TIERS: '{"1":{}}' } });
  assert.equal(claude.env.GLM_TIERS, undefined);
  assert.equal(claude.brief, '');
  assert.ok(!claude.args.includes('--append-system-prompt'));
  const glm = buildSession({ ...base, mode: 'glm' }, { env: { ...env, GLM_TIERS: '{"1":{}}' }, key: 'zk' });
  assert.equal(glm.env.GLM_TIERS, undefined);
  assert.equal(glm.brief, '');
  assert.ok(!glm.args.includes('--append-system-prompt'));
});

test('buildSession(split): tiers가 없는 옛 세션은 예전과 같은 GLM_DELEGATE/GLM_MODEL/GLM_EFFORT (worker → t2)', () => {
  const legacy = { ...base, mode: 'split', worker: { model: 'glm-5.3[1m]', effort: 'high' } };
  const b = buildSession(legacy, { env });
  assert.equal(b.env.GLM_DELEGATE, 'on');
  assert.equal(b.env.GLM_MODEL, 'glm-5.3[1m]');
  assert.equal(b.env.GLM_EFFORT, 'high');
  const noEffort = buildSession({ ...legacy, worker: { model: 'glm-5.3', effort: '' } }, { env });
  assert.equal(noEffort.env.GLM_EFFORT, 'max');
  assert.equal(b.env.GLM_KEY_FILE, '/k/zai-key.dpapi');
});

test('buildSession(split): 사용자 --append-system-prompt는 배정표 뒤에 합쳐 한 번만 전달(공백·= 형식)', () => {
  const sp = buildSession(withTiers(TIERS_DEFAULT, { extraArgs: '--append-system-prompt "내 지침 하나" --verbose' }), { env });
  assert.equal(sp.args.filter(a => a === '--append-system-prompt').length, 1);
  const i = sp.args.indexOf('--append-system-prompt');
  assert.equal(sp.args[i + 1], `${sp.brief}\n\n내 지침 하나`);
  assert.equal(sp.args.filter(a => a === '내 지침 하나').length, 0, '사용자 토큰은 제거');
  assert.ok(sp.args.includes('--verbose'));
  assert.ok(sp.args.indexOf('--chrome') < i && i < sp.args.indexOf('--verbose'), 'chrome 뒤, 사용자 인자 앞');
  const eq = buildSession(withTiers(TIERS_DEFAULT, { extraArgs: '--append-system-prompt=내지침' }), { env });
  assert.equal(eq.args.filter(a => a.startsWith('--append-system-prompt')).length, 1);
  assert.equal(eq.args[eq.args.indexOf('--append-system-prompt') + 1], `${eq.brief}\n\n내지침`);
  // claude 모드에서는 사용자 값이 그대로 간다
  const cl = buildSession({ ...base, mode: 'claude', extraArgs: '--append-system-prompt "내 지침"' }, { env });
  assert.deepEqual(cl.args.slice(-2), ['--append-system-prompt', '내 지침']);
});

test('buildSession: 조직도 환경은 분담 모드에서만, 비분담이면 runStudioEnsure가 안내 한 줄', async () => {
  for (const mode of ['claude', 'glm']) {
    const b = buildSession({ ...base, mode, ext: { studio: true } }, { env, key: 'zk' });
    assert.equal(b.env.STUDIO_TOOL, undefined, mode);
    assert.equal(b.env.STUDIO_ORG, undefined, mode);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-nonsplit-'));
  const lines = await runStudioEnsure({ ...base, mode: 'claude', path: dir, ext: { studio: true } });
  assert.deepEqual(lines, ['조직도는 분담 모드에서만 씁니다 — 이번 세션에는 심지 않았습니다.']);
  assert.ok(!fs.existsSync(path.join(dir, '.studio')), '심지 않았다');
});

test('runStudioEnsure: ensureStudio 두 번째 인자로 { tiers, mainModel }을 넘긴다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-args-'));
  const tool = path.join(dir, 'fake-studio.mjs');
  fs.writeFileSync(tool, 'export async function ensureStudio(p, opts) { globalThis.__seen = { p, opts }; return { seeded: false, warnings: [] }; }\n');
  await runStudioEnsure({ ...base, mode: 'split', path: dir, ext: { studio: true }, tiers: TIERS_DEFAULT }, { tool });
  assert.equal(globalThis.__seen.p, dir);
  assert.deepEqual(globalThis.__seen.opts, { tiers: TIERS_DEFAULT, mainModel: 'fable' });
  delete globalThis.__seen;
});

test('buildChatSession: appendSystemPrompt = 배정표, 사용자 append는 합쳐 옮기고 extraArgs에 중복으로 넣지 않는다', () => {
  const plain = buildChatSession(withTiers(TIERS_DEFAULT), { env });
  assert.ok(plain.appendSystemPrompt.startsWith('## 작업 배정표'));
  assert.equal(plain.appendSystemPrompt, buildSession(withTiers(TIERS_DEFAULT), { env }).brief);
  const sp = buildChatSession(withTiers(TIERS_DEFAULT, { extraArgs: '--append-system-prompt "내 지침" --verbose' }), { env });
  assert.equal(sp.appendSystemPrompt, `${plain.appendSystemPrompt}\n\n내 지침`);
  assert.deepEqual(sp.extraArgs, { chrome: null, verbose: null });
  const eq = buildChatSession(withTiers(TIERS_DEFAULT, { extraArgs: '--append-system-prompt=내지침' }), { env });
  assert.equal(eq.appendSystemPrompt, `${plain.appendSystemPrompt}\n\n내지침`);
  assert.deepEqual(eq.extraArgs, { chrome: null }, 'append-system-prompt 키가 없다');
  const cl = buildChatSession({ ...base, mode: 'claude', extraArgs: '--append-system-prompt "내 지침"' }, { env: { ...env, SSH_CONNECTION: 'c' } });
  assert.equal(cl.appendSystemPrompt, '내 지침');
  assert.equal(cl.extraArgs, undefined);
  const none = buildChatSession({ ...base, mode: 'claude' }, { env });
  assert.equal(none.appendSystemPrompt, null);
  assert.equal(buildChatSession({ ...base, mode: 'glm' }, { env, key: 'zk' }).appendSystemPrompt, null);
});

test('시작기 --dry-run(분담): 배정표 인자와 GLM_TIERS가 보이고 키는 없다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-tiers-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  const keyFile = path.join(home, 'zai-key.txt');
  fs.writeFileSync(keyFile, 'plain:zk-local'); // 실행 시점에 키가 있는 것으로 보이게
  fs.writeFileSync(path.join(home, 'sessions', 'p9.json'), JSON.stringify({ ...base, id: 'p9', mode: 'split', path: home, tiers: TIERS_DEFAULT, keyFile }));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p9', '--home', home, '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' } });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{\n')));
  assert.ok(j.args.includes('--append-system-prompt'));
  assert.ok(j.args.some(a => a.startsWith('## 작업 배정표')));
  assert.ok(j.env.GLM_TIERS.includes('glm-5.3-flash'));
  assert.match(r.stdout, /1 단순 glm-5\.3-flash·low {2}2 일반 glm-5\.3·max {2}3 판단 sonnet {2}4 심층 opus/);
});

test('shellQuoteArg: .cmd 셸 경로 — 줄바꿈·따옴표·%는 한 줄로 접고, | & 는 큰따옴표 안에 둔다', () => {
  assert.equal(shellQuoteArg('--model'), '--model');
  assert.equal(shellQuoteArg('a b'), '"a b"');
  const q = shellQuoteArg('줄1\n줄2\r\n"인용" 100% & | < > ^ !');
  assert.ok(!/[\r\n]/.test(q), '줄바꿈 없음');
  assert.ok(q.startsWith('"') && q.endsWith('"'));
  assert.equal(q.slice(1, -1).includes('"'), false, '안쪽 큰따옴표 없음');
  assert.ok(q.includes('줄1 ⏎ 줄2 ⏎ '));
  assert.ok(!q.includes('%'), '% 는 cmd가 풀어 쓰므로 전각으로');
  assert.ok(q.includes('& | < > ^ !'));
  const big = shellQuoteArg(renderTierBrief(withTiers(TIERS_DEFAULT)));
  assert.ok(!/[\r\n%]/.test(big) && !big.slice(1, -1).includes('"'), '실제 배정표도 안전하게 접힌다');
});

// ── z.ai 키가 없을 때: 등급 대체(hasKey) ──
test('withoutGlmTiers: GLM이 배정된 등급만 품질 프리셋 값으로 바꾼다(입력 불변·쓰레기 입력 무해)', () => {
  const src = { ...TIERS_DEFAULT, t2: { model: 'sonnet', effort: '' } }; // t1만 GLM
  const r = withoutGlmTiers(src);
  assert.deepEqual(r.replaced, ['t1']);
  assert.deepEqual(r.tiers.t1, { model: 'haiku', effort: '' });
  assert.deepEqual(r.tiers.t2, { model: 'sonnet', effort: '' }, 'GLM이 아닌 등급은 그대로');
  assert.deepEqual(r.tiers.t3, TIERS_DEFAULT.t3);
  assert.deepEqual(src.t1, { model: 'glm-5.3-flash', effort: 'low' }, '입력은 바꾸지 않는다');
  assert.deepEqual(withoutGlmTiers(TIERS_DEFAULT).replaced, ['t1', 't2']);
  assert.deepEqual(withoutGlmTiers({ t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' } }).replaced, [], '모두 Claude면 대체 없음');
  assert.deepEqual(withoutGlmTiers(null).tiers, {});
  assert.deepEqual(withoutGlmTiers('x'), { tiers: {}, replaced: [] });
  assert.deepEqual(withoutGlmTiers({ t1: 5, t2: { model: 'zzz-unknown', effort: '' } }), { tiers: { t2: { model: 'zzz-unknown', effort: '' } }, replaced: [] }, '모르는 모델 id는 그대로, 객체 아닌 등급은 뺀다');
});

test('buildSession(분담, 키 없음): GLM env 없음·GLM_DELEGATE off·배정표에 glm 문자열 없음·경고 1줄', () => {
  const b = buildSession(withTiers(TIERS_DEFAULT), { env, hasKey: false });
  assert.equal(b.env.GLM_DELEGATE, 'off');
  for (const k of ['GLM_MODEL', 'GLM_EFFORT', 'GLM_KEY_FILE', 'GLM_BASE_URL', 'GLM_FAST_MODEL']) assert.equal(b.env[k], undefined, k);
  assert.deepEqual(JSON.parse(b.env.GLM_TIERS), { 1: { claude: 'haiku' }, 2: { claude: 'sonnet' }, 3: { claude: 'sonnet' }, 4: { claude: 'opus' } }, 'GLM_TIERS는 대체된(Claude만 있는) 값');
  assert.ok(!/glm/i.test(b.brief), '배정표 문안에 glm 없음(대소문자 무시)');
  assert.ok(!/glm/i.test(b.args.join(' ')), '인자 전체에 glm 없음');
  assert.ok(!/glm/i.test(b.lines.join(' ')), '안내 문구에 glm 없음');
  assert.deepEqual(b.warnings, ['z.ai 키가 없어 1·2등급을 Claude 하위 모델로 돌립니다.']);
  assert.match(rowOf(b.brief, 1), /\| haiku \| Agent 도구 `model: haiku` \|/);
  assert.match(rowOf(b.brief, 2), /\| sonnet \| Agent 도구 `model: sonnet` \|/);
  assert.ok(b.brief.includes('Agent 도구로 맡길 때는'), 'Agent 지침은 살아 있다');
  assert.ok(!b.brief.includes('GLM 작업자는 최대 5개'), 'GLM 한도 문구는 없다');
});

test('buildSession(분담, 키 없음): 일부만 GLM이면 그 등급만 대체, 전부 Claude면 키 있음과 결과가 같다', () => {
  const t1only = buildSession(withTiers({ ...TIERS_DEFAULT, t2: { model: 'sonnet', effort: '' } }), { env, hasKey: false });
  assert.deepEqual(t1only.warnings, ['z.ai 키가 없어 1등급을 Claude 하위 모델로 돌립니다.']);
  assert.equal(t1only.env.GLM_DELEGATE, 'off');
  assert.equal(t1only.env.GLM_MODEL, undefined);
  const allClaude = { t1: { model: 'haiku', effort: '' }, t2: { model: 'sonnet', effort: '' }, t3: { model: 'opus', effort: '' }, t4: { model: 'opus', effort: '' } };
  const noKey = buildSession(withTiers(allClaude), { env, hasKey: false });
  const withKey = buildSession(withTiers(allClaude), { env });
  assert.deepEqual(noKey, withKey, '대체할 것이 없으면 키 있음과 완전히 같다');
  assert.deepEqual(noKey.warnings, [], '경고도 없다');
});

test('buildSession: hasKey를 주지 않은 옛 호출은 키 있는 것으로 본다(기존 테스트·옛 세션 호환)', () => {
  assert.equal(buildSession(withTiers(TIERS_DEFAULT), { env }).env.GLM_DELEGATE, 'on');
  assert.equal(buildSession(withTiers(TIERS_DEFAULT), { env, hasKey: undefined }).env.GLM_DELEGATE, 'on');
  assert.equal(buildSession(withTiers(TIERS_DEFAULT), { env, hasKey: true }).env.GLM_DELEGATE, 'on');
});

test('buildSession(키 없음): glm 모드 오류 유지, claude 모드는 변화 없음, 옛 세션(tiers 없음)도 대체', () => {
  assert.match(buildSession({ ...base, mode: 'glm' }, { env, hasKey: false }).error, /z\.ai 키/);
  const cl = buildSession({ ...base, mode: 'claude' }, { env, hasKey: false });
  assert.equal(cl.env.GLM_DELEGATE, 'off');
  assert.deepEqual(cl.warnings, []);
  const legacy = buildSession({ ...base, mode: 'split', worker: { model: 'glm-5.3[1m]', effort: 'high' } }, { env, hasKey: false });
  assert.equal(legacy.env.GLM_DELEGATE, 'off');
  assert.equal(legacy.env.GLM_MODEL, undefined);
  assert.deepEqual(legacy.warnings, ['z.ai 키가 없어 1·2등급을 Claude 하위 모델로 돌립니다.']);
});

test('buildChatSession(분담, 키 없음): hasKey가 buildSession으로 흘러 환경·배정표가 같이 대체된다, 일상 대화는 무관', () => {
  const b = buildChatSession(withTiers(TIERS_DEFAULT), { env, hasKey: false });
  assert.equal(b.env.GLM_DELEGATE, 'off');
  assert.equal(b.env.GLM_MODEL, undefined);
  assert.ok(b.appendSystemPrompt.startsWith('## 작업 배정표'));
  assert.ok(!/glm/i.test(b.appendSystemPrompt));
  assert.deepEqual(b.warnings, ['z.ai 키가 없어 1·2등급을 Claude 하위 모델로 돌립니다.']);
  assert.equal(buildChatSession(withTiers(TIERS_DEFAULT), { env }).env.GLM_DELEGATE, 'on', '안 주면 키 있음');
  const ev = buildChatSession({ ...base, kind: 'everyday' }, { env, hasKey: false }, { today: '2026-12-29' });
  assert.equal(ev.env.GLM_DELEGATE, 'off');
  assert.equal(ev.env.GLM_MODEL, undefined);
  assert.match(ev.systemPrompt, /개인 비서로 일한다/);
});

test('runStudioEnsure: tiers를 넘기면 세션 배정표 대신 그 값으로 역할을 푼다(키 없는 세션의 조직도)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tier-'));
  const tool = path.join(dir, 'fake-studio.mjs');
  fs.writeFileSync(tool, 'export async function ensureStudio(p, opts) { globalThis.__seenTiers = { p, opts }; return { seeded: false, warnings: [] }; }\n');
  const sub = withoutGlmTiers(TIERS_DEFAULT).tiers;
  await runStudioEnsure({ ...base, mode: 'split', path: dir, ext: { studio: true }, tiers: TIERS_DEFAULT }, { tool, tiers: sub });
  assert.deepEqual(globalThis.__seenTiers.opts, { tiers: sub, mainModel: 'fable' });
  await runStudioEnsure({ ...base, mode: 'split', path: dir, ext: { studio: true }, tiers: TIERS_DEFAULT }, { tool });
  assert.deepEqual(globalThis.__seenTiers.opts, { tiers: TIERS_DEFAULT, mainModel: 'fable' }, '안 넘기면 세션 배정표');
  delete globalThis.__seenTiers;
});

test('시작기 --dry-run(분담, 키 없음): 키 파일이 없으면 대체된 배정표로 조립되고 경고가 보인다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-nokey-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(path.join(home, 'sessions', 'p8.json'), JSON.stringify({ ...base, id: 'p8', mode: 'split', path: home, tiers: TIERS_DEFAULT, keyFile: path.join(home, '없는-키.dpapi') }));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p8', '--home', home, '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' } });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{\n')));
  assert.equal(j.env.GLM_DELEGATE, 'off');
  assert.equal(j.env.GLM_MODEL, undefined);
  assert.ok(j.args.some(a => a.startsWith('## 작업 배정표')));
  assert.match(r.stdout, /1 단순 haiku {2}2 일반 sonnet {2}3 판단 sonnet {2}4 심층 opus/);
  assert.match(r.stdout, /z\.ai 키가 없어 1·2등급을 Claude 하위 모델로 돌립니다/);
});

test('시작기 --dry-run: 세션 파일에 실린 hasKey 불리언이 키 파일 존재보다 이긴다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-haskey-'));
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(path.join(home, 'sessions', 'p7.json'), JSON.stringify({ ...base, id: 'p7', mode: 'split', path: home, tiers: TIERS_DEFAULT, keyFile: path.join(home, '없는-키.dpapi'), hasKey: true }));
  const r = spawnSync(process.execPath, [SCRIPT, '--project', 'p7', '--home', home, '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' } });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{\n')));
  assert.equal(j.env.GLM_DELEGATE, 'on', 'hasKey:true면 키 파일이 없어도 GLM 유지');
  assert.equal(j.env.GLM_MODEL, 'glm-5.3');
});
