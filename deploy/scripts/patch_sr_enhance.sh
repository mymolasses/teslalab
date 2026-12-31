#!/bin/sh
# patch_sr_enhance.sh — SR 显示增强 (lane-smooth-tesla) 独立开关脚本 (POSIX sh, 零 Python 依赖)
# 仅适配 2026.26.200.11 (非 fsd-cn) 基线：严格校验原件与产物 SHA-256，全程保持 XPIN=1。
# 用法: sh patch_sr_enhance.sh {--status|--apply [--restart]|--restore [--restart]}
set -eu

LIB_ORIG="/usr/tesla/UI/lib/libApVizGodot.so.1.0.0"
ZIP_ORIG="/usr/tesla/UI/assets/ap_visualization.zip"
LIB_V2="/run/libApVizGodot.so.1.0.0.sr"
ZIP_V2="/run/ap_visualization.zip.sr"
XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"

ORIG_LIB_SHA="2b302656634bd2acfbfc0e7c4e16c07c253bddf3503e00a7b60e6acda98faa6d"
ORIG_ZIP_SHA="c87b77f94d0cb5871e52e81ac01ff29b68f5fd1f41a77a7e33fe004ced9eabf0"
NEW_LIB_SHA="abfd2767deb40648d5a44ca13d1edcb7cdd85c99d646232eb8528c27f71dba72"
NEW_ZIP_SHA="21f48008967ac11fc1a382b255876edb7f3379e919b12381a275b110e69f9ba1"

# 260-byte static x86-64 ELF: ioctl(/sys/kernel/security/xpin/control, 0x40045801, &open("/run/xpin_libs.list"))
XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

is_mounted() {
    grep -q " $1 " /proc/mounts 2>/dev/null
}

file_sha() {
    sha256sum "$1" 2>/dev/null | awk '{print $1}'
}

register_xpin_lib() {
    _lib="$1"
    for _helper in /run/cockpit/scripts/xpin_register.sh /home/tesla/xpin_register.sh; do
        if [ -x "$_helper" ]; then
            /bin/sh "$_helper" "$_lib" && return 0
        fi
    done
    _ino=$(stat -c '%i' "$_lib" 2>/dev/null || ls -i "$_lib" 2>/dev/null | awk '{print $1}' || echo "0")
    if grep -qxF "${_lib}:${_ino}" "$XPIN_LEDGER" 2>/dev/null; then
        return 0
    fi
    printf '%s\n' "$_lib" > /run/xpin_libs.list
    printf '%s' "$XPIN_ADD_B64" | base64 -d > /run/xpin_add_sr
    chmod 0755 /run/xpin_add_sr
    if /run/xpin_add_sr >/dev/null 2>&1; then
        printf '%s:%s\n' "$_lib" "$_ino" >> "$XPIN_LEDGER" 2>/dev/null || true
    fi
    rm -f /run/xpin_add_sr /run/xpin_libs.list
}

apply_blob_patch() {
    _tgt="$1"
    _blob="$2"
    _manifest="$3"
    printf '%s\n' "$_manifest" | while read -r _dst _src _len; do
        [ -n "${_dst:-}" ] || continue
        dd if="$_blob" bs=1 skip="$_src" count="$_len" 2>/dev/null | \
            dd of="$_tgt" bs=1 seek="$_dst" count="$_len" conv=notrunc 2>/dev/null
    done
}

LIB_MANIFEST='
32 0 3
56 3 1
577384 4 7
577496 11 8
577600 19 7
1313083 26 10
1313552 36 129
1317266 165 7
1352432 172 6
1352976 178 35
1353217 213 5
1353951 218 6
1355988 224 9
1356060 233 9
1356442 242 6
1358428 248 6
1359279 254 6
1439984 260 12
1473216 272 5
1478682 277 2
1478749 279 2
1582881 281 2
1607408 283 7
1607570 290 5
1670048 295 6
1928631 301 1
1968243 302 2
2049900 304 3
2049950 307 6
2245214 313 7
2246032 320 2
2251260 322 6
2340240 328 287616
'

ZIP_MANIFEST='
161866010 0 10
161866055 10 1049
161881962 1059 10
161882002 1069 600
161883012 1669 10
161883056 1679 581
161884053 2260 10
161884095 2270 581
162943978 2851 10
162945933 2861 10
162946070 2871 10
162946215 2881 10
'

emit_lib_blob() {
    base64 -d <<'SR_LIB_EOF' | gzip -dc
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
zcP2O3syL7/7spdPWE63FXH0yyesyF55+UTzkfFnVqtWtU5u7lNNMj0sFqyTCb/gM6X+yCYjy9zy
q+z0OPH8JH0x+NNkvNaRCTG9LJNR13e2y39rrZ4LDkuer6mcvqgexH7FirllIHdXWa4e1eICLhkS
NpS7XebW5dlqfs11hV09ViQuZeqVIcYbyrViMUveRibvkMzlBSpQpiivpU5CpbLxF3e3BSRGVnpO
kceRZ9qsNq1qwHtDjahji8ytN0iEoXrZ+GNVLv9t7hIzYmZnHqpIzS73WK6D6qHcFbozVBTrj8mt
iSwVKZGOVCSR9oVi4RK33KqkQDYNBSreG+bWn2bpSfV1f2RArcD2+yNHpek+2CVfKfvTOW3MUp+W
y2RqCe6ymw+FXQdDsUCJ23LJinzZNvXEaj1S87wV+0VcRqzkhjI18Tw6+FKWnmW3qbeTGF4dw5BX
HvyeuucGNT/JIqlEuoiqinDsmTckeTgWK1YFN+pt7lNTm5qHl/VcKqsdLiv2jMolczuf6u53yMd/
Q7Vs6hPyzN3m1mPp4XfWq279dkfNrWpAfs7VNFkXc8qjC1pKT5Xgk+FYm6qssCsh07RP3du9WwYs
94sqw67EY0/E/S1vqraZaYzm9i/o/AvcL6Rb5eTm/S+kv/v3he0jz7l2qYZutn1SPWY0GPfbuoFH
pfCiwV1DxWP6/TwLdTOt91zz12rgrVusBtxZ72frNeP+ZMfF2apAXZkQcmktOsl92Vp0SX3cPmNJ
pSeOT5Lm2hKtkVe8N2CHs6qSF7y6CGUfW6n3BeGs2bJ1Zzl7kxtUmW1Pt8SazerZturHqA+26qF1
T/ZlQ+v27PTQqtfiz8pJV+fn5/TI8qFRmoijWoiME7Fn9N1GSn+lms3FNnHdYzL+qppXBSHloSpe
Fc0HqluXWYesheyBYGy5K3hbo2Fu+bSMIqkZfjueSl1WmuHosnhqoO1s85TM+OI7K2vhMb9ZvVdG
pKGnZACqqXjLbH1CDsL2b3XvHnx81PlTt1Vz2H0Sb2iPbMYHU/2/KVn7hOyxcOzJYon4V6rxvDk+
VKpeN1l/M87dWC7DgneS2nxcdfS71CZbnU5Wm7vV6eJidaF06HqX/odN2B5T/eNN1YNODs5ON6vg
G5eunBycpgI3epe9IZuak3K7hn1WbLH75y6f+mqY7tadqezVswlXs1sK/KgVu6Vffust1xHp+fMs
116ru1uanP7HxsrduWq3endJV+KehtW7c2RtOZwcqLuQ3NdwTl15fHepOpQg+TyqO53saDgtUUaT
J+qd5JK6vckXJVwdd9TJmqZgpc4gJTHfkdDTkmfd6t25lw6lSxas3u2W1pmJLdNWlnQYt7llTbqX
N76ZfvANZfslxlXd1boSX1S96YV0L7ra0evRmfdf+v+GroT0Wv+QGelMN9x8VQnrbpCviBNydreU
Rbmq2zXu5pKN18jJ283FG6+ScaJDPvD6hp5KJ8qLqf98tuivj7rXZSqfr9eT+xqOSa/6lYSdlpI4
KdP625lV3PwGub6rMJ268iG1Xy7FsqC+W34HkjfX7e/yL5DPypvrescP9qnJIvGoese9yZs7elxd
nfVL3mx3epq7JPO96n+jV6f/9Zpo7OwzjM2L1Pz5zW9cKfu4/DYvLGswF0rYogN9YbXfLH9VfX19
C+9b1lZV3P3zuGHMThhGVdW3T/6gZtu2bbc/+Dl77vGNRSof9dsjcftUYWbCtP8BF9EWWchkBAA=
SR_LIB_EOF
}

emit_zip_blob() {
    base64 -d <<'SR_ZIP_EOF' | gzip -dc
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
/yOn1f8l8j9P+A+xf9Z/AKxOuTdLCwAA
SR_ZIP_EOF
}

MODE="${1:---status}"
DO_RESTART=0
for _a in "$@"; do
    [ "$_a" = "--restart" ] && DO_RESTART=1
done

if [ "$MODE" = "--status" ]; then
    _lm=0; _zm=0; _ap=0; _sup="unknown"; _xp="-"
    is_mounted "$LIB_ORIG" && _lm=1
    is_mounted "$ZIP_ORIG" && _zm=1
    _lsha=$(file_sha "$LIB_ORIG" || true)
    _zsha=$(file_sha "$ZIP_ORIG" || true)
    if [ "$_lsha" = "$NEW_LIB_SHA" ] && [ "$_zsha" = "$NEW_ZIP_SHA" ]; then
        _ap=1; _sup="patched"
    elif [ "$_lsha" = "$ORIG_LIB_SHA" ] && [ "$_zsha" = "$ORIG_ZIP_SHA" ]; then
        _sup="stock"
    fi
    [ -r "$XPIN_ENFORCE" ] && _xp=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "-")
    echo "sr_enabled=${_ap}"
    echo "lib_mounted=${_lm}"
    echo "zip_mounted=${_zm}"
    echo "baseline=${_sup}"
    echo "xpin=${_xp}"
    exit 0
fi

if [ "$MODE" = "--restore" ]; then
    sv stop apviz >/dev/null 2>&1 || true
    if is_mounted "$LIB_ORIG"; then umount -l "$LIB_ORIG" 2>/dev/null || true; fi
    if is_mounted "$ZIP_ORIG"; then umount -l "$ZIP_ORIG" 2>/dev/null || true; fi
    rm -f "$LIB_V2" "$ZIP_V2"
    if [ "$DO_RESTART" -eq 1 ]; then
        sv start apviz >/dev/null 2>&1 || true
    else
        sv start apviz >/dev/null 2>&1 || true
    fi
    echo "SR_RESTORED (unmounted .sr copies and restarted apviz)"
    exit 0
fi

if [ "$MODE" = "--apply" ]; then
    _lsha=$(file_sha "$LIB_ORIG" || true)
    _zsha=$(file_sha "$ZIP_ORIG" || true)
    if [ "$_lsha" = "$NEW_LIB_SHA" ] && [ "$_zsha" = "$NEW_ZIP_SHA" ]; then
        echo "OK (already patched)"
        exit 0
    fi
    if [ "$_lsha" != "$ORIG_LIB_SHA" ] || [ "$_zsha" != "$ORIG_ZIP_SHA" ]; then
        echo "ABORT baseline mismatch: lib=${_lsha} zip=${_zsha}" >&2
        exit 2
    fi

    _tmp_dir=$(mktemp -d /tmp/sr-build.XXXXXX)
    trap 'rm -rf "$_tmp_dir"' EXIT

    emit_lib_blob > "$_tmp_dir/lib.blob"
    emit_zip_blob > "$_tmp_dir/zip.blob"

    cp -p "$LIB_ORIG" "$LIB_V2"
    chmod 0755 "$LIB_V2"
    apply_blob_patch "$LIB_V2" "$_tmp_dir/lib.blob" "$LIB_MANIFEST"
    _new_l=$(file_sha "$LIB_V2" || true)
    if [ "$_new_l" != "$NEW_LIB_SHA" ]; then
        rm -f "$LIB_V2"
        echo "ABORT lib verify failed: got=${_new_l} exp=${NEW_LIB_SHA}" >&2
        exit 1
    fi

    cp -p "$ZIP_ORIG" "$ZIP_V2"
    chmod 0644 "$ZIP_V2"
    apply_blob_patch "$ZIP_V2" "$_tmp_dir/zip.blob" "$ZIP_MANIFEST"
    _new_z=$(file_sha "$ZIP_V2" || true)
    if [ "$_new_z" != "$NEW_ZIP_SHA" ]; then
        rm -f "$LIB_V2" "$ZIP_V2"
        echo "ABORT zip verify failed: got=${_new_z} exp=${NEW_ZIP_SHA}" >&2
        exit 1
    fi

    register_xpin_lib "$LIB_V2"
    sv stop apviz >/dev/null 2>&1 || true
    mount --bind "$LIB_V2" "$LIB_ORIG"
    mount --bind "$ZIP_V2" "$ZIP_ORIG"
    sv start apviz >/dev/null 2>&1 || true

    echo "OK SR_ENHANCE_APPLIED lib=verified zip=verified xpin=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo '-')"
    exit 0
fi

echo "Usage: $0 {--status|--apply [--restart]|--restore [--restart]}" >&2
exit 2
