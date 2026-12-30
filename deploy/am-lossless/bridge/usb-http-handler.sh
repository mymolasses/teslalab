#!/bin/sh
# usb-http-handler.sh — 由 socat (127.0.0.1:18766) 调用的零拷贝 U 盘只读 HTTP 服务
# 直接读取 /mnt/usb/Music，支持 CORS、OPTIONS、HEAD、GET 与 HTTP 206 Range 拖动。

MUSIC_DIR="/mnt/usb/Music"

# 1. 读取请求行
IFS= read -r req_line || exit 0
req_line=$(printf "%s" "$req_line" | tr -d '\r')
method=$(printf "%s" "$req_line" | awk '{print $1}')
raw_path=$(printf "%s" "$req_line" | awk '{print $2}')

# 2. 读取请求头（提取 Range 与 Content-Length）
range_hdr=""
content_len=0
while IFS= read -r line; do
    line=$(printf "%s" "$line" | tr -d '\r')
    [ -z "$line" ] && break
    case "$line" in
        [Rr][Aa][Nn][Gg][Ee]:*)
            range_hdr=$(printf "%s" "$line" | sed 's/^[^:]*:[[:space:]]*//')
            ;;
        [Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Ll][Ee][Nn][Gg][Tt][Hh]:*)
            content_len=$(printf "%s" "$line" | sed 's/^[^:]*:[[:space:]]*//' | tr -dc '0-9')
            [ -z "$content_len" ] && content_len=0
            ;;
    esac
done

send_cors() {
    printf "Access-Control-Allow-Origin: *\r\n"
    printf "Access-Control-Allow-Methods: GET, HEAD, POST, PUT, OPTIONS\r\n"
    printf "Access-Control-Allow-Headers: Range, Content-Type\r\n"
    printf "Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n"
    printf "Connection: close\r\n"
}

if [ "$method" = "OPTIONS" ]; then
    printf "HTTP/1.1 204 No Content\r\n"
    send_cors
    printf "\r\n"
    exit 0
fi

# 3. 剥离查询串和前导斜杠
clean_path="${raw_path%%\?*}"
clean_path="${clean_path#/}"

# U 盘双语歌词缓存读写接口：GET/POST /__lyric_cache/<id>.ttml
case "$clean_path" in
    __retention/*)
        hist="$MUSIC_DIR/.tl-history"
        answer(){
            body="{\"ok\":$1,\"days\":${days:-30},\"tracked\":${tracked:-0},\"removed\":${removed:-0}}"
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        }
        [ "$method" = POST ] && [ -d "$MUSIC_DIR" ] && [ "$content_len" -le 4096 ] || answer false
        payload=$(head -c "$content_len")
        mkdir -p "$hist" || answer false
        op=${clean_path#__retention/}
        if [ "$op" = scan ]; then
            exec 8>"$hist/.scan"
            flock -n 8 || answer false
        fi
        exec 9>"$hist/.lock"
        flock -w 20 9 || answer false
        valid_days(){
            case "$1" in ''|*[!0-9]*|0?*) return 1;; esac
            [ "$1" -le 3650 ]
        }
        reload_days(){
        days=30
        if [ -f "$hist/.days" ]; then
            read -r saved < "$hist/.days" && valid_days "$saved" || answer false
            days=$saved
        fi
        }
        reload_days
        now=$(date +%s)
        [ "$now" -ge 1704067200 ] || answer false
        record(){
            printf '%s %s\n' "$now" "$stamp" > "$hist/.tmp" && mv -f "$hist/.tmp" "$hist/$name" || answer false
        }
        track(){
            name=${file##*/}
            case "$name" in .*|*'
'*) return 0;; *.flac|*.FLAC|*.alac|*.ALAC|*.m4a|*.M4A) ;; *) return 0;; esac
            [ -f "$file" ] && [ ! -L "$file" ] || return 0
            stamp=$(stat -c "%s:%Y" "$file") || return 0
            tracked=$((tracked+1))
            if [ "$op" = played ] || [ ! -f "$hist/$name" ] || ! read -r last old < "$hist/$name" || [ "$old" != "$stamp" ]; then
                record
                return 0
            fi
            case "$last" in ''|*[!0-9]*|0*) record; return 0;; esac
            [ "$days" -gt 0 ] && [ "$last" -ge 1704067200 ] && [ "$last" -lt "$((now-days*86400))" ] || return 0
            case "
$payload
" in *"
$name
"*) return 0;; esac
            if [ -f "$hist/.active/$name" ]; then
                read -r lease < "$hist/.active/$name" || return 0
                case "$lease" in ''|*[!0-9]*) return 0;; esac
                [ "$lease" -lt "$((now-300))" ] || return 0
                rm -f "$hist/.active/$name"
            fi
            [ "$(stat -c "%s:%Y" "$file")" = "$stamp" ] || return 0
            if rm "$file"; then
                rm -f "$hist/$name"
                removed=$((removed+1))
            fi
        }
        tracked=0; removed=0
        case "$op" in
            status) ;;
            days) valid_days "$payload" || answer false
                printf '%s\n' "$payload" > "$hist/.tmp" && mv -f "$hist/.tmp" "$hist/.days" || answer false
                days=$payload ;;
            played) case "$payload" in */*|'') answer false;; esac
                file="$MUSIC_DIR/$payload"; track; [ "$tracked" = 1 ] || answer false ;;
            active)
                mkdir -p "$hist/.active" || answer false
                while IFS= read -r name; do
                    case "$name" in ''|.*|*/*) continue;; esac
                    [ -f "$MUSIC_DIR/$name" ] || continue
                    printf '%s\n' "$now" > "$hist/.active/$name" || answer false
                done <<ACTIVE
$payload
ACTIVE
                ;;
            scan)
                batch=0
                for file in "$MUSIC_DIR"/*; do
                    track
                    batch=$((batch+1))
                    if [ "$batch" -ge 24 ]; then
                        flock -u 9 || answer false
                        sleep 0.04
                        flock -w 20 9 || answer false
                        reload_days
                        [ "$days" -gt 0 ] || break
                        batch=0
                    fi
                done ;;
            *) answer false ;;
        esac
        answer true
        ;;
    __card_width)
        WIDTH_FILE="/home/tesla/teslalab-card-width"
        UIML_CARD_ORIG="/usr/tesla/UI/assets/uiml/media_card.uiml"
        UIML_CARD_RUN="/run/media_card.uiml"
        SRC_UIML="/home/tesla/root-cockpit/am-lossless/uiml/media_card.uiml"
        [ -f "$SRC_UIML" ] || SRC_UIML="/run/cockpit/am-lossless/uiml/media_card.uiml"
        [ -f "$SRC_UIML" ] || SRC_UIML="/home/tesla/am-lossless/uiml/media_card.uiml"
        cur_w=$(cat "$WIDTH_FILE" 2>/dev/null | tr -dc '0-9')
        case "$cur_w" in ''|*[!0-9]*) cur_w=80 ;; esac
        if [ "$cur_w" -lt 70 ] || [ "$cur_w" -gt 117 ]; then cur_w=80; fi
        mounted=false
        grep -q " $UIML_CARD_ORIG " /proc/mounts 2>/dev/null && mounted=true
        if [ "$method" = "GET" ]; then
            body="{\"ok\":true,\"width\":$cur_w,\"min\":70,\"max\":117,\"default\":117,\"mounted\":$mounted}"
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        payload=""
        [ "$content_len" -gt 0 ] && [ "$content_len" -le 4096 ] && payload=$(head -c "$content_len")
        req_w=$(printf "%s" "$payload" | sed -nE 's/.*"width"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p')
        [ -n "$req_w" ] || req_w=$(printf "%s" "$payload" | tr -dc '0-9')
        do_restart=0
        case "$payload" in *'"restart":true'*|*'"restart": true'*|*'restart=1'*) do_restart=1 ;; esac
        case "$req_w" in ''|*[!0-9]*)
            body='{"ok":false,"error":"invalid width"}'
            printf "HTTP/1.1 400 Bad Request\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0 ;;
        esac
        if [ "$req_w" -lt 70 ] || [ "$req_w" -gt 117 ]; then
            body='{"ok":false,"error":"width out of range (70-117)"}'
            printf "HTTP/1.1 400 Bad Request\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        if [ ! -f "$SRC_UIML" ]; then
            body='{"ok":false,"error":"media_card.uiml template not found"}'
            printf "HTTP/1.1 500 Internal Server Error\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        card_tmp="$UIML_CARD_RUN.tmp.$$"
        sed -E "/name=\"(Lyrics|Shuffle|Repeat)\"/ {s/Width:[0-9]+;/Width:$req_w;/g;s/width=\"[0-9]+\"/width=\"$req_w\"/g;}" "$SRC_UIML" > "$card_tmp"
        if [ "$(grep -c "Width:$req_w;.*width=\"$req_w\"" "$card_tmp" 2>/dev/null || echo 0)" -eq 3 ]; then
            grep -q " $UIML_CARD_ORIG " /proc/mounts 2>/dev/null && umount -l "$UIML_CARD_ORIG" 2>/dev/null || true
            mv -f "$card_tmp" "$UIML_CARD_RUN"
            chmod 0644 "$UIML_CARD_RUN"
            mount --bind "$UIML_CARD_RUN" "$UIML_CARD_ORIG"
            printf "%s\n" "$req_w" > "$WIDTH_FILE.tmp.$$" && mv -f "$WIDTH_FILE.tmp.$$" "$WIDTH_FILE"
            restarted=false
            if [ "$do_restart" -eq 1 ]; then
                restarted=true
                (sleep 1; /sbin/sv restart qtcar >/tmp/am_qtcar_restart.log 2>&1) >/dev/null 2>&1 &
            fi
            body="{\"ok\":true,\"width\":$req_w,\"mounted\":true,\"restarted\":$restarted}"
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        rm -f "$card_tmp"
        body='{"ok":false,"error":"failed to patch media_card.uiml"}'
        printf "HTTP/1.1 500 Internal Server Error\r\n"
        send_cors
        printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
        exit 0
        ;;
    __restart_qtcar)
        (sleep 1; /sbin/sv restart qtcar >/tmp/am_qtcar_restart.log 2>&1) >/dev/null 2>&1 &
        body='{"ok":true,"restarting":"qtcar"}'
        printf "HTTP/1.1 200 OK\r\n"
        send_cors
        printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
        exit 0
        ;;
    __lyric_cache/*.ttml)
        cache_name="${clean_path#__lyric_cache/}"
        cache_id="${cache_name%.ttml}"
        case "$cache_id" in
            ""|*[!A-Za-z0-9._-]*)
                printf "HTTP/1.1 400 Bad Request\r\n"
                send_cors
                printf "Content-Length: 0\r\n\r\n"
                exit 0
                ;;
        esac
        CACHE_DIR="${MUSIC_DIR}/.lyrics_cache"
        cache_file="${CACHE_DIR}/${cache_id}.ttml"
        if [ "$method" = "POST" ] || [ "$method" = "PUT" ]; then
            if [ ! -d "/mnt/usb" ] || [ "$content_len" -le 0 ] || [ "$content_len" -gt 1048576 ]; then
                printf "HTTP/1.1 400 Bad Request\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 12\r\n\r\n{\"ok\":false}"
                exit 0
            fi
            mkdir -p "$MUSIC_DIR" "$CACHE_DIR" 2>/dev/null || true
            tmp_lyr="${cache_file}.tmp.$$"
            if head -c "$content_len" > "$tmp_lyr" 2>/dev/null &&
               saved_sz=$(stat -c "%s" "$tmp_lyr") &&
               [ "$saved_sz" -eq "$content_len" ] && [ ! -d "$cache_file" ] &&
               mv -f "$tmp_lyr" "$cache_file"; then
                body="{\"ok\":true,\"bytes\":${saved_sz}}"
                printf "HTTP/1.1 200 OK\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            else
                rm -f "$tmp_lyr" 2>/dev/null
                printf "HTTP/1.1 500 Internal Server Error\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 12\r\n\r\n{\"ok\":false}"
            fi
            exit 0
        fi
        if [ "$method" = "GET" ] || [ "$method" = "HEAD" ]; then
            if [ ! -f "$cache_file" ]; then
                printf "HTTP/1.1 404 Not Found\r\n"
                send_cors
                printf "Content-Length: 0\r\n\r\n"
                exit 0
            fi
            csz=$(stat -c "%s" "$cache_file" 2>/dev/null || echo 0)
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/xml; charset=utf-8\r\nContent-Length: %s\r\n\r\n" "$csz"
            [ "$method" = "GET" ] && cat "$cache_file"
            exit 0
        fi
        ;;
    __track_part/*)
        # POST /__track_part/session/offset/operation/filename
        reply_part() {
            if [ "$1" = ok ]; then status="200 OK"; body="{\"ok\":true,\"bytes\":$2}"
            else status="409 Conflict"; body="{\"ok\":false,\"error\":\"$1\"}"; fi
            printf "HTTP/1.1 %s\r\n" "$status"
            send_cors
            printf "Content-Type: application/json\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        }
        rest=${clean_path#__track_part/}
        sid=${rest%%/*}; rest=${rest#*/}
        offset=${rest%%/*}; rest=${rest#*/}
        op=${rest%%/*}; raw=${rest#*/}
        case "$sid" in ''|*[!a-z0-9]*) reply_part session ;; esac
        case "$offset" in ''|*[!0-9]*) reply_part offset ;; esac
        [ "$method" = POST ] && [ "${#sid}" -le 48 ] && [ "${#offset}" -le 9 ] && [ "$content_len" -le 4194304 ] || reply_part size
        [ -d /mnt/usb ] || reply_part unplugged
        work="$MUSIC_DIR/.tl-parts"
        part="$work/$sid.part"
        if [ "$op" = cancel ]; then rm -f "$part"; reply_part ok 0; fi
        if [ "$op" = start ]; then
            mkdir -p "$work" || reply_part mkdir
            find "$work" -name '*.part' -type f -mmin +1440 -exec rm -f {} \; 2>/dev/null
            [ "$offset" = 0 ] && (set -C; : > "$part") || reply_part busy
        fi
        [ -f "$part" ] && [ "$(stat -c "%s" "$part")" = "$offset" ] || reply_part offset
        case "$op" in
          start|append)
            total=$((offset + content_len))
            [ "$content_len" -gt 0 ] && [ "$total" -le 314572800 ] || reply_part size
            head -c "$content_len" >> "$part" && [ "$(stat -c "%s" "$part")" = "$total" ] || reply_part short_write
            reply_part ok "$total";;
          finish)
            name=$(printf '%b' "$(printf '%s' "$raw" | sed 's/\\/\\\\/g; s/%/\\x/g')")
            case "$name" in ''|*/*|*..*|.*) reply_part name ;; esac
            case "$name" in
              *.flac|*.FLAC)
                [ "$content_len" = 42 ] || reply_part header
                tmp="$part.header.$$"; trap 'rm -f "$tmp"' EXIT
                head -c 42 > "$tmp" && [ "$(stat -c "%s" "$tmp")" = 42 ] &&
                dd if="$tmp" of="$part" conv=notrunc 2>/dev/null || reply_part header ;;
              *.m4a|*.M4A) [ "$content_len" = 0 ] || reply_part header ;;
              *) reply_part format ;;
            esac
            [ "$offset" -gt 1024 ] && [ "$(stat -c "%s" "$part")" = "$offset" ] && [ ! -d "$MUSIC_DIR/$name" ] &&
            mv -f "$part" "$MUSIC_DIR/$name" || reply_part commit
            reply_part ok "$offset";;
          *) reply_part operation ;;
        esac
        ;;
    __save_track/*)
        if [ "$method" = "POST" ] || [ "$method" = "PUT" ]; then
            raw_tname="${clean_path#__save_track/}"
            dec_tname=$(printf "%s" "$raw_tname" | sed 's/\\/\\\\/g; s/%/\\x/g')
            tname=$(printf '%b' "$dec_tname")
            case "$tname" in
                ""|*/*|*..*|.*)
                    printf "HTTP/1.1 400 Bad Request\r\n"
                    send_cors
                    printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 31\r\n\r\n{\"ok\":false,\"error\":\"bad name\"}"
                    exit 0
                    ;;
            esac
            if [ ! -d "/mnt/usb" ] || [ "$content_len" -le 1024 ] || [ "$content_len" -gt 314572800 ]; then
                printf "HTTP/1.1 400 Bad Request\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 35\r\n\r\n{\"ok\":false,\"error\":\"invalid size\"}"
                exit 0
            fi
            mkdir -p "$MUSIC_DIR" 2>/dev/null || true
            dst_track="${MUSIC_DIR}/${tname}"
            tmp_track="${dst_track}.part.$$"
            if head -c "$content_len" > "$tmp_track" 2>/dev/null &&
               saved_sz=$(stat -c "%s" "$tmp_track") &&
               [ "$saved_sz" -eq "$content_len" ] && [ ! -d "$dst_track" ] &&
               mv -f "$tmp_track" "$dst_track"; then
                body="{\"ok\":true,\"bytes\":${saved_sz}}"
                printf "HTTP/1.1 200 OK\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            else
                rm -f "$tmp_track" 2>/dev/null
                printf "HTTP/1.1 500 Internal Server Error\r\n"
                send_cors
                printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 35\r\n\r\n{\"ok\":false,\"error\":\"write failed\"}"
            fi
            exit 0
        fi
        ;;
    __delete_track/*)
        if [ "$method" = "POST" ] || [ "$method" = "DELETE" ]; then
            raw_dname="${clean_path#__delete_track/}"
            dec_dname=$(printf "%s" "$raw_dname" | sed 's/\\/\\\\/g; s/%/\\x/g')
            dname=$(printf '%b' "$dec_dname")
            case "$dname" in
                ""|*/*|*..*|.*)
                    printf "HTTP/1.1 400 Bad Request\r\n"
                    send_cors
                    printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 31\r\n\r\n{\"ok\":false,\"error\":\"bad name\"}"
                    exit 0
                    ;;
            esac
            rm -f "${MUSIC_DIR}/${dname}" 2>/dev/null
            body="{\"ok\":true}"
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        ;;
    __delete_lyric/*)
        if [ "$method" = "POST" ] || [ "$method" = "DELETE" ]; then
            raw_dlname="${clean_path#__delete_lyric/}"
            dec_dlname=$(printf "%s" "$raw_dlname" | sed 's/\\/\\\\/g; s/%/\\x/g')
            dlname=$(printf '%b' "$dec_dlname")
            case "$dlname" in
                ""|*/*|*..*|.*)
                    printf "HTTP/1.1 400 Bad Request\r\n"
                    send_cors
                    printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: 31\r\n\r\n{\"ok\":false,\"error\":\"bad name\"}"
                    exit 0
                    ;;
            esac
            rm -f "${MUSIC_DIR}/.lyrics_cache/${dlname}" 2>/dev/null
            body="{\"ok\":true}"
            printf "HTTP/1.1 200 OK\r\n"
            send_cors
            printf "Content-Type: application/json; charset=utf-8\r\nContent-Length: %s\r\n\r\n%s" "${#body}" "$body"
            exit 0
        fi
        ;;
esac

if [ "$method" != "GET" ] && [ "$method" != "HEAD" ]; then
    printf "HTTP/1.1 405 Method Not Allowed\r\n"
    send_cors
    printf "Content-Length: 0\r\n\r\n"
    exit 0
fi

# 歌词缓存索引接口：GET /__lyric_cache_index.json（单独展示已缓存的歌词）
if [ "$clean_path" = "__lyric_cache_index.json" ]; then
    tmp_lyr_json=$(mktemp /tmp/usb_lyr.XXXXXX 2>/dev/null || echo "/tmp/usb_lyr.$$")
    if [ ! -d "$MUSIC_DIR" ]; then
        printf '{"usbMounted":false,"lyrics":[]}' > "$tmp_lyr_json"
    else
        printf '{"usbMounted":true,"lyrics":[' > "$tmp_lyr_json"
        lfirst=1
        if [ -d "${MUSIC_DIR}/.lyrics_cache" ]; then
            for lf in "${MUSIC_DIR}/.lyrics_cache"/*.ttml; do
                [ -f "$lf" ] || continue
                lname="${lf##*/}"
                lsz=$(stat -c "%s" "$lf" 2>/dev/null || echo 0)
                lmt=$(stat -c "%Y" "$lf" 2>/dev/null || echo 0)
                [ "$lsz" -gt 0 ] 2>/dev/null || continue
                esc_ln=$(printf "%s" "$lname" | sed 's/\\/\\\\/g; s/"/\\"/g')
                [ "$lfirst" -eq 0 ] && printf "," >> "$tmp_lyr_json"
                lfirst=0
                printf '{"fileName":"%s","source":"wrapper双语缓存","format":"ttml","sizeBytes":%s,"modTime":%s}' \
                    "$esc_ln" "$lsz" "$lmt" >> "$tmp_lyr_json"
            done
        fi
        for lf in "$MUSIC_DIR"/*.ttml "$MUSIC_DIR"/*.lrc; do
            [ -f "$lf" ] || continue
            lname="${lf##*/}"
            case "$lname" in .*|*.tmp) continue ;; esac
            lfmt="lrc"
            case "$lname" in *.ttml|*.TTML) lfmt="ttml" ;; esac
            lsz=$(stat -c "%s" "$lf" 2>/dev/null || echo 0)
            lmt=$(stat -c "%Y" "$lf" 2>/dev/null || echo 0)
            [ "$lsz" -gt 0 ] 2>/dev/null || continue
            esc_ln=$(printf "%s" "$lname" | sed 's/\\/\\\\/g; s/"/\\"/g')
            [ "$lfirst" -eq 0 ] && printf "," >> "$tmp_lyr_json"
            lfirst=0
            printf '{"fileName":"%s","source":"U盘离线歌词","format":"%s","sizeBytes":%s,"modTime":%s}' \
                "$esc_ln" "$lfmt" "$lsz" "$lmt" >> "$tmp_lyr_json"
        done
        printf ']}' >> "$tmp_lyr_json"
    fi
    ljsz=$(stat -c "%s" "$tmp_lyr_json" 2>/dev/null || echo 0)
    printf "HTTP/1.1 200 OK\r\n"
    send_cors
    printf "Content-Type: application/json; charset=utf-8\r\n"
    printf "Content-Length: %s\r\n\r\n" "$ljsz"
    [ "$method" = "GET" ] && cat "$tmp_lyr_json"
    rm -f "$tmp_lyr_json"
    exit 0
fi

# 实时热插拔索引接口：GET /__index.json（无需重启脚本即可秒认热插拔 U 盘）
if [ "$clean_path" = "__index.json" ]; then
    tmp_json=$(mktemp /tmp/usb_idx.XXXXXX 2>/dev/null || echo "/tmp/usb_idx.$$")
    if [ ! -d "$MUSIC_DIR" ]; then
        printf '{"usbMounted":false,"tracks":[]}' > "$tmp_json"
    else
        printf '{"usbMounted":true,"tracks":[' > "$tmp_json"
        first=1
        for f in "$MUSIC_DIR"/*; do
            [ -f "$f" ] || continue
            name="${f##*/}"
            case "$name" in
                .*|*.part|*.tmp) continue ;;
                *.atmos.m4a|*.ATMOS.M4A) fmt="atmos"; base="${name%.*.*}" ;;
                *.flac|*.FLAC) fmt="flac"; base="${name%.*}" ;;
                *.m4a|*.M4A|*.alac|*.ALAC) fmt="alac"; base="${name%.*}" ;;
                *) continue ;;
            esac
            sz=$(stat -c "%s" "$f" 2>/dev/null || echo 0)
            mt=$(stat -c "%Y" "$f" 2>/dev/null || echo 0)
            [ "$sz" -ge 1024 ] 2>/dev/null || continue
            case "$base" in
                *" - "*) artist="${base%% - *}"; title="${base#* - }" ;;
                *) artist=""; title="$base" ;;
            esac
            esc_name=$(printf "%s" "$name" | sed 's/\\/\\\\/g; s/"/\\"/g')
            esc_artist=$(printf "%s" "$artist" | sed 's/\\/\\\\/g; s/"/\\"/g')
            esc_title=$(printf "%s" "$title" | sed 's/\\/\\\\/g; s/"/\\"/g')
            enc_name=$(printf "%s" "$name" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/"/%22/g')
            lyr_url=""
            if [ -f "${MUSIC_DIR}/${base}.ttml" ]; then
                enc_lyr=$(printf "%s.ttml" "$base" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/"/%22/g')
                lyr_url="http://127.0.0.1:18766/${enc_lyr}"
            elif [ -f "${MUSIC_DIR}/${base}.lrc" ]; then
                enc_lyr=$(printf "%s.lrc" "$base" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g; s/&/%26/g; s/+/%2B/g; s/"/%22/g')
                lyr_url="http://127.0.0.1:18766/${enc_lyr}"
            fi
            [ "$first" -eq 0 ] && printf "," >> "$tmp_json"
            first=0
            printf '{"adamId":"","artist":"%s","title":"%s","fileName":"%s","format":"%s","sizeBytes":%s,"modTime":%s,"streamUrl":"http://127.0.0.1:18766/%s","lyricUrl":"%s"}' \
                "$esc_artist" "$esc_title" "$esc_name" "$fmt" "$sz" "$mt" "$enc_name" "$lyr_url" >> "$tmp_json"
        done
        printf ']}' >> "$tmp_json"
    fi
    jsz=$(stat -c "%s" "$tmp_json" 2>/dev/null || echo 0)
    printf "HTTP/1.1 200 OK\r\n"
    send_cors
    printf "Content-Type: application/json; charset=utf-8\r\n"
    printf "Content-Length: %s\r\n\r\n" "$jsz"
    [ "$method" = "GET" ] && cat "$tmp_json"
    rm -f "$tmp_json"
    exit 0
fi

# URL decode (%XX) using printf %b
dec_name=$(printf "%s" "$clean_path" | sed 's/\\/\\\\/g; s/%/\\x/g')
file_name=$(printf '%b' "$dec_name")

# 防止目录穿越
case "$file_name" in
    ""|*/*|*..*)
        printf "HTTP/1.1 400 Bad Request\r\n"
        send_cors
        printf "Content-Length: 0\r\n\r\n"
        exit 0
        ;;
esac

full_path="${MUSIC_DIR}/${file_name}"
if [ ! -f "$full_path" ]; then
    printf "HTTP/1.1 404 Not Found\r\n"
    send_cors
    printf "Content-Type: text/plain; charset=utf-8\r\nContent-Length: 9\r\n\r\nNot Found"
    exit 0
fi

size=$(stat -c "%s" "$full_path" 2>/dev/null || echo 0)
case "$file_name" in
    *.flac|*.FLAC) ctype="audio/flac" ;;
    *.m4a|*.M4A|*.alac|*.ALAC) ctype="audio/mp4" ;;
    *.ttml|*.TTML|*.xml|*.XML) ctype="application/xml; charset=utf-8" ;;
    *.lrc|*.LRC) ctype="text/plain; charset=utf-8" ;;
    *) ctype="application/octet-stream" ;;
esac

# 4. 处理 Range 请求（支持 bytes=start- 与 bytes=start-end）
if [ -n "$range_hdr" ]; then
    spec="${range_hdr#bytes=}"
    spec="${spec%%,*}"
    r_start="${spec%%-*}"
    r_end="${spec#*-}"
    [ -z "$r_start" ] && r_start=0
    if [ -z "$r_end" ] || [ "$r_end" -ge "$size" ] 2>/dev/null; then
        r_end=$((size - 1))
    fi
    if [ "$r_start" -ge "$size" ] 2>/dev/null || [ "$r_start" -gt "$r_end" ] 2>/dev/null; then
        printf "HTTP/1.1 416 Range Not Satisfiable\r\n"
        send_cors
        printf "Content-Range: bytes */%s\r\nContent-Length: 0\r\n\r\n" "$size"
        exit 0
    fi
    r_len=$((r_end - r_start + 1))
    printf "HTTP/1.1 206 Partial Content\r\n"
    send_cors
    printf "Content-Type: %s\r\n" "$ctype"
    printf "Accept-Ranges: bytes\r\n"
    printf "Content-Range: bytes %s-%s/%s\r\n" "$r_start" "$r_end" "$size"
    printf "Content-Length: %s\r\n\r\n" "$r_len"
    if [ "$method" = "GET" ]; then
        if [ "$r_start" -eq 0 ] 2>/dev/null; then
            head -c "$r_len" "$full_path"
        else
            tail -c "+$((r_start + 1))" "$full_path" | head -c "$r_len"
        fi
    fi
    exit 0
fi

# 5. 普通 200 整文件流式输出（零拷贝）
printf "HTTP/1.1 200 OK\r\n"
send_cors
printf "Content-Type: %s\r\n" "$ctype"
printf "Accept-Ranges: bytes\r\n"
printf "Content-Length: %s\r\n\r\n" "$size"
if [ "$method" = "GET" ]; then
    cat "$full_path"
fi
