#!/bin/sh
DIR="/home/tesla/tailscale-kit"
if [ "${1:-}" != --service ] && { [ -e /service/teslalab-sshd ] || [ -L /service/teslalab-sshd ]; }; then
    exec /bin/sh "$DIR/bin/service-control.sh" sshd start
fi
mkdir -p /run/tailscale-kit /var/empty 2>/dev/null
if [ ! -s "$DIR/authorized_keys" ]; then
    [ "${1:-}" != --service ] && exit 0
    echo "SSH service requires an existing authorized_keys" >&2
    exit 1
fi
if [ ! -f "$DIR/host_ed25519_key" ]; then
  if [ -r /etc/ssh/ssh_host_ed25519_key ]; then
    cp -f /etc/ssh/ssh_host_ed25519_key "$DIR/host_ed25519_key"
  else
    ssh-keygen -t ed25519 -N "" -f "$DIR/host_ed25519_key" >/dev/null 2>&1 || true
  fi
  chmod 0600 "$DIR/host_ed25519_key" 2>/dev/null || true
fi
if [ ! -f "$DIR/sshd_config" ]; then
  cat > "$DIR/sshd_config" <<'SSHEOF'
Port 2222
ListenAddress 127.0.0.1
HostKey /home/tesla/tailscale-kit/host_ed25519_key
PermitRootLogin prohibit-password
PubkeyAuthentication yes
PasswordAuthentication no
AuthorizedKeysFile /home/tesla/tailscale-kit/authorized_keys
StrictModes no
PidFile /run/tailscale-kit/sshd2222.pid
Subsystem sftp internal-sftp
SSHEOF
fi
# BEGIN ssh-state
# Read-only tri-state check. Unknown ownership must not trigger a second launch.
ssh_state() {
    _sf=/run/tailscale-kit/sshd2222.pid
    [ -e "$_sf" ] || { echo stopped; return; }
    _sp=$(cat "$_sf" 2>/dev/null) || { echo unknown; return; }
    case "$_sp" in ""|0*|*[!0-9]*) echo unknown; return ;; esac
    [ -d "/proc/$_sp" ] || { echo stopped; return; }
    _se=$(readlink "/proc/$_sp/exe" 2>/dev/null) || { echo unknown; return; }
    case "$_se" in
        /usr/sbin/sshd|"/usr/sbin/sshd (deleted)") echo running ;;
        *) echo stale ;;
    esac
}
# END ssh-state
case "$(ssh_state)" in
    running) [ "${1:-}" != --service ] && exit 0; exit 1 ;;
    unknown) exit 1 ;;
esac
if [ "${1:-}" = --service ]; then
    exec /usr/sbin/sshd -D -e -f "$DIR/sshd_config"
fi
/usr/sbin/sshd -f "$DIR/sshd_config"
