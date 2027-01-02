#!/bin/sh
# Administrator-only, local, verified release directory. No web or network command interface.
set -eu
umask 077
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
base=/home/tesla/root-cockpit
run=/run/cockpit
work=/home/tesla/.teslalab-offline
lock=$run/package-upgrade.lock
mode=${1:-}
die() { echo "$*" >&2; exit 1; }
parked() {
    gear=$(/usr/local/bin/lv VAPI_shiftState 2>/dev/null || /usr/local/bin/ldv VehicleService VAPI_shiftState 2>/dev/null || :)
    case "$gear" in P|'"P"') ;; *) die '请停稳并挂入 P 挡';; esac
}
# Accept both the build manifest and the compact copy written by bootstrap.
manifest() {
    awk -F'"' '
    BEGIN {RS=","}
    /"files"[[:space:]]*:[[:space:]]*\{/ {
        if (active || done) exit 1
        sub(/^.*"files"[[:space:]]*:[[:space:]]*\{/,"")
        active=1
    }
    active {
        if (NF!=5 || $2 !~ /^[A-Za-z0-9_.+\/-]+$/ || $2 ~ /(^|\/)\.\.?($|\/)|^\/|\/\/|\/$/ ||
            $2=="release.json" || seen[$2]++ || length($4)!=64 || $4 !~ /^[a-f0-9]+$/) exit 1
        print $4 "  " $2
        if ($5 ~ /}/) {active=0; done=1}
    }
    END {if (!done || !seen["root-cockpit.mjs"] || !seen["custom.cockpit/config"] ||
        !seen["package-upgrade.mjs"] || !seen["package-transaction.mjs"] || !seen["cockpit-supervisor.sh"]) exit 1}
    ' "$1/release.json"
    (cd "$1" && sha256sum release.json)
}
build() {
    id=$(awk -F'"' 'BEGIN {RS=","} /"build"[[:space:]]*:/{print $4}' "$1/release.json")
    case "$id" in *[!0-9a-f]*|'') exit 1;; esac
    [ "${#id}" -eq 10 ] || exit 1
    echo "$id"
}
identity() {
    case "$1" in ''|*[!0-9]*) return 1;; esac
    [ "$1" -gt 1 ] && awk '{print $22}' "/proc/$1/stat"
}
health() {
    curl -fsS --noproxy '*' --max-time 2 http://127.0.0.1:18888/api/package-build 2>/dev/null |
        grep -Fq "\"build\":\"$1\""
}
check_services() {
    [ "$(cat "$run/supervisor.pid")" = "$supervisor" ] || return 1
    while read -r pid started; do
        [ "$(identity "$pid")" = "$started" ] || return 1
    done < "$session/services"
}
reload() {
    pid=$(cat "$run/cockpit.pid") || return 1
    identity "$pid" >/dev/null || return 1
    case "$(readlink "/proc/$pid/fd/0")" in
        "$run/root-cockpit.mjs"|"$run/root-cockpit.mjs (deleted)") kill -TERM "$pid";;
        *) return 1;;
    esac
}
wait_for_build() {
    for n in $(seq 1 25); do
        if health "$1"; then sleep 1; health "$1" && check_services && return 0; fi
        sleep 1
    done
    return 1
}
# Only regular files under real (non-symlink) directories may be replaced or created.
safe_path() {
    case "$2" in /*|*..*|*//*|''|*[!A-Za-z0-9_./+-]*) return 1;; esac
    cur=$(dirname "$1/$2")
    while [ ! -e "$cur" ] && [ "$cur" != "$1" ] && [ "$cur" != "/" ]; do
        cur=$(dirname "$cur")
    done
    [ -d "$cur" ] && [ ! -L "$cur" ] && [ "$(cd "$cur" && pwd -P)" = "$cur" ] || return 1
    case "$cur" in "$1"|"$1"/*) ;; *) return 1;; esac
    [ ! -L "$1/$2" ] && { [ ! -e "$1/$2" ] || [ -f "$1/$2" ]; }
}
save() {
    if [ "$1" = install ]; then dir=$base; else dir=$run; fi
    safe_path "$dir" "$2" || die "拒绝覆盖异常路径 $2"
    if [ -f "$dir/$2" ]; then
        mkdir -p "$work/$1/$(dirname "$2")"
        cp -p "$dir/$2" "$work/$1/$2"
    fi
    echo "$1 $2" >> "$work/plan"
}
put() {
    mkdir -p "$(dirname "$2")" || return 1
    tmp=$(mktemp "$2.tl.XXXXXX") || return 1
    cp -p "$1" "$tmp" && mv -f "$tmp" "$2" || { rm -f "$tmp"; return 1; }
}
restore() {
    echo '恢复升级前的文件' >&2
    while read -r kind name; do
        case "$kind" in install) dir=$base;; runtime) dir=$run;; *) return 1;; esac
        safe_path "$dir" "$name" || return 1
        if [ -f "$work/$kind/$name" ]; then
            put "$work/$kind/$name" "$dir/$name" || return 1
        else
            rm -f "$dir/$name" || return 1
        fi
    done < "$work/plan"
    (cd "$base" && sha256sum -c "$work/old.sha" >/dev/null) || return 1
    old=$(build "$base") || return 1
    if [ -e "$work/activated" ] || ! health "$old"; then reload || :; fi
    wait_for_build "$old" || return 1
    mv "$work/pending" "$work/restored" || return 1
    echo '已回退并验证旧版控制台'
}
finish() {
    rc=$?
    trap - EXIT HUP INT TERM
    if [ "$switching" = yes ] && [ -f "$work/pending" ]; then
        restore || echo '恢复未完成，请保留备份并运行 --recover-offline' >&2
        rc=1
    fi
    if [ "$rc" -eq 0 ]; then rm -rf "$session/prior"; rm -f "$session/services" "$session/old.sha" "$session/new.sha"; rmdir "$session" 2>/dev/null || :; fi
    rm -f "$lock/pid"
    rmdir "$lock" || :
    exit "$rc"
}
case "$mode" in --offline-upgrade|--recover-offline) ;; *) die '需要明确指定离线升级或恢复';; esac
parked
[ -d "$base" ] && [ ! -L "$base" ] && [ ! -L "$work" ] || die '安装目录异常'
[ ! -e /home/tesla/.teslalab-upgrade ] || die '存在未完成的在线升级，请先恢复'
supervisor=$(cat "$run/supervisor.pid")
identity "$supervisor" >/dev/null
command -v pidof >/dev/null
session=$(mktemp -d /home/tesla/tl-maintenance.XXXXXX)
for p in "$supervisor" $(pidof sshd tailscaled || :); do
    start=$(identity "$p")
    [ -n "$start" ] || die '无法核对服务进程'
    echo "$p $start" >> "$session/services"
done
if [ "$mode" = --recover-offline ] && [ -f "$work/pending" ] && [ -f "$lock/pid" ]; then
    owner=$(cat "$lock/pid")
    [ "$owner" = "$(cat "$work/owner")" ] || die '锁不属于离线升级'
    case "$owner" in ''|*[!0-9]*) die '锁记录无效';; esac
    [ ! -d "/proc/$owner" ] || die '升级仍在运行'
    mv "$lock" "$run/offline-stale.$$"
    rm -rf "$run/offline-stale.$$"
fi
mkdir "$lock" || die '已有升级任务'
switching=no
trap finish EXIT
trap 'exit 1' HUP INT TERM
echo $$ > "$lock/pid"
if [ "$mode" = --recover-offline ]; then
    [ -f "$work/pending" ] || die '没有待恢复的离线事务'
    restore || die '恢复未完成，请保留备份'
    exit 0
fi
[ ! -e "$work/pending" ] || die '请先使用 --recover-offline'
[ "$src" != "$base" ] || die '请从独立解压目录运行'
[ "$(df -Pk "$base" | awk 'END{print $4}')" -ge 163840 ] || die '空间不足'
for dir in "$src" "$base"; do
    grep -q '^PACKAGE_SWITCH_CONTRACT=1$' "$dir/cockpit-supervisor.sh" || die '版本不支持保留网络服务'
done
old=$(build "$base")
new=$(build "$src")
health "$old" || die '当前控制台构建与安装目录不一致'
manifest "$base" > "$session/old.sha"
manifest "$src" > "$session/new.sha"
# Configuration files outside the manifest must never be added to the plan.
for list in old new; do
    if [ "$list" = old ]; then dir=$base; else dir=$src; fi
    while read -r digest name; do
        case "$name" in
            */../*|../*|/*) die '非法清单路径';;
        esac
        [ -f "$dir/$name" ] && [ ! -L "$dir/$name" ] || die "文件缺失或不是普通文件 $name"
    done < "$session/$list.sha"
done
(cd "$src" && sha256sum -c "$session/new.sha" >/dev/null)
(cd "$base" && sha256sum -c "$session/old.sha" >/dev/null) || die '安装文件存在本地修改，已保留原状'
cmp "$base/custom.cockpit/config" "$src/custom.cockpit/config" || die '启动入口不同'
[ "$old" != "$new" ] || { echo '已是相同构建'; exit 0; }
if [ -d "$work" ]; then mv "$work" "$session/prior"; fi
mkdir "$work"
echo $$ > "$work/owner"
cp "$session/old.sha" "$work/"
awk 'NR==FNR {old[$2]=$1;next} $1!=old[$2]{print $2, ($2 in old ? "known" : "added")}' "$session/old.sha" "$session/new.sha" > "$work/changes"
while read -r name type; do
    case "$name" in scripts/xpin_register.sh|tailscale-kit/bin/tailscale|tailscale-kit/bin/tailscaled) die "不替换已有网络或注册组件 $name";; esac
    if [ "$type" = added ] && [ -e "$base/$name" ]; then die "同名本地文件 $name"; fi
    save install "$name"
    case "$name" in
        root-cockpit.mjs|package-upgrade.mjs|package-transaction.mjs|release.json|scripts/*.sh)
            if [ -f "$run/$name" ]; then cmp "$base/$name" "$run/$name" || die "运行文件有本地修改 $name"; fi
            save runtime "$name";;
    esac
done < "$work/changes"
check_services
parked
switching=yes
touch "$work/pending"
sync
while read -r kind name; do
    if [ "$kind" = install ]; then dir=$base; else dir=$run; fi
    put "$src/$name" "$dir/$name"
    cmp "$src/$name" "$dir/$name"
done < "$work/plan"
(cd "$base" && sha256sum -c "$session/new.sha" >/dev/null)
parked
check_services
touch "$work/activated"
reload
wait_for_build "$new"
sync
mv "$work/pending" "$work/committed"
echo "升级完成 $new"
