const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert/strict'),{Readable}=require('stream');
const code=fs.readFileSync('deploy/root-cockpit.mjs','utf8'),dir=fs.mkdtempSync(require('os').tmpdir()+'/tl-');
const dispatch=vm.runInNewContext(code.slice(code.indexOf('function readJSONBody(req)'),code.indexOf('const VALID_KEY'))+code.slice(code.indexOf('async function dispatch('),code.indexOf("  if (p === '/api/status') {"))+'};dispatch',{fs,path,Buffer,TESLA_HOME:dir});
async function call(body){
 const req=Readable.from([Buffer.from(JSON.stringify(body??null))]);req.method=body===undefined?'GET':'POST';
 let result;await dispatch(req,{writeHead(){},end(b){result=JSON.parse(b)}},null,'/api/bg_reclaim');return result;
}
(async()=>{
 try{
 assert.equal((await call()).configured,false);
 for(const v of [null,{delaySec:-1},{delaySec:60,pressure:0}])assert.equal((await call(v)).ok,false);
 assert.equal((await call({delaySec:0,pressure:false})).ok,true);
 fs.mkdirSync(path.join(dir,'.teslalab-page-cleanup.json.tmp'));
 assert.equal((await call({delaySec:30})).ok,false);
 assert.equal((await call()).delaySec,0);
 const parse=vm.runInNewContext(fs.readFileSync('src/components/network-diagnostics.js','utf8')+';networkEvents');
 const rows=['bad','bad','ok'].map((s,i)=>"2026-12-30_03:05:1"+(i*2)+".61051-0800 WLChecking to=x because='link is "+s+"'").join('\n');
 const r=parse(rows,Date.parse('2026-12-30T11:06:00Z'));
 assert.equal(r.totals.bad,2);assert.equal(r.events[1].recovery,4);assert.equal(r.events[0].recovery,2);
 console.log('PASS cleanup settings and network samples');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})();
