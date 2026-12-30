const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const src=fs.readFileSync('src/components/wifi-channels.js','utf8');
const {assessChannels:read,channelProbe:probe}=vm.runInNewContext(src+';({assessChannels,channelProbe})');
const base={wifiEnabled:'true',sapEnabled:'1',wifiChannel:149,wifiFrequency:5745,sapChannel:44,sapRecoveryInProgress:0};
function sample(overrides={},prev=null,at=0){
 const fixture=Object.entries({...base,...overrides}).map(([key,val])=>key+'='+val).join('\n');
 return read(fixture,prev,at);
}
let s=sample();
assert.equal(s.state,'waiting');
for(const t of [12000,24000,36000])s=sample({},s,t);
assert.equal(s.state,'different');
assert.equal(sample({sapChannel:149},s,37000).state,'same');
assert.equal(sample({sapChannel:36},s,37000).state,'waiting');
assert.equal(sample({},s,57000).state,'different');
assert.equal(sample({},s,61000).state,'waiting');
let slow;
for (let t of [0,20300,40600,60900])slow=sample({},slow,t);
assert.equal(slow.state,'different');
assert.equal(sample({wifiEnabled:'0'}).state,'wifiOff');
assert.equal(sample({sapEnabled:'false'}).state,'apOff');
assert.equal(sample({sapRecoveryInProgress:1}).state,'recovering');
assert.equal(sample({wifiChannel:44}).state,'unknown');
assert.equal(sample({wifiChannel:0,wifiFrequency:2437}).sta,6);
assert.equal(read('',s,39000).state,'unknown');
assert.equal(sample({wifiChannel:0,wifiFrequency:0}).state,'unknown');
const wait=fs.readFileSync('deploy/scripts/start_allplay.sh','utf8').split('# BEGIN wifi-start\n')[1].split('# END wifi-start')[0];
assert(!/ToggleSap|set_data_value|chan_switch/.test(wait+probe));
const temp=fs.mkdtempSync(require('node:os').tmpdir()+'/channel-');
try{
 fs.writeFileSync(temp+'/dbus-send',`#!/bin/sh
for arg do
 case "$arg" in
 string:LINK_wifiEnabled) v=true ;;
 string:LINK_sapEnabled) v=$ap ;;
 string:LINK_wifiChannel) v=$sta ;;
 string:LINK_wifiFrequency) v=5745 ;;
 string:LINK_sapChannel) v=44 ;;
 string:LINK_sapRecoveryInProgress) exit 1 ;;
 esac
done
printf 'string "%s"\\n' "$v"
`,{mode:0o755});
 const shell=(script,sta,ap)=>execFileSync('sh',['-ec','sleep(){ echo tick; }\n'+script],{encoding:'utf8',env:{PATH:temp+':/bin:/usr/bin',sta,ap}});
 assert.equal(shell(wait,0,0),'tick\ntick\ntick\n');
 for(const pair of [[149,0],[0,1],['',0]])assert.equal(shell(wait,...pair),'');
 assert.equal(read(shell(probe,149,1),null,42).state,'waiting');
 fs.writeFileSync(temp+'/lv','#!/bin/sh\necho invalid\n',{mode:0o755});
 fs.writeFileSync(temp+'/timeout','#!/bin/sh\nshift; exec "$@"\n',{mode:0o755});
 assert.equal(read(shell(probe.replaceAll('/usr/bin/lv',temp+'/lv'),149,1),null,42).sta,149);
 fs.writeFileSync(temp+'/lv2','#!/bin/sh\ncase "$1" in LINK_sapChannel) echo 0;; LINK_wifiChannel) echo 149;; esac\n',{mode:0o755});
 fs.writeFileSync(temp+'/bridge','#!/bin/sh\necho channel=149\n',{mode:0o755});
 const both=probe.replaceAll('/usr/bin/lv',temp+'/lv').replaceAll('/usr/local/bin/lv',temp+'/lv2').replaceAll('/usr/bin/hostapd-bridge',temp+'/bridge');
 assert.equal(read(shell(both,44,1),null,42).state,'same');
 assert.equal(read(shell(both,44,0),null,42).state,'apOff');
}finally{fs.rmSync(temp,{recursive:true,force:true})}
console.log('PASS channel probe, stability, stale reset, startup timeout and bypass');
