function mountResources(summary){
  const panel=document.createElement('div');
  panel.className='resourcePanel';
  panel.innerHTML=`<div class="resourceTop"><strong>资源监控</strong><small id="resourceStamp">展开时更新 · 进程 RSS</small></div>
    <div class="resourceGrid"></div>
    <div id="tlNetwork" style="white-space:pre-line;overflow-wrap:anywhere;font-size:14px"></div>
    <div class="resourceSettings">
      <label>后台清理 <select id="tlDelay" class="inp"><option value="0">关闭</option><option value="30">30 秒</option><option value="60">60 秒</option><option value="180">3 分钟</option><option value="300">5 分钟</option></select></label>
      <label><input type="checkbox" id="tlPressure"> 可用内存低于 512 MB 时提前清理</label>
    </div>
    <small>仅清理本页可重建的列表和监控数据，保留操作记录、表单及其他应用。浏览器和视频进程按名称合计，可能含共享内存。</small>
    <div id="tlPrefMsg" role="status"></div><div id="tlLastTrim" role="status"></div>`;
  summary.append(panel);
  const get=id=>panel.querySelector('#'+id),delay=get('tlDelay'),pressure=get('tlPressure');
  const grid=panel.querySelector('.resourceGrid');
  const load=(k,d)=>{try{return localStorage.getItem(k)??d}catch{return d}};
  const save=(k,v)=>{try{localStorage.setItem(k,v)}catch{}};
  delay.value=load('tl_delay','60');if(!delay.value)delay.value='60';
  pressure.checked=load('tl_pressure','1')==='1';
  pressure.disabled=delay.value==='0';
  function history(){
    let rows=[];
    try{rows=JSON.parse(load('tl_trim','[]'));}catch{}
    return Array.isArray(rows)?rows.slice(0,5):[];
  }
  const showLast=()=>get('tlLastTrim').textContent=[load('tl_background','')?'上次后台 '+load('tl_background','')+' 秒':'',...history()].filter(Boolean).join(' · ');
  showLast();
  let saved={delaySec:Number(delay.value),pressure:pressure.checked},loaded=false;
  async function syncPref(write){
    delay.disabled=pressure.disabled=true;
    const msg=get('tlPrefMsg');
    try{
      const choice={delaySec:Number(delay.value),pressure:pressure.checked};
      let r=await api('/api/bg_reclaim',write?choice:undefined);
      if(!write&&r.ok&&r.configured===false&&load('tl_delay',load('tl_pressure',null))!==null)
        r=await api('/api/bg_reclaim',choice);
      if(!r.ok||![0,30,60,180,300].includes(r.delaySec)||typeof r.pressure!=='boolean')throw Error();
      saved={delaySec:r.delaySec,pressure:r.pressure};loaded=true;
      save('tl_delay',String(saved.delaySec));save('tl_pressure',saved.pressure?'1':'0');
      msg.textContent='';
    }catch{msg.textContent=write?'保存失败，已恢复原设置':'读取设置失败，本页暂停清理，请刷新重试'}
    delay.value=String(saved.delaySec);pressure.checked=saved.pressure;
    delay.disabled=false;pressure.disabled=!saved.delaySec;
    if(document.hidden&&loaded){clearTimeout(timer);hiddenSince=null;visibility()}
  }
  delay.onchange=pressure.onchange=()=>syncPref(true);
  syncPref(false);
  async function diagnostics(){
    const el=get('tlNetwork');
    try{
      const d=await api('/api/wifi/diagnostics'),t=d.totals;
      const label={manual:'手动关闭记录',policy:'非驻车策略关闭',bad:'联网检测失败',ok:'联网检测通过'};
      const clock=ms=>new Date(ms+28800000).toISOString().slice(11,19);
      const flag=x=>['1','true'].includes(x)?'开':['0','false'].includes(x)?'关':'未知';
      el.textContent=[
        'Wi-Fi '+flag(d.wifiEnabled)+' · 用户选择 '+flag(d.wifiUserSelectedEnabled)+' · '+(d.wifiSsid||'无网络名')+' '+(d.wifiState||'')+' · STA '+(d.radio.sta||'—')+' · 热点 '+flag(d.sapEnabled)+' SAP '+(d.radio.sap||'—'),
        d.lastCheck?clock(d.lastCheck.at)+' '+label[d.lastCheck.type]:'暂无联网检测记录',
        '今日日志样本（北京时间，最近两段） · 检测失败 '+t.bad+' · 手动关闭 '+t.manual+' · 策略关闭 '+t.policy,
        ...d.events.map(e=>clock(e.at)+' '+label[e.type]+(e.recovery==null?' · 未见后续通过':' · '+e.recovery+' 秒后检测通过'))
      ].join('\n');
    }catch{el.textContent='Wi-Fi 诊断暂不可用'}
  }
  let free=null,system='—',hiddenSince=null,timer,trimmed=false,busy=false,last= -Infinity,sampled=-Infinity;
  const mb=v=>Number.isFinite(v)?v+' MB':'—';
  function trim(){
    if(!document.hidden || trimmed || !loaded || !saved.delaySec)return;
    trimmed=true;
    for(const id of ['fcHistBody','capFilesBody']){
      const el=document.getElementById(id);
      el.replaceChildren();delete el.dataset.signature;
    }
    grid.replaceChildren();last=-Infinity;
    const row=new Date().toLocaleTimeString()+' 清理页面缓存';
    save('tl_trim',JSON.stringify([row,...history()].slice(0,5)));showLast();
  }
  function visibility(){
    if(document.hidden){
      if(hiddenSince!==null)return;
      hiddenSince=performance.now();trimmed=false;
      if(!loaded || !saved.delaySec)return;
      if(saved.pressure && performance.now()-sampled<15000 && free!=null && free<512)trim();
      else timer=setTimeout(trim,saved.delaySec*1000);
    }else{
      clearTimeout(timer);
      if(hiddenSince!=null){save('tl_background',String(Math.round((performance.now()-hiddenSince)/1000)));showLast()}
      hiddenSince=null;last=-Infinity;update();
    }
  }
  document.addEventListener('visibilitychange',visibility);
  async function update(){
    if(!summary.open||document.hidden||busy||!summary.closest('.page.active')||performance.now()-last<12000)return;
    busy=true;last=performance.now();diagnostics();
    try{
      const d=await api('/api/resources');
      if(!d.ok)throw Error();
      if(document.hidden||!summary.open)return;
      const rows=[
        ['系统内存',system,'可用 '+mb(free)],
        ['TeslaLab',mb(d.node),'JS 堆 '+mb(d.heap)],
        ['Gemini Proxy',mb(d.proxy),'连接 '+(d.connections??'—')],
        ['音乐桥',mb(d.bridge),'下载 '+(d.active??'—')+' · 排队 '+(d.waiting??'—')],
        ['Chromium',mb(d.chrome),'浏览器进程合计'],
        ['CarPlay',mb(d.car),d.car?'运行中':'未检测到'],
        ['远程控屏',mb(d.video),d.streaming?d.profile+' · '+(d.fps??'—')+' fps · '+(d.kbps??'—')+' kbps':d.profile?'等待连接':'未检测到']
      ];
      grid.replaceChildren(...rows.map(row=>{
        const cell=document.createElement('div');
        row.forEach((text,i)=>{const n=document.createElement(['span','strong','small'][i]);n.textContent=text;cell.append(n)});
        return cell;
      }));
      get('resourceStamp').textContent='进程 RSS · '+new Date().toLocaleTimeString();
    }catch{get('resourceStamp').textContent='未能更新 · 保留上次读数'}
    finally{busy=false}
  }
  summary.addEventListener('toggle',()=>{if(summary.open){last=-Infinity;update()}});
  return sys=>{
    if(sys.mem_tot>0 && Number.isFinite(sys.mem_used)){sampled=performance.now();free=Math.max(0,sys.mem_tot-sys.mem_used);system=sys.mem_used+' / '+sys.mem_tot+' MB · '+Math.round(sys.mem_used*100/sys.mem_tot)+'%'}
    update();
  };
}
