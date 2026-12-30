#!/bin/sh
DIR="/home/tesla/tailscale-kit"
RUNBIN="/run/tailscale-kit"
mkdir -p "$RUNBIN" 2>/dev/null
exec 6>"$RUNBIN/stage.lock" || exit 1
flock -w 15 6 || exit 1
NEED_XPIN=0
for b in tailscale tailscaled; do
  if [ ! -x "$RUNBIN/$b" ] || ! cmp -s "$DIR/bin/$b" "$RUNBIN/$b" 2>/dev/null; then
    cp -f "$DIR/bin/$b" "$RUNBIN/$b.new" && chmod 0755 "$RUNBIN/$b.new" && mv -f "$RUNBIN/$b.new" "$RUNBIN/$b" || exit 1
    NEED_XPIN=1
  fi
done
if [ "$NEED_XPIN" = "1" ] && [ -x /home/tesla/xpin_register.sh ]; then
  /bin/sh /home/tesla/xpin_register.sh "$RUNBIN/tailscale" "$RUNBIN/tailscaled" >/dev/null 2>&1 || true
fi
