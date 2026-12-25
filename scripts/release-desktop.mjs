import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { deployCloudflare, deleteObject } from './deploy-cloudflare.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAC_ARCHES,
  MAC_INSTALL_COMMAND,
  PREFLIGHT_CHECKS,
  VERSION_FILES,
  FIREBASE_ENV_KEYS,
  bumpVersionText,
  firebaseBuildConfig,
  isSemver,
  missingPlatforms,
  nextPatchVersion,
  parseChecksums,
  releaseArtifactNames,
  RETAINED_RELEASES,
  compareVersions,
} from './release-lib.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const SITE = process.env.MINHSPARK_SITE || 'https://office.minhspark.com';
const MAC_HOST = process.env.MINHSPARK_MAC_HOST || 'mac';
const MAC_BUILD_DIR = process.env.MINHSPARK_MAC_BUILD_DIR || 'Library/Caches/minh-spark-office/build-0.2.1';
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || '';
const KEY_LINK = join(LOCAL_APP_DATA, 'MinhSparkOffice', 'signing');
const KEY_SOURCE = process.env.MINHSPARK_UPDATER_KEY_DIR
  || join(LOCAL_APP_DATA, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'MinhSparkOffice', 'signing');
const WINDOWS_TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const OPENSSH_DIR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH');
const SSH = process.platform === 'win32' ? join(OPENSSH_DIR, 'ssh.exe') : 'ssh';
const SCP = process.platform === 'win32' ? join(OPENSSH_DIR, 'scp.exe') : 'scp';
const SSH_OPTIONS = ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4'];
const LINUX_IMAGE = 'minh-spark-office-linux:22.04';
const LINUX_BUILD_VOLUME = 'minh-spark-office-linux-build';
const STEPS = ['bump', 'windows', 'mac', 'linux', 'package', 'commit', 'deploy', 'verify', 'push'];
const LIVE_RETRIES = 6;
const LIVE_RETRY_MS = 10_000;

const options = parseArgs(process.argv.slice(2));
const temporaryPaths = [];

try {
  await main();
} catch (error) {
  console.error(`\nRELEASE FAILED: ${error.message}`);
  console.error(`Fix the cause, then resume with: node scripts/release-desktop.mjs --version ${options.version ?? '<x.y.z>'} --from <step>`);
  process.exitCode = 1;
} finally {
  cleanup();
}

async function main() {
  const current = readVersion();
  const target = options.version ?? (options.from ? current : nextPatchVersion(current));
  if (!isSemver(target)) throw new Error(`Invalid version ${target}`);
  options.version = target;
  const startIndex = options.from ? STEPS.indexOf(options.from) : 0;
  if (startIndex < 0) throw new Error(`--from must be one of: ${STEPS.join(', ')}`);
  const endIndex = options.to ? STEPS.indexOf(options.to) : STEPS.length - 1;
  if (endIndex < startIndex) throw new Error(`--to must be ${STEPS.slice(startIndex).join(', ')}`);
  const runs = (step) => STEPS.indexOf(step) >= startIndex && STEPS.indexOf(step) <= endIndex;

  heading(`Office 23 desktop release ${current} -> ${target}`);
  preflight({ checkClean: startIndex === 0 });
  if (options.dryRun) {
    console.log(`Dry run: would run ${STEPS.slice(startIndex, endIndex + 1).join(' -> ')}`);
    return;
  }

  if (runs('bump')) bump(current, target);
  if (runs('windows')) buildWindows();
  if (runs('mac')) buildMac(target);
  if (runs('linux')) buildLinux(target);
  if (runs('package')) {
    packageMac();
    ensureSigningKey();
    run(process.execPath, ['scripts/package-linux.mjs']);
  }
  if (runs('commit')) commitRelease(target);
  if (runs('deploy')) deploy(target);
  if (runs('verify')) await verify(target);
  if (runs('push')) push(target);
  if (endIndex < STEPS.length - 1) {
    heading(`Stopped after ${options.to}: ${target} is not released; resume with --version ${target} --from ${STEPS[endIndex + 1]}`);
    return;
  }
  heading(`Released ${target}: web and installers are live and verified`);
}

function parseArgs(argv) {
  const parsed = { version: null, from: null, to: null, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--version') parsed.version = argv[++index];
    else if (arg === '--from') parsed.from = argv[++index];
    else if (arg === '--to') parsed.to = argv[++index];
    else if (arg === '--dry-run') parsed.dryRun = true;
    else throw new Error(`Unknown argument ${arg}. Use --version x.y.z, --from <step>, --to <step>, --dry-run`);
  }
  return parsed;
}

function heading(text) {
  console.log(`\n=== ${text} ===`);
}

function run(command, args, { cwd = root, input, allowFailure = false } = {}) {
  const useShell = process.platform === 'win32' && (command === 'npx' || command === 'npm');
  const result = spawnSync(useShell ? `${command}.cmd` : command, args, {
    cwd,
    input,
    stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    shell: useShell,
    windowsHide: true,
  });
  if (result.status !== 0 && !allowFailure) throw new Error(`${command} ${args.join(' ')} exited with ${result.status ?? result.error?.message}`);
  return result.status === 0;
}

function capture(command, args, { cwd = root, input, timeout } = {}) {
  const result = spawnSync(command, args, { cwd, input, encoding: 'utf8', windowsHide: true, timeout });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`${command} ${args.join(' ')} timed out after ${timeout / 1000}s`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${(result.stderr || '').trim()}`);
  return result.stdout.trim();
}

function remoteBash(script) {
  return `printf %s ${Buffer.from(script).toString('base64')} | base64 -d | bash -ls`;
}

function sshCapture(remoteCommand, { timeout }) {
  const dir = mkdtempSync(join(tmpdir(), 'mso-ssh-'));
  const outPath = join(dir, 'stdout.txt');
  const errPath = join(dir, 'stderr.txt');
  const out = openSync(outPath, 'w');
  const err = openSync(errPath, 'w');
  try {
    const result = spawnSync(SSH, [...SSH_OPTIONS, MAC_HOST, remoteCommand], { stdio: ['ignore', out, err], windowsHide: true, timeout });
    if (result.error?.code === 'ETIMEDOUT') throw new Error(`ssh ${MAC_HOST} timed out after ${timeout / 1000}s`);
    if (result.status !== 0) throw new Error(`ssh ${MAC_HOST} failed: ${readFileSync(errPath, 'utf8').trim()}`);
    return readFileSync(outPath, 'utf8').trim();
  } finally {
    closeSync(out);
    closeSync(err);
    rmSync(dir, { recursive: true, force: true });
  }
}

function readVersion() {
  return JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8')).version;
}

function firebaseConfig() {
  const files = ['.env', '.env.local', '.env.production', '.env.production.local'].map((name) => join(root, name)).filter((path) => existsSync(path)).map((path) => readFileSync(path, 'utf8'));
  return firebaseBuildConfig(files, process.env);
}

function requireFirebaseConfig() {
  const { missing } = firebaseConfig();
  if (missing.length) throw new Error(`Firebase sign-in config missing (${missing.join(', ')}); copy the ${FIREBASE_ENV_KEYS.length} VITE_FIREBASE_* lines into .env.local (never VERCEL_OIDC_TOKEN), or the app ships with "Đăng nhập Google chưa được cấu hình"`);
}

function requireFirebaseInDist() {
  const { projectId, apiKey } = firebaseConfig();
  const assets = join(root, 'dist/assets');
  const found = readdirSync(assets).filter((name) => name.endsWith('.js')).some((name) => {
    const text = readFileSync(join(assets, name), 'utf8');
    return text.includes(apiKey) && text.includes(projectId);
  });
  if (!found) throw new Error('dist has no Firebase config baked in; the desktop app would not be able to sign in');
  console.log('Firebase config present in the desktop build');
}

function preflight({ checkClean }) {
  heading('Preflight');
  requireFirebaseConfig();
  if (process.platform !== 'win32') throw new Error('Run the release on the Windows build machine');
  if (checkClean && capture('git', ['status', '--porcelain']) !== '') throw new Error('Working tree is not clean; commit or stash first');
  requireOriginMain('HEAD does not contain origin/main; rebase onto origin/main first');
  for (const check of PREFLIGHT_CHECKS) {
    console.log(`\n--- ${check.label}: ${check.command} ${check.args.join(' ')}`);
    if (!run(check.command, check.args, { allowFailure: true })) throw new Error(`${check.label} failed; fix it before releasing`);
  }
  if (!existsSync(join(KEY_SOURCE, 'updater.key')) && !existsSync(join(KEY_LINK, 'updater.key'))) {
    throw new Error('Updater signing key not found; never generate a replacement key');
  }
  if (sshCapture('echo ok', { timeout: 60_000 }) !== 'ok') throw new Error(`Mac ${MAC_HOST} unreachable`);
  run('docker', ['info', '--format', '{{.ServerVersion}}']);
  run('npx', ['--yes', 'wrangler@4.168.0', 'whoami']);
  console.log('Preflight OK');
}

function requireOriginMain(message) {
  run('git', ['fetch', '--quiet', 'origin']);
  if (!run('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], { allowFailure: true })) throw new Error(message);
}

function bump(from, to) {
  heading(`Bump ${from} -> ${to}`);
  if (from === to) {
    console.log('Version already set; skipping bump');
    return;
  }
  for (const file of VERSION_FILES) {
    const path = join(root, file.path);
    writeFileSync(path, bumpVersionText(readFileSync(path, 'utf8'), file, from, to));
  }
  run('git', ['add', ...VERSION_FILES.map((file) => file.path)]);
  run('git', ['commit', '-q', '-m', `chore(release): bump desktop to ${to}`]);
}

function ensureSigningKey() {
  const key = [join(KEY_LINK, 'updater.key'), join(KEY_SOURCE, 'updater.key')].find((path) => existsSync(path));
  if (!key) throw new Error('Updater signing key not found; never generate a replacement key');
  process.env.MINHSPARK_UPDATER_KEY_PATH = key;
}

function buildWindows() {
  heading('Build and sign Windows installers');
  ensureSigningKey();
  run('pwsh', ['-NoProfile', '-File', 'scripts/build-desktop.ps1', '-StageWeb']);
  requireFirebaseInDist();
}

function buildMac(version) {
  heading(`Build macOS ${version} on ${MAC_HOST}`);
  if (!existsSync(join(root, 'dist/index.html')) || existsSync(join(root, 'dist/downloads'))) {
    throw new Error('dist is not the prepared desktop build; run --from windows first');
  }
  requireFirebaseInDist();
  const work = mkdtempSync(join(tmpdir(), 'mso-mac-'));
  temporaryPaths.push(work);
  const bundleName = `src-${version}.tar`;
  const bundle = join(work, bundleName);
  run('git', ['archive', '--format=tar', '-o', bundle, 'HEAD', 'src-tauri', ':(exclude)src-tauri/gen', 'scripts', 'package.json', 'package-lock.json']);
  run(WINDOWS_TAR, ['-rf', bundle, 'dist']);
  sshCapture(`mkdir -p "$HOME/${MAC_BUILD_DIR}"`, { timeout: 60_000 });
  run(SCP, ['-q', bundleName, `${MAC_HOST}:${MAC_BUILD_DIR}/${bundleName}`], { cwd: work });
  const script = [
    'set -euo pipefail',
    `cd "$HOME/${MAC_BUILD_DIR}"`,
    'rm -rf dist',
    `tar -xf src-${version}.tar`,
    `rm src-${version}.tar`,
    `if ! PATH=/usr/bin:$PATH bash scripts/build-macos.sh > build-${version}.log 2>&1; then tail -40 build-${version}.log; exit 1; fi`,
    `tail -3 build-${version}.log`,
  ].join('\n');
  run(SSH, [...SSH_OPTIONS, MAC_HOST, remoteBash(script)]);
  mkdirSync(join(root, 'release'), { recursive: true });
  const remote = `${MAC_HOST}:${MAC_BUILD_DIR}/release`;
  run(SCP, ['-q', ...MAC_ARCHES.flatMap((arch) => [`${remote}/MinhSparkOffice-${version}-macos-${arch}.dmg`, `${remote}/MinhSparkOffice-${version}-macos-${arch}.app.tar.gz`]), `${remote}/SHA256SUMS-macos.txt`, '.'], { cwd: join(root, 'release') });
  for (const { hash, file } of parseChecksums(readFileSync(join(root, 'release/SHA256SUMS-macos.txt'), 'utf8'))) {
    if (sha256(readFileSync(join(root, 'release', file))) !== hash) throw new Error(`${file} changed in transfer`);
  }
  console.log('macOS artifacts copied and checksums match');
}

function buildLinux(version) {
  heading(`Build Linux ${version} on Ubuntu 22.04 in Docker`);
  if (!existsSync(join(root, 'dist/index.html')) || existsSync(join(root, 'dist/downloads'))) {
    throw new Error('dist is not the prepared desktop build; run --from windows first');
  }
  const work = mkdtempSync(join(tmpdir(), 'mso-linux-'));
  temporaryPaths.push(work);
  const bundle = join(work, 'source.tar');
  run('git', ['archive', '--format=tar', '-o', bundle, 'HEAD', 'src-tauri', ':(exclude)src-tauri/gen', 'scripts', 'package.json', 'package-lock.json']);
  run(WINDOWS_TAR, ['-rf', bundle, 'dist']);
  const output = join(root, 'release');
  mkdirSync(output, { recursive: true });
  run('docker', ['build', '-t', LINUX_IMAGE, '-f', 'scripts/linux-build.Dockerfile', 'scripts']);
  const script = [
    'set -euo pipefail',
    'cd /build',
    'rm -rf dist release',
    'tar -xf /input/source.tar',
    'bash scripts/build-linux.sh',
    'cd release',
    'sha256sum -c SHA256SUMS-linux.txt',
    `cp "MinhSparkOffice-${version}-linux-x64.deb" "MinhSparkOffice-${version}-linux-x64.rpm" "MinhSparkOffice-${version}-linux-x64.AppImage" SHA256SUMS-linux.txt /output/`,
  ].join('\n');
  run('docker', [
    'run', '--rm', '--init', '--memory=10g', '--cpus=4',
    '-v', `${LINUX_BUILD_VOLUME}:/build`,
    '-v', 'minh-spark-office-cargo:/root/.cargo/registry',
    '-v', 'minh-spark-office-tauri-cache:/root/.cache',
    '-v', `${work}:/input:ro`,
    '-v', `${output}:/output`,
    LINUX_IMAGE, 'bash', '-c', script,
  ]);
  for (const { hash, file } of parseChecksums(readFileSync(join(root, 'release/SHA256SUMS-linux.txt'), 'utf8'))) {
    if (sha256(readFileSync(join(root, 'release', file))) !== hash) throw new Error(`${file} changed in transfer`);
  }
}

function packageMac() {
  heading('Sign macOS updater and merge the manifest');
  ensureSigningKey();
  run(process.execPath, ['scripts/package-macos.mjs']);
}

function commitRelease(version) {
  heading('Commit release manifests');
  run('git', ['add', 'public/downloads/SHA256SUMS.txt', 'public/updates/latest.json']);
  if (capture('git', ['diff', '--cached', '--name-only']) === '') {
    console.log('Nothing new to commit');
    return;
  }
  run('git', ['commit', '-q', '-m', `release: ship desktop ${version}`]);
}

function releasedVersions() {
  return capture('git', ['log', '--format=%s', '--grep', '^release: ship desktop '])
    .split('\n')
    .map((line) => /^release: ship desktop (\d+\.\d+\.\d+)$/.exec(line.trim())?.[1])
    .filter(Boolean);
}

function pruneOldInstallers(version) {
  const older = [...new Set(releasedVersions())].filter((candidate) => compareVersions(candidate, version) < 0).sort(compareVersions).reverse();
  for (const expired of older.slice(RETAINED_RELEASES, RETAINED_RELEASES + 3)) {
    for (const name of releaseArtifactNames(expired)) {
      try {
        deleteObject(root, `downloads/${name}`);
      } catch (error) {
        console.warn(`Could not delete ${name} from R2 (${error.message}); it only costs storage`);
      }
    }
  }
}

function deploy(version) {
  heading('Deploy web and installers to Cloudflare');
  requireOriginMain(`origin/main gained commits that HEAD lacks; deploying now would roll production back. Rebase the release commits onto origin/main, then resume with --version ${version} --from deploy`);
  const installers = releaseArtifactNames(version).map((name) => join(root, 'public/downloads', name));
  const missingInstaller = installers.find((path) => !existsSync(path));
  if (missingInstaller) throw new Error(`Missing installer ${missingInstaller}`);
  const sums = parseChecksums(readFileSync(join(root, 'public/downloads/SHA256SUMS.txt'), 'utf8'));
  for (const path of installers) {
    const name = path.split(/[\\/]/).pop();
    const entry = sums.find((row) => row.file === name);
    if (!entry || sha256(readFileSync(path)) !== entry.hash) throw new Error(`${name} does not match SHA256SUMS.txt`);
  }
  const site = mkdtempSync(join(tmpdir(), 'mso-site-'));
  temporaryPaths.push(site);
  const archive = join(site, '..', `${site.split(/[\\/]/).pop()}.tar`);
  temporaryPaths.push(archive);
  run('git', ['archive', '--format=tar', '-o', archive, 'HEAD']);
  run(WINDOWS_TAR, ['-xf', archive, '-C', site]);
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    if (existsSync(join(root, name))) copyFileSync(join(root, name), join(site, name));
  }
  const modules = join(site, 'node_modules');
  symlinkSync(join(root, 'node_modules'), modules, 'junction');
  try {
    run('npm', ['run', 'build'], { cwd: site });
    deployCloudflare(site, { installers });
  } finally {
    unlinkSync(modules);
  }
  pruneOldInstallers(version);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function fetchLive(path) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${SITE}${path}${path.includes('?') ? '&' : '?'}release=${Date.now()}`);
    if (response.ok) return response;
    const transient = response.status === 404 || response.status >= 500;
    if (!transient || attempt >= LIVE_RETRIES) throw new Error(`${path} returned ${response.status}`);
    console.log(`${path} returned ${response.status} while the CDN updates; retry ${attempt}/${LIVE_RETRIES}`);
    await new Promise((done) => setTimeout(done, LIVE_RETRY_MS));
  }
}

async function waitForManifest(version) {
  for (let attempt = 1; attempt <= LIVE_RETRIES; attempt += 1) {
    const manifest = await (await fetchLive('/updates/latest.json')).json();
    if (manifest.version === version) return manifest;
    console.log(`latest.json still ${manifest.version}; retry ${attempt}/${LIVE_RETRIES}`);
    await new Promise((done) => setTimeout(done, LIVE_RETRY_MS));
  }
  throw new Error(`latest.json never reached ${version}`);
}

async function verify(version) {
  heading('Verify the live site');
  const manifest = await waitForManifest(version);
  const missing = missingPlatforms(manifest);
  if (missing.length) throw new Error(`latest.json lacks ${missing.join(', ')}`);
  console.log(`latest.json ${version} with all updater platforms`);
  const sums = parseChecksums(await (await fetchLive('/downloads/SHA256SUMS.txt')).text());
  for (const name of releaseArtifactNames(version)) {
    const entry = sums.find((row) => row.file === name);
    if (!entry) throw new Error(`SHA256SUMS.txt lacks ${name}`);
    const live = sha256(Buffer.from(await (await fetchLive(`/downloads/${name}`)).arrayBuffer()));
    if (live !== entry.hash) throw new Error(`${name} on the site does not match its checksum`);
    console.log(`OK ${name}`);
  }
  const page = await (await fetchLive('/tai-ung-dung.html')).text();
  if (!page.includes(`MinhSparkOffice-${version}-windows-x64-vi-Setup.exe`)) throw new Error('Download page does not link this version');
  for (const extension of ['deb', 'rpm', 'AppImage']) {
    if (!page.includes(`MinhSparkOffice-${version}-linux-x64.${extension}`)) throw new Error(`Download page is missing Linux ${extension}`);
  }
  for (const arch of MAC_ARCHES) {
    if (!page.includes(`MinhSparkOffice-${version}-macos-${arch}.dmg`)) throw new Error(`Download page is missing the macOS ${arch} DMG`);
  }
  if (!page.includes(MAC_INSTALL_COMMAND)) throw new Error('Download page lost the macOS curl installer');
  const probe = [
    'set -euo pipefail',
    'dir=$(mktemp -d /tmp/mso-release.XXXXXX)',
    'trap \'rm -rf "$dir"\' EXIT',
    `curl -fsSL ${SITE}/install-macos.sh | PATH=/usr/bin:$PATH bash -s -- --dir "$dir" --no-launch > /dev/null 2>&1`,
    'app="$dir/Office 23.app"',
    'codesign --verify --deep --strict "$app"',
    'quarantined=$(find "$app" -exec xattr -p com.apple.quarantine {} \\; 2>/dev/null | wc -l | tr -d " ")',
    'echo "$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist") $quarantined"',
  ].join('\n');
  const result = sshCapture(remoteBash(probe), { timeout: 600_000 }).split('\n').pop();
  if (result !== `${version} 0`) throw new Error(`Mac install check returned "${result}"`);
  console.log(`Mac curl install: ${version}, codesign OK, nothing quarantined`);
}

function push(version) {
  heading('Push release commits to main');
  requireOriginMain('origin/main moved after the deploy; rebase the release commits onto it, push by hand, then redeploy so production includes those commits');
  run('git', ['push', 'origin', 'HEAD:main']);
  run('git', ['tag', '-f', `npm-v${version}`]);
  run('git', ['push', 'origin', `refs/tags/npm-v${version}`]);
}

function cleanup() {
  for (const path of temporaryPaths) rmSync(path, { recursive: true, force: true });
}
