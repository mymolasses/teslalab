const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({channel:'chrome'});
try {
 const p=await b.newPage({viewport:{width:375,height:760}});
 p.setDefaultTimeout(3500);
 const html=fs.readFileSync('deploy/index.html','utf8');
 assert(!/\b(?:confirm|prompt|alert)\s*\(/.test(html));
 await p.route('**/*',r=>new URL(r.request().url()).pathname==='/'?r.fulfill({contentType:'text/html',body:html}):r.fulfill({json:{ok:true}}));
 await p.goto('http://fixture.local/');
 for(const [action,want] of [['Escape',false],['#tlDismiss',false],['#tlAccept',true]]){
  await p.evaluate(()=>{window.answer=null;askTesla('<b>删除</b>').then(x=>window.answer=x)});
  assert.equal(await p.locator('#tlConfirmText').textContent(),'<b>删除</b>');
  assert(await p.locator('#tlDismiss').evaluate(e=>e===document.activeElement));
  if(action==='Escape')await p.keyboard.press(action);else await p.click(action);
  await p.waitForFunction(()=>window.answer!==null);
  assert.equal(await p.evaluate(()=>window.answer),want);
 }
 await p.evaluate(()=>openApeTriggerConfirm());
 await p.click('#apeConfirmNextBtn');assert.equal(await p.evaluate(()=>window._apeConfirmStep),2);
 await p.keyboard.press('Escape');assert.equal(await p.evaluate(()=>window._apeConfirmStep),0);
 console.log('PASS Tesla-style confirm, cancel, Escape, safe text and two-stage guard');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
