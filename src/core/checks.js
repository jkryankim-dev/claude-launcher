'use strict';
// 환경 점검: Claude Code(버전), Node.js, Git, Windows Terminal, VS Code, z.ai 키
// node·git·wt는 PATH(where)에 없으면 prereq의 추측 경로도 본다(설치 직후 PATH가 아직 옛 상태일 때).
// 점검 의존(where·execText·existsSync·env·resolveClaude)은 주입 가능(기본값 = 실제 호출처, node:test 대상).
const fs = require('node:fs');
const claudebin = require('./claudebin');
const prereq = require('./prereq');
const { execText, where, IS_WIN } = require('./proc');
const { findVSCode } = require('./launch');

async function runAll({ hasKey, where: whereFn = where, execText: execTextFn = execText, existsSync = fs.existsSync, env = process.env, resolveClaude = claudebin.resolve } = {}) {
  const items = [];
  const add = (id, level, label, detail, extra) => items.push(extra ? { id, level, label, detail, ...extra } : { id, level, label, detail });
  const bin = resolveClaude(env);
  if (!bin) add('claude', 'error', 'Claude Code 없음', 'claude 명령을 찾지 못했습니다. 설치 후 다시 점검하세요.', { installable: true });
  else {
    const c = claudebin.command(bin, ['--version']);
    const r = await execTextFn(c.file, c.args, { timeout: 20000, verbatim: c.verbatim });
    const v = claudebin.parseVersion(r.out);
    if (!v) add('claude', 'error', 'Claude Code 확인 실패', `${bin.label} ${r.err}`.trim());
    else if (claudebin.semverLt(v, claudebin.MIN_CLAUDE)) add('claude', 'warn', `Claude Code ${v}`, `Fable 5.1은 ${claudebin.MIN_CLAUDE} 이상이 필요합니다. 설정에서 Claude Code 업데이트를 누르세요.`);
    else add('claude', 'ok', `Claude Code ${v}`, bin.label);
  }
  let nodes = (await whereFn('node')) || [];
  if (!nodes.length) nodes = prereq.guessPaths('node', env).filter(p => existsSync(p));
  let node = null;
  if (!nodes.length) add('node', 'error', 'Node.js 없음', '세션 시작기와 GLM 위임에 필요합니다. nodejs.org에서 LTS를 설치하세요.', { installable: true });
  else {
    const r = await execTextFn(nodes[0], ['--version']);
    const major = Number((/v(\d+)/.exec(r.out) || [])[1] || 0);
    if (major >= 18) { node = nodes[0]; add('node', 'ok', `Node.js ${r.out}`, nodes[0]); }
    else add('node', 'error', `Node.js ${r.out || '?'}`, '18 이상이 필요합니다.');
  }
  let gits = (await whereFn('git')) || [];
  if (!gits.length) gits = prereq.guessPaths('git', env).filter(p => existsSync(p));
  if (gits.length) add('git', 'ok', 'Git', gits[0]);
  else add('git', 'warn', 'Git 없음', 'GLM 위임 결과를 되돌릴 수 없습니다.', { installable: true });
  let wt = null;
  if (IS_WIN) {
    wt = ((await whereFn('wt')) || [])[0] || null;
    if (!wt) wt = prereq.guessPaths('wt', env).find(p => existsSync(p)) || null;
    if (wt) add('wt', 'ok', 'Windows Terminal', wt);
    else add('wt', 'warn', 'Windows Terminal 없음', '기본 콘솔 창으로 엽니다. Microsoft Store에서 설치를 권장합니다.', { installable: true });
    const code = findVSCode(env);
    add('vscode', code ? 'ok' : 'info', code ? 'VS Code' : 'VS Code 없음', code || 'VS Code로 열기를 쓰지 않으면 괜찮습니다.');
  }
  // z.ai 키는 GLM 위임을 쓸 때만 필요하다 — 없어도 Claude 하위 모델로 세션이 돌아가므로 안내 수준
  add('key', hasKey ? 'ok' : 'info', 'z.ai 키', hasKey ? 'Windows 계정으로 암호화해 저장됨' : '없음 — GLM 위임을 쓸 때만 필요합니다');
  return { at: new Date().toISOString(), items, node, wt };
}
module.exports = { runAll };
