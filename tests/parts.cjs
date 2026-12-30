const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),cp=require('node:child_process');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tl5-'));
let shell=fs.readFileSync('deploy/am-lossless/bridge/usb-http-handler.sh','utf8').replaceAll('/mnt/usb',temp);
if(process.platform==='darwin')shell=shell.replaceAll('stat -c "%s"','stat -f "%z"');
const js=fs.readFileSync('deploy/am-lossless/webapp/_am_wasm/am-wasm-player.js','utf8');
let writes=0,max=0,short=false;
async function mock(url,opts){
 let body=Buffer.from(opts.body||[]);max=Math.max(max,body.length);
 const head=Buffer.from('POST '+new URL(url).pathname+' HTTP/1.1\r\nContent-Length: '+body.length+'\r\n\r\n');
 if(short&&body.length)body=body.subarray(0,35);
 const r=cp.spawnSync('sh',['-c',shell],{input:Buffer.concat([head,body]),timeout:7000});
 assert.equal(r.status,0,r.stderr.toString());writes++;
 const [h,b]=r.stdout.toString().split('\r\n\r\n');
 return {ok:h.includes('200 OK'),json:async()=>JSON.parse(b)};
}
const writer=Function('fetch','return '+js.slice(js.indexOf('function usbWriter('),js.indexOf('/**',js.indexOf('function usbWriter('))))(mock);
(async()=>{
 const ctl=new AbortController(),h=Buffer.alloc(42,70),raw=Buffer.alloc(1024*1024,65);
 for(const file of ['测试 - Song.flac','example.atmos.m4a']){
  const dest=path.join(temp,'Music',file);
  const w=writer(file,ctl.signal);await w.write(Buffer.alloc(42));
  for(let i=0;i<8;i++)await w.write(raw);
  assert(!fs.existsSync(dest));
  const flac=file.endsWith('.flac');await w.finish(flac?h:null);await w.dispose();
  const buf=fs.readFileSync(dest);assert.equal(buf.length,8*raw.length+42);assert(buf.subarray(0,42).equals(flac?h:Buffer.alloc(42)));assert(buf.subarray(42).every(v=>v===65));
  const broken=writer(file,ctl.signal);short=true;await broken.write(raw);await assert.rejects(broken.finish(h),/short_write/);await broken.dispose();short=false;
  assert(fs.readFileSync(dest).equals(buf));
 }
 const abort=writer('abort.flac',ctl.signal);await abort.write(raw);await abort.write(raw);ctl.abort();await assert.rejects(abort.finish(h));await abort.dispose();
 assert.deepEqual(fs.readdirSync(path.join(temp,'Music','.tl-parts')),[]);
 assert(max<=2097152);console.log('PASS chunks, headers, short write, cancel, peak POST',max,writes);
})().finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
