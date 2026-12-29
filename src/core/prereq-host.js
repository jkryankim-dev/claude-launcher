'use strict';
// 필수 프로그램 설치 호스트: main.js의 IPC 핸들러를 얇게 유지하는 조립 계층(planner-host와 같은 구조).
// Electron 없이 도는 순수 Node 모듈 — prereq(찾기·계획·설치·PATH 갱신)·spawn·execText·openExternal·
// 점검 갱신(refreshChecks)·claude 경로 찾기는 모두 주입받는다(테스트는 가짜로 대체).
// 모든 공개 메서드는 던지지 않고 결과 객체에 오류를 담는다.
// - 진행은 send('prereq:event', { id, phase: 'start'|'line'|'done', line?, result? })로 나간다.
// - cancel을 지원하려면 지금 항목의 실행(prereq.runInstall이 돌려주는 프로미스의 cancel)을 끊을 수
//   있어야 해서 prereq.installAll 대신 계획 항목을 runInstall로 순서대로 돌린다(이벤트 모양은 같다).
const { killTree: killTreeDefault } = require('./proc');

const BUSY_ERR = '이미 설치하는 중입니다.';
const NO_CLAUDE_ERR = 'Claude Code가 설치되어 있지 않습니다.';
const LOGIN_TITLE = 'Claude 로그인';
const msg = e => String((e && e.message) || e || '알 수 없는 오류').slice(0, 300);

function createPrereqHost(deps = {}) {
  const {
    prereq,                 // { ITEMS, detectAll, plan, runInstall, refreshPath }
    send = () => {},        // (ch, d) => void — 진행 이벤트 송출(main이 sendRaw로 연결)
    spawn,                  // 설치 프로세스·로그인 창 실행
    env = {},               // PATH 갱신을 반영할 환경 객체(설치 자식에게도 그대로)
    execText,               // refreshPath가 레지스트리를 읽을 때
    refreshChecks,          // () => 설치를 마친 뒤 점검을 다시 돌리는 호출부
    openExternal = () => {}, // manual 항목의 내려받기 페이지 열기
    resolveClaude,          // (env) => claudebin 결과 | null — 로그인 창을 띄울 claude 경로
    killTree = killTreeDefault,
  } = deps;
  if (!prereq || typeof prereq !== 'object') throw new Error('createPrereqHost: prereq이 필요합니다');

  let running = false; // 설치 진행 중(동기 플래그 — 겹친 호출을 즉시 거부한다)
  let cancelled = false;
  let cur = null; // 지금 항목의 실행(prereq.runInstall이 돌려주는 프로미스) — cancel이 끊는 대상

  /** 지금 상태: 항목별 설치 유무와 "지금 설치를 누르면 쓰일 방식"(kind). found면 kind는 null */
  async function status() {
    let det;
    try { det = await prereq.detectAll({ env }); }
    catch (e) { return { items: [], hasWinget: false, running, error: msg(e) }; }
    const byId = new Map((det.items || []).map(i => [i && i.id, i]));
    const items = (prereq.ITEMS || []).map(it => {
      const d = byId.get(it.id) || {};
      const found = !!d.found;
      let kind = null;
      if (!found) {
        const pl = (prereq.plan([it.id], { hasWinget: det.hasWinget }) || [])[0];
        kind = pl ? pl.kind : null;
      }
      return { id: it.id, label: it.label, required: !!it.required, found, path: d.path || null, installable: !found, needsAdmin: !!it.needsAdmin, kind };
    });
    return { items, hasWinget: !!det.hasWinget, running };
  }

  /** ids가 비면 없는 것 전부. 진행 중이면 거부. 끝나면 PATH를 갱신하고 점검을 다시 돌린 뒤 결과를 돌려준다. */
  async function install(ids) {
    if (running) return { ok: false, error: BUSY_ERR };
    running = true; // 동기적으로 먼저 밝힌다 — detectAll을 기다리는 사이 겹친 호출이 들어오지 않게
    cancelled = false;
    cur = null;
    const results = [];
    try {
      const want = new Set((Array.isArray(ids) ? ids : []).map(String));
      let det;
      try { det = await prereq.detectAll({ env }); }
      catch (e) { return { ok: false, error: msg(e) }; }
      const missing = (prereq.ITEMS || []).map(i => i.id).filter(id => {
        const d = (det.items || []).find(x => x && x.id === id);
        return !d || !d.found;
      });
      const target = want.size ? missing.filter(id => want.has(id)) : missing;
      if (!target.length) return { ok: true, results: [] };
      const plan = prereq.plan(target, { hasWinget: det.hasWinget }) || [];
      for (const item of plan) {
        if (!item || !item.id) continue;
        if (cancelled) break; // 취소한 뒤 남은 항목은 시작하지 않는다
        send('prereq:event', { id: item.id, phase: 'start' });
        if (item.kind === 'manual') { // winget이 없으면 내려받기 페이지를 열고 안내만
          if (item.url) { try { openExternal(item.url); } catch { /* 페이지 열기 실패가 흐름을 끊지 않게 */ } }
          const r = { id: item.id, ok: true, manual: true, url: item.url || null };
          results.push(r);
          send('prereq:event', { id: item.id, phase: 'done', result: r });
          continue;
        }
        let r;
        try {
          const p = prereq.runInstall(item, {
            spawn, env, killTree,
            onLine: line => send('prereq:event', { id: item.id, phase: 'line', line: String(line) }),
          });
          cur = p; // cancel()이 지금 항목을 끊게
          r = { id: item.id, ...(await p) };
        } catch (e) { r = { id: item.id, ok: false, error: msg(e) }; }
        results.push(r);
        send('prereq:event', { id: item.id, phase: 'done', result: r });
        if (r.cancelled) break;
      }
    } finally {
      running = false;
      cur = null;
    }
    try { env.PATH = await prereq.refreshPath({ execText, env }); } catch { /* PATH 갱신 실패가 결과를 해치지 않게 */ }
    if (typeof refreshChecks === 'function') { try { await refreshChecks(); } catch { /* 점검 실패도 설치 결과에는 반영하지 않는다 */ } }
    return { ok: results.length > 0 && results.every(r => r.ok), results };
  }

  /** 실행 중인 설치를 끝낸다. 지금 항목의 프로세스 트리를 끊고 남은 항목은 시작하지 않는다. */
  function cancel() {
    if (!running) return { ok: true };
    cancelled = true;
    if (cur && typeof cur.cancel === 'function') { try { cur.cancel(); } catch { /* 이미 끝남 */ } }
    return { ok: true };
  }

  /** 새 콘솔 창에서 claude를 실행해 브라우저 로그인을 하게 한다: cmd.exe /c start "Claude 로그인" <claude 경로>. */
  function login() {
    if (typeof spawn !== 'function') return { ok: false, error: '설치 실행부가 없습니다' };
    let bin = null;
    try { bin = typeof resolveClaude === 'function' ? resolveClaude(env) : null; }
    catch { bin = null; }
    if (!bin) return { ok: false, error: NO_CLAUDE_ERR };
    const args = ['/c', 'start', LOGIN_TITLE, bin.cmd, ...(Array.isArray(bin.pre) ? bin.pre : [])];
    try {
      const child = spawn('cmd.exe', args, { detached: true, stdio: 'ignore', windowsHide: false });
      if (child && typeof child.on === 'function') child.on('error', () => {}); // 늦은 오류가 처리 안 된 채 터지지 않게
      if (child && typeof child.unref === 'function') child.unref(); // 앱을 닫아도 로그인 창은 남게
    } catch (e) { return { ok: false, error: msg(e) }; }
    return { ok: true };
  }

  return { status, install, cancel, login };
}

module.exports = { createPrereqHost, BUSY_ERR, NO_CLAUDE_ERR, LOGIN_TITLE };
