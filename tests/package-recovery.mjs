import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { monitorUpgradeWorker, planLegacyCompatibility, preserveLocalFiles,
  recoverInterruptedUpgrade } from '../deploy/package-upgrade.mjs';

const testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'teslalab-crash-'));
const transaction = new URL('../deploy/package-transaction.mjs', import.meta.url).href;
const sha = data => createHash('sha256').update(data).digest('hex');
try {
  for (const at of ['first-rename', 'second-rename', 'activation', 'committed']) {
    const fixture = path.join(testDir, at);
    const work = path.join(fixture, 'work');
    const base = path.join(fixture, 'root-cockpit');
    const candidate = path.join(work, 'candidate');
    const run = path.join(fixture, 'runtime');
    const statusPath = path.join(run, 'package-upgrade.json');
    const target = path.join(run, 'root-cockpit.mjs');
    const status = () => fs.readFile(statusPath, 'utf8').then(JSON.parse);
    for (const dir of [base, candidate, run]) await fs.mkdir(dir, {recursive: true});
    await fs.writeFile(path.join(base, 'installed'), 'old');
    await fs.writeFile(path.join(base, 'release.json'), JSON.stringify({build: 'old'}));
    await fs.writeFile(path.join(candidate, 'installed'), 'new');
    await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify({build: 'new'}));
    await fs.writeFile(target, 'old runtime');
    const previousInode = (await fs.stat(target)).ino;
    const simulatedSsh = path.join(fixture, 'ssh.settings');
    await fs.writeFile(simulatedSsh, 'connection untouched');
    const worker = [
      'import { rename, writeFile } from "node:fs/promises";',
      'import { switchPackage } from ' + JSON.stringify(transaction) + ';',
      'const args = ' + JSON.stringify({base,candidate,work,runtimeFiles:[target],oldBuild:'old',newBuild:'new'}) + ';',
      'const at = ' + JSON.stringify(at) + ';',
      'const file = args.runtimeFiles[0];',
      'let moves = 0;',
      'await switchPackage({...args, parked: async()=>{}, healthy:async()=>{}, recover:async()=>{},',
      '  report:async phase=>{ if (at === "committed" && phase === "succeeded") process.kill(process.pid,"SIGKILL"); },',
      '  rename:async(a,b)=>{ await rename(a,b); if (at === "first-rename" && ++moves === 1) process.kill(process.pid,"SIGKILL");',
      '    if (at === "second-rename" && ++moves === 2) process.kill(process.pid,"SIGKILL"); },',
      '  activate:async()=>{await writeFile(file+".new","new runtime");await rename(file+".new",file);',
      '    if (at === "activation") process.kill(process.pid,"SIGKILL");} });',
    ].join('\n');
    let reloads=0;
    const platform={base,work,run,statusPath,supervisorPid:async()=>101,
      recover:async()=>{reloads++;},healthy:async build=>assert.equal(build,'old')};
    await monitorUpgradeWorker({
      launch:()=>spawn(process.execPath,['--input-type=module','-e',worker],{stdio:'ignore'}),
      recover:()=>recoverInterruptedUpgrade(platform),
      failed:()=>assert.fail('crash journal was not detected'),
    });
    const committed=at==='committed';
    assert.equal(await fs.readFile(path.join(base,'installed'),'utf8'),committed?'new':'old');
    assert.equal(await fs.readFile(target,'utf8'),committed?'new runtime':'old runtime');
    if (!committed) assert.equal((await fs.stat(target)).ino,previousInode);
    assert.equal(reloads,committed?0:1);
    assert.equal((await status()).phase,committed?'succeeded':'rolled_back');
    assert.equal(await fs.readFile(simulatedSsh,'utf8'),'connection untouched');
    if (committed) assert.equal(await fs.readFile(path.join(work+'.previous','installed'),'utf8'),'old');
    assert.equal(await recoverInterruptedUpgrade(platform),false);
  }

  const base=path.join(testDir,'root-cockpit');
  const candidate=path.join(testDir,'candidate');
  const run=path.join(testDir,'run');
  await fs.mkdir(base);
  await fs.mkdir(candidate);
  await fs.mkdir(run);
  const fc='fc_payload.json';
  const active='{"nav":"custom"}';
  await fs.writeFile(path.join(base,fc),active);
  await fs.writeFile(path.join(base,fc+'.local'),'{"previous":true}');
  await fs.writeFile(path.join(base,fc+'.local.saved-1'),'{"archive":true}');
  await fs.writeFile(path.join(candidate,fc),'{"default":true}');
  await preserveLocalFiles(base,candidate,{files:{[fc]:sha('original bundled payload')}});
  assert.equal(await fs.readFile(path.join(candidate,fc),'utf8'),'{"default":true}');
  assert.equal(await fs.readFile(path.join(candidate,fc+'.local'),'utf8'),active);
  assert.equal(await fs.readFile(path.join(candidate,fc+'.local.saved-1'),'utf8'),'{"archive":true}');
  assert.equal(await fs.readFile(path.join(candidate,fc+'.local.saved-2'),'utf8'),'{"previous":true}');
  const source=await fs.readFile(new URL('../deploy/root-cockpit.mjs',import.meta.url),'utf8');
  const shQDecl=source.match(/^const shQ = [^\n]+;/m);
  assert.ok(shQDecl,'root-cockpit.mjs must define top-level shQ');
  const snippet=shQDecl[0]+'\n'+source.slice(source.indexOf('async function reloadFcPayloadFromDisk()'),source.indexOf('function nowCNString()'));
  const ctx={Buffer,path,TESLA_HOME:'/fixture',FC_PAYLOAD_FILE:'/fixture/fc_payload.json',
    FC_PAYLOAD_B64:Buffer.from('{"default":true}').toString('base64'),fcPayloadBuf:null,
    runSh:async command=>command.includes('.local')?{ok:true,out:active}:{ok:false,out:''},
    getDV:async()=>'N/A',buildFcPayloadBuf:()=>{}};
  vm.runInNewContext(snippet,ctx);
  await vm.runInNewContext('reloadFcPayloadFromDisk()',ctx);
  assert.equal(ctx.fcPayloadBuf.toString(),active);
  ctx.runSh=async()=>({ok:true,out:'{"home":true}'});
  await vm.runInNewContext('reloadFcPayloadFromDisk()',ctx);
  assert.equal(ctx.fcPayloadBuf.toString(),'{"home":true}');

  const scripts=path.join(run,'scripts');
  const kit=path.join(testDir,'tailscale-kit/bin');
  await fs.mkdir(scripts,{recursive:true});
  await fs.mkdir(kit,{recursive:true});
  const legacy = {
    'scripts/xpin_register.sh': [path.join(scripts,'xpin_register.sh'),'legacy helper placeholder'],
    'tailscale-kit/bin/stage-bins.sh': [path.join(kit,'stage-bins.sh'),'old stage'],
    'tailscale-kit/bin/start-tailscaled.sh': [path.join(kit,'start-tailscaled.sh'),'old launcher'],
  };
  for (const [file,content] of Object.values(legacy)) await fs.writeFile(file,content);
  const external=path.join(testDir,'xpin_register.sh');
  await fs.writeFile(external,'third-party untouched');
  const old={files:Object.fromEntries(Object.entries(legacy).map(([name,[,content]])=>[name,sha(content)]))};
  const next={files:Object.fromEntries([...Object.keys(legacy),'tailscale-kit/bin/service-control.sh'].map(name=>[name,sha('new:'+name)]))};
  const updates=await planLegacyCompatibility({base,run,old,next,resident:101});
  assert.equal(updates.length,4);
  assert(!updates.some(update=>update.target===external));
  await fs.writeFile(path.join(kit,'stage-bins.sh'),'unknown third-party file');
  await assert.rejects(planLegacyCompatibility({base,run,old,next,resident:101}),/保留未知来源脚本/);
  assert.equal(await fs.readFile(path.join(kit,'stage-bins.sh'),'utf8'),'unknown third-party file');
  await fs.writeFile(path.join(run,'network-owner.pid'),'101\n');
  assert.deepEqual(await planLegacyCompatibility({base,run,old,next,resident:101}),[]);
  assert.equal(await fs.readFile(external,'utf8'),'third-party untouched');
  console.log('PASS crash recovery across directory/runtime switches and commit, FC override precedence, legacy ownership gates');
} finally { await fs.rm(testDir,{recursive:true,force:true}); }
