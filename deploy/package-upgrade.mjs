import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { switchPackage, recoverPackageTransaction, writeUpgradeState, syncDirectory, journalName } from './package-transaction.mjs';

const exec = promisify(execFile);
const base = '/home/tesla/root-cockpit';
const work = '/home/tesla/.teslalab-upgrade';
const run = '/run/cockpit';
const job = path.join(run, 'package-upgrade.lock');
const statusPath = path.join(run, 'package-upgrade.json');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const readJSON = async file => JSON.parse(await fs.readFile(file, 'utf8'));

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

const runtime = {
  base, work, run, statusPath, job, parked, supervisorPid, consolePid,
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
  if (!bootstrap) throw Error('缺少本地安装包目录');
  const { base, work, run, statusPath, job, parked, supervisorPid, consolePid,
    healthy, activatePackage, recover, transportIdentities, verifyTransports, available } = platform;
  const report = (phase, detail) => reportUpgrade(statusPath, phase, detail);
  let createdWork = false;
  let preserveBackup = false;
  try {
    if (!coordinated) await fs.writeFile(path.join(job, 'pid'), String(process.pid), {mode: 0o600});
    preserveBackup = true;
    if (await fs.stat(path.join(path.dirname(base),'.teslalab-offline/pending')).then(()=>true,error=>{
      if (error.code==='ENOENT') return false;
      throw error;
    })) throw Error('请先处理未完成的离线升级');
    if (await recoverInterruptedUpgrade(platform)) return;
    preserveBackup = false;
    await parked();
    if (!await supervisorPid() || !await consolePid()) throw Error('当前安装位置或控制台进程不支持本地切换');
    const contract = (await fs.readFile(path.join(base, 'cockpit-supervisor.sh'), 'utf8')).includes('PACKAGE_SWITCH_CONTRACT=1');
    const old = await readJSON(path.join(base, 'release.json'));
    const bootstrapCompatible = /^3\.(?:5|6)\.\d+(?:-(?:rc|beta\.)\d+)?$/.test(old.version || '');
    if (!contract && !bootstrapCompatible) throw Error('当前控制台版本不支持本地切换');
    await healthy(old.build, !contract);
    if (!(await available() >= 160 * 1024)) throw Error('持久存储至少需要 160 MiB 可用空间');
    await fs.mkdir(work, { mode: 0o700 });
    createdWork = true;
    await writeUpgradeState(path.join(work, '.managed-staging'), {version: 1});
    const candidate = path.join(work, 'candidate');
    await report('validating');
    const next = await copyLocalPackage(bootstrap, candidate);
    await preserveLocalFiles(base, candidate, old);
    // The installed launcher and its mount stay in place during local upgrades.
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
  else await fs.mkdir(job, {mode: 0o700});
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
  if (!['--bootstrap','--worker','--recover'].includes(action) || (action!=='--recover' && !source))
    throw Error('仅支持本地安装包升级或恢复');
  if (action === '--worker') {
    await fs.writeFile(path.join(job, 'worker.pid'), String(process.pid), {mode: 0o600});
    await runPackageUpgrade(runtime, {bootstrap: source, coordinated: true});
  } else if (['--bootstrap', '--recover'].includes(action)) {
    await superviseUpgrade(action, source);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().catch(error => { console.error(error.message); process.exitCode = 1; });
}
