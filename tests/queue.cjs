const assert=require('assert/strict'),fs=require('fs'),vm=require('vm');
let active=0,peak=0,finished=0;
const source=fs.readFileSync('deploy/am-lossless/bridge/am-lossless-bridge.mjs','utf8');
const code=source.split('// BEGIN download-queue')[1].split('async function runDownloadTask')[0];
const queue=vm.runInNewContext(code+';enqueueDownload',{path:require('path'),downloads:[],runDownloadTask:async()=>{peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,5));active--;finished++}});
const cfg={downloadDir:'/tmp'};
for(let i=0;i<12;i++){let t={adamId:i,fileName:i+'.flac'};assert.equal(queue(t,cfg),t);assert.equal(queue({...t},cfg),t)}
assert.equal(queue({adamId:13,fileName:'x.flac'},cfg),null);
assert.equal(queue({adamId:13,fileName:'1.flac'},cfg),null);
setTimeout(()=>{assert.equal(peak,2);assert.equal(finished,12);console.log('PASS bounded download pool, deduplication, conflicts')},250)
