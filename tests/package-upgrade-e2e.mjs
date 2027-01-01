// Uses actual release archives while simulating GitHub, gear state and Linux supervision.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createServer as httpServer } from 'node:http';
import { createServer, createConnection } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

const exec = promisify(execFile);
const [legacyArchive, bootstrapArchive, targetArchivePath, scenario = 'failure', ...extra] = process.argv.slice(2);
const inputs = [legacyArchive, bootstrapArchive, targetArchivePath];
assert(inputs.every(Boolean) && !extra.length && ['failure','success'].includes(scenario),
  'usage: node tests/package-upgrade-e2e.mjs LEGACY BOOTSTRAP TARGET [failure|success]');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'teslalab-upgrade-e2e-'));
const links = [];
let service;
try {
  for (const [index, label] of ['legacy', 'bootstrap', 'target'].entries()) {
    const dir = path.join(root, label);
    await fs.mkdir(dir);
    await exec('tar', ['-xf', path.resolve(inputs[index]), '-C', dir]);
  }
  const legacy = path.join(root, 'legacy/deploy');
  const bootstrap = path.join(root, 'bootstrap/deploy');
  const target = path.join(root, 'target/deploy');
  const readManifest = directory => fs.readFile(path.join(directory, 'release.json'), 'utf8').then(JSON.parse);
  const [old, initial, next] = await Promise.all([legacy, bootstrap, target].map(readManifest));
  assert(['3.5.2','3.6.2'].includes(old.version),old.version);
  assert(['3.6.2','3.6.2-rc1','3.6.3-rc1','3.6.3-rc2'].includes(initial.version),initial.version);
  assert.equal(next.version, '3.6.3');
  const actualWorker = await import(pathToFileURL(path.join(bootstrap, 'package-upgrade.mjs')).href);
  const base = path.join(root, 'root-cockpit');
  const work = path.join(root, 'work');
  const run = path.join(root, 'run');
  const statusPath = path.join(run, 'package-upgrade.json');
  const job = path.join(run, 'package-upgrade.lock');
  await fs.cp(legacy, base, {recursive:true,preserveTimestamps:true});
  await fs.mkdir(path.join(run, 'scripts'), {recursive:true});
  await fs.copyFile(path.join(base,'root-cockpit.mjs'), path.join(run,'root-cockpit.mjs'));
  const legacyMigrations = initial.version === '3.6.3-rc2' ? [
    ['scripts/xpin_register.sh', path.join(run, 'scripts/xpin_register.sh')],
    ['tailscale-kit/bin/stage-bins.sh', path.join(root, 'tailscale-kit/bin/stage-bins.sh')],
    ['tailscale-kit/bin/start-tailscaled.sh', path.join(root, 'tailscale-kit/bin/start-tailscaled.sh')],
  ] : [];
  for (const [file, destination] of legacyMigrations) {
    await fs.mkdir(path.dirname(destination), {recursive: true});
    await fs.copyFile(path.join(legacy, file), destination);
  }
  const settings = new Map([
    [path.join(root,'fc_payload.json'), '{"custom_nav":true}'],
    [path.join(root,'voice_config.json'), '{"mode":"gemini"}'],
    [path.join(root,'authorized_keys'), 'simulated ssh public key'],
    [path.join(root,'sshd_config'), 'Port 2222'],
    [path.join(root,'tailscaled.state'), 'simulated tailscale enrollment'],
    [path.join(root,'xpin_libs.list'), 'third-party state'],
    [path.join(root,'xpin_register.sh'), '#!/bin/sh\nexit 99\n'],
    [path.join(base,'user-settings.json'), '{"theme":"dark"}'],
  ]);
  for (const [file,data] of settings) await fs.writeFile(file,data,{mode:0o600});
  const originalStats = new Map();
  for (const [file] of settings) originalStats.set(file,await fs.stat(file));

  for (const label of ['SSH','Tailscale']) {
    let accepts = 0;
    const server = createServer(socket => { accepts++; socket.pipe(socket); });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const client = createConnection(server.address().port,'127.0.0.1');
    await once(client,'connect');
    links.push({label,server,client,originalPort:client.localPort,accepts:()=>accepts});
  }
  async function checkLinks(stage) {
    for (const {label,client,originalPort,accepts} of links) {
      const payload = label + ':' + stage;
      const received = once(client,'data');
      client.write(payload);
      assert.equal(String((await received)[0]),payload);
      assert.equal(client.localPort,originalPort);
      assert.equal(accepts(),1);
    }
  }
  async function checkFiles() {
    for (const [file,data] of settings) {
      const stat = await fs.stat(file);
      assert.equal(await fs.readFile(file,'utf8'),data);
      assert.equal(stat.mode,originalStats.get(file).mode);
      assert.equal(stat.uid,originalStats.get(file).uid);
      if (!file.startsWith(base + '/')) assert.equal(stat.ino,originalStats.get(file).ino);
    }
  }
  await checkLinks('legacy');
  let active = old.build;
  let activatedTarget = false;
  const logs = [];
  const targetArchive = await fs.readFile(inputs[2]);
  const targetDigest = crypto.createHash('sha256').update(targetArchive).digest('hex');
  let worker;
  const scoped = {base,run,consolePid:async()=>810,reloadConsole:async()=>{
    active = (await readManifest(base)).build;
    logs.push('reload:'+active);
    if (active===next.build) activatedTarget=true;
    await checkLinks('reload:'+active);
  }};
  const platform = {
    base,run,work,statusPath,job,
    available:async()=>1024*1024,
    parked:async()=>{},
    supervisorPid:async()=>809,
    consolePid:scoped.consolePid,
    transportIdentities:async()=>links.map(item=>item.originalPort),
    verifyTransports:async ids=>assert.deepEqual(ids,links.map(item=>item.client.localPort)),
    download:async url=>{
      if (url.endsWith('/releases/latest')) return Buffer.from(JSON.stringify({
        tag_name:'v'+next.version,draft:false,prerelease:false,
        assets:[{name:'root-cockpit-deploy-'+next.version+'.tar.gz',state:'uploaded',
          size:targetArchive.length,digest:'sha256:'+targetDigest}],
      }));
      assert.match(url,/releases\/download\/v3\.6\.3\//);
      return targetArchive;
    },
    activatePackage:(names,_platform,updates)=>actualWorker.activatePackage(names,scoped,updates),
    recover:()=>scoped.reloadConsole(),
    healthy:async(build,legacyHealth=false)=>{
      logs.push('health:'+build);
      assert.equal(active,build);
      if (build===old.build) assert(legacyHealth,'bootstrap must probe legacy health');
      if (scenario==='failure' && build===next.build) throw Error('模拟注入：新版控制台健康检查失败');
    },
  };
  const shim=path.join(root,'command-shims');
  await fs.mkdir(shim);
  await fs.writeFile(path.join(shim,'node'),"#!/bin/sh\nprintf '%s\\n' \"$@\"\n",{mode:0o755});
  async function installLocally(source) {
    const installer=await fs.readFile(path.join(source,'install-cockpit.sh'),'utf8');
    assert.match(installer,/--bootstrap-upgrade[\s\S]*--bootstrap "\$SCRIPT_DIR"/);
    // Invoke the packaged entry point with a shim to avoid accessing actual vehicle paths.
    const entry=path.join(source,'.bootstrap-test.sh');
    await fs.writeFile(entry,installer.replace('/opt/tesla-wmpf/bin/node',path.join(shim,'missing')));
    let argv;
    try {
      const handoff=await exec('sh',[entry,'--bootstrap-upgrade'],{env:{...process.env,PATH:shim+':'+process.env.PATH}});
      argv=handoff.stdout.trim().split('\n');
      assert.deepEqual(argv,[path.join(source,'package-upgrade.mjs'),'--bootstrap',source]);
    } finally {
      await fs.rm(entry);
    }
    const localWorker = await import(pathToFileURL(argv[0]).href);
    await fs.mkdir(job);
    await localWorker.runPackageUpgrade(platform,{bootstrap:argv[2]});
    const status = JSON.parse(await fs.readFile(statusPath,'utf8'));
    assert.equal(status.phase,'succeeded',status.detail);
  }
  await installLocally(bootstrap);
  assert.equal((await readManifest(base)).build,initial.build);
  assert.equal(active,initial.build);
  assert.equal(JSON.parse(await fs.readFile(statusPath)).phase,'succeeded');
  await checkFiles();
  await checkLinks('bootstrap installed');
  for (const [file, destination] of legacyMigrations) {
    assert.deepEqual(await fs.readFile(destination), await fs.readFile(path.join(bootstrap, file)), file);
  }

  // Execute the bundled UI callback and HTTP handler, with actual local HTTP requests.
  const backend=await fs.readFile(path.join(run,'root-cockpit.mjs'),'utf8');
  const ui=await fs.readFile(path.join(base,'index.html'),'utf8');
  const apiStart=backend.indexOf("  if (p === '/api/package-upgrade') {");
  const apiEnd=backend.indexOf("  if (p === '/api/status')",apiStart);
  const scope={
    fs:fsSync,process,packageNonce:'fixture-nonce',
    spawn:(_binary,args)=>{
      assert.match(args[0],/package-upgrade[.]mjs$/);
      assert.deepEqual([...args.slice(1)],['--apply']);
      worker=actualWorker.runPackageUpgrade(platform);
      return {once(){},unref(){}};
    },
  };
  service=httpServer((req,res)=>route(req,res));
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  scope.PORT=service.address().port;
  const origin='http://127.0.0.1:'+scope.PORT;
  const route=vm.runInNewContext('(req,res)=>{const p=new URL(req.url,"http://127.0.0.1").pathname;'+
    backend.slice(apiStart,apiEnd).replace("const run = '/run/cockpit';",'const run = '+JSON.stringify(run)+';')+'}',
    {...scope,URL});
  const uiStart=ui.indexOf('async function packageUpgradeStatus()');
  const uiEnd=ui.indexOf("if (location.hostname === '127.0.0.1')",uiStart);
  const button={disabled:false,textContent:'升级'};
  const alerts=[];
  const queued=[];
  let uiReloads=0;
  const click=vm.runInNewContext('let packageUpgradePoll;'+ui.slice(uiStart,uiEnd)+';upgradeTeslaLab',{
    fetch:(url,options={})=>fetch(origin+url,{...options,headers:{...options.headers,...(options.method==='POST'?{Origin:origin}:{})}}),
    document:{getElementById:()=>button},askTesla:async()=>true,clearTimeout:()=>{},
    setTimeout:callback=>queued.push(callback),toast:async text=>alerts.push(text),
    sessionStorage:{getItem:()=>null,setItem:()=>{}},location:{reload:()=>uiReloads++},
  });
  await click();
  assert(worker,'click did not schedule upgrade');
  await worker;
  assert(activatedTarget,'candidate never reached activation');
  const status=JSON.parse(await fs.readFile(statusPath,'utf8'));
  const expectedPhase = scenario==='failure'?'rolled_back':'succeeded';
  assert.equal(status.phase,expectedPhase,status.detail);
  await queued.at(-1)?.();
  const upgraded = scenario==='failure'?initial:next;
  assert(alerts.some(item=>item.includes(scenario==='failure'?'已恢复原版本':'升级完成')),alerts.join('\n'));
  assert.equal(uiReloads,scenario==='success'?1:0);
  assert.equal((await readManifest(base)).build,upgraded.build);
  assert.equal(active,upgraded.build);
  const activeConsole = await fs.readFile(path.join(run,'root-cockpit.mjs'),'utf8');
  assert(activeConsole.includes("build: '"+upgraded.build+"'"));
  await checkFiles();
  await checkLinks('after '+expectedPhase);

  let manualRollback;
  if (scenario==='success') {
    const retained = work + '.previous';
    assert.equal((await readManifest(retained)).build,initial.build);
    const localSettings = path.join(base,'user-settings.json');
    const newSettings = '{"theme":"light","editedAfterUpgrade":true}';
    await fs.writeFile(localSettings,newSettings);
    settings.set(localSettings,newSettings);
    await installLocally(retained);
    assert.equal((await readManifest(base)).build,initial.build);
    assert.equal(active,initial.build);
    assert.equal((await readManifest(retained)).build,next.build);
    const runtimeConsole = await fs.readFile(path.join(run,'root-cockpit.mjs'),'utf8');
    assert(runtimeConsole.includes("build: '"+initial.build+"'"));
    await checkFiles();
    await checkLinks('after manual rollback');
    manualRollback={version:initial.version,build:active,preservedPostUpgradeSettings:true,retainedVersion:next.version};
  }
  console.log(JSON.stringify({baseline:old.version,bootstrap:initial.version,targetFixture:next.version,
    result:status.phase,reason:status.detail,activeAfterClick:{version:upgraded.version,build:upgraded.build},
    manualRollback,controls:logs,verifiedFiles:settings.size,
    tcpConnections:links.map(item=>({label:item.label,reconnects:item.accepts()-1}))},null,2));
} finally {
  service?.closeAllConnections();
  service?.close();
  for (const {client,server} of links) {client.destroy();server.close();}
  await fs.rm(root,{recursive:true,force:true});
}
