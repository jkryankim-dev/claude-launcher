#!/usr/bin/env node
// 이 PC에서 배포한다(GitHub Actions 없이): 테스트 → 빌드 → 태그 → 푸시 → 릴리스 업로드 → 파일 3개 확인.
// 사용: npm run release:local -- 1.5.1 [--dry-run] [--skip-tests]
//   --dry-run     빌드까지만 하고 태그·푸시·업로드는 하지 않는다
//   --skip-tests  테스트를 건너뛴다(방금 통과를 확인했을 때만)
// .github/workflows/release.yml과 같은 절차다. 한쪽을 고치면 다른 쪽도 맞춘다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const version = args.find(a => !a.startsWith('--'));
const dryRun = args.includes('--dry-run');
const skipTests = args.includes('--skip-tests');

const die = msg => { console.error(`✖ ${msg}`); process.exit(1); };
const step = msg => console.log(`\n── ${msg}`);
// Windows에서 npm·npx는 .cmd라 셸을 거쳐야 한다. 인자는 모두 이 스크립트가 만든 고정 값이다(버전은 아래에서 형식 검증).
const run = (cmd, a, opts = {}) => execFileSync(cmd, a, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...opts });
const out = (cmd, a) => execFileSync(cmd, a, { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' }).trim();
const tryOut = (cmd, a) => { try { return out(cmd, a); } catch { return null; } };

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) die('버전을 X.Y.Z 형식으로 주세요. 예: npm run release:local -- 1.5.1');
const tag = `v${version}`;

step('사전 확인');
if (out('git', ['status', '--porcelain'])) die('커밋하지 않은 변경이 있습니다. 먼저 커밋하세요');
const branch = out('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'main') die(`main 브랜치에서 실행하세요(지금: ${branch})`);
if (tryOut('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`])) die(`태그 ${tag}가 이미 있습니다`);
if (tryOut('git', ['ls-remote', '--tags', 'origin', tag])) die(`원격에 태그 ${tag}가 이미 있습니다`);
const last = tryOut('git', ['describe', '--tags', '--abbrev=0']);
const num = v => v.replace(/^v/, '').split('.').map(Number);
if (last && /^v\d+\.\d+\.\d+$/.test(last)) {
  const [a, b] = [num(tag), num(last)];
  const newer = a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
  if (!newer) die(`${tag}는 마지막 태그 ${last}보다 높아야 합니다(설치된 앱이 업데이트로 보지 않는다)`);
}
if (!dryRun && !tryOut('gh', ['auth', 'status'])) die('gh CLI 로그인이 필요합니다: gh auth login');
const repo = out('git', ['remote', 'get-url', 'origin']).replace(/\.git$/, '');
console.log(`  ${last || '(태그 없음)'} → ${tag} · ${repo}${dryRun ? ' · dry-run' : ''}`);

if (!skipTests) { step('테스트'); run('npm', ['test']); }

step('빌드');
const pkgPath = path.join(ROOT, 'package.json');
const pkgBefore = fs.readFileSync(pkgPath);
const dist = path.join(ROOT, 'dist');
const files = [`Claude-Launcher-Setup-${version}.exe`, `Claude-Launcher-Setup-${version}.exe.blockmap`, 'latest.yml'].map(f => path.join(dist, f));
try {
  // 버전은 태그에서 정한다(저장소의 package.json 버전은 올리지 않는다 — 워크플로와 같다)
  for (const f of files) fs.rmSync(f, { force: true });
  run('npm', ['pkg', 'set', `version=${version}`]);
  run('npm', ['pkg', 'set', `repository.url=${repo}.git`]);
  run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never']);
} finally {
  fs.writeFileSync(pkgPath, pkgBefore); // 빌드가 실패해도 package.json은 원래대로
}
for (const f of files) if (!fs.existsSync(f)) die(`빌드 결과가 없습니다: ${path.relative(ROOT, f)}`);
const yml = fs.readFileSync(files[2], 'utf8');
if (!new RegExp(`^version: ${version.replace(/\./g, '\\.')}$`, 'm').test(yml)) die('latest.yml의 버전이 다릅니다');
for (const f of files) console.log(`  ${path.basename(f)}  ${fs.statSync(f).size.toLocaleString()} bytes`);

if (dryRun) { console.log('\n✔ dry-run 완료 — 태그·푸시·업로드는 하지 않았습니다'); process.exit(0); }

step('태그와 푸시');
run('git', ['tag', tag]);
run('git', ['push', 'origin', 'main']);
run('git', ['push', 'origin', tag]);

step('릴리스 올리기');
// 초안으로 만들고 파일 3개를 다 올린 뒤 공개한다(latest.yml이 없으면 설치된 앱이 업데이트를 못 본다)
if (!tryOut('gh', ['release', 'view', tag])) run('gh', ['release', 'create', tag, '--title', tag, '--notes', '""', '--draft']);
run('gh', ['release', 'upload', tag, '--clobber', ...files]);
run('gh', ['release', 'edit', tag, '--draft=false']);

step('확인');
const assets = JSON.parse(out('gh', ['release', 'view', tag, '--json', 'assets,isDraft']));
const names = assets.assets.map(a => a.name);
const missing = files.map(f => path.basename(f)).filter(n => !names.includes(n));
if (missing.length || assets.isDraft) die(`릴리스가 완전하지 않습니다 — 빠진 파일: ${missing.join(', ') || '없음'}, 초안: ${assets.isDraft}`);
for (const a of assets.assets) console.log(`  ${a.name}  ${a.size.toLocaleString()} bytes`);
console.log(`\n✔ ${tag} 배포 완료 — 설치된 앱에서 "업데이트 확인"`);
