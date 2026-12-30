const assert=require('node:assert/strict'),s=require('fs').readFileSync('deploy/am-lossless/webapp/apple-lossless-ui.js','utf8');
const install=Function('return '+s.slice(s.indexOf('function installQueueStopGuard'),s.indexOf('function hookMusicKit()')))();
(async()=>{
let finish;const p=new Promise(r=>finish=r),mk={stop(o){assert.equal(this,mk);return o?.result||p}};
install(mk,20);let fn=mk.stop;install(mk,10);assert.equal(fn,mk.stop);assert.equal(mk.stop(),p);
assert.equal(await mk.stop({endReasonType:0,result:Promise.resolve(7)}),7);
await assert.rejects(mk.stop({endReasonType:0,result:Promise.reject(Error('original'))}),/original/);
await assert.rejects(mk.stop({endReasonType:0}),/timed out/);finish(); console.log('PASS stop guard');
})();
