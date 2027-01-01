import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { createGunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { switchPackage } from './package-transaction.mjs';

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

// Carry forward files added by the owner, including configuration. Never consume a
// locally edited release-managed file in the new tree without an explicit merge.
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
        if (name === 'fc_payload.json' && item.isFile()) {
          // Keep user-edited FC payload alongside the new release rather than blocking the whole upgrade.
          const metadata = await fs.stat(source);
          await fs.copyFile(source, target + '.local', 1);
          await fs.chown(target + '.local', metadata.uid, metadata.gid);
          await fs.chmod(target + '.local', metadata.mode & 0o777);
          continue;
        }
        throw Error('检测到本地修改，请先备份或还原该文件后再升级: ' + name);
      }
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (item.isSymbolicLink()) {
        const metadata = await fs.lstat(source);
        await fs.symlink(await fs.readlink(source), target);
        await fs.lchown(target, metadata.uid, metadata.gid);
      }
      else if (item.isFile()) {
        const metadata = await fs.stat(source);
        await fs.copyFile(source, target, 1);
        await fs.chown(target, metadata.uid, metadata.gid);
        await fs.chmod(target, metadata.mode & 0o777);
      }
      else throw Error('无法安全迁移本地文件 ' + name);
    }
  }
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
export async function activatePackage(scriptNames = [], platform = {base, run, consolePid, reloadConsole}) {
  const {base, run, consolePid, reloadConsole} = platform;
  const previous = await consolePid();
  if (!previous) throw Error('无法确认当前 Web 控制台进程');
  const names = [...launchFiles, ...scriptNames.map(name => 'scripts/' + name)];
  for (const name of names) {
    const destination = path.join(run, name);
    const temporary = destination + '.incoming';
    try {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(path.join(base, name), temporary, 1);
      await fs.chmod(temporary, name.startsWith('scripts/') ? 0o755 : 0o644);
      await fs.rename(temporary, destination);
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

export async function runPackageUpgrade(platform = runtime, { bootstrap } = {}) {
  const { base, work, run, statusPath, job, download, parked, supervisorPid, consolePid,
    healthy, activatePackage, recover, transportIdentities, verifyTransports, available } = platform;
  const report = async (phase, detail = '') => {
    await fs.writeFile(statusPath + '.new', JSON.stringify({ phase, detail, time: Date.now() }), { mode: 0o600 });
    await fs.rename(statusPath + '.new', statusPath);
  };
  let createdWork = false;
  let preserveBackup = false;
  try {
    await fs.writeFile(path.join(job, 'pid'), String(process.pid), { mode: 0o600 }).catch(() => {});
    await parked();
    if (!await supervisorPid() || !await consolePid()) throw Error('当前安装位置或控制台进程不支持在线切换');
    const contract = (await fs.readFile(path.join(base, 'cockpit-supervisor.sh'), 'utf8')).includes('PACKAGE_SWITCH_CONTRACT=1');
    const old = await readJSON(path.join(base, 'release.json'));
    const bootstrapCompatible = /^3\.(?:5|6)\.\d+(?:-(?:rc|beta\.)\d+)?$/.test(old.version || '');
    if (!contract && (!bootstrap || !bootstrapCompatible)) throw Error('当前控制台版本不支持在线切换');
    await healthy(old.build, !contract);
    if (await available() < 160 * 1024) throw Error('持久存储至少需要 160 MiB 可用空间');
    await fs.mkdir(work, { mode: 0o700 });
    createdWork = true;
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
    preserveBackup = true;
    const scriptNames = Object.keys(next.files).flatMap(name => {
      const match = /^scripts\/([A-Za-z0-9_.-]+[.]sh)$/.exec(name);
      return match && match[1] !== 'xpin_register.sh' ? [match[1]] : [];
    });
    const success = await switchPackage({ base, candidate, work, oldBuild: old.build, newBuild: next.build,
      runtimeFiles: [...launchFiles, ...scriptNames.map(name => "scripts/" + name)].map(name => path.join(run, name)),
      activate: () => activatePackage(scriptNames),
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
          const previous = path.join(work, 'previous');
          const retained = work + '.previous';
          await fs.rm(retained, { recursive: true, force: true });
          await fs.rename(previous, retained);
          await fs.rm(work, { recursive: true, force: true });
        }
      }
    } finally {
      await fs.rm(job, { recursive: true, force: true });
    }
  }
}

async function cli() {
  if (process.argv[2] === '--apply') {
    await runPackageUpgrade();
  } else if (process.argv[2] === '--bootstrap') {
    await fs.mkdir(job, { mode: 0o700 });
    await fs.writeFile(path.join(job, 'pid'), String(process.pid), { mode: 0o600 }).catch(() => {});
    await runPackageUpgrade(runtime, {bootstrap: path.resolve(process.argv[3])});
    const status = await readJSON(statusPath);
    console.log(status.phase, status.detail || '');
    if (status.phase !== 'succeeded') process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().catch(error => { console.error(error.message); process.exitCode = 1; });
}
