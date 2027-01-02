const dashboard = (() => {
  const root=document.documentElement, byId=id=>document.getElementById(id);
  const pref=(k,d)=>{try{return localStorage.getItem(k)||d}catch{return d}};
  const save=(k,v)=>{try{localStorage.setItem(k,v)}catch{}};
  const paths=[
'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M3 10h18M4 13q7 0 7 9M20 13q-7 0-7 9M10 13h4',
'M3 6h5m4 0h9M3 18h10m4 0h4M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
'M2 12h5l3-9 4 18 3-9h5','M4 5l7 7-7 7m9 0h7','M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1',
'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11','M20 4v6h-6m-10 10v-6h6M4 10a8 8 0 0 1 15-3l1 3M4 14l1 3a8 8 0 0 0 15-3','M9 5l7 7-7 7','M3 10v4M7.5 6v12M12 2v20M16.5 7v10M21 10v4','M9 18V6l11-3v13M9 10l11-3M9 18a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0M20 16a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0',
'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M10 8l6 4-6 4z','M12 2l8 3v7q0 6-8 10-8-4-8-10V5zM8 12l3 3 5-6','M2 6h14v12H2zM16 10l6-3v10l-6-3','M9 15l6-6M10 6l2-2a5 5 0 0 1 7 7l-2 2M14 18l-2 2a5 5 0 0 1-7-7l2-2','M5 12h.1M12 12h.1M19 12h.1','M3 6h18M3 12h18M3 18h12','M5 6l7 6-7 6M13 18h6','M12 2v3M2 12h3M12 19v3M19 12h3M6 6l-2-2M18 18l2 2M18 6l2-2M6 18l-2 2M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0']
paths.push('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z');
const icon=(i,cl='')=>'<svg class="'+cl+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(i===15?3.5:1.8)+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[i]+'"/></svg>'
const art=(kind,color)=>'<svg class="art" viewBox="0 0 300 200" fill="none">'+(kind===1?
'<g transform="rotate(-17 165 100)"><path d="M20 35H340M10 160H330M60 -20V220M135 -20V220M253 -20V220M0 108H325M170 -40L310 196" stroke="#fff" stroke-width="6" opacity=".55"/><path d="M60 220V120Q60 108 72 108H123Q135 108 135 96V53Q135 35 151 35H260" stroke="#279d84" stroke-width="7"/><circle cx="253" cy="35" r="10" fill="#138578" stroke="#fff" stroke-width="4"/></g><circle cx="132" cy="114" r="36" fill="#168371" stroke="#f1fffa" stroke-width="5"/><path d="M132 91l18 40-18-8-18 8z" fill="white" transform="rotate(28 132 114)"/>':
Array.from({length:39},(_,i)=>{let x=i*7.6,h=(6+Math.abs(Math.sin(i*.39))*47+Math.sin(i*1.7)*8)*Math.sin(i/39*Math.PI);return '<path d="M'+x+' '+(100-h)+'v'+(h*2)+'" stroke="'+color+'" stroke-width="4.8" stroke-linecap="round" opacity="'+(.32+.65*Math.sin(i/39*Math.PI))+'"/>'}).join(''))+'</svg>'

  const modules=[
    ['fsd','FSD 与 APE',1],['gd','AI 语音',9],['cp','CarPlay（有线/无线）',11],['am','无损音频',10],
    ['fcp','防降级保护',12],['ru','地区与 Preload',2],['dc','行车记录仪',13],['toolbox','工程工具箱',19],
    ['sys','系统与服务',5],['cap','网络抓包',3],['qs','快捷终端',4],['ssh','SSH 与 VPN',14]
  ];
  const home=byId('page-overview'),bento=home.querySelector('.bento');
  const log=byId('actionLog').closest('.bento-card');
  const frame=document.createElement('div');
  frame.className='workspace';
  frame.innerHTML='<div class="launchers"></div><div class="modulePane"><div class="modulePaper" role="region" aria-label="模块详情"><div class="moduleTop"><strong></strong><button class="btn sm" id="closeModule">关闭</button></div><div class="picture"></div></div></div>';
  home.insertBefore(frame,bento);
  const list=frame.querySelector('.launchers'),pane=frame.querySelector('.modulePane'),paper=pane.firstElementChild;
  const picture=paper.querySelector('.picture');
  log.classList.add('recent');frame.after(log);paper.append(bento);
  const summary=document.createElement('details');
  summary.className='summary';
  summary.innerHTML='<summary>实时状态</summary>';
  home.prepend(summary);summary.append(home.querySelector('.kpi-strip'));
  const cards={},buttons={},groups=[];
  let selected='fsd';
  const compact=matchMedia('(max-width: 820px)');
  const inline=()=>root.dataset.layout==='split'&&!compact.matches;
  function artwork(key){
    if(key==='fsd')return '<svg class="art" aria-hidden="true" viewBox="0 0 300 200" fill="none" stroke="#8fd4ff" stroke-linecap="round"><path d="M26 208C80 102 256 110 173 -15M245 210C206 112 290 83 179 -15" stroke-width="9"/><path d="M142 210C158 106 271 100 177 -15" stroke="white" stroke-width="7" stroke-dasharray="23 19"/></svg>';
    if(key==='cp')return art(1,'');
    if(key==='am')return '<span class="record"></span>';
    if(key==='gd')return art(0,'currentColor');
    return '';
  }
  for(const name of ['常用功能','车辆与功能','系统与工具']){
    const group=document.createElement('section');
    group.innerHTML='<h2>'+name+'</h2><div class="groupRows"></div>';
    groups.push(group.lastElementChild);list.append(group);
  }
  modules.forEach(([key,name,n])=>{
    const badge=byId('ov-'+key+'-badge');
    if(badge){
      cards[key]=badge.closest('.bento-card');
      const source=byId('ov-'+key+'-desc');
      // Keep the existing status producer intact and render dense fields as rows.
      if(['gd','am','cp','dc','fsd','fcp','ru','cap','qs','ssh'].includes(key)){
        const fields=document.createElement('div');
        fields.className='moduleFields';
        source.after(fields);
        let previous;
        const updateFields=()=>{
          const raw=source.textContent;
          if(raw===previous)return;
          previous=raw;
          const values=raw.split(' | ');
          source.hidden=values.length>1;
          fields.textContent='';
          if(!source.hidden)return;
          for(const field of values){
            const line=document.createElement('div');
            const pos=field.indexOf(':');
            if(pos>0){
              const name=document.createElement('span');
              name.textContent=field.slice(0,pos);
              line.append(name);
            }
            const val=document.createElement('b');
            val.textContent=field.slice(pos+1).trim();
            line.append(val);fields.append(line);
          }
        };
        updateFields();
        new MutationObserver(updateFields).observe(source,{childList:true,characterData:true,subtree:true});
      }
    }
    const button=document.createElement('button');
    button.type='button';button.dataset.key=key;
    const favorite=['gd','am','cp','fsd'].includes(key);
    button.className='launch'+(favorite?' favorite':'');
    button.innerHTML=artwork(key)+'<span class="moduleIcon">'+icon(n)+'</span><span class="moduleName">'+name+'</span><span class="moduleState"></span>'+icon(8,'arrow');
    const value=button.querySelector('.moduleState');
    if(badge){
      const sync=()=>{
        const full=badge.textContent.trim();
        const parts=full.split(' · ');
        const text=key==='am' && parts.length===2
          ? (parts[1]==='服务就绪' && parts[0]!=='媒体库已加载' ? parts[0] : parts[1])
          : full;
        if(value.textContent!==text)value.textContent=text;
        if(button.title!==name+' · '+full)button.title=name+' · '+full;
        button.classList.toggle('live',badge.classList.contains('on'));
        const state=picture.querySelector('.pictureState');
        if(selected===key&&state&&state.textContent!==full)state.textContent=full;
      };
      sync();new MutationObserver(sync).observe(badge,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
    }else value.textContent=key==='toolbox'?'车辆调试':'服务列表';
    const page={sys:'services',toolbox:'toolbox'}[key];
    button.onclick=()=>page?switchPage(page):select(key,true);
    buttons[key]=button;
    groups[favorite?0:['fcp','ru','dc','toolbox'].includes(key)?1:2].append(button);
  });
  function select(key,open){
    if(key!=='ssh'&&typeof hideTsQr==='function')hideTsQr();
    selected=key;
    const [,name,i]=modules.find(m=>m[0]===key);
    for(const k in cards){
      cards[k].classList.toggle('shown',k===key);
      buttons[k].setAttribute('aria-pressed',String(k===key));
    }
    paper.querySelector('strong').textContent=name;
    picture.dataset.key=key;
    picture.innerHTML=artwork(key)+'<span class="moduleIcon">'+icon(i)+'</span><div class="pictureState"></div>';
    picture.querySelector('.pictureState').textContent=byId('ov-'+key+'-badge').textContent.trim();
    if(open&&!inline()){
      pane.classList.add('visible');
      byId('closeModule').focus({preventScroll:true});
    }
    paper.scrollTop=0;
  }
  function close(){
    if(typeof hideTsQr==='function')hideTsQr();
    if(pane.classList.contains('visible')){
      pane.classList.remove('visible');
      buttons[selected].focus({preventScroll:true});
    }
    byId('moreActions').open=false;
  }
  function layout(id){
    close();
    root.dataset.layout=id==='split'?'split':'hybrid';
    const brand=document.querySelector('.brand');
    brand.title=root.dataset.layout==='split'||compact.matches?'返回总览':'展开 / 收起导航';
    for(const b of document.querySelectorAll('[data-view]'))b.setAttribute('aria-pressed',String(b.dataset.view===root.dataset.layout));
    save('tl_layout',root.dataset.layout);
  }
  for(const b of document.querySelectorAll('[data-view]'))b.onclick=()=>layout(b.dataset.view);
  byId('closeModule').onclick=close;
  for(const [id,label] of Object.entries({gmApiKey:'API Key',gmBaseUrl:'服务地址',gmLiveModel:'实时语音模型',gmVoiceName:'音色',gmSystemPrompt:'系统提示词',gmTextModel:'文本模型',gmTtsModel:'语音合成模型'})){
    const input=byId(id);
    const caption=document.createElement('label');
    caption.className='paramName';caption.htmlFor=id;caption.textContent=label;
    if(id==='gmTextModel'||id==='gmTtsModel'){
      const field=document.createElement('div');
      field.className='modelField';
      input.before(field);
      field.append(caption,input);
    }else (input.closest('.btn-row')||input).before(caption);
  }
  byId('moreActions').querySelector('button').addEventListener('click',close);
  pane.onclick=e=>{if(e.target===pane)close()};
  compact.addListener(close);
  document.addEventListener('keydown',e=>{
    if(byId('tlConfirm')?.open || byId('apeConfirmModal')?.style.display==='flex') return;
    if(e.key==='Escape'){
      if(byId('slideDrawerMask').classList.contains('open'))closeSlideDrawer();
      else close();
    }
  });
  document.addEventListener('pointerdown',e=>{if(!byId('moreActions').contains(e.target))byId('moreActions').open=false});
  for(const node of document.querySelectorAll('.nav-item,.kpi-cell.clickable,.brand')){
    node.tabIndex=0;node.setAttribute('role','button');
    node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();node.click()}};
  }
  select('fsd',false);layout(pref('tl_layout','hybrid'));
  return {close,openFc:()=>select('fcp',true),resources:mountResources(summary)};
})();
