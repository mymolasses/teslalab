#!/bin/sh
# Keep existing runtime binaries and their identities during automatic startup.
set -eu
DIR="/home/tesla/tailscale-kit"
RUNBIN="/run/tailscale-kit"
mkdir -p "$RUNBIN"
exec 6>"$RUNBIN/stage.lock"
flock -w 15 6 || exit 1

stage=$(mktemp -d "$RUNBIN/stage.XXXXXX")
installed=""
rollback() {
    for binary in $installed; do rm -f "$RUNBIN/$binary"; done
    rm -rf "$stage"
}
trap rollback EXIT
trap 'exit 1' HUP INT TERM
for binary in tailscale tailscaled; do
    if [ -e "$RUNBIN/$binary" ] || [ -L "$RUNBIN/$binary" ]; then
        candidate="$RUNBIN/$binary"
    else
        candidate="$stage/$binary"
        cp "$DIR/bin/$binary" "$candidate"
        chmod 0755 "$candidate"
        for _xh in /home/tesla/xpin_register.sh /run/cockpit/scripts/xpin_register.sh /home/tesla/root-cockpit/scripts/xpin_register.sh; do
            if [ -x "$_xh" ]; then
                /bin/sh "$_xh" "$candidate" >/dev/null 2>&1 || true
                break
            fi
        done
    fi
    version_arg=--version
    [ "$binary" != tailscale ] || version_arg=version
    if ! timeout 5 "$candidate" "$version_arg" >/dev/null 2>&1; then
        echo "Tailscale: existing execution policy rejected $binary or the binary failed its version check" >&2
        exit 1
    fi
done
for binary in tailscale tailscaled; do
    if [ -f "$stage/$binary" ]; then
        ln "$stage/$binary" "$RUNBIN/$binary"
        installed="$installed $binary"
    fi
done
installed=""
