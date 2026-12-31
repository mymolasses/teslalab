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
  if (val) val.textContent = n >= 80 ? (n + ' DPI') : '默认';
}
async function applyCarplayDpi(restart) {
  if(restart&&!confirm('重启 CarPlay 会中断连接并可能重载车机界面，请确认已停稳挂 P 挡。'))return;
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

async function toggleCarplaySpeedHud(enabled) {
  const on = !!enabled;
  const el = document.getElementById('cpSpeedHudToggle');
  if (el) el.disabled = true;
  toast(on ? '正在开启全屏车速 / AP 状态显示...' : '正在关闭全屏车速 / AP 状态显示...');
  try {
    const r = await api('/api/carplay/speed_hud', { enabled: on });
    logAction('carplay speed_hud=' + (on ? '1' : '0') + ': ' + (r.ok ? 'OK' : (r.error || 'FAIL')) + '\n' + (r.output || ''));
    if (r.ok) {
      toast(on ? '已开启全屏车速 / AP 状态显示（下次启动/重启 CarPlay 生效）' : '已关闭全屏车速 / AP 状态显示');
    } else {
      if (el) el.checked = !on;
      toast('设置失败: ' + (r.error || ''));
    }
  } catch (e) {
    if (el) el.checked = !on;
    toast('请求异常: ' + e.message);
  } finally {
    if (el) el.disabled = false;
    setTimeout(refreshStatus, 800);
  }
}

async function carplayAction(action) {
  if(action==='start'&&!confirm('启动过程可能重载车机界面，请确认已停稳挂 P 挡。'))return;
  toast(action === 'start' ? '正在启动无线 CarPlay...' : '正在停止无线 CarPlay...');
  const r = await api('/api/carplay/' + action, {}).catch(e=>({ok:false,error:e.message}));
  logAction('carplay ' + action + ': ' + (r.ok ? 'OK' : r.error) + '\n' + (r.output || ''));
  toast(r.ok ? (action === 'start' ? 'CarPlay 已启动' : 'CarPlay 已停止') : ('操作失败: ' + (r.error || '')));
  setTimeout(refreshStatus, 1200);
}
