#!/bin/sh
# start_allplay.sh — 整机重启后一键恢复原生无线 CarPlay (AllPlay) 应用图标（支持上游 runit 托管升级）
set -e
exec 7>/run/allplay-transition.lock
flock -n 7 || { echo "CarPlay busy"; exit 1; }

SRC_DIR=""
for d in /home/tesla/root-cockpit/allplay /home/tesla/allplay-tesla; do
    if [ -f "${d}/restart_media.sh" ] && [ -f "${d}/bin/allplay-rootd" ]; then
        SRC_DIR="$d"
        break
    fi
done

[ -n "$SRC_DIR" ] || { echo "allplay-tesla source dir not found"; exit 1; }

# BEGIN wifi-start
# Give the OEM connection a short head start. No retry on missing D-Bus data.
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
wifi_start_wait() {
    case "$(wifi_value wifiEnabled)" in true|1) ;; *) return 0 ;; esac
    case "$(wifi_value sapEnabled)" in false|0) ;; *) return 0 ;; esac
    for attempt in 1 2 3; do
        case "$(wifi_value wifiChannel)" in 0) sleep 1 ;; *) break ;; esac
    done
}
wifi_start_wait
# END wifi-start

mkdir -p /tmp/allplay-tesla/bin /tmp/allplay-tesla/inject /tmp/allplay-tesla/apps/AllPlayView
# Atomic per-file sync (avoids ETXTBSY on running binaries and preserves phone-state)
NEED_XPIN=0
sync_dir() {
    src_d="$1"
    dst_d="$2"
    mode="$3"
    for f in "$src_d"/*; do
        [ -f "$f" ] || continue
        bn=$(basename "$f")
        if [ "$mode" = exec ] && [ -x "$dst_d/$bn" ] && cmp -s "$f" "$dst_d/$bn"; then continue; fi
        if [ "$mode" = plugin ] && [ -f "$dst_d/$bn" ] && cmp -s "$f" "$dst_d/$bn"; then
            if [ "$bn" != "libAllPlayView.so" ] || [ -x "$dst_d/$bn" ]; then continue; fi
        fi
        cp -f "$f" "$dst_d/${bn}.new"
        if [ "$mode" = "exec" ] || [ "$bn" = "libAllPlayView.so" ]; then
            chmod 0755 "$dst_d/${bn}.new"
            NEED_XPIN=1
        fi
        mv -f "$dst_d/${bn}.new" "$dst_d/${bn}"
    done
}
sync_dir "$SRC_DIR/bin" /tmp/allplay-tesla/bin exec
sync_dir "$SRC_DIR/inject" /tmp/allplay-tesla/inject exec
sync_dir "$SRC_DIR/apps/AllPlayView" /tmp/allplay-tesla/apps/AllPlayView plugin
if [ ! -x /tmp/allplay-tesla/restart_media.sh ] || ! cmp -s "$SRC_DIR/restart_media.sh" /tmp/allplay-tesla/restart_media.sh; then
    cp -f "$SRC_DIR/restart_media.sh" /tmp/allplay-tesla/restart_media.sh.new
    chmod 0755 /tmp/allplay-tesla/restart_media.sh.new
    mv -f /tmp/allplay-tesla/restart_media.sh.new /tmp/allplay-tesla/restart_media.sh
fi

if [ "$NEED_XPIN" = 1 ]; then
    if [ -x /run/cockpit/scripts/xpin_register.sh ]; then
        /bin/sh /run/cockpit/scripts/xpin_register.sh /tmp/allplay-tesla/bin/* /tmp/allplay-tesla/inject/* /tmp/allplay-tesla/apps/AllPlayView/libAllPlayView.so || true
    elif [ -x /home/tesla/xpin_register.sh ]; then
        /bin/sh /home/tesla/xpin_register.sh /tmp/allplay-tesla/bin/* /tmp/allplay-tesla/inject/* /tmp/allplay-tesla/apps/AllPlayView/libAllPlayView.so || true
    fi
fi

# BEGIN dpi projection
pref=/home/tesla/teslalab-carplay-dpi
phone=/tmp/allplay-tesla/phone-state/display_dpi
dpi=$(cat "$pref" 2>/dev/null || cat "$phone" 2>/dev/null || true)
case "$dpi" in
    7[0-9]|8[0-9]|9[0-9]|1[0-7][0-9]|180) ;;
    18[1-9]|19[0-9]|2[0-3][0-9]|240) dpi=180 ;;
    *) dpi=132 ;;
esac
export ALLPLAY_DISPLAY_DPI="$dpi"
mkdir -p "$(dirname "$phone")"
printf '%s\n' "$dpi" > "$phone.tmp.$$"
chown tesla:tesla "$phone.tmp.$$" 2>/dev/null || true
mv -f "$phone.tmp.$$" "$phone"
# END dpi projection
cp_pref() {
    value=$(cat "/home/tesla/teslalab-carplay-$1" 2>/dev/null || true)
    case "$value" in 0|1) printf '%s' "$value" ;; *) printf '%s' "$2" ;; esac
}
ALLPLAY_BT_ADAPTER=$(cat /home/tesla/teslalab-carplay-bt_adapter 2>/dev/null || true)
case "$ALLPLAY_BT_ADAPTER" in front|rear) ;; *) ALLPLAY_BT_ADAPTER=auto ;; esac
export ALLPLAY_BT_ADAPTER
ALLPLAY_WIRED=on
ALLPLAY_MEDIA_CARD=on
ALLPLAY_CARPLAY_HFP=keep
if [ "$(cp_pref wired 1)" = 0 ]; then ALLPLAY_WIRED=off; fi
if [ "$(cp_pref media_card 1)" = 0 ]; then ALLPLAY_MEDIA_CARD=off; fi
if [ "$(cp_pref hfp 0)" = 1 ]; then ALLPLAY_CARPLAY_HFP=auto; fi
export ALLPLAY_WIRED ALLPLAY_MEDIA_CARD ALLPLAY_CARPLAY_HFP
hud=/tmp/allplay-tesla/phone-state/speed_hud
hud_tmp=$(mktemp "$hud.XXXXXX")
cp_pref speed_hud 1 > "$hud_tmp"
chmod 0644 "$hud_tmp"
mv -f "$hud_tmp" "$hud"
/bin/sh /tmp/allplay-tesla/restart_media.sh
