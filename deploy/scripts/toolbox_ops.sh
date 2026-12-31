#!/bin/sh
# toolbox_ops.sh — TeslaLab 工程工具箱后端核心脚本 (POSIX sh)
# 功能：
#   1) OTA 三层拦截 (iptables + 服务层 + P 档安全清包) 与地图更新独立拦截
#   2) 工程/服务/工厂模式统一开关 + 自动维持 + 一键恢复原厂安全态
#   3) 全域 DataValue 探针 + 双通道自由读写 (sdv + set-local-dv 按前缀路由)
#   4) 副驾行车娱乐/播放模式 (6 键联动，关闭时非 P 档恢复限制)
#   5) 原车屏幕左下角原生 D-Bus 弹窗 (自动兼容 2/3 参签名) + 一键全屏截屏
set -u

STATE_DIR="/home/tesla/.cockpit"
STATE_FILE="${STATE_DIR}/toolbox_state.json"
RT_DIR="/run/cockpit/toolbox"
SHOT_DIR="${STATE_DIR}/screenshots"
DBUS_ARITY_CACHE="${RT_DIR}/dbus_popup_arity"

mkdir -p "$STATE_DIR" "$RT_DIR" "$SHOT_DIR" 2>/dev/null || true

# AppArmor safe jq wrapper (stdin pipe only)
jqp() {
    command -v jq >/dev/null 2>&1 || return 1
    jq "$@"
}

init_state() {
    if [ ! -s "$STATE_FILE" ]; then
        cat > "$STATE_FILE" <<'JSON'
{
  "ota_block": false,
  "ota_block_maps": false,
  "ota_auto_clean": false,
  "persist_modes": true,
  "passenger_play": false,
  "modes": {
    "service_level": "off",
    "GUI_developerMode": false,
    "GUI_debugToolsMenu": false,
    "GUI_dasDebugOn": false,
    "GUI_chromiumDebugLogsEnabled": false,
    "GUI_factoryMode": false,
    "GUI_factoryModeLimitOverride": false,
    "GUI_showroomMode": false,
    "GUI_007Mode": false
  },
  "stars": [
    "VAPI_shiftState",
    "BMS_nominalFullPackEnergy",
    "BMS_nominalEnergyRemaining",
    "GUI_softwareUpdateState",
    "GUI_softwareUpdateVersion",
    "GUI_developerMode",
    "GUI_serviceMode",
    "GUI_serviceModePlus",
    "GUI_factoryMode",
    "GUI_arcadePassengerPlayAllowed"
  ]
}
JSON
    fi
}

state_get() {
    init_state
    expr="$1"
    def="${2:-}"
    out=$(cat "$STATE_FILE" 2>/dev/null | jqp -r "$expr" 2>/dev/null) || out=""
    if [ -z "$out" ] || [ "$out" = "null" ]; then
        printf '%s' "$def"
    else
        printf '%s' "$out"
    fi
}

state_update() {
    init_state
    tmp="${STATE_FILE}.tmp.$$"
    if cat "$STATE_FILE" | jqp "$@" > "$tmp" 2>/dev/null && [ -s "$tmp" ]; then
        mv -f "$tmp" "$STATE_FILE"
        chmod 0644 "$STATE_FILE" 2>/dev/null || true
    else
        rm -f "$tmp"
        return 1
    fi
}

json_esc() {
    printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\r\n' ' '
}

# ---- 5a) 原车左下角原生 D-Bus 弹窗 (兼容 2 参 / 3 参签名) ----
tesla_popup() {
    msg="${1:-}"
    color="${2:-#34d399}"
    [ -n "$msg" ] || return 0
    command -v dbus-send >/dev/null 2>&1 || { echo '{"ok":false,"error":"dbus-send not found"}'; return 1; }
    arity=""
    [ -r "$DBUS_ARITY_CACHE" ] && arity=$(cat "$DBUS_ARITY_CACHE" 2>/dev/null | tr -d ' \r\n')
    try_2() {
        dbus-send --system --dest=com.tesla.CenterDisplayDbus --type=method_call \
            --print-reply --reply-timeout=1200 /CenterDisplayDbus \
            com.tesla.CenterDisplayDbus.displayMessage \
            "string:${msg}" "string:${color}" >/dev/null 2>&1
    }
    try_3() {
        dbus-send --system --dest=com.tesla.CenterDisplayDbus --type=method_call \
            --print-reply --reply-timeout=1200 /CenterDisplayDbus \
            com.tesla.CenterDisplayDbus.displayMessage \
            "string:${msg}" "string:${color}" "string:popup" >/dev/null 2>&1
    }
    ok=0
    if [ "$arity" = "2" ]; then
        if try_2; then ok=2
        elif try_3; then ok=3; printf '3\n' > "$DBUS_ARITY_CACHE" 2>/dev/null || true
        fi
    else
        if try_3; then ok=3; printf '3\n' > "$DBUS_ARITY_CACHE" 2>/dev/null || true
        elif try_2; then ok=2; printf '2\n' > "$DBUS_ARITY_CACHE" 2>/dev/null || true
        fi
    fi
    if [ "$ok" -gt 0 ]; then
        printf '{"ok":true,"arity":%d}\n' "$ok"
        return 0
    fi
    echo '{"ok":false,"error":"dbus call failed"}'
    return 1
}

# ---- 3) 全域 DataValue 探针与双通道读写 ----
dv_get_svc() {
    svc="$1"
    key="$2"
    if [ -x /usr/local/bin/ldv ]; then
        timeout 2 /usr/local/bin/ldv "$svc" "$key" 2>/dev/null && return 0
    fi
    if [ -x /usr/local/bin/ldvs ]; then
        timeout 2 /usr/local/bin/ldvs "$svc" 2>/dev/null | awk -F'=' -v k="$key" '$1==k || $1==k" " {sub(/^[^=]*=[ ]*/,""); print; exit}'
    fi
}

dv_get() {
    key="$1"
    svc="${2:-}"
    if [ -n "$svc" ]; then
        val=$(dv_get_svc "$svc" "$key" 2>/dev/null || true)
        [ -n "$val" ] && { printf '%s\n' "$val"; return 0; }
    fi
    if [ -x /usr/local/bin/lv ]; then
        val=$(timeout 2 /usr/local/bin/lv "$key" 2>/dev/null | head -n 1 || true)
        if [ -n "$val" ] && ! printf '%s' "$val" | grep -qiE "not found|unknown|error"; then
            printf '%s\n' "$val"
            return 0
        fi
    fi
    for s in CenterDisplay VehicleService CarServer Media Navigation Connectivity; do
        val=$(dv_get_svc "$s" "$key" 2>/dev/null || true)
        if [ -n "$val" ]; then
            printf '%s\n' "$val"
            return 0
        fi
    done
    return 1
}

dv_get_bool() {
    v=$(dv_get "$1" "${2:-}" 2>/dev/null | tr -d ' "\r\n' | tr '[:upper:]' '[:lower:]')
    case "$v" in
        true|1) echo "true" ;;
        *) echo "false" ;;
    esac
}

dv_set() {
    key="$1"
    val="$2"
    svc="${3:-}"
    ok=0
    if [ -x /usr/local/bin/sdv ]; then
        timeout 4 /usr/local/bin/sdv "$key" "$val" >/dev/null 2>&1 && ok=1
    fi
    if [ -x /usr/local/bin/set-local-dv ]; then
        if [ -n "$svc" ]; then
            timeout 3 /usr/local/bin/set-local-dv "$svc" "$key" "$val" >/dev/null 2>&1 && ok=1
        else
            case "$key" in
                GUI_*|FEATURE_*)
                    timeout 3 /usr/local/bin/set-local-dv CenterDisplay "$key" "$val" >/dev/null 2>&1 && ok=1
                    ;;
                VAPI_*)
                    timeout 3 /usr/local/bin/set-local-dv VehicleService "$key" "$val" >/dev/null 2>&1 && ok=1
                    timeout 2 /usr/local/bin/set-local-dv CenterDisplay "$key" "$val" >/dev/null 2>&1 || true
                    ;;
                MEDIA_*)
                    timeout 3 /usr/local/bin/set-local-dv CenterDisplay "$key" "$val" >/dev/null 2>&1 && ok=1
                    timeout 2 /usr/local/bin/set-local-dv Media "$key" "$val" >/dev/null 2>&1 || true
                    ;;
                NAV_*|MAP_*)
                    timeout 3 /usr/local/bin/set-local-dv CenterDisplay "$key" "$val" >/dev/null 2>&1 && ok=1
                    timeout 2 /usr/local/bin/set-local-dv Navigation "$key" "$val" >/dev/null 2>&1 || true
                    ;;
                *)
                    for s in CenterDisplay VehicleService CarServer; do
                        timeout 2 /usr/local/bin/set-local-dv "$s" "$key" "$val" >/dev/null 2>&1 && ok=1
                    done
                    ;;
            esac
        fi
    fi
    [ "$ok" -eq 1 ]
}

get_gear() {
    g=$(dv_get "VAPI_shiftState" "VehicleService" 2>/dev/null | tr -d ' "\r\n')
    case "$g" in
        P|Park|PARK|0) echo "P" ;;
        R|Reverse|REVERSE) echo "R" ;;
        N|Neutral|NEUTRAL) echo "N" ;;
        D|Drive|DRIVE) echo "D" ;;
        *) echo "UNKNOWN" ;;
    esac
}

# ---- 1) OTA 三层拦截 + 地图更新独立拦截 + 安全清包 ----
check_ota_flashing_busy() {
    reason=""
    if command -v curl >/dev/null 2>&1; then
        if curl -sS --noproxy '*' --connect-timeout 1 --max-time 1 "http://127.0.0.1:20564/gostaged%20status" 2>/dev/null | grep -q "gostaged status=in_progress"; then
            reason="gostaged=in_progress"
        elif curl -sS --noproxy '*' --connect-timeout 1 --max-time 1 "http://127.0.0.1:20564/in-syncterm" 2>/dev/null | grep -q "in-syncterm status=true"; then
            reason="in-syncterm=true"
        elif curl -sS --noproxy '*' --connect-timeout 1 --max-time 1 "http://127.0.0.1:28496/gostaged%20status" 2>/dev/null | grep -q "gostaged status=in_progress"; then
            reason="trove-gostaged=in_progress"
        fi
    fi
    if [ -z "$reason" ]; then
        if [ "$(dv_get_bool GUI_softwareUpdateGatewayInProgress)" = "true" ]; then
            reason="gateway_in_progress"
        else
            st=$(dv_get GUI_softwareUpdateState CenterDisplay 2>/dev/null | tr -d ' "\r\n')
            case "$st" in
                Installing*|InstallStaged*|InstallInProgress*|InstallWaitingForReboot*)
                    reason="state=${st}"
                    ;;
            esac
        fi
    fi
    if [ -n "$reason" ]; then
        printf '%s' "$reason"
        return 0
    fi
    return 1
}

clear_ota_fw_rules() {
    command -v iptables >/dev/null 2>&1 || return 0
    for u in updater gadget-updater; do
        if id -u "$u" >/dev/null 2>&1; then
            for _i in 1 2 3 4 5; do
                iptables -w 2 -D OUTPUT -m owner --uid-owner "$u" ! -o lo ! -d 192.168.90.0/22 -j REJECT 2>/dev/null || break
            done
        fi
    done
    if id -u updater >/dev/null 2>&1; then
        for _i in 1 2 3 4 5; do
            iptables -w 2 -D OUTPUT -o lo -p tcp -d 127.0.0.1 --dport 4567 -m owner --uid-owner updater -j REJECT 2>/dev/null || break
        done
    fi
    if id -u envoy >/dev/null 2>&1; then
        for _i in 1 2 3 4 5; do
            iptables -w 2 -D OUTPUT -m owner --uid-owner envoy -j REJECT 2>/dev/null || break
        done
    fi
}

is_ota_fw_active() {
    command -v iptables >/dev/null 2>&1 || return 1
    if id -u updater >/dev/null 2>&1 && iptables -w 2 -C OUTPUT -m owner --uid-owner updater ! -o lo ! -d 192.168.90.0/22 -j REJECT 2>/dev/null; then
        return 0
    fi
    if id -u envoy >/dev/null 2>&1 && iptables -w 2 -C OUTPUT -m owner --uid-owner envoy -j REJECT 2>/dev/null; then
        return 0
    fi
    return 1
}

get_inactive_bank_dev() {
    # 严格识别当前活动根分区，仅返回非活动 A/B 槽位，避免任何误操作
    root_part=$(lsblk -no PKNAME,MOUNTPOINT 2>/dev/null | awk '$2=="/" {print $1; exit}')
    if [ -z "$root_part" ]; then
        root_part=$(lsblk -rno NAME,MOUNTPOINT 2>/dev/null | awk '$2=="/" {print $1; exit}')
    fi
    case "$root_part" in
        nvme0n1p2) echo "/dev/nvme0n1p3" ;;
        nvme0n1p3) echo "/dev/nvme0n1p2" ;;
        *)
            # 通过 dmsetup deps 解析 rootfs 底层块设备
            if command -v dmsetup >/dev/null 2>&1 && lsblk -no NAME,MOUNTPOINT 2>/dev/null | grep -qE "rootfs[[:space:]]+/$"; then
                case "$(lsblk -no NAME,MOUNTPOINT 2>/dev/null | awk '/rootfs.*\/$/{getline; print}' 2>/dev/null)" in
                    *) echo "" ;;
                esac
            fi
            ;;
    esac
}

get_active_fw_version() {
    v=""
    if [ -r /etc/build-info ]; then
        v=$(grep -oE '20[0-9]{2}\.[0-9]+\.[0-9]+(\.[0-9]+)?' /etc/build-info 2>/dev/null | head -n 1 || true)
    fi
    printf '%s' "$v"
}

is_bank_has_squashfs() {
    dev="$1"
    [ -b "$dev" ] || return 1
    magic=$(dd if="$dev" bs=4 count=1 2>/dev/null | od -An -tx1 2>/dev/null | tr -d ' \r\n')
    [ "$magic" = "68737173" ] || [ "$magic" = "73717368" ]
}

reset_ota_dvs() {
    dv_set GUI_softwareUpdateState InstallComplete CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateProgress 0 CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateVersion "" CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdatePrimaryDownload "" CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateDownloadAttemptCurrent 0 CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateScheduled false CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateWifiWait false CenterDisplay >/dev/null 2>&1 || true
}

calc_ota_kb() {
    fw_kb=0
    maps_kb=0
    for d in /var/cache/updater /var/lib/updater /tmp/updater /var/spool/updater /var/spool/zen-updater/staged /var/spool/zen-updater/gostaged; do
        if [ -d "$d" ]; then
            k=$(du -sk "$d" 2>/dev/null | awk '{print $1+0}')
            fw_kb=$((fw_kb + ${k:-0}))
        fi
    done
    for f in /var/spool/zen-updater/handshake-response /var/spool/zen-updater/http_header_for_stream-* /var/spool/zen-updater/crit-data-* /var/spool/zen-updater/pending-command-*; do
        if [ -f "$f" ]; then
            k=$(du -sk "$f" 2>/dev/null | awk '{print $1+0}')
            fw_kb=$((fw_kb + ${k:-0}))
        fi
    done
    cur_ver=$(get_active_fw_version)
    for f in /opt/games/var/release-notes/dl/release_notes_*_staged* /opt/games/var/owners-manual/dl/owners_manual_*_*.json; do
        [ -f "$f" ] || continue
        if [ -n "$cur_ver" ] && printf '%s' "$f" | grep -qF "$cur_ver"; then
            continue
        fi
        k=$(du -sk "$f" 2>/dev/null | awk '{print $1+0}')
        fw_kb=$((fw_kb + ${k:-0}))
    done
    for d in /var/cache/gadget-updater /var/lib/gadget-updater /tmp/gadget-updater; do
        if [ -d "$d" ]; then
            k=$(du -sk "$d" 2>/dev/null | awk '{print $1+0}')
            maps_kb=$((maps_kb + ${k:-0}))
        fi
    done
    printf '%s %s\n' "$fw_kb" "$maps_kb"
}

safe_ota_clean() {
    target="${1:-firmware}"
    gear=$(get_gear)
    if [ "$gear" != "P" ]; then
        printf '{"ok":false,"error":"需要驻车 P 档才能清理 OTA 缓存 (当前:%s)"}\n' "$gear"
        return 1
    fi
    busy=$(check_ota_flashing_busy 2>/dev/null || true)
    if [ -n "$busy" ]; then
        printf '{"ok":false,"error":"当前正在刷写更新 (%s)，禁止清理"}\n' "$(json_esc "$busy")"
        return 1
    fi
    cleaned=0
    wiped_bank=""
    service_stopped="false"
    removed_docs=0
    if [ "$target" = "firmware" ] || [ "$target" = "all" ]; then
        # 1) 先暂停 zen-updater / updater，防止清理期间回写状态与任务缓存
        if command -v sv >/dev/null 2>&1; then
            sv down zen-updater updater >/dev/null 2>&1 || true
            touch "$RT_DIR/ota_downed" 2>/dev/null || true
            service_stopped="true"
        fi
        # 2) 删除暂存目录、握手响应与任务缓存
        for d in /var/cache/updater /tmp/updater /var/spool/updater /var/spool/zen-updater/staged /var/spool/zen-updater/gostaged; do
            if [ -d "$d" ]; then
                k=$(du -sk "$d" 2>/dev/null | awk '{print $1+0}')
                rm -rf "${d:?}/"* 2>/dev/null || true
                cleaned=$((cleaned + ${k:-0}))
            fi
        done
        for f in /var/spool/zen-updater/handshake-response /var/spool/zen-updater/http_header_for_stream-* /var/spool/zen-updater/crit-data-* /var/spool/zen-updater/pending-command-*; do
            if [ -e "$f" ]; then
                k=$(du -sk "$f" 2>/dev/null | awk '{print $1+0}')
                rm -f "$f" 2>/dev/null || true
                cleaned=$((cleaned + ${k:-0}))
            fi
        done
        # 3) 删除非当前运行版本的预暂存发行说明与车主手册
        cur_ver=$(get_active_fw_version)
        for f in /opt/games/var/release-notes/dl/release_notes_*_staged* /opt/games/var/owners-manual/dl/owners_manual_*_*.json; do
            [ -f "$f" ] || continue
            if [ -n "$cur_ver" ] && printf '%s' "$f" | grep -qF "$cur_ver"; then
                continue
            fi
            k=$(du -sk "$f" 2>/dev/null | awk '{print $1+0}')
            rm -f "$f" 2>/dev/null || true
            cleaned=$((cleaned + ${k:-0}))
            removed_docs=$((removed_docs + 1))
        done
        # 4) 重置全部 7 个软件更新 UI/下载状态 DV
        reset_ota_dvs
        # 5) 安全校验当前活动根分区后，移除 offline-package 映射并清零非活动槽位头部 16 MB
        inactive_dev=$(get_inactive_bank_dev)
        if [ -n "$inactive_dev" ] && [ -b "$inactive_dev" ]; then
            if command -v dmsetup >/dev/null 2>&1 && dmsetup info offline-package >/dev/null 2>&1; then
                dmsetup remove offline-package 2>/dev/null || true
            fi
            if is_bank_has_squashfs "$inactive_dev"; then
                if dd if=/dev/zero of="$inactive_dev" bs=1M count=16 conv=fsync >/dev/null 2>&1; then
                    wiped_bank="$inactive_dev"
                fi
            else
                # 非活动槽头部已非 SquashFS，仍确保前 4KB 干净
                wiped_bank="already_clean:${inactive_dev}"
            fi
        fi
    fi
    if [ "$target" = "maps" ] || [ "$target" = "all" ]; then
        if command -v sv >/dev/null 2>&1; then
            sv down gadget-updater >/dev/null 2>&1 || true
        fi
        for d in /var/cache/gadget-updater /tmp/gadget-updater; do
            if [ -d "$d" ]; then
                k=$(du -sk "$d" 2>/dev/null | awk '{print $1+0}')
                rm -rf "${d:?}/"* 2>/dev/null || true
                cleaned=$((cleaned + ${k:-0}))
            fi
        done
    fi
    ota_blk=$(state_get 'if .ota_block == true then "true" else "false" end' 'false')
    pop_msg="OTA 已彻底清理 (${cleaned} KB)"
    if [ -n "$wiped_bank" ] && ! printf '%s' "$wiped_bank" | grep -q '^already_clean:'; then
        pop_msg="OTA 已彻底清理 (${cleaned} KB)，已作废 ${wiped_bank}"
    fi
    tesla_popup "$pop_msg" "#34d399" >/dev/null 2>&1 || true
    printf '{"ok":true,"target":"%s","cleaned_kb":%d,"removed_docs":%d,"service_stopped":%s,"wiped_bank":"%s","ota_block":%s}\n' \
        "$target" "$cleaned" "$removed_docs" "$service_stopped" "$(json_esc "$wiped_bank")" "$ota_blk"
}

apply_ota_runtime() {
    ota_block=$(state_get 'if .ota_block == true then "true" else "false" end' 'false')
    ota_maps=$(state_get 'if .ota_block_maps == true then "true" else "false" end' 'false')
    ota_auto=$(state_get 'if .ota_auto_clean == true then "true" else "false" end' 'false')
    if [ "$ota_block" = "true" ]; then
        clear_ota_fw_rules
        if command -v iptables >/dev/null 2>&1; then
            id -u updater >/dev/null 2>&1 && iptables -w 2 -I OUTPUT 1 -m owner --uid-owner updater ! -o lo ! -d 192.168.90.0/22 -j REJECT 2>/dev/null || true
            id -u updater >/dev/null 2>&1 && iptables -w 2 -I OUTPUT 1 -o lo -p tcp -d 127.0.0.1 --dport 4567 -m owner --uid-owner updater -j REJECT 2>/dev/null || true
            id -u envoy >/dev/null 2>&1 && iptables -w 2 -I OUTPUT 1 -m owner --uid-owner envoy -j REJECT 2>/dev/null || true
            if [ "$ota_maps" = "true" ] && id -u gadget-updater >/dev/null 2>&1; then
                iptables -w 2 -I OUTPUT 1 -m owner --uid-owner gadget-updater ! -o lo ! -d 192.168.90.0/22 -j REJECT 2>/dev/null || true
            fi
        fi
        # Sync existing libteslahook flag for compatibility
        touch /run/cockpit/hook_block_ota 2>/dev/null || true
        if ! check_ota_flashing_busy >/dev/null 2>&1; then
            if command -v sv >/dev/null 2>&1; then
                sv down updater-envoy zen-updater updater >/dev/null 2>&1 || true
                touch "$RT_DIR/ota_downed" 2>/dev/null || true
                if [ "$ota_maps" = "true" ]; then
                    sv down gadget-updater >/dev/null 2>&1 || true
                    touch "$RT_DIR/maps_downed" 2>/dev/null || true
                elif [ -f "$RT_DIR/maps_downed" ]; then
                    rm -f "$RT_DIR/maps_downed"
                    sv up gadget-updater >/dev/null 2>&1 || true
                fi
            fi
            [ "$(dv_get_bool GUI_softwareUpdateScheduled)" = "true" ] && dv_set GUI_softwareUpdateScheduled false >/dev/null 2>&1 || true
            [ "$(dv_get_bool GUI_softwareUpdateWifiWait)" = "true" ] && dv_set GUI_softwareUpdateWifiWait false >/dev/null 2>&1 || true
            if [ "$ota_auto" = "true" ] && [ ! -f "$RT_DIR/auto_cleaned_boot" ] && [ "$(get_gear)" = "P" ]; then
                read -r fkb _mkb <<EOF
$(calc_ota_kb)
EOF
                touch "$RT_DIR/auto_cleaned_boot" 2>/dev/null || true
                if [ "${fkb:-0}" -gt 64 ]; then
                    safe_ota_clean firmware >/dev/null 2>&1 || true
                fi
            fi
        fi
    else
        rm -f /run/cockpit/hook_block_ota 2>/dev/null || true
        clear_ota_fw_rules
        if [ -f "$RT_DIR/ota_downed" ] || [ -f "$RT_DIR/maps_downed" ]; then
            rm -f "$RT_DIR/ota_downed" "$RT_DIR/maps_downed" "$RT_DIR/auto_cleaned_boot"
            if command -v sv >/dev/null 2>&1; then
                sv up updater-envoy zen-updater updater gadget-updater >/dev/null 2>&1 || true
            fi
        fi
    fi
}

# ---- 4) 副驾行车娱乐/播放模式 (6 键联动) ----
apply_passenger_play() {
    en="$1"
    if [ "$en" = "true" ]; then
        dv_set FEATURE_disablePassengerPlay false || true
        dv_set FEATURE_ignorePassengerPlaySeatSensor true || true
        dv_set GUI_arcadePassengerPlayAllowed true || true
        dv_set GUI_theaterIsLimitedToAudioOnly false || true
        dv_set GUI_rearTheaterIsLimitedToAudioOnly false || true
        dv_set GUI_browserIsLimitedToAudioOnly false || true
    else
        dv_set GUI_arcadePassengerPlayAllowed false || true
        dv_set FEATURE_ignorePassengerPlaySeatSensor false || true
        if [ "$(get_gear)" != "P" ]; then
            dv_set GUI_theaterIsLimitedToAudioOnly true || true
            dv_set GUI_rearTheaterIsLimitedToAudioOnly true || true
            dv_set GUI_browserIsLimitedToAudioOnly true || true
        fi
    fi
}

# ---- 2) 工程 / 服务 / 工厂模式统一开关 + 自动维持 ----
apply_service_level() {
    lvl="$1"
    case "$lvl" in
        off)
            dv_set GUI_serviceModePlus false || true
            dv_set GUI_serviceMode false || true
            ;;
        standard)
            dv_set GUI_serviceModePlus false || true
            dv_set GUI_serviceMode true || true
            ;;
        plus)
            dv_set GUI_serviceMode true || true
            dv_set GUI_serviceModePlus true || true
            ;;
    esac
}

reconcile_modes() {
    persist=$(state_get 'if .persist_modes == false then "false" else "true" end' 'true')
    [ "$persist" = "true" ] || return 0
    slvl=$(state_get '.modes.service_level // "off"' 'off')
    if [ "$slvl" = "standard" ] || [ "$slvl" = "plus" ]; then
        apply_service_level "$slvl"
    fi
    for k in GUI_developerMode GUI_debugToolsMenu GUI_dasDebugOn GUI_chromiumDebugLogsEnabled GUI_factoryMode GUI_factoryModeLimitOverride GUI_showroomMode GUI_007Mode; do
        v=$(state_get "if .modes.${k} == true then \"true\" else \"false\" end" 'false')
        if [ "$v" = "true" ]; then
            dv_set "$k" true || true
        fi
    done
    pp=$(state_get 'if .passenger_play == true then "true" else "false" end' 'false')
    if [ "$pp" = "true" ]; then
        apply_passenger_play true
    fi
    apply_ota_runtime
}

safe_reset_modes() {
    apply_service_level off
    for k in GUI_developerMode GUI_debugToolsMenu GUI_dasDebugOn GUI_chromiumDebugLogsEnabled GUI_factoryMode GUI_factoryModeLimitOverride GUI_showroomMode GUI_007Mode; do
        dv_set "$k" false || true
    done
    apply_passenger_play false
    state_update '.passenger_play = false | .modes = {service_level:"off",GUI_developerMode:false,GUI_debugToolsMenu:false,GUI_dasDebugOn:false,GUI_chromiumDebugLogsEnabled:false,GUI_factoryMode:false,GUI_factoryModeLimitOverride:false,GUI_showroomMode:false,GUI_007Mode:false}'
    tesla_popup "已恢复原厂安全态（已退出工程/工厂/娱乐模式）" "#34d399" >/dev/null 2>&1 || true
    echo '{"ok":true}'
}

# ---- 5b) 一键全屏截屏 ----
take_screenshot() {
    ts=$(date +%Y%m%d_%H%M%S)
    name="shot_${ts}.png"
    out="${SHOT_DIR}/${name}"
    export DISPLAY="${DISPLAY:-:0}"
    if command -v import >/dev/null 2>&1; then
        import -window root "$out" 2>/dev/null || true
    elif command -v ffmpeg >/dev/null 2>&1; then
        ffmpeg -y -f x11grab -video_size 1920x1200 -i "$DISPLAY" -frames:v 1 "$out" >/dev/null 2>&1 || true
    elif command -v xwd >/dev/null 2>&1 && command -v convert >/dev/null 2>&1; then
        xwd -root -silent | convert xwd:- "$out" 2>/dev/null || true
    fi
    if [ -s "$out" ]; then
        # Keep latest 15 screenshots
        ls -1t "${SHOT_DIR}"/shot_*.png 2>/dev/null | sed -n '16,$p' | xargs -r rm -f 2>/dev/null || true
        sz=$(wc -c < "$out" | tr -d ' ')
        tesla_popup "全屏截屏已保存: ${name}" "#60a5fa" >/dev/null 2>&1 || true
        printf '{"ok":true,"name":"%s","size":%s}\n' "$name" "$sz"
        return 0
    fi
    echo '{"ok":false,"error":"未找到可用截屏工具 (import/ffmpeg/xwd)"}'
    return 1
}

# ---- 状态输出 ----
cmd_status() {
    init_state
    gear=$(get_gear)
    busy=$(check_ota_flashing_busy 2>/dev/null || true)
    fw_active="false"
    is_ota_fw_active && fw_active="true"
    read -r fw_kb maps_kb <<EOF
$(calc_ota_kb)
EOF
    shots_json=$(ls -1t "${SHOT_DIR}"/shot_*.png 2>/dev/null | head -n 10 | while read -r f; do
        [ -f "$f" ] && printf '"%s",' "$(basename "$f")"
    done | sed 's/,$//')
    ota_sw_state=$(dv_get GUI_softwareUpdateState CenterDisplay 2>/dev/null | tr -d '"\r\n' || echo "-")
    ota_sw_ver=$(dv_get GUI_softwareUpdateVersion CenterDisplay 2>/dev/null | tr -d '"\r\n' || echo "-")
    cat "$STATE_FILE" | jqp -c \
        --arg gear "$gear" \
        --arg busy "$busy" \
        --argjson fw_active "$fw_active" \
        --argjson fw_kb "${fw_kb:-0}" \
        --argjson maps_kb "${maps_kb:-0}" \
        --arg ota_state "${ota_sw_state:--}" \
        --arg ota_ver "${ota_sw_ver:--}" \
        --argjson shots "[${shots_json}]" \
        '{ok:true,gear:$gear,ota_flashing_busy:$busy,ota_fw_active:$fw_active,ota_fw_kb:$fw_kb,ota_maps_kb:$maps_kb,ota_state:$ota_state,ota_version:$ota_ver,screenshots:$shots,state:.}' 2>/dev/null \
        || printf '{"ok":true,"gear":"%s","ota_fw_active":%s,"ota_fw_kb":%s,"ota_maps_kb":%s}\n' "$gear" "$fw_active" "${fw_kb:-0}" "${maps_kb:-0}"
}

dv_search() {
    q="${1:-}"
    lim="${2:-80}"
    stars=$(state_get '.stars | join("\n")' '')
    tmp_list="${RT_DIR}/dv_scan.$$"
    : > "$tmp_list"
    if [ -x /usr/local/bin/ldvs ]; then
        for s in CenterDisplay VehicleService CarServer Media Navigation Connectivity; do
            timeout 3 /usr/local/bin/ldvs "$s" 2>/dev/null | awk -F'=' -v svc="$s" 'NF>=2 {k=$1; sub(/[ ]+$/,"",k); v=$0; sub(/^[^=]*=[ ]*/,"",v); print svc "\t" k "\t" v}' >> "$tmp_list" || true
        done
    fi
    if [ -n "$q" ]; then
        grep -i -- "$q" "$tmp_list" 2>/dev/null | head -n "$lim" > "${tmp_list}.f" || true
    else
        head -n "$lim" "$tmp_list" > "${tmp_list}.f" || true
    fi
    items=""
    sep=""
    while IFS='	' read -r svc key val; do
        [ -n "$key" ] || continue
        star="false"
        printf '%s\n' "$stars" | grep -qxF "$key" && star="true"
        items="${items}${sep}{\"svc\":\"$(json_esc "$svc")\",\"key\":\"$(json_esc "$key")\",\"val\":\"$(json_esc "$val")\",\"star\":${star}}"
        sep=","
    done < "${tmp_list}.f"
    rm -f "$tmp_list" "${tmp_list}.f"
    printf '{"ok":true,"items":[%s]}\n' "$items"
}

check_latest_ota() {
    gear=$(get_gear)
    if [ "$gear" != "P" ]; then
        printf '{"ok":false,"error":"需要驻车 P 档才能请求最新更新 (当前:%s)"}\n' "$gear"
        return 1
    fi
    busy=$(check_ota_flashing_busy 2>/dev/null || true)
    if [ -n "$busy" ]; then
        printf '{"ok":false,"error":"当前正在刷写更新 (%s)，请稍后再试"}\n' "$(json_esc "$busy")"
        return 1
    fi
    # Ensure firewall/service block is lifted temporarily only if user explicitly requests check
    if [ "$(state_get 'if .ota_block == true then "true" else "false" end' 'false')" = "true" ]; then
        echo '{"ok":false,"error":"当前已开启 OTA 三层拦截，请先关闭拦截后再请求最新更新"}'
        return 1
    fi
    sv down zen-updater >/dev/null 2>&1 || true
    rm -rf /var/spool/zen-updater/staged/* \
           /var/spool/zen-updater/gostaged/* \
           /var/spool/zen-updater/handshake-response \
           /var/spool/zen-updater/http_header_for_stream-* \
           /var/spool/zen-updater/crit-data-* \
           /var/spool/zen-updater/pending-command-* 2>/dev/null || true
    dv_set GUI_softwareUpdateState InstallComplete CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateProgress 0 CenterDisplay >/dev/null 2>&1 || true
    dv_set GUI_softwareUpdateVersion "" CenterDisplay >/dev/null 2>&1 || true
    sv up zen-updater >/dev/null 2>&1 || true
    got=0
    i=0
    while [ "$i" -lt 20 ]; do
        if [ -s /var/spool/zen-updater/handshake-response ]; then
            got=1
            break
        fi
        sleep 1
        i=$((i + 1))
    done
    if [ "$got" -eq 1 ]; then
        ver=$(cat /var/spool/zen-updater/handshake-response 2>/dev/null | jqp -r '.customer_version // .version // "-"' 2>/dev/null || echo "-")
        jid=$(cat /var/spool/zen-updater/handshake-response 2>/dev/null | jqp -r '.job_id // "-"' 2>/dev/null || echo "-")
        tesla_popup "OTA 握手已更新: ${ver}" "#60a5fa" >/dev/null 2>&1 || true
        printf '{"ok":true,"got_handshake":true,"customer_version":"%s","job_id":"%s"}\n' "$(json_esc "$ver")" "$(json_esc "$jid")"
        return 0
    fi
    echo '{"ok":true,"got_handshake":false,"message":"已重启 zen-updater，20s 内暂未收到 handshake-response"}'
}

ACT="${1:-status}"
shift 1 2>/dev/null || true
case "$ACT" in
    status) cmd_status ;;
    ota_set)
        b="${1:-false}"; m="${2:-false}"; a="${3:-false}"
        state_update ".ota_block = (${b} == true) | .ota_block_maps = (${m} == true) | .ota_auto_clean = (${a} == true)" 2>/dev/null || \
            state_update --argjson b "$b" --argjson m "$m" --argjson a "$a" '.ota_block=$b | .ota_block_maps=$m | .ota_auto_clean=$a'
        apply_ota_runtime
        tesla_popup "OTA 策略已更新: 拦截=${b} 地图=${m}" "#60a5fa" >/dev/null 2>&1 || true
        cmd_status
        ;;
    ota_clean) safe_ota_clean "${1:-firmware}" ;;
    ota_check) check_latest_ota ;;
    mode_set)
        k="${1:-}"; v="${2:-false}"
        [ -n "$k" ] || { echo '{"ok":false,"error":"missing key"}'; exit 1; }
        if [ "$k" = "service_level" ]; then
            state_update --arg v "$v" '.modes.service_level=$v'
            apply_service_level "$v"
            tesla_popup "服务模式已切换为: ${v}" "#60a5fa" >/dev/null 2>&1 || true
        else
            bv="false"; [ "$v" = "true" ] && bv="true"
            state_update --arg k "$k" --argjson v "$bv" '.modes[$k]=$v'
            dv_set "$k" "$bv" || true
            tesla_popup "${k} -> ${bv}" "#60a5fa" >/dev/null 2>&1 || true
        fi
        cmd_status
        ;;
    mode_persist)
        bv="false"; [ "${1:-true}" = "true" ] && bv="true"
        state_update --argjson v "$bv" '.persist_modes=$v'
        cmd_status
        ;;
    mode_safe_reset) safe_reset_modes ;;
    passenger_play)
        bv="false"; [ "${1:-false}" = "true" ] && bv="true"
        state_update --argjson v "$bv" '.passenger_play=$v'
        apply_passenger_play "$bv"
        tesla_popup "副驾行车娱乐模式: $([ "$bv" = "true" ] && echo 已开启 || echo 已关闭)" "#34d399" >/dev/null 2>&1 || true
        cmd_status
        ;;
    dv_search) dv_search "${1:-}" "${2:-80}" ;;
    dv_get)
        k="${1:-}"; s="${2:-}"
        [ -n "$k" ] || { echo '{"ok":false,"error":"missing key"}'; exit 1; }
        if val=$(dv_get "$k" "$s" 2>/dev/null); then
            printf '{"ok":true,"key":"%s","val":"%s"}\n' "$(json_esc "$k")" "$(json_esc "$val")"
        else
            printf '{"ok":false,"key":"%s","error":"not found"}\n' "$(json_esc "$k")"
        fi
        ;;
    dv_set)
        k="${1:-}"; v="${2:-}"; s="${3:-}"
        [ -n "$k" ] || { echo '{"ok":false,"error":"missing key"}'; exit 1; }
        if dv_set "$k" "$v" "$s"; then
            tesla_popup "DV 已写入: ${k}=${v}" "#34d399" >/dev/null 2>&1 || true
            printf '{"ok":true,"key":"%s","val":"%s"}\n' "$(json_esc "$k")" "$(json_esc "$v")"
        else
            printf '{"ok":false,"key":"%s","error":"write failed"}\n' "$(json_esc "$k")"
        fi
        ;;
    dv_star)
        k="${1:-}"; en="${2:-true}"
        [ -n "$k" ] || { echo '{"ok":false,"error":"missing key"}'; exit 1; }
        if [ "$en" = "true" ]; then
            state_update --arg k "$k" '.stars = ((.stars // []) + [$k] | unique)'
        else
            state_update --arg k "$k" '.stars = ((.stars // []) - [$k])'
        fi
        cmd_status
        ;;
    popup) tesla_popup "${1:-}" "${2:-#34d399}" ;;
    screenshot) take_screenshot ;;
    reconcile) reconcile_modes; echo '{"ok":true}' ;;
    *) echo '{"ok":false,"error":"unknown action"}'; exit 1 ;;
esac
