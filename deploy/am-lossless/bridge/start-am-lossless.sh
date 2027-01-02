#!/bin/sh
# start-am-lossless.sh — 零拷贝架构：
#   1. 确保 /home/tesla/media-webapp -> /opt/media-webapp 绑定
#   2. 清理旧的 /home/_usb_music 副本，不再复制任何音频文件到 /home
#   3. 启动 socat 127.0.0.1:18766 零拷贝只读 HTTP 服务直读 /mnt/usb/Music
#   4. 以 root 扫描 /mnt/usb/Music 生成 _usb_music_index.json（指向 http://127.0.0.1:18766/...）
#   5. 启动 Node v20 桥接服务 (127.0.0.1:18765) 并生成 _am_status.json
set -e

NODE="/opt/tesla-wmpf/bin/node"
SOCAT="/usr/bin/socat"
BASE="/home/tesla/am-lossless"
WEB="/home/tesla/media-webapp"
SCRIPT="${BASE}/am-lossless-bridge.mjs"
USB_HANDLER="${BASE}/usb-http-handler.sh"
DATA="${BASE}/data"
INDEX="${DATA}/usb_index.json"
LOG="${BASE}/bridge.log"
USB_MUSIC="/mnt/usb/Music"
USB_STREAM_BASE="http://127.0.0.1:18766"

# Only the music supervisor owns the two child processes.
exec 8>/run/teslalab-am-action.lock
flock -n 8 || { echo "音乐服务正在处理另一项操作"; exit 1; }
command -v pgrep >/dev/null && command -v ss >/dev/null || exit 1
for pid in $(pgrep -f '^/run/runsvdir-am /home/tesla/am-lossless/am-supervisor[.]sh$' || true); do
    kill -TERM "$pid" 2>/dev/null || true
    tries=0
    while kill -0 "$pid" 2>/dev/null; do
        tries=$((tries+1))
        [ "$tries" -lt 60 ] || { echo "音乐守护未退出"; exit 1; }
        sleep 0.1
    done
done
sleep 0.4
if ss -tln | grep -Eq ':1876[56] '; then
    echo "音乐端口仍被使用，已取消操作"
    exit 1
fi
[ "$1" != "--stop" ] || exit 0
mkdir -p "${BASE}" "${DATA}"
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "$source_dir" != "$BASE" ]; then
    for file in am-supervisor.sh am-lossless-bridge.mjs usb-http-handler.sh start-am-lossless.sh; do
        cp -p "$source_dir/$file" "$BASE/$file.next"
        mv -f "$BASE/$file.next" "$BASE/$file"
    done
    chmod 0644 "$BASE/am-lossless-bridge.mjs"
    chmod 0755 "$BASE/am-supervisor.sh" "$BASE/start-am-lossless.sh" "$BASE/usb-http-handler.sh"
fi

# 1. 确保 /opt/media-webapp 绑定到完整的可写源目录（缺失核心 HTML 时先补拷原厂基底，仍不完整则拒绝挂载）
if ! [ -s "${WEB}/index.html" ] || ! [ -s "${WEB}/200.html" ] || ! [ -s "${WEB}/apple.html" ]; then
    if ! grep -q " /opt/media-webapp " /proc/mounts 2>/dev/null && \
       [ -s "/opt/media-webapp/index.html" ] && [ -s "/opt/media-webapp/200.html" ] && [ -s "/opt/media-webapp/apple.html" ]; then
        mkdir -p "${WEB}"
        cp -a /opt/media-webapp/. "${WEB}/"
        chown -R tesla:tesla "${WEB}" 2>/dev/null || true
        echo "[start] initialized ${WEB} from /opt/media-webapp"
    fi
fi
if ! [ -s "${WEB}/index.html" ] || ! [ -s "${WEB}/200.html" ] || ! [ -s "${WEB}/apple.html" ]; then
    echo "[start] 拒绝挂载: ${WEB} 缺少原厂 HTML 入口文件" >&2
    exit 1
fi
if ! grep -q " /opt/media-webapp " /proc/mounts 2>/dev/null; then
    mount --bind "${WEB}" /opt/media-webapp
    echo "[start] bind-mounted ${WEB} -> /opt/media-webapp"
fi

# Leave any pre-existing music directories untouched.

# 3. 通过 /run/runsvdir-am 软链启动常驻父守护，托管 socat(18766) 与 node(18765)
#    (PPID=1 仅留 comm=runsvdir-am，豁免 runmode_helper 跨哨兵/低功耗强杀)
ln -sf /bin/sh /run/runsvdir-am
chmod +x "${BASE}/am-supervisor.sh" 2>/dev/null || true
: > "${LOG}"
if command -v setsid >/dev/null 2>&1; then
    setsid /run/runsvdir-am "${BASE}/am-supervisor.sh" 8>&- >/dev/null 2>&1 </dev/null &
else
    nohup /run/runsvdir-am "${BASE}/am-supervisor.sh" 8>&- >/dev/null 2>&1 </dev/null &
fi
echo "[start] /run/runsvdir-am supervisor started (pid=$!)"

# 4. 以 root 扫描 /mnt/usb/Music 生成索引 _usb_music_index.json（零拷贝指向 18766）
/bin/sh -c '
MUSIC_DIR="$1"
OUT_FILE="$2"
STREAM_BASE="$3"
TMP_FILE="${OUT_FILE}.tmp"
if [ ! -d "${MUSIC_DIR}" ]; then
    echo "[]" > "${OUT_FILE}"
    cp -f "${OUT_FILE}" "/home/tesla/media-webapp/_usb_music_index.json" 2>/dev/null || true
    exit 0
fi
printf "[" > "${TMP_FILE}"
first=1
for f in "${MUSIC_DIR}"/*; do
    [ -f "$f" ] || continue
    name="${f##*/}"
    case "$name" in
        .*|*.part|*.tmp) continue ;;
        *.flac|*.FLAC) fmt="flac"; base="${name%.*}" ;;
        *.m4a|*.M4A|*.alac|*.ALAC) fmt="alac"; base="${name%.*}" ;;
        *) continue ;;
    esac
    size=$(stat -c "%s" "$f" 2>/dev/null || echo 0)
    mtime=$(stat -c "%Y" "$f" 2>/dev/null || echo 0)
    [ "${size}" -ge 1024 ] 2>/dev/null || continue
    case "$base" in
        *" - "*)
            artist="${base%% - *}"
            title="${base#* - }"
            ;;
        *)
            artist=""
            title="$base"
            ;;
    esac
    esc_name=$(printf "%s" "$name" | sed "s/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g")
    esc_artist=$(printf "%s" "$artist" | sed "s/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g")
    esc_title=$(printf "%s" "$title" | sed "s/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g")
    enc_name=$(printf "%s" "$name" | sed "s/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/\"/%22/g")
    lyric_url=""
    if [ -f "${MUSIC_DIR}/${base}.ttml" ]; then
        enc_lyr=$(printf "%s.ttml" "$base" | sed "s/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/\"/%22/g")
        lyric_url="${STREAM_BASE}/${enc_lyr}"
    elif [ -f "${MUSIC_DIR}/${base}.lrc" ]; then
        enc_lyr=$(printf "%s.lrc" "$base" | sed "s/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/\"/%22/g")
        lyric_url="${STREAM_BASE}/${enc_lyr}"
    fi
    if [ "$first" -eq 0 ]; then printf "," >> "${TMP_FILE}"; fi
    first=0
    printf "{\"adamId\":\"\",\"artist\":\"%s\",\"title\":\"%s\",\"fileName\":\"%s\",\"format\":\"%s\",\"sizeBytes\":%s,\"modTime\":%s,\"streamUrl\":\"%s/%s\",\"lyricUrl\":\"%s\"}" \
        "$esc_artist" "$esc_title" "$esc_name" "$fmt" "$size" "$mtime" "$STREAM_BASE" "$enc_name" "$lyric_url" >> "${TMP_FILE}"
done
printf "]" >> "${TMP_FILE}"
mv -f "${TMP_FILE}" "${OUT_FILE}"
cp -f "${OUT_FILE}" "/home/tesla/media-webapp/_usb_music_index.json" 2>/dev/null || true
' -- "${USB_MUSIC}" "${INDEX}" "${USB_STREAM_BASE}"
echo "[start] usb_index.json generated: $(wc -c < "${INDEX}" 2>/dev/null || echo 0) bytes"

# 5. 等待 runsvdir-am 托管的 Node 桥接服务首次 wrapper 探测完成（最多 8 秒）
STATUS_JSON=""
for i in 1 2 3 4 5 6 7 8; do
    sleep 1
    STATUS_JSON=$(curl -fsS --noproxy "*" --max-time 2 http://127.0.0.1:18765/api/status || true)
    case "${STATUS_JSON}" in
        *'"wrapperAlive":true'*) break ;;
    esac
done
[ -n "$STATUS_JSON" ] && ss -tln | grep -q ':18766 ' || { echo "音乐桥或 USB 未就绪"; exit 1; }
echo "${STATUS_JSON}"

# 6. 生成同源静态状态文件 _am_status.json
if [ -n "${STATUS_JSON}" ]; then
    printf "%s" "${STATUS_JSON}" > "/home/tesla/media-webapp/_am_status.json"
fi
echo "[start] _am_status.json updated: $(wc -c < /home/tesla/media-webapp/_am_status.json 2>/dev/null || echo 0) bytes"
