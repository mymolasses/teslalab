window._cpDpiTarget = 0;
window._cpDpiDirty = false;
function onCpDpiInput(v) {
  const n = parseInt(v, 10) || 132;
  window._cpDpiTarget = n;
  window._cpDpiDirty = true;
  const val = document.getElementById('cpDpiVal');
  if (val) val.textContent = n + ' DPI';
}
function setCpDpiPreset(n) {
  window._cpDpiTarget = n;
  window._cpDpiDirty = true;
  const rng = document.getElementById('cpDpiRange');
  const val = document.getElementById('cpDpiVal');
  if(rng)rng.value=String(n||132);
  if (val) val.textContent = n >= 70 ? (n + ' DPI') : '默认';
}
async function applyCarplayDpi(restart) {
  if(restart&&!await askTesla('重启 CarPlay 会中断连接并可能重载车机界面，请确认已停稳挂 P 挡。'))return;
  const dpi = Number(window._cpDpiTarget || 0);
  const btn = document.getElementById('cpDpiApplyBtn');
  if (btn) { btn.disabled = true; btn.textContent = restart ? '保存并重启中...' : '保存中...'; }
  toast(restart ? ('正在应用 CarPlay DPI=' + (dpi || '默认') + ' 并重启...') : '正在保存 CarPlay DPI...');
  try {
    const r = await api('/api/carplay/dpi', { dpi, restart });
    logAction('carplay dpi=' + (dpi || 'default') + ': ' + (r.ok ? 'OK' : (r.error || 'FAIL')) + '\n' + (r.output || ''));
    if (r.ok) {
      window._cpDpiDirty = false;
      toast(restart ? ('DPI=' + (dpi || '默认') + ' 已保存，CarPlay 已重启') : ('已保存 DPI=' + (dpi || '默认')));
    } else {
      toast('设置失败: ' + (r.error || ''));
    }
  } catch (e) {
    toast('请求异常: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '保存并重启 CarPlay'; }
    setTimeout(refreshStatus, 1200);
  }
}

async function saveBtAdapter(el) {
  const value=el.value;
  el.disabled=true;
  el.dataset.saving='1';
  try {
    const r=await api('/api/carplay/preference',{key:'bt_adapter',value});
    if(!r.ok) throw new Error(r.error||'保存失败');
    el.dataset.saved=value;
    toast('蓝牙控制器已保存，下次启动 CarPlay 时生效');
  } catch(e) {
    el.value=el.dataset.saved||'auto';
    toast('蓝牙设置失败，'+e.message);
  } finally {
    delete el.dataset.saving;
    el.disabled=false;
    refreshStatus(false);
  }
}

async function saveCarplayOption(el) {
  const key=el.id.slice(6), enabled=el.checked;
  window.cpOptionSaving=true;
  el.dataset.saving='1';
  const options=document.querySelectorAll('[id^="cpOpt_"]');
  options.forEach(opt=>opt.disabled=true);
  try {
    const result=await api('/api/carplay/preference',{key,enabled});
    if(!result.ok) throw new Error(result.error||'保存失败');
    toast(result.live?'已更新车速显示设置':'已保存，下次启动 CarPlay 时生效');
  } catch(e) {
    el.checked=!enabled;
    toast(e.message);
  } finally {
    delete el.dataset.saving;
    window.cpOptionSaving=false;
    options.forEach(opt=>opt.disabled=false);
    setTimeout(refreshStatus,500);
  }
}

async function carplayAction(action) {
  if(action==='start'&&!await askTesla('启动过程可能重载车机界面，请确认已停稳挂 P 挡。'))return;
  toast(action === 'start' ? '正在启动CarPlay...' : '正在停止CarPlay...');
  const r = await api('/api/carplay/' + action, {}).catch(e=>({ok:false,error:e.message}));
  logAction('carplay ' + action + ': ' + (r.ok ? 'OK' : r.error) + '\n' + (r.output || ''));
  toast(r.ok ? (action === 'start' ? 'CarPlay 已启动' : 'CarPlay 已停止') : ('操作失败: ' + (r.error || '')));
  setTimeout(refreshStatus, 1200);
}
