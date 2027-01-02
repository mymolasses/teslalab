#!/bin/sh
# Only update an existing media webapp. No service restarts or native changes.
set -eu
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/am-lossless/webapp
web=/home/tesla/media-webapp
backup=/home/tesla/teslalab-media-backup-3.6.6
files='apple-lossless-ui.js _am_wasm/am-wasm-player.js _am_wasm/flac/transcode-worker.js'
case "${1:-}" in
  --apply)
    grep -q '__track_part/' /home/tesla/am-lossless/usb-http-handler.sh || { echo "请先同步支持分块写入的 USB 服务"; exit 1; }
    [ ! -e "$backup" ] || { echo "备份已存在，拒绝覆盖"; exit 1; }
    for f in $files; do
      [ -s "$web/$f" ] && [ -s "$src/$f" ] || { echo "缺少媒体文件 $f"; exit 1; }
    done
    for f in 200.html index.html apple.html apple/browse.html apple/library.html apple/listen_now.html apple/login.html apple/now_playing.html apple/radio.html spotify/home.html spotify/browse.html spotify/library.html spotify/login.html spotify/account.html spotify/browse/liked_songs.html spotify/browse/your_episodes.html spotify/profile/me.html; do
      if [ -f "$web/$f" ] && grep -q '/apple-lossless-ui.js' "$web/$f"; then files="$files $f"; fi
    done
    mkdir "$backup"
    for f in $files; do
      mkdir -p "$backup/$(dirname "$f")"
      cp -p "$web/$f" "$backup/$f"
    done
    echo "$files" > "$backup/files"
    ;;
  --restore)
    [ -s "$backup/files" ] || { echo "没有有效备份"; exit 1; }
    files=$(cat "$backup/files")
    ;;
  *) echo "请选择 --apply 或 --restore"; exit 2 ;;
esac
restore() {
    for f in $files; do
        cp -p "$backup/$f" "$web/$f.restore.$$" && mv -f "$web/$f.restore.$$" "$web/$f" || return 1
    done
}
if [ "$1" = --restore ]; then restore; echo "已恢复媒体页面，保留备份"; exit 0; fi
trap restore EXIT
for f in $files; do
    tmp="$web/$f.new.$$"
    cp -p "$backup/$f" "$tmp"
    case "$f" in
      *.html) sed -E 's|/apple-lossless-ui\.js(\?v=[^"]*)?"|/apple-lossless-ui.js?v=tl-3.6.6"|g' "$backup/$f" > "$tmp" ;;
      *) cat "$src/$f" > "$tmp" ;;
    esac
    [ -s "$tmp" ]
    mv -f "$tmp" "$web/$f"
done
trap - EXIT
echo "媒体页面已更新，原件保存在 $backup"
