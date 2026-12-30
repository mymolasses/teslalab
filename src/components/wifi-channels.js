// Observe the OEM values. Never write radio settings or issue a channel switch.
const channelProbe = `
# BEGIN wifi-value
wifi_valid() {
    case "$1:$2" in
        wifiEnabled:*|sapEnabled:*|sapRecoveryInProgress:*)
            case "$2" in true|false|True|False|TRUE|FALSE|0|1) return 0;; esac ;;
        *)
            case "$2" in ''|0?*|*[!0-9]*|?????*) return 1;; esac
            [ "$2" -eq 0 ] && return 0
            if [ "$1" = wifiFrequency ]; then
                [ "$2" -eq 2484 ] || { [ "$2" -ge 2412 ] && [ "$2" -le 2472 ] && [ $(( ($2 - 2407) % 5 )) -eq 0 ]; } ||
                { [ "$2" -ge 5180 ] && [ "$2" -le 5885 ] && [ $(( $2 % 5 )) -eq 0 ]; }
                return $?
            fi
            [ "$2" -le 14 ] || { [ "$2" -ge 36 ] && [ "$2" -le 177 ]; }
            return $? ;;
    esac
    return 1
}
wifi_value() {
    val=
    if command -v timeout >/dev/null; then
        for _lv in /usr/bin/lv /usr/local/bin/lv; do
            [ -x "$_lv" ] || continue
            val=$(timeout 1 "$_lv" "LINK_$1" 2>/dev/null | head -n1 | tr -d '"\r ')
            if wifi_valid "$1" "$val"; then break; fi
        done
    fi
    if ! wifi_valid "$1" "$val"; then
        val=$(dbus-send --system --print-reply --reply-timeout=300 --dest=com.tesla.Debug /Debug com.tesla.Debug.get_data_value "string:LINK_$1" 2>/dev/null |
            awk -F'"' '/string /{print $2;exit}')
    fi
    if wifi_valid "$1" "$val"; then echo "$val" | tr A-Z a-z; fi
    return 0
}
# END wifi-value
for k in wifiEnabled wifiChannel wifiFrequency sapEnabled sapChannel sapRecoveryInProgress; do
  v=$(wifi_value "$k")
  if [ "$k" = sapEnabled ]; then ap_enabled=$v; fi
  if [ "$k" = sapChannel ] && { [ "$ap_enabled" = true ] || [ "$ap_enabled" = 1 ]; } && [ "\${v:-0}" = 0 ] && [ -x /usr/bin/hostapd-bridge ] && command -v timeout >/dev/null; then
    hb_ch=$(timeout 1 /usr/bin/hostapd-bridge status 2>/dev/null | awk -F= '/^channel=/{print $2; exit}' | tr -d '\r ')
    if wifi_valid sapChannel "$hb_ch" && [ "$hb_ch" != 0 ]; then v="$hb_ch"; fi
  fi
  if [ -n "$v" ]; then echo "$k=$v"; fi
done
exit 0`;
function assessChannels(output, previous, now) {
  const values=Object.fromEntries(output.trim().split('\n').map(line=>line.split('=')));
  const flag=v=>/^(1|true)$/i.test(v)?true:/^(0|false)$/i.test(v)?false:null;
  const channel=v=>Number.isInteger(v)&&((v>=1&&v<=14)||(v>=36&&v<=177))?v:null;
  const wifi=flag(values.wifiEnabled), ap=flag(values.sapEnabled);
  const f=Number(values.wifiFrequency);
  const byFreq=channel(f===2484?14:f>=2412&&f<=2472?(f-2407)/5:f>=5180&&f<=5885?(f-5000)/5:0);
  const reported=channel(Number(values.wifiChannel));
  const conflict=reported && byFreq && reported!==byFreq;
  const sta=wifi===true&&!conflict?(reported||byFreq):null;
  const sap=ap===true?channel(Number(values.sapChannel)):null;
  const state=wifi===false?'wifiOff':ap===false?'apOff':flag(values.sapRecoveryInProgress)?'recovering':
    !sta||!sap?'unknown':sta===sap?'same':'waiting';
  const samePair=previous && previous.sta===sta && previous.sap===sap &&
    ['waiting','different'].includes(previous.state) && now>=previous.at && now-previous.at<=24000;
  const since=state==='waiting'&&samePair?previous.since:now;
  return {sta,sap,frequency:sta&&byFreq?f:null,at:now,since,
    state:state==='waiting'&&now-since>=30000?'different':state};
}
let latestChannels;
function channelSnapshot(){
  const age=performance.now()-latestChannels?.at;
  return age>=0&&age<24000?latestChannels:{state:'unknown'};
}
async function observeChannels(){
  const started=performance.now();
  let output='';
  try {
    const r=await runSh(channelProbe,16000);
    if(r.ok)output=r.out;
  } catch {}
  const next=assessChannels(output,latestChannels,performance.now());
  if(next.state!==latestChannels?.state || next.sta!==latestChannels?.sta || next.sap!==latestChannels?.sap)
    console.info('[wifi-channels]',new Date().toISOString(),next.sta,next.sap,next.state);
  latestChannels=next;
  setTimeout(observeChannels,Math.max(1000,12000-(performance.now()-started))).unref();
}
