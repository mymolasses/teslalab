  const VOICE_CFG_DIR = path.join(TESLA_HOME, '.cockpit');
  const VOICE_CFG_PATH = path.join(VOICE_CFG_DIR, 'voice_config.json');
  const DEFAULT_VOICE_CFG = {
    mode: 'doubao',
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com',
    liveModel: 'gemini-3.1-flash-live-preview',
    textModel: 'gemini-2.5-flash',
    ttsModel: 'gemini-2.5-flash-preview-tts',
    voiceName: 'Kore',
    systemPrompt: '你是特斯拉车机语音助手，名叫 Grok。请用类似 xAI Grok 原生语音的说话风格与语调：自然随性、松弛有质感、略带一点聪明幽默和微哑磁性，像真实朋友在车里聊天一样，不要像播音腔或机械客服。全程使用标准、地道、自然流畅的中国大陆普通话发言，不要带外国口音或港台腔。回答简短口语化，适合行车时收听，不要使用 Markdown 或列表符号。',
  };
  const readVoiceCfg = async (strict=false) => {
    // Select a single document. Never resurrect an older preference over a damaged current one.
    for(const file of [VOICE_CFG_PATH,path.join(TESLA_HOME,'root-cockpit/voice_config.json'),'/run/cockpit/voice_config.json']){
      try {
        const r=await runSh(`if [ -f "${file}" ]; then cat "${file}"; else echo MISSING; fi`,4000);
        if(!r.ok)throw Error('read failed');
        if(r.out.trim()==='MISSING')continue;
        const cfg=JSON.parse(r.out);
        if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)||!['gemini','doubao'].includes(cfg.mode))throw Error('invalid voice preference');
        return {...DEFAULT_VOICE_CFG,...cfg};
      }catch{
        if(strict)throw Error('语音配置读取失败，保留原文件');
        break;
      }
    }
    return {...DEFAULT_VOICE_CFG,unconfigured:true};
  };
  const writeVoiceCfg = async (cfg) => {
    const {unconfigured,...persistable}=cfg;
    const b64 = Buffer.from(JSON.stringify(persistable, null, 2), 'utf8').toString('base64');
    const result = await runSh(`mkdir -p "${VOICE_CFG_DIR}" || exit 1
dest="${VOICE_CFG_PATH}"
tmp="$dest.tmp.$$"
umask 077
printf '%s' '${b64}' | base64 -d > "$tmp" && mv -f "$tmp" "$dest" && exit 0
rm -f "$tmp"
exit 1`, 4000);
    if (!result.ok) throw new Error('语音配置保存失败');
  };
  const getGeminiProxyStatus = async () => {
    try {
      return await new Promise((resolve) => {
        const req2 = http.get('http://127.0.0.1:18114/status', { timeout: 1500 }, (r2) => {
          const chunks = [];
          let total=0;
          r2.on('aborted', () => resolve({running:false}));
          r2.on('error', () => resolve({running:false}));
          r2.on('data', c=>{total+=c.length;if(total>131072){r2.destroy();resolve({running:false})}else chunks.push(c)});
          r2.on('end', () => {
            try {
              const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              resolve({ ...j, running: r2.statusCode === 200 && j.ok === true });
            } catch {
              resolve({ running: false });
            }
          });
        });
        req2.on('timeout', () => { req2.destroy(); resolve({ running: false }); });
        req2.on('error', () => resolve({ running: false }));
      });
    } catch {
      return { running: false };
    }
  };

  // Status refresh must not wait for the proxy. Explicit lifecycle checks still use a fresh response.
  let healthReading,healthPending=false;
  function proxyHealth(){
    const now=performance.now();
    const age=healthReading?now-healthReading.at:Infinity;
    if(!healthPending && (!healthReading || age<0 || age>=2000)){
      healthPending=true;
      getGeminiProxyStatus().then(ps=>{healthReading={running:ps.running,version:ps.version,at:performance.now()}})
        .finally(()=>{healthPending=false});
    }
    return healthReading && age>=0 && age<10000 ? healthReading.running : null;
  }
  const matchesProxy = (ps,cfg) => ps.running && compatibleVoice(ps) &&
    !!ps.hey_grok===!!cfg.heyGrok && (ps.caption_offset_ms||0)===(cfg.captionOffset||0) && ps.model === cfg.liveModel && ps.voice === cfg.voiceName && ps.system_prompt === cfg.systemPrompt && !!ps.has_api_key === !!cfg.apiKey;
  function compatibleVoice(ps){
    return ps.api_version != null ? ps.api_version===1 :
      ps.version===TESLALAB_VERSION || /^3[.]3[.]\d+$/.test(ps.version);
  }
  const syncGeminiProxyCfg = async (cfg) => {
    const proxyPatch = {
      listen_addr: '127.0.0.1:18113',
      admin_addr: '127.0.0.1:18114',
      cert_dir: '/run/gemini-proxy',
      base_ca_file: '/usr/share/tesla-certificates/combined/ServicesCAsPrd.pem',
      bundle_ca_out: '/tmp/car-assist/ServicesCAsPrd.pem',
      gemini_api_key: cfg.apiKey || '',
      gemini_model: cfg.liveModel || DEFAULT_VOICE_CFG.liveModel,
      hey_grok: !!cfg.heyGrok, caption_offset_ms: cfg.captionOffset||0,
      gemini_voice: cfg.voiceName || DEFAULT_VOICE_CFG.voiceName,
      system_prompt: cfg.systemPrompt || DEFAULT_VOICE_CFG.systemPrompt,
    };
    const b64 = Buffer.from(JSON.stringify(proxyPatch, null, 2), 'utf8').toString('base64');
    if (Buffer.byteLength(JSON.stringify(proxyPatch,null,2)) > 65536) throw new Error('代理配置超过 64 KiB');
    const previous=await runSh('cat /run/gemini-proxy/config.json 2>/dev/null',2500);
    const saved = await runSh(`set -e
mkdir -p /run/gemini-proxy
tmp="/run/gemini-proxy/config.json.tmp.$$"
trap 'rm -f "$tmp"' EXIT
umask 077
printf '%s' '${b64}' | base64 -d > "$tmp"
mv -f "$tmp" /run/gemini-proxy/config.json`,5000);
    if (!saved.ok) throw new Error('代理配置写入失败');
    const before = await getGeminiProxyStatus();
    if (!before.running) return {applied:false,proxyStatus:before};
    if (!compatibleVoice(before)) throw new Error('语音代理配置接口不兼容');
    if(previous.ok && previous.out.trim()===JSON.stringify(proxyPatch,null,2) && matchesProxy(before,cfg) && !proxyNeedsReload)
      return {applied:true,proxyStatus:before};
    proxyNeedsReload=true;
    const reload = await runSh(`curl -fsS -m 5 -X POST http://127.0.0.1:18114/reload -H 'Content-Type: application/json' --data-binary @/run/gemini-proxy/config.json`,6500);
    if (!reload.ok || JSON.parse(reload.out).ok !== true) throw new Error('代理重载失败');
    const proxyStatus = await getGeminiProxyStatus();
    if (!matchesProxy(proxyStatus,cfg)) throw new Error('代理重载后配置核验失败');
    proxyNeedsReload=false;
    return {applied:true,proxyStatus};
  };

// A previous controller may have saved the file but failed to notify the live proxy.
let proxyNeedsReload=true;
async function recordMode(mode){
  const r=await runSh(`mkdir -p /run/cockpit && echo ${mode} > /run/cockpit/voice_mode.tmp.$$ && mv -f /run/cockpit/voice_mode.tmp.$$ /run/cockpit/voice_mode`,3000);
  if(!r.ok)throw Error('语音状态写入失败');
}
const VOICE_RUNTIME_CHECK=`sv status /service/car-assist 2>/dev/null | grep -q '^run:' || exit 1
if test -f /run/car-assist.vars.gm && cmp -s /run/car-assist.vars.gm /etc/car-assist.vars && grep -q '^[[:space:]]*ENDPOINT="127\.0\.0\.1"' /etc/car-assist.vars && ! grep -q 'assistant-api\.' /etc/car-assist.vars; then echo gemini
elif grep -q ' /usr/bin/car-assist ' /proc/mounts 2>/dev/null && grep -q 'ASS_TYPE="doubao"' /etc/car-assist.vars && ! grep -q 'ASS_TYPE="grok"' /etc/car-assist.vars; then echo doubao
else exit 1; fi`;
async function runtimeVoice(){
  const r=await runSh(VOICE_RUNTIME_CHECK,2000);
  return r.ok && ['gemini','doubao'].includes(r.out) ? r.out : 'unknown';
}
async function applyProvider(mode){
  if(mode==='doubao'){
          const r = await runSh(`
    mkdir -p /run/cockpit
    umount -l /etc/car-assist.vars 2>/dev/null || true
    SP="${SCRIPTS_DIR}/patch_grok_doubao.sh"
    [ -f "$SP" ] || SP="${TESLA_HOME}/patch_grok_doubao.sh"
    if [ -f "$SP" ]; then /bin/sh "$SP" --apply || exit 1; else echo "patch_grok_doubao.sh not found"; exit 1; fi
    sv restart /service/car-assist || exit 1
    `, 20000);
    return r;
  }
        const r = await runSh(`
    mkdir -p /run/cockpit /run/gemini-proxy /tmp/car-assist

    sv stop /service/car-assist 2>/dev/null || true
    grep -q ' /usr/bin/car-assist ' /proc/mounts 2>/dev/null && umount -l /usr/bin/car-assist 2>/dev/null || true
    grep -q ' /etc/car-assist.vars ' /proc/mounts 2>/dev/null && umount -l /etc/car-assist.vars 2>/dev/null || true
    cp -f /etc/car-assist.vars /run/car-assist.vars.gm
    sed -i 's|^[[:space:]]*ENDPOINT=.*|    ENDPOINT="127.0.0.1"|; s|^[[:space:]]*CA_PATH=.*|    CA_PATH="/tmp/car-assist/ServicesCAsPrd.pem"|' /run/car-assist.vars.gm
    chmod 0644 /run/car-assist.vars.gm
    mount --bind /run/car-assist.vars.gm /etc/car-assist.vars || exit 1
    iptables -C CAR_ASSIST -o lo -p udp --dport 18113 -j ACCEPT 2>/dev/null || iptables -I CAR_ASSIST 1 -o lo -p udp --dport 18113 -j ACCEPT 2>/dev/null || true
    iptables -C CAR_ASSIST -o lo -p udp --sport 18113 -j ACCEPT 2>/dev/null || iptables -I CAR_ASSIST 1 -o lo -p udp --sport 18113 -j ACCEPT 2>/dev/null || true
    iptables -C CAR_ASSIST -i lo -p udp --sport 18113 -j ACCEPT 2>/dev/null || iptables -I CAR_ASSIST 1 -i lo -p udp --sport 18113 -j ACCEPT 2>/dev/null || true
    sv start /service/car-assist || exit 1
    echo "VOICE_MODE=gemini"
    `, 15000);

  return r;
}
async function changeVoice(previous,target,boot){
  const cfg={...previous,mode:target};
  let switched=false;
  const rollback=await runtimeVoice();
  try {
    if(target==='gemini'){
      if(!String(cfg.apiKey||'').trim())throw Error('请先配置 Gemini API Key');
      const loaded=await syncGeminiProxyCfg(cfg);
      // Supervisor owns the process. A temporary request expires if Node dies.
      if(!loaded.applied){
        const request=await runSh('date +%s > /run/cockpit/voice_request',2000);
        if(!request.ok)throw Error('代理启动请求失败');
        const until=Date.now()+12000;
        let ps;
        do{
          await new Promise(r=>setTimeout(r,350));
          ps=await getGeminiProxyStatus();
        }while(!ps.running&&Date.now()<until);
        if(!matchesProxy(ps,cfg)) throw Error('代理启动超时或版本不匹配');
        proxyNeedsReload=false;
      }
    }
    if(rollback===target && previous.mode===target && !previous.unconfigured){
      await recordMode(target);
      return {ok:true,mode:target,unchanged:true,proxyStatus:target==='gemini'?await getGeminiProxyStatus():undefined};
    }
    switched=true;
    const r=await applyProvider(target);
    if(!r.ok || await runtimeVoice()!==target)throw Error('语音服务未确认切换');
    const proxyStatus=target==='gemini'?await getGeminiProxyStatus():undefined;
    if(target==='gemini'&&!matchesProxy(proxyStatus,cfg))throw Error('代理配置未通过检查');
    await recordMode(target);
    if(!boot)await writeVoiceCfg(cfg);
    return {ok:true,mode:target,output:r.out,hasKey:!!cfg.apiKey,proxyStatus};
  }catch(e){
    if(switched){
      const restored=rollback!=='unknown' && await applyProvider(rollback).catch(()=>null);
      if(!restored?.ok || await runtimeVoice()!==rollback || (rollback==='gemini' && !matchesProxy(await getGeminiProxyStatus(),previous))){
        await recordMode('unknown');
        throw Error(e.message+'，回退未确认，请检查语音服务');
      }
      await recordMode(rollback);
    }
    throw e;
  }finally{
    await runSh('rm -f /run/cockpit/voice_request',2000);
  }
}
async function autoRestoreVoiceMode(){
  if(voiceBusy){setTimeout(autoRestoreVoiceMode,2000);return}
  voiceBusy=true;
  try{
    const cfg=await readVoiceCfg(true);
    if(cfg.unconfigured){await recordMode(await runtimeVoice());return}
    if(cfg.mode==='gemini')await changeVoice(cfg,cfg.mode,true);
    else if(await runtimeVoice()==='doubao')await recordMode('doubao');
    else await changeVoice(cfg,'doubao',true);
  }catch(e){console.warn('[voice] restore:',e.message)}
  finally{voiceBusy=false}
}
