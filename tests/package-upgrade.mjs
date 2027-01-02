import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer, createConnection } from 'node:net';
import { once } from 'node:events';
import { switchPackage } from '../deploy/package-transaction.mjs';
import { runPackageUpgrade, preserveLocalFiles } from '../deploy/package-upgrade.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'teslalab-package-test-'));
const links = [];
for (let i = 0; i < 2; i++) {
  const server = createServer(client => client.pipe(client));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = createConnection(server.address().port, '127.0.0.1');
  await once(client, 'connect');
  links.push({ server, client });
}
const remote = [spawn('sleep', ['120']), spawn('sleep', ['120'])];
try {
  for (const failure of ['success', 'switch', 'health', 'parking']) {
    const fixture = path.join(root, failure);
    const base = path.join(fixture, 'release');
    const work = path.join(fixture, 'upgrade');
    const candidate = path.join(work, 'candidate');
    const runtime = path.join(fixture, 'runtime');
    const ssh = path.join(fixture, 'sshd.conf');
    const tailscale = path.join(fixture, 'tailscaled.state');
    for (const directory of [base, candidate, runtime]) await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(base, 'version'), 'old-build');
    await fs.writeFile(path.join(base, 'release.json'), JSON.stringify({build: 'old-build'}));
    await fs.writeFile(path.join(candidate, 'version'), 'new-build');
    await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify({build: 'new-build'}));
    await fs.mkdir(path.join(base, 'local'), { mode: 0o700 });
    await fs.writeFile(path.join(base, 'local', 'settings.json'), '{"theme":"dark"}', { mode: 0o600 });
    await preserveLocalFiles(base, candidate, { files: {version: 'a'.repeat(64)} }).then(
      () => assert.fail('locally modified managed file must be rejected'),
      error => assert.match(error.message, /本地修改/),
    );
    await fs.rm(path.join(candidate, 'local'), { recursive: true, force: true });
    const hash = (await import('node:crypto')).createHash('sha256').update('old-build').digest('hex');
    await preserveLocalFiles(base, candidate, { files: {version: hash} });
    assert.equal((await fs.stat(path.join(candidate, 'local'))).mode & 0o777, 0o700);
    await fs.writeFile(ssh, 'ssh config');
    await fs.writeFile(tailscale, 'tailscale state');
    const sshInode = (await fs.stat(ssh)).ino;
    const tsInode = (await fs.stat(tailscale)).ino;
    const launch = path.join(runtime, 'console');
    const newOnly = path.join(runtime, 'new-only');
    await fs.writeFile(launch, 'old-build');
    const originalInode = (await fs.stat(launch)).ino;
    let running = 'old-build';
    const events = [];

    const result = await switchPackage({
      base, candidate, work, runtimeFiles: [launch, newOnly], oldBuild: 'old-build', newBuild: 'new-build',
      async recover() { running = 'old-build'; events.push('recover'); },
      async activate() {
        running = await fs.readFile(path.join(base, 'version'), 'utf8');
        events.push('start:' + running);
        if (running === 'new-build') {
          await fs.writeFile(launch + '.new', running);
          await fs.rename(launch + '.new', launch);
          await fs.writeFile(newOnly, 'temporary new state');
          await fs.writeFile(path.join(base, 'local/settings.json'), '{"theme":"light"}');
        }
      },
      async healthy(build) {
        assert.equal(running, build);
        if (failure === 'health' && build === 'new-build') throw Error('injected health failure');
      },
      async parked() { if (failure === 'parking') throw Error('not parked'); },
      async report(phase) { events.push(phase); },
      async rename(from, to) {
        if (failure === 'switch' && from === candidate) throw Error('injected disk error');
        return fs.rename(from, to);
      },
    });

    assert.equal(result, failure === 'success');
    assert.equal(await fs.readFile(ssh, 'utf8'), 'ssh config');
    assert.equal(await fs.readFile(tailscale, 'utf8'), 'tailscale state');
    assert.equal((await fs.stat(ssh)).ino, sshInode);
    assert.equal((await fs.stat(tailscale)).ino, tsInode);
    for (const process of remote) assert.equal(process.exitCode, null);
    for (const {client} of links) {
      const reply = once(client, 'data');
      client.write(failure);
      assert.equal(String((await reply)[0]), failure);
    }
    if (failure === 'success') {
      assert.equal(running, 'new-build');
      assert.equal(await fs.readFile(path.join(work, 'previous/local/settings.json'), 'utf8'), '{"theme":"dark"}');
    } else {
      assert.equal(running, 'old-build');
      assert.equal(await fs.readFile(path.join(base, 'local/settings.json'), 'utf8'), '{"theme":"dark"}');
      assert.equal(await fs.readFile(launch, 'utf8'), 'old-build');
      assert.equal((await fs.stat(launch)).ino, originalInode);
      await assert.rejects(fs.stat(newOnly), { code: 'ENOENT' });
      if (failure === 'parking') assert.deepEqual(events, ['failed']);
      else assert.equal(events.at(-1), 'rolled_back');
    }
  }

  console.log('PASS package success, mid-switch failure, health rollback, parking gate, remote process preservation and missing local package rejection');
} finally {
  for (const process of remote) process.kill();
  for (const {server, client} of links) { client.destroy(); server.close(); }
  await fs.rm(root, { recursive: true, force: true });
}

await assert.rejects(runPackageUpgrade(),/缺少本地安装包目录/);
for (const filename of ['index.html','root-cockpit.mjs','package-upgrade.mjs']) {
  const source=await fs.readFile(new URL('../deploy/'+filename,import.meta.url),'utf8');
  assert(!/packageUpgradeButton|upgradeTeslaLab|packageUpgradePoll|api\/package-upgrade|X-TeslaLab-Upgrade/.test(source),filename);
  if(filename==='package-upgrade.mjs')assert(!/api\.github\.com|--apply|node:https/.test(source));
}
console.log('PASS offline-only package upgrades');
