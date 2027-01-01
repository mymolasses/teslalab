import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import https from 'node:https';
import { execFile, spawn } from 'node:child_process';
import { createGunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { switchPackage, recoverPackageTransaction, writeUpgradeState, syncDirectory, journalName } from './package-transaction.mjs';

const exec = promisify(execFile);
const base = '/home/tesla/root-cockpit';
const work = '/home/tesla/.teslalab-upgrade';
const run = '/run/cockpit';
const job = path.join(run, 'package-upgrade.lock');
const statusPath = path.join(run, 'package-upgrade.json');
const repo = 'mymolasses/teslalab';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const hosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const readJSON = async file => JSON.parse(await fs.readFile(file, 'utf8'));

function download(url, maxBytes, redirects = 0) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !hosts.has(target.hostname) || target.port ||
        target.username || target.password || redirects > 4) return reject(Error('下载地址无效'));
    const req = https.get(target, { headers: { 'User-Agent': 'TeslaLab-package-updater' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        resolve(download(new URL(res.headers.location, target).href, maxBytes, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(Error(`下载失败 HTTP ${res.statusCode}`));
        return;
      }
      let size = 0;
      const chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(Error('下载超过大小限制'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(15000, () => req.destroy(Error('下载超时')));
    const deadline = setTimeout(() => req.destroy(Error('下载超过总时限')), 120000);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', reject);
  });
}

export async function unpackPackage(compressed, candidate, version) {
  const stream = createGunzip();
  const chunks = [];
  let size = 0;
  stream.end(compressed);
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 80 * 1024 * 1024) throw Error('解压超过大小限制');
    chunks.push(chunk);
  }
  const tar = Buffer.concat(chunks);
  const files = new Map();
  const entries = new Set();
  let end = false;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => !byte)) { end = true; break; }
    const field = (start, length) => header.subarray(start, start + length).toString('ascii').split('\0')[0].trim();
    const name = field(0, 100).replace(/\/$/, '');
    const type = header[156];
    const bytes = field(124, 12);
    const mode = field(100, 8);
    if (!/^deploy(?:\/[A-Za-z0-9_.-]+)*$/.test(name) || name.split('/').some(part => part === '.' || part === '..') ||
        entries.has(name) || !/^[0-7]+$/.test(bytes) || !/^[0-7]+$/.test(mode)) throw Error('不支持的压缩包条目');
    entries.add(name);
    const length = parseInt(bytes, 8);
    const content = offset + 512;
    if (content + length > tar.length) throw Error('压缩包内容不完整');
    offset = content + Math.ceil(length / 512) * 512;
    if (type === 53 && length === 0) continue;
    if ((type !== 0 && type !== 48) || name === 'deploy' || parseInt(mode, 8) > 0o777) throw Error('不支持的压缩包文件类型');
    files.set(name.slice(7), { data: tar.subarray(content, content + length), mode: parseInt(mode, 8) });
  }
  if (!end) throw Error('压缩包缺少结束标记');
  const manifestFile = files.get('release.json');
  if (!manifestFile) throw Error('缺少发布清单');
  const manifest = JSON.parse(manifestFile.data.toString());
  if (manifest.variant !== 'lite' || manifest.version !== version || !/^[a-f0-9]{10}$/.test(manifest.build) ||
      Object.keys(manifest.files).length !== files.size - 1) throw Error('发布清单与安装包不符');
  for (const [name, file] of files) {
    if (name !== 'release.json' && (manifest.files[name] !== digest(file.data) || manifest.modes[name] !== file.mode)) {
      throw Error('安装包文件校验失败 ' + name);
    }
    const destination = path.join(candidate, name);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, file.data, { flag: 'wx', mode: file.mode });
  }
  for (const required of ['package-upgrade.mjs', 'package-transaction.mjs', 'cockpit-supervisor.sh', 'root-cockpit.mjs', 'custom.cockpit/config']) {
    if (!files.has(required)) throw Error('该版本不支持整包安全切换');
  }
  if (!files.get('cockpit-supervisor.sh').data.includes(Buffer.from('PACKAGE_SWITCH_CONTRACT=1'))) {
    throw Error('目标版本不支持保留现有网络会话的切换方式');
  }
  return manifest;
}

async function copyOwnerFile(source, target) {
  const metadata = await fs.lstat(source);
  if (!metadata.isFile()) throw Error('本地配置必须是普通文件 ' + path.basename(source));
  await fs.copyFile(source, target, 1);
  await fs.chown(target, metadata.uid, metadata.gid);
  await fs.chmod(target, metadata.mode & 0o777);
}

// Keep the canonical override separate from release-managed defaults. Preserve a
// prior override under an unused name if both legacy variants are present.
export async function preserveLocalFiles(directory, candidate, manifest, relative = '') {
  for (const item of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.join(relative, item.name);
    if (name === 'release.json') continue;
    const source = path.join(directory, name);
    const target = path.join(candidate, name);
    if (item.isDirectory()) {
      const flags = await fs.stat(source);
      await fs.mkdir(target, { recursive: true });
      if (!Object.keys(manifest.files).some(file => file.startsWith(name + '/'))) {
        await fs.chown(target, flags.uid, flags.gid);
        await fs.chmod(target, flags.mode & 0o777);
      }
      await preserveLocalFiles(directory, candidate, manifest, name);
    } else if (Object.hasOwn(manifest.files, name)) {
      if (!item.isFile() || digest(await fs.readFile(source)) !== manifest.files[name]) {
        if (name === 'fc_payload.json' && item.isFile()) continue;
        throw Error('检测到本地修改，请先备份或还原该文件后再升级: ' + name);
      }
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (item.isSymbolicLink() && name !== 'fc_payload.json.local') {
        const metadata = await fs.lstat(source);
        await fs.symlink(await fs.readlink(source), target);
        await fs.lchown(target, metadata.uid, metadata.gid);
      } else {
        await copyOwnerFile(source, target);
      }
    }
  }
  if (relative || !Object.hasOwn(manifest.files, 'fc_payload.json')) return;
  const source = path.join(directory, 'fc_payload.json');
  const bytes = await fs.readFile(source).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!bytes || digest(bytes) === manifest.files['fc_payload.json']) return;
  const override = path.join(candidate, 'fc_payload.json.local');
  const retained = await fs.readFile(override).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (retained && retained.equals(bytes)) return;
  if (retained) {
    for (let n = 1; ; n++) {
      try { await fs.link(override, override + '.saved-' + n); break; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    await fs.unlink(override);
  }
  await copyOwnerFile(source, override);
}

async function parked() {
  for (const [file, args] of [['/usr/local/bin/ldv', ['VehicleService', 'VAPI_shiftState']], ['/usr/local/bin/lv', ['VAPI_shiftState']]]) {
    const result = await exec(file, args, { timeout: 2000 }).catch(() => null);
    if (result && /^"?P"?$/i.test(result.stdout.trim())) return;
  }
  throw Error('请停稳并挂入 P 挡');
}

async function supervisorPid() {
  const pid = Number(await fs.readFile(path.join(run, 'supervisor.pid'), 'utf8').catch(() => ''));
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const argv = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
  return argv.split('\0').includes(path.join(base, 'cockpit-supervisor.sh')) ? pid : null;
}

async function transportIdentities() {
  const listed = await exec('pidof', ['sshd', 'tailscaled'], { timeout: 2000 }).catch(error => {
    if (error.code === 1) return {stdout: ''};
    throw error;
  });
  const identities = [];
  for (const pid of listed.stdout.match(/\b[1-9]\d*\b/g) || []) {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    const since = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    if (since) identities.push({pid, since});
  }
  return identities;
}

async function verifyTransports(identities) {
  for (const {pid, since} of identities) {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    if (stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] !== since) {
      throw Error('检测到已有 SSH 或 Tailscale 进程发生变化');
    }
  }
}

async function consolePid() {
  const pid = Number(await fs.readFile(path.join(run, 'cockpit.pid'), 'utf8').catch(() => ''));
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const input = await fs.readlink(`/proc/${pid}/fd/0`).catch(() => '');
  return [path.join(run, 'root-cockpit.mjs'), path.join(run, 'root-cockpit.mjs (deleted)')].includes(input) ? pid : null;
}

async function reloadConsole(previous) {
  // The resident supervisor restarts its web worker. Keep the daemon and its
  // network children alive, including processes that rely on that parent.
  if (previous && await consolePid() === previous) process.kill(previous, 'SIGTERM');
}

const launchFiles = ['root-cockpit.mjs', 'package-upgrade.mjs', 'package-transaction.mjs'];
const legacyFiles = {
  'scripts/xpin_register.sh': [
    'e6fd5b61b0e27e5ba2354bf360fc5281ea793c74173d72d900e2357527aa7fbb',
    '1a8045cf013307d8cc6da8bcbd62934330b9a3505564ff1c5189d06386bb84d2',
  ],
  'tailscale-kit/bin/stage-bins.sh': ['81c3a3a5a493a22a376d9393ab4fd7a6d103f7ab7879b96b6df496b8ac54bba2'],
  'tailscale-kit/bin/start-tailscaled.sh': ['ff8247fc72b1167703e5a2c14f5ebd1e454ee081e0c1da50538546b3fee3d631'],
  'tailscale-kit/bin/service-control.sh': [],
};
function legacyTarget(name, base, run) {
  return path.join(name.startsWith('scripts/') ? run : path.dirname(base), name);
}

export async function planLegacyCompatibility({base, run, old, next, resident}) {
  const marker = await fs.readFile(path.join(run, 'network-owner.pid'), 'utf8').catch(() => '');
  if (marker.trim() === String(resident)) return [];
  const updates = [];
  for (const [name, known] of Object.entries(legacyFiles)) {
    const target = legacyTarget(name, base, run);
    const current = await fs.lstat(target).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!current) continue;
    if (!current.isFile()) throw Error('旧守护进程仍在运行，外部脚本需要先确认：' + target);
    const hash = digest(await fs.readFile(target));
    if (hash === next.files[name]) continue;
    if (!next.files[name] || (!known.includes(hash) && old.files[name] !== hash)) {
      throw Error('旧守护进程仍在运行，保留未知来源脚本：' + target);
    }
    updates.push({name, target});
  }
  if (updates.some(entry => entry.name === 'tailscale-kit/bin/start-tailscaled.sh')) {
    const name = 'tailscale-kit/bin/service-control.sh';
    const target = legacyTarget(name, base, run);
    if (!await fs.lstat(target).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    })) {
      if (!next.files[name]) throw Error('新包缺少 Tailscale 服务管理组件');
      updates.push({name, target});
    }
  }
  return updates;
}

function validJournalTarget(file, base, run) {
  if (Object.keys(legacyFiles).some(name => legacyTarget(name, base, run) === file)) return true;
  const relative = path.relative(run, file);
  return path.join(run, relative) === file &&
    (launchFiles.includes(relative) || /^scripts\/[A-Za-z0-9_.-]+[.]sh$/.test(relative));
}

export async function activatePackage(scriptNames = [], platform = {base, run, consolePid, reloadConsole}, updates = []) {
  const {base, run, consolePid, reloadConsole} = platform;
  const previous = await consolePid();
  if (!previous) throw Error('无法确认当前 Web 控制台进程');
  const names = [...launchFiles, ...scriptNames.map(name => 'scripts/' + name)];
  const targets = [...updates, ...names.map(name => ({name, target: path.join(run, name)}))];
  for (const {name, target} of targets) {
    const temporary = target + '.incoming';
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(path.join(base, name), temporary, 1);
      await fs.chmod(temporary, name.endsWith('.sh') ? 0o755 : 0o644);
      const handle = await fs.open(temporary, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, target);
      await syncDirectory(path.dirname(target));
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  await reloadConsole(previous);
}

async function healthy(build, legacy = false) {
  for (let n = 0; n < 24; n++) {
    const result = await exec('/usr/bin/curl', ['-fsS', '--noproxy', '*', '--max-time', '1',
      'http://127.0.0.1:18888' + (legacy ? '/api/status' : '/api/package-build')], { timeout: 1400 }).catch(() => null);
    let reported;
    try { reported = result && JSON.parse(result.stdout).build; } catch { /* Retry during startup. */ }
    if (reported === build && await supervisorPid()) return;
    await wait(700);
  }
  throw Error('控制台构建未通过启动检查');
}

function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(?:rc|beta\.)\d+)?$/.exec(version);
  if (!match) throw Error('版本号无效');
  return [...match.slice(1).map(Number), version.includes('-') ? 0 : 1];
}

const runtime = {
  base, work, run, statusPath, job, download, parked, supervisorPid, consolePid,
  healthy, activatePackage, recover: async () => reloadConsole(await consolePid()),
  transportIdentities, verifyTransports,
  async available() {
    const disk = await exec('df', ['-Pk', path.dirname(work)]);
    return Number(disk.stdout.trim().split('\n').at(-1).trim().split(/\s+/)[3]);
  },
};

async function copyLocalPackage(source, candidate) {
  const manifest = await readJSON(path.join(source, 'release.json'));
  if (!['lite', 'full'].includes(manifest.variant) || !/^[a-f0-9]{10}$/.test(manifest.build)) {
    throw Error('本地安装包清单无效');
  }
  for (const [name, sha] of Object.entries(manifest.files)) {
    if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) ||
        name.split('/').some(part => part === '.' || part === '..') || name === 'release.json') {
      throw Error('本地安装包路径无效');
    }
    const input = path.join(source, name);
    const actual = await fs.realpath(input);
    if (actual !== path.join(await fs.realpath(source), name) || !(await fs.lstat(input)).isFile()) {
      throw Error('本地安装包含不受支持的文件 ' + name);
    }
    const bytes = await fs.readFile(input);
    const mode = manifest.modes[name];
    if (digest(bytes) !== sha || !Number.isInteger(mode) || mode < 0 || mode > 0o777) {
      throw Error('本地安装包文件校验失败 ' + name);
    }
    const target = path.join(candidate, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { mode, flag: 'wx' });
  }
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(manifest));
  for (const name of launchFiles) {
    if (!Object.hasOwn(manifest.files, name)) throw Error('本地包缺少升级模块 ' + name);
  }
  const supervisor = await fs.readFile(path.join(candidate, 'cockpit-supervisor.sh'), 'utf8');
  if (!supervisor.includes('PACKAGE_SWITCH_CONTRACT=1')) throw Error('本地包不支持保留网络会话');
  return manifest;
}

async function reportUpgrade(statusPath, phase, detail = '') {
  await writeUpgradeState(statusPath, {phase, detail, time: Date.now()});
}

async function retainPrevious(work) {
  const previous = path.join(work, 'previous');
  const retained = work + '.previous';
  if (await present(previous)) {
    await fs.rm(retained, {recursive: true, force: true});
    await fs.rename(previous, retained);
    await syncDirectory(path.dirname(retained));
    await syncDirectory(work);
  }
}

async function present(file) {
  return fs.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

export async function recoverInterruptedUpgrade(platform = runtime) {
  const {base, work, run, statusPath, recover, healthy, supervisorPid} = platform;
  if (!await present(work)) return false;
  let phase;
  if (await present(path.join(work, journalName))) {
    phase = await recoverPackageTransaction({
      base, work, recover,
      healthy: async (build, legacy) => {
        // After a cold boot the supported service can be started after file recovery.
        if (await supervisorPid()) await healthy(build, legacy);
      },
      validateTarget: file => validJournalTarget(file, base, run),
    });
  } else {
    if (!await present(path.join(work, '.managed-staging')) || await present(path.join(work, 'previous'))) {
      throw Error('存在旧版本留下的升级目录，请先核对备份 ' + work);
    }
    phase = 'failed';
  }
  if (phase === 'succeeded') await retainPrevious(work);
  await reportUpgrade(statusPath, phase,
    phase === 'succeeded' ? '已完成中断前通过检查的升级' : '检测到中断，已恢复原配置和安装文件');
  await fs.rm(work, {recursive: true, force: true});
  await syncDirectory(path.dirname(work));
  return true;
}

export async function runPackageUpgrade(platform = runtime, { bootstrap, coordinated = false } = {}) {
  const { base, work, run, statusPath, job, download, parked, supervisorPid, consolePid,
    healthy, activatePackage, recover, transportIdentities, verifyTransports, available } = platform;
  const report = (phase, detail) => reportUpgrade(statusPath, phase, detail);
  let createdWork = false;
  let preserveBackup = false;
  try {
    if (!coordinated) await fs.writeFile(path.join(job, 'pid'), String(process.pid), {mode: 0o600});
    preserveBackup = true;
    if (await recoverInterruptedUpgrade(platform)) return;
    preserveBackup = false;
    await parked();
    if (!await supervisorPid() || !await consolePid()) throw Error('当前安装位置或控制台进程不支持在线切换');
    const contract = (await fs.readFile(path.join(base, 'cockpit-supervisor.sh'), 'utf8')).includes('PACKAGE_SWITCH_CONTRACT=1');
    const old = await readJSON(path.join(base, 'release.json'));
    const bootstrapCompatible = /^3\.(?:5|6)\.\d+(?:-(?:rc|beta\.)\d+)?$/.test(old.version || '');
    if (!contract && (!bootstrap || !bootstrapCompatible)) throw Error('当前控制台版本不支持在线切换');
    await healthy(old.build, !contract);
    if (!(await available() >= 160 * 1024)) throw Error('持久存储至少需要 160 MiB 可用空间');
    await fs.mkdir(work, { mode: 0o700 });
    createdWork = true;
    await writeUpgradeState(path.join(work, '.managed-staging'), {version: 1});
    const candidate = path.join(work, 'candidate');
    let next;
    if (bootstrap) {
      await report('validating');
      next = await copyLocalPackage(bootstrap, candidate);
    } else {
      await report('downloading');
      const release = JSON.parse(await download(`https://api.github.com/repos/${repo}/releases/latest`, 1024 * 1024));
      const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
      if (!version || release.prerelease || release.draft) throw Error('没有可升级的正式版');
      const versions = [version, old.version].map(versionParts);
      const difference = versions[0].map((value, i) => value - versions[1][i]).find(Boolean);
      if (!(difference > 0)) { await report('current', '已是最新正式版'); return; }
      const name = `root-cockpit-deploy-${version}.tar.gz`;
      const asset = release.assets.find(item => item.name === name && item.state === 'uploaded');
      const sha = /^sha256:([a-f0-9]{64})$/.exec(asset?.digest || '')?.[1];
      if (!sha || asset.size < 1 || asset.size > 24 * 1024 * 1024) throw Error('正式包缺少可信校验值或大小无效');
      const archive = await download(`https://github.com/${repo}/releases/download/v${version}/${name}`, 24 * 1024 * 1024);
      if (archive.length !== asset.size || digest(archive) !== sha) throw Error('发布资产 SHA-256 校验失败');
      await report('validating');
      next = await unpackPackage(archive, candidate, version);
    }
    await preserveLocalFiles(base, candidate, old);
    // The installed launcher and its mount stay in place during remote upgrades.
    const config = 'custom.cockpit/config';
    if (next.files[config] !== old.files[config]) throw Error('本版更改了启动入口，需要本地安装');
    const transports = await transportIdentities();
    const resident = await supervisorPid();
    const updates = await planLegacyCompatibility({base, run, old, next, resident});
    preserveBackup = true;
    const scriptNames = Object.keys(next.files).flatMap(name => {
      const match = /^scripts\/([A-Za-z0-9_.-]+[.]sh)$/.exec(name);
      return match && match[1] !== 'xpin_register.sh' ? [match[1]] : [];
    });
    const success = await switchPackage({ base, candidate, work, oldBuild: old.build, newBuild: next.build,
      legacyHealth: !contract,
      runtimeFiles: [...launchFiles, ...scriptNames.map(name => "scripts/" + name)].map(name => path.join(run, name))
        .concat(updates.map(entry => entry.target)),
      activate: () => activatePackage(scriptNames, undefined, updates),
      recover,
      parked, report,
      healthy: async build => {
        await healthy(build, build === old.build && !contract);
        if (await supervisorPid() !== resident) throw Error('控制台守护进程在切换期间发生变化');
        if (build === next.build) await verifyTransports(transports);
      } });
    preserveBackup = success;
  } catch (error) {
    await report(preserveBackup ? 'recovery_required' : 'failed', error.message);
  } finally {
    try {
      if (createdWork && !preserveBackup) await fs.rm(work, { recursive: true, force: true });
      if (preserveBackup) {
        // Retain the previous tree on success, or the whole journal on incomplete rollback.
        const current = await readJSON(statusPath).catch(() => null);
        if (current?.phase === 'succeeded') {
          await retainPrevious(work);
          await fs.rm(work, { recursive: true, force: true });
        }
      }
    } finally {
      if (!coordinated) await fs.rm(job, { recursive: true, force: true });
    }
  }
}

export async function monitorUpgradeWorker({launch, recover, failed}) {
  const code = await new Promise((resolve, reject) => {
    const child = launch();
    child.once('error', reject);
    child.once('exit', resolve);
  });
  if (code !== 0 && !await recover()) await failed();
}

async function claimRecoveryLock() {
  try { await fs.mkdir(job, {mode: 0o700}); return; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const status = await fs.stat(job);
  if (Date.now() - status.mtimeMs < 15000) throw Error('已有升级任务');
  for (const name of ['pid', 'worker.pid']) {
    const pid = Number(await fs.readFile(path.join(job, name), 'utf8').catch(() => ''));
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') continue; throw error; }
    throw Error('已有升级任务');
  }
  // Atomically retire a stale lock before competing for a new one.
  const stale = job + '.stale.' + process.pid;
  await fs.rename(job, stale);
  try { await fs.mkdir(job, {mode: 0o700}); }
  finally { await fs.rm(stale, {recursive: true, force: true}); }
}

async function superviseUpgrade(action, source) {
  if (action === '--recover') {
    await fs.mkdir(run, {recursive: true});
    await claimRecoveryLock();
  }
  else if (action !== '--apply') await fs.mkdir(job, {mode: 0o700});
  try {
    await fs.writeFile(path.join(job, 'pid'), String(process.pid), {mode: 0o600});
    if (action === '--recover') {
      if (!await recoverInterruptedUpgrade()) console.log('没有待恢复的升级');
      return;
    }
    await monitorUpgradeWorker({
      launch: () => spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', ...(source ? [source] : [])],
        {stdio: 'inherit'}),
      recover: () => recoverInterruptedUpgrade(),
      failed: () => reportUpgrade(statusPath, 'failed', '升级进程意外退出'),
    });
    if (action === '--bootstrap') {
      const status = await readJSON(statusPath);
      console.log(status.phase, status.detail || '');
      if (status.phase !== 'succeeded') process.exitCode = 1;
    }
  } catch (error) {
    await reportUpgrade(statusPath, 'recovery_required', error.message);
    throw error;
  } finally {
    await fs.rm(job, {recursive: true, force: true});
  }
}

async function cli() {
  const action = process.argv[2];
  const source = process.argv[3] && path.resolve(process.argv[3]);
  if (action === '--worker') {
    await fs.writeFile(path.join(job, 'worker.pid'), String(process.pid), {mode: 0o600});
    await runPackageUpgrade(runtime, {bootstrap: source, coordinated: true});
  } else if (['--apply', '--bootstrap', '--recover'].includes(action)) {
    await superviseUpgrade(action, source);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().catch(error => { console.error(error.message); process.exitCode = 1; });
}
