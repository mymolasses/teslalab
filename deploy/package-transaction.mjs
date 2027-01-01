import fs from 'node:fs/promises';
import path from 'node:path';

async function exists(file) {
  try { await fs.lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function syncDirectory(directory) {
  const handle = await fs.open(directory, 'r');
  try { await handle.sync(); }
  finally { await handle.close(); }
}

export async function writeUpgradeState(file, state) {
  const pending = file + '.new';
  const handle = await fs.open(pending, 'w', 0o600);
  try {
    await handle.writeFile(JSON.stringify(state));
    await handle.sync();
  } finally { await handle.close(); }
  await fs.rename(pending, file);
  await syncDirectory(path.dirname(file));
}

async function move(source, destination, rename = fs.rename) {
  await rename(source, destination);
  const parent = path.dirname(source);
  await syncDirectory(parent);
  if (parent !== path.dirname(destination)) await syncDirectory(path.dirname(destination));
}

async function syncPackageTree(directory) {
  for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await syncPackageTree(file);
    else if (entry.isFile()) {
      const handle = await fs.open(file, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    }
  }
  await syncDirectory(directory);
}

export const journalName = 'transaction.json';

export async function recoverPackageTransaction({base, work, recover, healthy, validateTarget = () => true}) {
  const journal = JSON.parse(await fs.readFile(path.join(work, journalName), 'utf8'));
  if (journal.base !== base || !['prepared', 'switching', 'committed'].includes(journal.phase) ||
      !Array.isArray(journal.saved) || journal.saved.some(entry => typeof entry.present !== 'boolean' ||
        typeof entry.target !== 'string' || !validateTarget(entry.target))) {
    throw Error('升级日志或备份范围不合法');
  }
  const previous = path.join(work, 'previous');
  const candidate = path.join(work, 'candidate');
  const committed = journal.phase === 'committed';
  if (committed) {
    const manifestFile = path.join(base, 'release.json');
    if (!await exists(manifestFile)) throw Error('已提交目录缺少 release.json，保留全部备份');
    const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
    if (journal.newBuild && manifest.build !== journal.newBuild) {
      throw Error('已提交目录构建号不匹配，保留全部备份');
    }
  } else if (journal.phase !== 'prepared') {
    if (await exists(previous)) {
      if (await exists(base)) {
        if (await exists(candidate)) throw Error('升级候选目录状态不明，保留全部备份');
        await move(base, candidate);
      }
      await move(previous, base);
    }
    if (!await exists(base)) throw Error('旧安装目录缺失，保留备份');
  }
  for (const {target, present} of journal.saved) {
    const backup = backupPath(target);
    if (await exists(backup)) {
      if (!committed && journal.phase === 'switching') await move(backup, target);
      // rename of two hard links to the same inode is a no-op.
      await fs.rm(backup, {force: true});
      await syncDirectory(path.dirname(target));
    } else if (!committed && journal.phase === 'switching' && !present) {
      await fs.rm(target, {force: true});
    }
  }
  if (journal.phase === 'switching') {
    await recover();
    await healthy(journal.oldBuild, !!journal.legacyHealth);
  }
  return committed ? 'succeeded' : journal.phase === 'switching' ? 'rolled_back' : 'failed';
}

function backupPath(target) {
  return path.join(path.dirname(target), '.' + path.basename(target) + '.before-upgrade');
}

// Persist the intent before mutating the release tree or the runtime filenames.
export async function switchPackage({base, candidate, work, runtimeFiles, oldBuild, newBuild, legacyHealth,
  activate, recover, healthy, parked, report, rename = fs.rename}) {
  const previous = path.join(work, 'previous');
  const journal = path.join(work, journalName);
  const saved = [];
  for (const target of runtimeFiles) {
    if (await exists(backupPath(target))) throw Error('已有运行文件备份，需先完成恢复');
    saved.push({target, present: await exists(target)});
  }
  const state = {base, oldBuild, newBuild, legacyHealth, saved, phase: 'prepared'};
  await writeUpgradeState(journal, state);
  const rollback = () => recoverPackageTransaction({base, work, recover, healthy});
  try {
    for (const {target, present} of saved) {
      if (!present) continue;
      await fs.link(target, backupPath(target));
      await syncDirectory(path.dirname(target));
    }
    await syncPackageTree(candidate);
    await parked();
    await report('switching');
    state.phase = 'switching';
    await writeUpgradeState(journal, state);
    await move(base, previous, rename);
    await move(candidate, base, rename);
    await activate();
    await healthy(newBuild);
  } catch (failure) {
    let phase;
    try { phase = await rollback(); }
    catch (error) {
      throw new Error('升级失败，回退未完成，已保留备份 ' + work + '（' + error.message + '）', {cause: error});
    }
    await report(phase, failure.message);
    return false;
  }
  state.phase = 'committed';
  await writeUpgradeState(journal, state);
  await rollback();
  await report('succeeded');
  return true;
}
