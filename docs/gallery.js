'use strict';
const items = [
  ['hybrid-day','控制总览','融合版 · 日间'],
  ['hybrid-night','控制总览','融合版 · 夜间'],
  ['split-day','控制总览','分栏版 · 日间'],
  ['split-night','控制总览','分栏版 · 夜间'],
  ['ape-hybrid-day','FSD 与 APE','已下发 · 日间'],
  ['ape-split-night','FSD 与 APE','部分下发 · 夜间'],
  ['apple-quality','音乐设置','音质与无损'],
  ['apple-downloads','音乐设置','下载与离线'],
  ['apple-home-nav','音乐首页','Apple Music 顶栏'],
  ['spotify-home-nav','音乐首页','Spotify 顶栏'],
  ['spotify-home','音乐首页','Spotify 首页'],
  ['apple-player-aac','播放器','Apple Music · AAC'],
  ['spotify-player-ogg','播放器','Spotify · OGG'],
  ['apple-player-flac','播放器','Apple Music · FLAC']
].map(([id,group,name])=>({id,group,title:group+' / '+name,url:'screenshots/'+id+'.png'}));
const $=id=>document.getElementById(id);
const viewer=document.querySelector('dialog'), stage=$('stage'), photo=$('photo');
const pointers=new Map();
let index=0, zoom=1, dx=0, dy=0, gesture=null, lastTap=null;
const clamp=(v,limit)=>Math.max(-limit,Math.min(limit,v));
function draw(){
  dx=clamp(dx,Math.max(0,(photo.width*zoom-stage.clientWidth)/2));
  dy=clamp(dy,Math.max(0,(photo.height*zoom-stage.clientHeight)/2));
  photo.style.transform='translate(-50%,-50%) translate('+dx+'px,'+dy+'px) scale('+zoom+')';
  photo.classList.toggle('enlarged',zoom>1);
  $('reset').textContent=Math.round(100*zoom)+'%';
  $('minus').disabled=zoom<=1;
  $('plus').disabled=zoom>=6;
}
function fit(){
  if(!viewer.open || !photo.naturalWidth)return;
  const ratio=Math.min(1,(stage.clientWidth-16)/photo.naturalWidth,(stage.clientHeight-16)/photo.naturalHeight);
  photo.width=Math.round(photo.naturalWidth*ratio);
  photo.height=Math.round(photo.naturalHeight*ratio);
  zoom=1;dx=dy=0;draw();
}
function scale(value,x=0,y=0){
  const next=Math.max(1,Math.min(6,value));
  dx=x+(dx-x)*next/zoom;
  dy=y+(dy-y)*next/zoom;
  zoom=next;
  draw();
}
function render(){
  pointers.clear();gesture=lastTap=null;
  const i=items.findIndex(item=>item.id===location.hash.slice(1));
  if(i<0){
    viewer.close();
    document.title='界面画廊 · TeslaLab';
    return;
  }
  index=i;
  const item=items[i];
  $('title').textContent=item.title;
  document.title=item.title+' · TeslaLab';
  $('count').textContent=(i+1)+' / '+items.length;
  $('raw').href=item.url;
  $('popup').href=location.href;
  $('error').hidden=true;
  if(!viewer.open)viewer.showModal();
  photo.hidden=true;
  photo.alt=item.title;
  photo.src=item.url;
}
photo.onload=()=>{photo.hidden=false;fit()};
photo.onerror=()=>{$('error').hidden=false};
function change(n){
  const item=items[(index+n+items.length)%items.length];
  history.replaceState(history.state,'','#'+item.id);
  render();
}
function closePhoto(){
  if(history.state?.fromGrid) history.back();
  else {
    history.replaceState(null,'',location.pathname+location.search);
    render();
    document.querySelector('#grid a[href="#'+items[index].id+'"]')?.focus({preventScroll:true});
  }
}
for(const item of items){
  const link=document.createElement('a'),image=new Image(),caption=document.createElement('strong');
  link.href='#'+item.id;
  link.dataset.group=item.group;
  image.alt='';image.src=item.url;
  caption.textContent=item.title;
  link.append(image,caption);
  link.onclick=e=>{
    if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    history.pushState({fromGrid:true},'',link.href);
    render();
  };
  $('grid').append(link);
}
for(const group of ['全部',...new Set(items.map(item=>item.group))]){
  const btn=document.createElement('button');
  btn.textContent=group;
  btn.setAttribute('aria-pressed',group==='全部');
  btn.onclick=()=>{
    for(const b of $('filters').children)b.setAttribute('aria-pressed',b===btn);
    for(const a of $('grid').children)a.hidden=group!=='全部' && group!==a.dataset.group;
  };
  $('filters').append(btn);
}
$('prev').onclick=()=>change(-1);
$('next').onclick=()=>change(1);
$('plus').onclick=()=>scale(zoom*1.4);
$('minus').onclick=()=>scale(zoom/1.4);
$('reset').onclick=fit;
$('close').onclick=closePhoto;
viewer.oncancel=e=>{e.preventDefault();closePhoto()};
document.addEventListener('keydown',e=>{
  if(!viewer.open||e.ctrlKey||e.metaKey||e.altKey)return;
  const actions={ArrowLeft:'prev',ArrowRight:'next','+':'plus','=':'plus','-':'minus','0':'reset'};
  if(actions[e.key]){e.preventDefault();$(actions[e.key]).click()}
});
function point(e){
  const r=stage.getBoundingClientRect();
  return {x:e.clientX-r.left-r.width/2,y:e.clientY-r.top-r.height/2};
}
stage.addEventListener('wheel',e=>{
  e.preventDefault();
  const p=point(e);
  scale(zoom*Math.exp(-e.deltaY*(e.deltaMode?0.07:0.002)),p.x,p.y);
},{passive:false});
function pair(){
  const [a,b]=pointers.values();
  return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
}
stage.onpointerdown=e=>{
  if(e.button!==0 || pointers.size>=2)return;
  stage.setPointerCapture(e.pointerId);
  const p=point(e);
  pointers.set(e.pointerId,p);
  gesture=pointers.size===2?{pair:pair()}:{start:p,dx,dy,photo:e.target===photo};
};
stage.onpointermove=e=>{
  if(!pointers.has(e.pointerId))return;
  const p=point(e);
  pointers.set(e.pointerId,p);
  if(pointers.size===2){
    const a=gesture.pair,b=pair();
    dx+=b.x-a.x;dy+=b.y-a.y;
    scale(zoom*b.d/a.d,b.x,b.y);
    gesture.pair=b;
  }else if(zoom>1){
    dx=gesture.dx+p.x-gesture.start.x;
    dy=gesture.dy+p.y-gesture.start.y;
    draw();
  }
};
function release(e){
  if(!pointers.delete(e.pointerId))return;
  if(pointers.size){
    gesture={start:[...pointers.values()][0],dx,dy,skip:true};
    lastTap=null;
    return;
  }
  if(e.type!=='pointerup'||gesture.skip)return;
  const p=point(e),x=p.x-gesture.start.x,y=p.y-gesture.start.y;
  if(zoom===1 && Math.abs(x)>48 && Math.abs(x)>1.5*Math.abs(y)){change(x<0?1:-1);return}
  if(Math.hypot(x,y)>8)return;
  if(!gesture.photo){closePhoto();return}
  if(e.pointerType==='mouse'||(lastTap && e.timeStamp-lastTap.t<320 && Math.hypot(p.x-lastTap.x,p.y-lastTap.y)<30)){
    scale(zoom>1?1:2,p.x,p.y);
    lastTap=null;
  }else lastTap={...p,t:e.timeStamp};
}
stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=release;
window.addEventListener('resize',fit);
window.addEventListener('hashchange',render);
render();
