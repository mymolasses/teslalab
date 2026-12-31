#!/bin/sh
# patch_region_unlock.sh (v3.0.0) — LD_PRELOAD (libteslahook.so 8 个导出符号) + 6 处不可替代二进制补丁 + 纯 Wi-Fi 召唤防火墙放行
# LD_PRELOAD 替代（彻底退役 20MB libQtCarVAPI.so.1.0.0 副本，支持免重启热开关）：
#   - VehicleUtils::isSmartShiftAllowed / isAutoshiftDriveReverseAllowed / spotifyVehicleAccountAllowed /
#     spotifyWebAllowed / youTubeMusicAllowed / hasWebcamLocale / caraokeAllowed / hasMobileDashcamViewer
# 保留二进制补丁（共 6 处，同库内部指令/主程序直调）：
#   1) libQtCarGUI (2 处): 智能召唤牵引/行驶距离上限放宽至 1000m (SelfparkManager::readDasSmartSummonMessage +0x18/+0x1c)
#   2) QtCarServer (3 处): hasWebcamLocale / hasMobileDashcamViewer / RemoteSummon::deviceLocationUpdated (伪装车机坐标 + 3.0m)
#   3) webrtc-comms (1 处): ConvertIfAddrs 跳过蜂窝 NetworkMonitor，放行纯 Wi-Fi 召唤控制通道
# 零只读分区改动：
#   - 若目标库已挂载可写副本（如 .v2 / .v3），直接原地追加补丁，保留现有 inode、XPin 白名单及其他补丁
#   - 若为原厂未挂载状态，复制到 /run/*.v2 -> 补丁 -> 内嵌 xpin_add 写入 XPin 白名单 -> mount --bind -> 保持 XPIN=1
#   - 重启同时拉起 qtcar-vehicle 与 qtcar（确保自动换挡 QtCarVehicle 同步加载补丁）
# 用法:
#   sh patch_region_unlock.sh --apply [--restart]
#   sh patch_region_unlock.sh --restore [--restart]
#   sh patch_region_unlock.sh --status

set -e

LIB_DIR="/usr/tesla/UI/lib"
BIN_DIR="/usr/tesla/UI/bin"
GUI_NAME="libQtCarGUI.so.1.0.0"
VAPI_NAME="libQtCarVAPI.so.1.0.0"
UTILS_NAME="libQtCarUtils.so.1.0.0"
CS_NAME="QtCarServer"
GUI_ORIG="${LIB_DIR}/${GUI_NAME}"
VAPI_ORIG="${LIB_DIR}/${VAPI_NAME}"
UTILS_ORIG="${LIB_DIR}/${UTILS_NAME}"
CS_ORIG="${BIN_DIR}/${CS_NAME}"
WRC_ORIG="/usr/bin/webrtc-comms"
GUI_V2="/run/${GUI_NAME}.v2"
VAPI_V2="/run/${VAPI_NAME}.v2"
UTILS_V2="/run/${UTILS_NAME}.v2"
CS_V2="/run/${CS_NAME}.v2"
WRC_V2="/run/webrtc-comms.v2"
XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"
DASH_SENTINEL="/tmp/dashcam/remote_dashcam_enabled"
PATCH_RET1="b801000000c3"
PATCH_JMP27="eb27"
PATCH_WRC_WIFI="eb5e"
PATCH_SUMMON_TRAVEL="c7431800007a449090909090909090909090"
PATCH_SUMMON_PROX="c7431c00007a449090909090909090909090"
PATCH_SKIP_WGS_SHIFT="eb93"
PATCH_IN_SUMMON_RANGE="b00190909090"
ORIG_IN_SUMMON_RANGE="c0e80283e001"

# RemoteSummon::deviceLocationUpdated + RemoteSummon::command:
# 按手机相对车机方向，将下发给 AP 的手机坐标按车机坐标偏移 10.0m (accuracy=3.0m)
# 共享纯寄存器子函数 tl_offset10m(xmm0=car_lat,xmm1=car_lon,xmm2=phone_lat,xmm3=phone_lon) -> (xmm0,xmm1)
#   CAVE1 0x00972944 (VA 0x00973944, 32/60B) -> dlat, dlon_raw, dlon_m = dlon_raw * cos(30deg) -> CAVE2
#   CAVE2 0x0091dbc5 (VA 0x0091ebc5, 43/59B) -> norm = sqrt(dlat^2+dlon_m^2); if !(norm>1e-12) ret else CAVE3
#   CAVE3 0x00b48bce (VA 0x00b49bce, 36/50B) -> scale = (5.0/111320.0)/norm; out = car + d*scale; ret
#   CAVE4 0x011a06c1 (VA 0x011a16c1, 30/31B) -> deviceLocationUpdated: call tl_offset10m + store + dtor -> 0x98b2e3
#   CAVE5 0x00edf701 (VA 0x00ee0701, 29/31B) -> deviceLocationUpdated: load car/phone -> CAVE4
#   CAVE6 0x011a0042 (VA 0x011a1042, 29/30B) -> command: store -0x98/-0x90 (autoparkRequest) + dtor -> 0x992de8
#   SITE  0x0098a2b4 (VA 0x0098b2b4, 33/47B) -> deviceLocationUpdated: getEstimatedWGSLoc + acc=3.0 -> CAVE5
#   CMD   0x00991d9d (VA 0x00992d9d, 61/75B) -> command: getEstimatedWGSLoc + call tl_offset10m + store -0x68/-0x60 -> CAVE6
ORIG_P10M_SITE="31ffe8d542280084c074244c8b7c24084889ee4c89ffe8b19ee6ffc5f9104424584c89ffc5f911442438e85d20e7ff"
PREV_P10M_SITE="4c8b7c24084c89ffe8ff85010048b800000000000008404889442428e96f86feff9090909090909090909090909090"
ORIG_P10M_CMD="488d8520ffffff31ff488985e8feffffe8dec7270084c074324c89fe4c8bbdf8feffff488d8520ffffff488985e8feffff4c89ffe8aa23e6ffc5f91045b84c89ffc5f9114598e858a5e6ff"
PATCH_P10M_CAVE1="c5eb5cd0c5e35cd948b8aa4c58e87ab6eb3fc4e1f96ee0c5e359e4e961b2faff90909090909090909090909090909090909090909090909090909090"
PATCH_P10M_CAVE2="c5eb59eac5db59e4c5d358e4c5db51e448b811ea2d819997713dc4e1f96ee8c5f92ee57701c3e9deaf220090909090909090909090909090909090"
PATCH_P10M_CAVE3="48b8b2cee7d8768c073fc4e1f96ee8c5d35eecc5d359d2c5d359dbc5fb58c2c5f358cbc39090909090909090909090909090"
PREV_P10M_CAVE3_10M="48b8b2cee7d8768c173fc4e1f96ee8c5d35eecc5d359d2c5d359dbc5fb58c2c5f358cbc39090909090909090909090909090"
PATCH_P10M_CAVE4="e87e227dffc5fb11442438c5fb114c24404c89ffe866bc65ffe9049c7eff90"
PATCH_P10M_CAVE5="c5fb10442458c5fb104c2460c5fb10542438c5fb105c2440e9a30f2c009090"
PATCH_P10M_CAVE6="c5fb118568ffffffc5fb118d70ffffff4c89ffe8e6c265ffe9891d7fff90"
PATCH_P10M_SITE="4c8b7c24084c89ffe8ff85010048b800000000000008404889442428e92c5455009090909090909090909090909090"
PATCH_P10M_CMD="4c8bbdf8feffff4c89ffe8140b0100c5fb1045b8c5fb104dc0c5fb109568ffffffc5fb109d70ffffffe8790bfeffc5fb114598c5fb114da0e968e280009090909090909090909090909090"
PREV_P10M_CAVE1="c5fb10442458c5fb104c2460c5fb10542438c5fb105c2440c5eb5cd0c5e35cd948b8aa4c58e87ab6eb3fc4e1f96ee0c5e359e4e949b2faff90909090"
PREV_P10M_CAVE2="c5eb59eac5db59e4c5d358e4c5db51e448b811ea2d819997713dc4e1f96ee8c5f92ee57705e9d22a8800e9daaf2200909090909090909090909090"
PREV_P10M_CAVE3="48b8b2cee7d8768c173fc4e1f96ee8c5d35eecc5d359d2c5d359dbc5fb58c2c5f358cbe9cb7a650090909090909090909090"
PREV_P10M_CAVE4="c5fb11442438c5fb114c2440488b7c2408e869bc65ffe9079c7eff90909090"
ORIG_P10M_CAVE1="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
ORIG_P10M_CAVE2="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
ORIG_P10M_CAVE3="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
ORIG_P10M_CAVE4="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
ORIG_P10M_CAVE5="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
ORIG_P10M_CAVE6="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
PATCH_UTILS_NO_RESTART="b801000000"
ORIG_UTILS_NO_RESTART="e8a474e3ff"
PATCH_WIFI_SAP_COEXIST="41f6442434000f857a0f0000"
ORIG_WIFI_SAP_COEXIST="41f6442434010f857a0f0000"
PATCH_SEAT_KEEP_PANEL_1="e91d04000090"
PATCH_SEAT_KEEP_PANEL_2="e9a6feffff90"

# 260-byte static x86-64 ELF: ioctl(/sys/kernel/security/xpin/control, 0x40045801, &open("/run/xpin_libs.list"))
XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

MODE="${1:---status}"
DO_RESTART=0
[ "$2" = "--restart" ] && DO_RESTART=1

read_hex_n() {
    # $1=file $2=offset $3=count
    _off=$(printf '%d' "$2")
    dd if="$1" bs=1 skip="$_off" count="$3" 2>/dev/null | od -v -An -tx1 | tr -d ' \n'
}

write_hex() {
    # $1=file $2=offset $3=hex_string
    _wf="$1"; _woff=$(printf '%d' "$2"); _whex="$3"
    _wesc=$(printf '%s' "$_whex" | sed 's/../\\x&/g')
    _wlen=$(( ${#_whex} / 2 ))
    printf "$_wesc" | dd of="$_wf" bs=1 seek="$_woff" count="$_wlen" conv=notrunc 2>/dev/null
}

patch_ret1() {
    # $1=file $2=label $3=offset $4=expected_orig_hex6
    _f="$1"; _lbl="$2"; _off="$3"; _exp="$4"
    _cur=$(read_hex_n "$_f" "$_off" 6)
    if [ "$_cur" = "$PATCH_RET1" ]; then
        echo "OK (already) $(basename "$_f") ${_lbl} @ ${_off}: ${_cur}"
        return 0
    fi
    if [ "$_cur" != "$_exp" ]; then
        echo "ABORT $(basename "$_f") ${_lbl} @ ${_off}: got=${_cur} expected=${_exp}"
        return 1
    fi
    _dec=$(printf '%d' "$_off")
    printf '\xb8\x01\x00\x00\x00\xc3' | dd of="$_f" bs=1 seek="$_dec" count=6 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 6)
    if [ "$_after" != "$PATCH_RET1" ]; then
        echo "FAIL verify $(basename "$_f") ${_lbl} @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") ${_lbl} @ ${_off}: ${_cur} -> ${_after}"
    return 0
}

patch_jmp27() {
    # $1=file $2=label $3=offset (75 27 jne +0x27 -> eb 27 jmp +0x27)
    _f="$1"; _lbl="$2"; _off="$3"
    _cur=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_cur" = "$PATCH_JMP27" ]; then
        echo "OK (already) $(basename "$_f") ${_lbl} @ ${_off}: ${_cur}"
        return 0
    fi
    if [ "$_cur" != "7527" ]; then
        echo "ABORT $(basename "$_f") ${_lbl} @ ${_off}: got=${_cur} expected=7527"
        return 1
    fi
    _dec=$(printf '%d' "$_off")
    printf '\xeb\x27' | dd of="$_f" bs=1 seek="$_dec" count=2 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_after" != "$PATCH_JMP27" ]; then
        echo "FAIL verify $(basename "$_f") ${_lbl} @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") ${_lbl} @ ${_off}: ${_cur} -> ${_after}"
    return 0
}

patch_summon_1000m() {
    # $1=file $2=label $3=offset $4=expected_orig_hex18 $5=patch_hex18 $6=printf_escaped
    _f="$1"; _lbl="$2"; _off="$3"; _exp="$4"; _new="$5"; _esc="$6"
    _cur=$(read_hex_n "$_f" "$_off" 18)
    if [ "$_cur" = "$_new" ]; then
        echo "OK (already) $(basename "$_f") ${_lbl} @ ${_off}: 1000.0f"
        return 0
    fi
    if [ "$_cur" != "$_exp" ]; then
        echo "ABORT $(basename "$_f") ${_lbl} @ ${_off}: got=${_cur} expected=${_exp}"
        return 1
    fi
    _dec=$(printf '%d' "$_off")
    printf "$_esc" | dd of="$_f" bs=1 seek="$_dec" count=18 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 18)
    if [ "$_after" != "$_new" ]; then
        echo "FAIL verify $(basename "$_f") ${_lbl} @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") ${_lbl} @ ${_off}: -> 1000.0f (18B)"
    return 0
}

patch_skip_wgs_shift() {
    # 2B: CarAPIUtils::getEstimatedWGSLoc @ file 0x009a29cb (VA 0x009a39cb)
    # 74 93 (je return) -> eb 93 (jmp return)，跳过国行二次火星坐标偏移(587.4m)
    _f="$1"; _off="0x009a29cb"
    _cur=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_cur" = "$PATCH_SKIP_WGS_SHIFT" ]; then
        echo "OK (already) $(basename "$_f") SkipWgsDoubleShift @ ${_off}: ${_cur}"
        return 0
    fi
    if [ "$_cur" != "7493" ]; then
        echo "ABORT $(basename "$_f") SkipWgsDoubleShift @ ${_off}: got=${_cur} expected=7493"
        return 1
    fi
    write_hex "$_f" "$_off" "$PATCH_SKIP_WGS_SHIFT"
    _after=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_after" != "$PATCH_SKIP_WGS_SHIFT" ]; then
        echo "FAIL verify $(basename "$_f") SkipWgsDoubleShift @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") SkipWgsDoubleShift @ ${_off}: ${_cur} -> ${_after}"
    return 0
}

patch_in_summon_range() {
    # 6B: AuthenticationStatusMessage::processMessage @ file 0x00ce68f3 (VA 0x00ce78f3)
    # 跳过 CAN byte[5] bit 2 (VCSEC 蓝牙测距)，强制 VAPI_deviceInSummonRange = true
    _f="$1"; _off="0x00ce68f3"
    _cur=$(read_hex_n "$_f" "$_off" 6)
    if [ "$_cur" = "$PATCH_IN_SUMMON_RANGE" ]; then
        echo "OK (already) $(basename "$_f") DeviceInSummonRange @ ${_off}: always true"
        return 0
    fi
    if [ "$_cur" != "$ORIG_IN_SUMMON_RANGE" ]; then
        echo "ABORT $(basename "$_f") DeviceInSummonRange @ ${_off}: got=${_cur}"
        return 1
    fi
    write_hex "$_f" "$_off" "$PATCH_IN_SUMMON_RANGE"
    _after=$(read_hex_n "$_f" "$_off" 6)
    if [ "$_after" != "$PATCH_IN_SUMMON_RANGE" ]; then
        echo "FAIL verify $(basename "$_f") DeviceInSummonRange @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") DeviceInSummonRange @ ${_off}: -> true (6B)"
    return 0
}

check_phone_offset_10m() {
    _f="$1"
    check_hex "$_f" 0x00972944 60 "$PATCH_P10M_CAVE1" || return 1
    check_hex "$_f" 0x0091dbc5 59 "$PATCH_P10M_CAVE2" || return 1
    check_hex "$_f" 0x00b48bce 50 "$PATCH_P10M_CAVE3" || return 1
    check_hex "$_f" 0x011a06c1 31 "$PATCH_P10M_CAVE4" || return 1
    check_hex "$_f" 0x00edf701 31 "$PATCH_P10M_CAVE5" || return 1
    check_hex "$_f" 0x011a0042 30 "$PATCH_P10M_CAVE6" || return 1
    check_hex "$_f" 0x0098a2b4 47 "$PATCH_P10M_SITE"  || return 1
    check_hex "$_f" 0x00991d9d 75 "$PATCH_P10M_CMD"   || return 1
    return 0
}

patch_phone_offset_10m() {
    # 按手机相对车机方向，将 deviceLocationUpdated + command() 下发给 AP 的手机坐标按车机坐标偏移 10.0m
    _f="$1"
    if check_phone_offset_10m "$_f"; then
        echo "OK (already) $(basename "$_f") SummonPhoneOffset5m: loc+cmd dir*5m"
        return 0
    fi
    # 仅 CAVE3 改变时（10m -> 5m），也允许直接原子热升级
    _c3=$(read_hex_n "$_f" 0x00b48bce 50)
    if [ "$_c3" = "$PREV_P10M_CAVE3_10M" ]; then
        for _spec in \
            "0x00972944:60:${PATCH_P10M_CAVE1}" \
            "0x0091dbc5:59:${PATCH_P10M_CAVE2}" \
            "0x011a06c1:31:${PATCH_P10M_CAVE4}" \
            "0x00edf701:31:${PATCH_P10M_CAVE5}" \
            "0x011a0042:30:${PATCH_P10M_CAVE6}" \
            "0x0098a2b4:47:${PATCH_P10M_SITE}" \
            "0x00991d9d:75:${PATCH_P10M_CMD}"; do
            _o="${_spec%%:*}"; _r1="${_spec#*:}"; _l="${_r1%%:*}"; _e="${_r1#*:}"
            _cur=$(read_hex_n "$_f" "$_o" "$_l")
            if [ "$_cur" != "$_e" ]; then
                echo "ABORT $(basename "$_f") SummonPhoneOffset5m(10m->5m) @ ${_o}: got=${_cur}"
                return 1
            fi
        done
        write_hex "$_f" 0x00b48bce "$PATCH_P10M_CAVE3"
        if ! check_phone_offset_10m "$_f"; then
            echo "FAIL verify $(basename "$_f") SummonPhoneOffset5m"
            return 1
        fi
        echo "OK $(basename "$_f") SummonPhoneOffset5m: 10m -> 5m (CAVE3)"
        return 0
    fi
    for _spec in \
        "0x00972944:60:${ORIG_P10M_CAVE1}:${PREV_P10M_CAVE1}" \
        "0x0091dbc5:59:${ORIG_P10M_CAVE2}:${PREV_P10M_CAVE2}" \
        "0x00b48bce:50:${ORIG_P10M_CAVE3}:${PREV_P10M_CAVE3}" \
        "0x011a06c1:31:${ORIG_P10M_CAVE4}:${PREV_P10M_CAVE4}" \
        "0x00edf701:31:${ORIG_P10M_CAVE5}:${ORIG_P10M_CAVE5}" \
        "0x011a0042:30:${ORIG_P10M_CAVE6}:${ORIG_P10M_CAVE6}" \
        "0x0098a2b4:47:${ORIG_P10M_SITE}:${PREV_P10M_SITE}" \
        "0x00991d9d:75:${ORIG_P10M_CMD}:${ORIG_P10M_CMD}"; do
        _o="${_spec%%:*}"; _r1="${_spec#*:}"; _l="${_r1%%:*}"; _r2="${_r1#*:}"; _e1="${_r2%%:*}"; _e2="${_r2#*:}"
        _cur=$(read_hex_n "$_f" "$_o" "$_l")
        if [ "$_cur" != "$_e1" ] && [ "$_cur" != "$_e2" ]; then
            echo "ABORT $(basename "$_f") SummonPhoneOffset5m @ ${_o}: got=${_cur}"
            return 1
        fi
    done
    # 先写 CAVE1..6，再写两个入口 SITE + CMD
    write_hex "$_f" 0x00972944 "$PATCH_P10M_CAVE1"
    write_hex "$_f" 0x0091dbc5 "$PATCH_P10M_CAVE2"
    write_hex "$_f" 0x00b48bce "$PATCH_P10M_CAVE3"
    write_hex "$_f" 0x011a06c1 "$PATCH_P10M_CAVE4"
    write_hex "$_f" 0x00edf701 "$PATCH_P10M_CAVE5"
    write_hex "$_f" 0x011a0042 "$PATCH_P10M_CAVE6"
    write_hex "$_f" 0x0098a2b4 "$PATCH_P10M_SITE"
    write_hex "$_f" 0x00991d9d "$PATCH_P10M_CMD"
    if ! check_phone_offset_10m "$_f"; then
        echo "FAIL verify $(basename "$_f") SummonPhoneOffset10m"
        return 1
    fi
    echo "OK $(basename "$_f") SummonPhoneOffset5m: -> loc+cmd dir*5m (8 segments)"
    return 0
}

patch_utils_no_restart() {
    # 5B: libQtCarUtils.so.1.0.0 @ file 0x47cfa7 (4706215) — tesla-rootssh summon 组
    # 配置变化不自动重启 QtCar
    _f="$1"; _off="0x47cfa7"
    _cur=$(read_hex_n "$_f" "$_off" 5)
    if [ "$_cur" = "$PATCH_UTILS_NO_RESTART" ]; then
        echo "OK (already) $(basename "$_f") ConfigNoRestart @ ${_off}: ${_cur}"
        return 0
    fi
    if [ "$_cur" != "$ORIG_UTILS_NO_RESTART" ]; then
        echo "SKIP $(basename "$_f") ConfigNoRestart @ ${_off}: got=${_cur} exp=${ORIG_UTILS_NO_RESTART}"
        return 0
    fi
    _dec=$(printf '%d' "$_off")
    printf '\xb8\x01\x00\x00\x00' | dd of="$_f" bs=1 seek="$_dec" count=5 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 5)
    if [ "$_after" != "$PATCH_UTILS_NO_RESTART" ]; then
        echo "FAIL verify $(basename "$_f") ConfigNoRestart @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") ConfigNoRestart @ ${_off}: ${_cur} -> ${_after}"
    return 0
}

patch_webrtc_wifi() {
    # 2B: webrtc-comms BasicNetworkManager::ConvertIfAddrs @ file 0x008ed180 (VA 0x008ee180)
    # 74 5e (je 0x8ee1e0) -> eb 5e (jmp 0x8ee1e0)，跳过只认蜂窝网卡的自定义 NetworkMonitor
    _f="$1"; _off="0x008ed180"
    _cur=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_cur" = "$PATCH_WRC_WIFI" ]; then
        echo "OK (already) $(basename "$_f") WebrtcWifiSummon @ ${_off}: ${_cur}"
        return 0
    fi
    if [ "$_cur" != "745e" ]; then
        echo "ABORT $(basename "$_f") WebrtcWifiSummon @ ${_off}: got=${_cur} expected=745e"
        return 1
    fi
    _dec=$(printf '%d' "$_off")
    printf '\xeb\x5e' | dd of="$_f" bs=1 seek="$_dec" count=2 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 2)
    if [ "$_after" != "$PATCH_WRC_WIFI" ]; then
        echo "FAIL verify $(basename "$_f") WebrtcWifiSummon @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") WebrtcWifiSummon @ ${_off}: ${_cur} -> ${_after}"
    return 0
}

patch_wifi_sap_coexist() {
    # 1B: libQtCarGUI.so.1.0.0 WifiManager::wifiDependencyChanged() @ file 0x02ad179d (byte 0x02ad17a2)
    # 0x01 -> 0x00，避免非 P 档开 SAP 时调用 setWifiEnabled(false, false) 关闭 Wi-Fi
    _f="$1"; _off="0x02ad179d"; _byte="0x02ad17a2"
    _cur=$(read_hex_n "$_f" "$_off" 12)
    if [ "$_cur" = "$PATCH_WIFI_SAP_COEXIST" ]; then
        echo "OK (already) $(basename "$_f") WifiSapCoexist @ ${_byte}: 0x00"
        return 0
    fi
    if [ "$_cur" != "$ORIG_WIFI_SAP_COEXIST" ]; then
        echo "SKIP $(basename "$_f") WifiSapCoexist @ ${_off}: sig=${_cur}"
        return 0
    fi
    _dec=$(printf '%d' "$_byte")
    printf '\x00' | dd of="$_f" bs=1 seek="$_dec" count=1 conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" 12)
    if [ "$_after" != "$PATCH_WIFI_SAP_COEXIST" ]; then
        echo "FAIL verify $(basename "$_f") WifiSapCoexist @ ${_off}: after=${_after}"
        return 1
    fi
    echo "OK $(basename "$_f") WifiSapCoexist @ ${_byte}: 0x01 -> 0x00"
    return 0
}

check_hex() {
    # $1=file $2=offset $3=count $4=expected_hex
    [ -f "$1" ] || return 1
    [ "$(read_hex_n "$1" "$2" "$3")" = "$4" ]
}

patch_seat_keep_panel() {
    # 2x6B: Model3ControlsPanel::Model3ControlsPanel(DisplayView*)
    # 1) VA 0x0351d0be / file 0x0351c0be: je 0x351d4e0 -> jmp 0x351d4e0; nop
    # 2) VA 0x0351d656 / file 0x0351c656: jne 0x351d501 -> jmp 0x351d501; nop
    # 开启 enable_seat_adjustment_from_ui=true 时仍保留设置页 SeatsControlsPanel
    _f="$1"
    _off1="0x0351c0be"; _exp1="0f841c040000"; _new1="$PATCH_SEAT_KEEP_PANEL_1"
    _cur1=$(read_hex_n "$_f" "$_off1" 6)
    if [ "$_cur1" = "$_new1" ]; then
        echo "OK (already) $(basename "$_f") SeatKeepPanel1 @ ${_off1}: ${_cur1}"
    elif [ "$_cur1" != "$_exp1" ]; then
        echo "ABORT $(basename "$_f") SeatKeepPanel1 @ ${_off1}: got=${_cur1} expected=${_exp1}"
        return 1
    else
        _dec1=$(printf '%d' "$_off1")
        printf '\xe9\x1d\x04\x00\x00\x90' | dd of="$_f" bs=1 seek="$_dec1" count=6 conv=notrunc 2>/dev/null
        _after1=$(read_hex_n "$_f" "$_off1" 6)
        if [ "$_after1" != "$_new1" ]; then
            echo "FAIL verify $(basename "$_f") SeatKeepPanel1 @ ${_off1}: after=${_after1}"
            return 1
        fi
        echo "OK $(basename "$_f") SeatKeepPanel1 @ ${_off1}: ${_cur1} -> ${_after1}"
    fi

    _off2="0x0351c656"; _exp2="0f85a5feffff"; _new2="$PATCH_SEAT_KEEP_PANEL_2"
    _cur2=$(read_hex_n "$_f" "$_off2" 6)
    if [ "$_cur2" = "$_new2" ]; then
        echo "OK (already) $(basename "$_f") SeatKeepPanel2 @ ${_off2}: ${_cur2}"
    elif [ "$_cur2" != "$_exp2" ]; then
        echo "ABORT $(basename "$_f") SeatKeepPanel2 @ ${_off2}: got=${_cur2} expected=${_exp2}"
        return 1
    else
        _dec2=$(printf '%d' "$_off2")
        printf '\xe9\xa6\xfe\xff\xff\x90' | dd of="$_f" bs=1 seek="$_dec2" count=6 conv=notrunc 2>/dev/null
        _after2=$(read_hex_n "$_f" "$_off2" 6)
        if [ "$_after2" != "$_new2" ]; then
            echo "FAIL verify $(basename "$_f") SeatKeepPanel2 @ ${_off2}: after=${_after2}"
            return 1
        fi
        echo "OK $(basename "$_f") SeatKeepPanel2 @ ${_off2}: ${_cur2} -> ${_after2}"
    fi
    return 0
}

patch_nop_je() {
    # $1=file $2=offset_hex $3=len(2|6) $4=expected_orig_hex
    _f="$1"; _off="$2"; _len="$3"; _exp="$4"
    if [ "$_len" -eq 2 ]; then
        _new="9090"
        _esc='\x90\x90'
    else
        _new="909090909090"
        _esc='\x90\x90\x90\x90\x90\x90'
    fi
    _cur=$(read_hex_n "$_f" "$_off" "$_len")
    if [ "$_cur" = "$_new" ]; then
        return 0
    fi
    if [ "$_cur" != "$_exp" ]; then
        echo "ABORT $(basename "$_f") ForceSeatUI @ ${_off}: got=${_cur} expected=${_exp}"
        return 1
    fi
    _dec=$(printf '%d' "$_off")
    printf "$_esc" | dd of="$_f" bs=1 seek="$_dec" count="$_len" conv=notrunc 2>/dev/null
    _after=$(read_hex_n "$_f" "$_off" "$_len")
    if [ "$_after" != "$_new" ]; then
        echo "FAIL verify $(basename "$_f") ForceSeatUI @ ${_off}: after=${_after}"
        return 1
    fi
    return 0
}

SEAT_GUI_JE_LIST="
0x2477956:6:0f8444010000
0x26ab32f:2:744f
0x26ab84c:2:7432
0x26aecbf:6:0f849b000000
0x26b2ef0:6:0f84ea000000
0x26b3e3d:6:0f849d0f0000
0x26b4100:6:0f84aa0e0000
0x26b4b7a:6:0f8400020000
0x26b7864:2:747a
0x26b94bd:6:0f84fd000000
0x26bb9a6:6:0f84b4010000
0x26bc307:6:0f8473070000
0x26bcdfc:6:0f842e040000
0x26c0f6f:6:0f84cb000000
0x272908a:6:0f8420010000
0x2a1f617:2:7427
0x2f9595b:6:0f8486000000
0x2f97ac2:6:0f846d140000
0x2fa3c1a:6:0f8476060000
0x2fa91fa:6:0f8437010000
0x340d11b:6:0f845b080000
0x34b3eea:2:7454
0x34bec46:6:0f84ef040000
0x34dbcfe:2:7430
0x351f0de:6:0f84dc000000
0x35ab8a6:2:7428
0x37a43a1:2:744d
0x37a44c1:2:744d
0x37a4a87:2:7467
0x37aa69a:6:0f84b0020000
0x3f6f420:6:0f84da040000
0x412c65e:6:0f848c030000
0x412d7b5:6:0f8485000000
0x426c8a9:6:0f8431030000
0x4299c49:6:0f8441010000
"

SEAT_VAPI_JE_LIST="
0xcedbfa:6:0f8430080000
0xcede21:6:0f8489080000
0xceea81:6:0f8449010000
"

patch_seat_force_list() {
    _f="$1"; _lbl="$2"; _list="$3"; _n=0
    for _ent in $_list; do
        [ -n "$_ent" ] || continue
        _o="${_ent%%:*}"
        _r="${_ent#*:}"
        _l="${_r%%:*}"
        _e="${_r#*:}"
        patch_nop_je "$_f" "$_o" "$_l" "$_e" || return 1
        _n=$((_n + 1))
    done
    echo "OK $(basename "$_f") ${_lbl}: ${_n} sites -> NOP"
    return 0
}

check_seat_force_list() {
    _f="$1"; _list="$2"
    [ -f "$_f" ] || return 1
    for _ent in $_list; do
        [ -n "$_ent" ] || continue
        _o="${_ent%%:*}"
        _r="${_ent#*:}"
        _l="${_r%%:*}"
        if [ "$_l" -eq 2 ]; then _n="9090"; else _n="909090909090"; fi
        check_hex "$_f" "$_o" "$_l" "$_n" || return 1
    done
    return 0
}

count_patched() {
    _cnt=0
    check_hex "$GUI_ORIG"  0x02d42fe1 18 "$PATCH_SUMMON_TRAVEL" && _cnt=$((_cnt+1))
    check_hex "$GUI_ORIG"  0x02d43001 18 "$PATCH_SUMMON_PROX"   && _cnt=$((_cnt+1))
    check_hex "$GUI_ORIG"  0x0351c0be 6  "$PATCH_SEAT_KEEP_PANEL_1" && _cnt=$((_cnt+1))
    check_hex "$GUI_ORIG"  0x0351c656 6  "$PATCH_SEAT_KEEP_PANEL_2" && _cnt=$((_cnt+1))
    check_hex "$GUI_ORIG"  0x02ad179d 12 "$PATCH_WIFI_SAP_COEXIST" && _cnt=$((_cnt+1))
    check_seat_force_list "$GUI_ORIG"  "$SEAT_GUI_JE_LIST"  && _cnt=$((_cnt+1))
    check_seat_force_list "$VAPI_ORIG" "$SEAT_VAPI_JE_LIST" && _cnt=$((_cnt+1))
    check_hex "$VAPI_ORIG" 0x00ce68f3 6 "$PATCH_IN_SUMMON_RANGE" && _cnt=$((_cnt+1))

    check_hex "$CS_ORIG"   0x00c24630 6 "$PATCH_RET1"  && _cnt=$((_cnt+1))
    check_hex "$CS_ORIG"   0x00c183f7 2 "$PATCH_JMP27" && _cnt=$((_cnt+1))
    check_hex "$CS_ORIG"   0x009a29cb 2 "$PATCH_SKIP_WGS_SHIFT" && _cnt=$((_cnt+1))
    check_phone_offset_10m "$CS_ORIG" && _cnt=$((_cnt+1))

    check_hex "$UTILS_ORIG" 0x47cfa7 5 "$PATCH_UTILS_NO_RESTART" && _cnt=$((_cnt+1))

    check_hex "$WRC_ORIG"  0x008ed180 2 "$PATCH_WRC_WIFI" && _cnt=$((_cnt+1))
    echo "$_cnt"
}

find_hook_script() {
    for _c in /run/cockpit/scripts/install_teslahook.sh /home/tesla/root-cockpit/scripts/install_teslahook.sh /home/tesla/install_teslahook.sh; do
        [ -f "$_c" ] && { echo "$_c"; return 0; }
    done
    return 1
}

is_mounted() {
    grep -q " $1 " /proc/mounts 2>/dev/null
}

register_xpin_exceptions() {
    # 传入一个或多个文件路径，使用统一助手或内嵌静态 xpin_add 注册进内核 XPin 白名单并恢复 XPIN=1
    for _helper in /run/cockpit/scripts/xpin_register.sh /home/tesla/xpin_register.sh; do
        if [ -x "$_helper" ]; then
            /bin/sh "$_helper" "$@" && echo "XPIN_REGISTER_RC=0" && return 0
        fi
    done
    (
        exec 8>/run/xpin.lock
        flock -w 15 8 || exit 1
        _need=0
        _list="/run/xpin_libs.list"
        printf '## XPin Exceptions List\n' > "$_list"
        for _p in "$@"; do
            _ino=$(stat -c '%i' "$_p" 2>/dev/null || ls -i "$_p" 2>/dev/null | awk '{print $1}' || echo "0")
            if ! grep -qxF "${_p}:${_ino}" "$XPIN_LEDGER" 2>/dev/null; then
                printf '%s\n' "$_p" >> "$_list"
                _need=1
            fi
        done
        if [ "$_need" -eq 0 ]; then
            rm -f "$_list"
            exit 0
        fi
        _bin="/run/xpin_add_ru.$$"
        printf '%s' "$XPIN_ADD_B64" | base64 -d > "$_bin"
        chmod 0755 "$_bin"
        _old_xpin=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "1")
        echo 0 > "$XPIN_ENFORCE" 2>/dev/null || true
        "$_bin" || true
        _rc=$?
        echo "${_old_xpin:-1}" > "$XPIN_ENFORCE" 2>/dev/null || echo 1 > "$XPIN_ENFORCE" 2>/dev/null || true
        rm -f "$_bin" "$_list"
        echo "XPIN_REGISTER_RC=${_rc}"
    )
}

if [ "$MODE" = "--status" ]; then
    _gm=0; _hk=0; _cm=0; _wm=0; _wf=1; _ds=0
    is_mounted "$GUI_ORIG" && _gm=1
    [ -f /run/libteslahook.so ] && is_mounted /usr/lib/libsyslog-ratelimited.so && grep -q "libsyslog-ratelimited.so" /etc/jemalloc.env 2>/dev/null && [ ! -f /run/cockpit/hook_disable_region ] && _hk=1
    is_mounted "$CS_ORIG" && _cm=1
    is_mounted "$WRC_ORIG" && _wm=1
    iptables -C WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null && _wf=0
    [ -f "$DASH_SENTINEL" ] && _ds=1
    _xp="-"
    [ -r "$XPIN_ENFORCE" ] && _xp=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "-")
    _pc=$(count_patched)
    echo "gui_mounted=${_gm}"
    echo "hook_loaded=${_hk}"
    echo "cs_mounted=${_cm}"
    echo "wrc_mounted=${_wm}"
    echo "wifi_summon_fw=${_wf}"
    echo "dashcam_sentinel=${_ds}"
    echo "patched=${_pc}"
    echo "total=14"
    echo "xpin=${_xp}"
    exit 0
fi

if [ "$MODE" = "--restore" ]; then
    mkdir -p /run/cockpit
    touch /run/cockpit/hook_disable_region
    sv stop /service/qtcar-carserver 2>/dev/null || true
    sv stop /service/webrtc-comms 2>/dev/null || true
    umount -l "$GUI_ORIG" 2>/dev/null || true
    umount -l "$VAPI_ORIG" 2>/dev/null || true
    umount -l "$UTILS_ORIG" 2>/dev/null || true
    umount -l "$CS_ORIG" 2>/dev/null || true
    umount -l "$WRC_ORIG" 2>/dev/null || true
    rm -f "$GUI_V2" "$VAPI_V2" "$UTILS_V2" "$CS_V2" "$WRC_V2" "$DASH_SENTINEL"
    iptables -C WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null \
        || iptables -A WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null || true
    sv start /service/webrtc-comms 2>/dev/null || true
    sv start /service/qtcar-carserver 2>/dev/null || true
    echo "RESTORED (disabled region LD_PRELOAD hook & unmounted .v2 copies)"
    if [ "$DO_RESTART" -eq 1 ]; then
        sv restart qtcar-vehicle qtcar
    fi
    exit 0
fi

if [ "$MODE" = "--apply" ]; then
    [ -f "$GUI_ORIG" ] || { echo "SO not found"; exit 1; }

    # 0. 部署/启用 LD_PRELOAD 符号劫持库（替代 libQtCarVAPI 8 处 + libQtCarGUI 8 处地区解锁）
    rm -f /run/cockpit/hook_disable_region
    _hs=$(find_hook_script || true)
    [ -n "$_hs" ] && /bin/sh "$_hs" --apply

    # 1. 已挂载可写副本则原地追加补丁，未挂载则复制出 .v2
    GUI_NEW=0
    if is_mounted "$GUI_ORIG"; then
        GUI_TGT="$GUI_ORIG"
    else
        cp -p "$GUI_ORIG" "$GUI_V2"
        chmod 0755 "$GUI_V2"
        GUI_TGT="$GUI_V2"
        GUI_NEW=1
    fi

    CS_NEW=0
    CS_STOPPED=0
    if is_mounted "$CS_ORIG"; then
        CS_TGT="$CS_ORIG"
        if ! check_hex "$CS_TGT" 0x00c24630 6 "$PATCH_RET1" || ! check_hex "$CS_TGT" 0x00c183f7 2 "$PATCH_JMP27" || ! check_hex "$CS_TGT" 0x009a29cb 2 "$PATCH_SKIP_WGS_SHIFT" || ! check_phone_offset_10m "$CS_TGT"; then
            sv stop /service/qtcar-carserver 2>/dev/null || true
            CS_STOPPED=1
        fi
    else
        cp -p "$CS_ORIG" "$CS_V2"
        chmod 0755 "$CS_V2"
        CS_TGT="$CS_V2"
        CS_NEW=1
    fi

    UTILS_NEW=0
    if is_mounted "$UTILS_ORIG"; then
        UTILS_TGT="$UTILS_ORIG"
    else
        cp -p "$UTILS_ORIG" "$UTILS_V2"
        chmod 0755 "$UTILS_V2"
        UTILS_TGT="$UTILS_V2"
        UTILS_NEW=1
    fi

    VAPI_NEW=0
    if is_mounted "$VAPI_ORIG"; then
        VAPI_TGT="$VAPI_ORIG"
    else
        cp -p "$VAPI_ORIG" "$VAPI_V2"
        chmod 0755 "$VAPI_V2"
        VAPI_TGT="$VAPI_V2"
        VAPI_NEW=1
    fi

    WRC_NEW=0
    WRC_STOPPED=0
    if is_mounted "$WRC_ORIG"; then
        WRC_TGT="$WRC_ORIG"
        if ! check_hex "$WRC_TGT" 0x008ed180 2 "$PATCH_WRC_WIFI"; then
            sv stop /service/webrtc-comms 2>/dev/null || true
            WRC_STOPPED=1
        fi
    else
        cp -p "$WRC_ORIG" "$WRC_V2"
        chmod 0755 "$WRC_V2"
        WRC_TGT="$WRC_V2"
        WRC_NEW=1
    fi

    # 2. 写入 6 处不可由 LD_PRELOAD 替代的二进制补丁（召唤距离 1000m + QtCarServer + webrtc-comms）
    patch_summon_1000m "$GUI_TGT" "SmartSummonLeashTravel(1000m)"    0x02d42fe1 "c5f857c06685c90f85b2010000c5fa114318" "$PATCH_SUMMON_TRAVEL" '\xc7\x43\x18\x00\x00\x7a\x44\x90\x90\x90\x90\x90\x90\x90\x90\x90\x90\x90'
    patch_summon_1000m "$GUI_TGT" "SmartSummonLeashProximity(1000m)" 0x02d43001 "c5f857c06685c90f8582010000c5fa11431c" "$PATCH_SUMMON_PROX"   '\xc7\x43\x1c\x00\x00\x7a\x44\x90\x90\x90\x90\x90\x90\x90\x90\x90\x90\x90'
    patch_seat_keep_panel "$GUI_TGT"
    patch_wifi_sap_coexist "$GUI_TGT"
    patch_seat_force_list "$GUI_TGT" "ForceSeatUI_GUI" "$SEAT_GUI_JE_LIST"

    patch_ret1  "$CS_TGT"   "hasWebcamLocale"                0x00c24630 "55534883ec28"
    patch_jmp27 "$CS_TGT"   "hasMobileDashcamViewer(CN->OK)" 0x00c183f7
    patch_skip_wgs_shift "$CS_TGT"
    patch_phone_offset_10m "$CS_TGT"

    patch_utils_no_restart "$UTILS_TGT"
    patch_seat_force_list "$VAPI_TGT" "ForceSeatUI_VAPI" "$SEAT_VAPI_JE_LIST"
    patch_in_summon_range "$VAPI_TGT"

    patch_webrtc_wifi "$WRC_TGT"

    # 3. 若本次新建了 .v2 副本，则先注册进 XPin 白名单再 mount --bind（全程恢复 XPIN=1）
    if [ "$GUI_NEW" -eq 1 ] || [ "$CS_NEW" -eq 1 ] || [ "$VAPI_NEW" -eq 1 ] || [ "$UTILS_NEW" -eq 1 ] || [ "$WRC_NEW" -eq 1 ]; then
        _reg=""
        [ "$GUI_NEW" -eq 1 ] && _reg="$_reg $GUI_V2"
        [ "$CS_NEW" -eq 1 ] && _reg="$_reg $CS_V2"
        [ "$VAPI_NEW" -eq 1 ] && _reg="$_reg $VAPI_V2"
        [ "$UTILS_NEW" -eq 1 ] && _reg="$_reg $UTILS_V2"
        [ "$WRC_NEW" -eq 1 ] && _reg="$_reg $WRC_V2"
        # shellcheck disable=SC2086
        register_xpin_exceptions $_reg
        [ "$GUI_NEW" -eq 1 ] && mount --bind "$GUI_V2" "$GUI_ORIG"
        [ "$VAPI_NEW" -eq 1 ] && mount --bind "$VAPI_V2" "$VAPI_ORIG"
        [ "$UTILS_NEW" -eq 1 ] && mount --bind "$UTILS_V2" "$UTILS_ORIG"
        if [ "$CS_NEW" -eq 1 ]; then
            sv stop /service/qtcar-carserver 2>/dev/null || true
            mount --bind "$CS_V2" "$CS_ORIG"
            sv start /service/qtcar-carserver 2>/dev/null || true
        fi
        if [ "$WRC_NEW" -eq 1 ]; then
            sv stop /service/webrtc-comms 2>/dev/null || true
            mount --bind "$WRC_V2" "$WRC_ORIG"
            sv start /service/webrtc-comms 2>/dev/null || true
        fi
    fi
    [ "$CS_STOPPED" -eq 1 ] && sv start /service/qtcar-carserver 2>/dev/null || true
    [ "$WRC_STOPPED" -eq 1 ] && sv start /service/webrtc-comms 2>/dev/null || true

    # 4. 放行纯 Wi-Fi 召唤视频流（移除 WEBCAM 链对 summon-webcam cgroup 65794 走 wlan0 的 DROP）
    while iptables -C WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null; do
        iptables -D WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null || break
    done

    # 5. 立刻建立 /tmp/dashcam/remote_dashcam_enabled
    if [ -d /tmp/dashcam ]; then
        printf '1' > "$DASH_SENTINEL" 2>/dev/null || true
        chown tesla:tesla "$DASH_SENTINEL" 2>/dev/null || true
        chmod 0664 "$DASH_SENTINEL" 2>/dev/null || true
    fi

    [ -r "$XPIN_ENFORCE" ] && echo "XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo '-')"
    echo "PATCHED=$(count_patched)/14 (LD_PRELOAD=33_syms)"

    if [ "$DO_RESTART" -eq 1 ]; then
        sv restart webrtc-comms qtcar-carserver qtcar-vehicle qtcar
    fi
    exit 0
fi

echo "Usage: $0 {--apply [--restart]|--restore [--restart]|--status}"
exit 1
