const fs=require('fs'),path=require('path'),assert=require('assert/strict'),cp=require('child_process');
const d=fs.mkdtempSync('/tmp/tl-ret-'),day=86400,t=1800000000;
let s=fs.readFileSync('deploy/am-lossless/bridge/usb-http-handler.sh','utf8').replaceAll('/mnt/usb/Music',d);
if(process.platform==='darwin')s=s.replaceAll('stat -c "%s:%Y"','stat -f "%z:%m"').replaceAll(/flock (-w 20 9|-n 8|-u 9)/g,'true');
function run(op,days=0,body=''){
 const r=cp.spawnSync('sh',['-c',s.replace('now=$(date +%s)','now='+(t+days*day))],{input:'POST /__retention/'+op+' HTTP/1.1\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body,encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout.split('\r\n\r\n')[1]);
}
try{
 for(const name of ['a.flac','新.atmos.m4a','active.alac','replace.flac','a.ttml','.x.flac','x.part'])fs.writeFileSync(path.join(d,name),'sample');
 assert.equal(run('scan').tracked,4);
 assert(run('played',27,'新.atmos.m4a').ok);
 assert.equal(run('scan',30).removed,0);
 fs.writeFileSync(path.join(d,'replace.flac'),'replacement');
 assert(run('active',31,'active.alac').ok);assert.equal(run('scan',31).removed,1);
 assert(!fs.existsSync(path.join(d,'a.flac')));
 assert(!run('days',0,'-1').ok);
 assert(run('days',0,'0').ok);assert.equal(run('scan',90).removed,0);
 assert(run('days',0,'3').ok);assert.equal(run('scan',91,'active.alac').removed,2);
 assert(fs.existsSync(path.join(d,'a.ttml')));
 for(let j=0;j<64;j++)fs.writeFileSync(path.join(d,j+'.flac'),'x');assert(run('scan',92).tracked>=64);console.log('PASS retention, leases, batches');
}finally{fs.rmSync(d,{recursive:true})}
