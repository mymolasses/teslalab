import fs from 'node:fs/promises';
import path from 'node:path';

async function exists(file) {
  try { await fs.lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

// Only the release tree and TeslaLab runtime files belong to this transaction.
export async function switchPackage({ base, candidate, work, runtimeFiles, oldBuild, newBuild,
  activate, recover, healthy, parked, report, rename = fs.rename }) {
  const previous = path.join(work, 'previous');
  const saved = [];
  let switching = false;
  let oldMoved = false;
  let newMoved = false;

  for (const target of runtimeFiles) {
    const backup = path.join(path.dirname(target), '.' + path.basename(target) + '.before-upgrade');
    if (await exists(backup)) throw Error('已有运行文件备份，需先完成恢复');
    saved.push({ target, backup, present: await exists(target), linked: false });
  }
  try {
    for (const entry of saved) {
      if (!entry.present) continue;
      await fs.link(entry.target, entry.backup);
      entry.linked = true;
    }
    await parked();
    await report('switching');
    switching = true;
    await rename(base, previous);
    oldMoved = true;
    await rename(candidate, base);
    newMoved = true;
    await activate();
    await healthy(newBuild);
  } catch (failure) {
    try {
      if (newMoved) await rename(base, candidate);
      if (oldMoved) await rename(previous, base);
      for (const entry of saved) {
        if (entry.linked) {
          // rename(a, b) is a no-op if both paths already refer to the same inode.
          await rename(entry.backup, entry.target);
          await fs.rm(entry.backup, { force: true });
        } else if (switching && !entry.present) {
          await fs.rm(entry.target, { force: true });
        }
      }
      if (newMoved) await recover();
      if (switching) await healthy(oldBuild);
    } catch (rollback) {
      throw new Error(`升级失败，自动回退未完成（${rollback.message}），备份位于 ${work}`, { cause: rollback });
    }
    await report(switching ? 'rolled_back' : 'failed', failure.message);
    return false;
  }
  for (const entry of saved) {
    if (entry.linked) await fs.rm(entry.backup, { force: true });
  }
  await report('succeeded');
  return true;
}
