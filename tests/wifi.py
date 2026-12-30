"""Exercise only the observer functions against synthetic Linux paths and a fake umount."""
from pathlib import Path
import tempfile, subprocess, os
source=Path('deploy/cockpit-supervisor.sh').read_text()
assert 'chan_switch' not in source and 'qtcar-connman' not in source
assert 'hostapd-bridge' not in Path('deploy/scripts/start_allplay.sh').read_text()
code=source.split('# BEGIN wifi-observer')[1].split('# END wifi-observer')[0]
for prefix in ['/proc/', '/sys/', '/usr/', '/run/']:
    code=code.replace(prefix, './'+prefix[1:])
with tempfile.TemporaryDirectory() as work:
    os.chdir(work)
    def put(name,value):
        p=Path(name)
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(value)
    def test(body):
        subprocess.run(['sh','-ec',code+"""
RUN_DIR=./run
umount(){ echo "$1" >> calls; [ "${busy:-0}" = 0 ] || return 1; : > ./proc/mounts; }
"""+body],check=True)
    put('proc/mounts','')
    put('run/hostapd-bridge','unknown')
    put('usr/bin/hostapd-bridge','unknown')
    test('wifi_migrate; test "$wifi_result" = no-overlay')
    put('proc/mounts','tmpfs ./usr/bin/hostapd-bridge tmpfs rw 0 0\n')
    test('wifi_migrate; test "$wifi_result" = foreign-or-unknown')
    Path('usr/bin/hostapd-bridge').unlink()
    os.link('run/hostapd-bridge','usr/bin/hostapd-bridge')
    test('wifi_migrate; test "$wifi_result" = foreign-or-unknown')
    assert not Path('calls').exists()
    for digest in [
        'b51093edb84a1328f265ff6928e70ddce60085ddcecc8009894ff7693aa9cec1',
        '4500516c459402b21a3d5c3141115f27555ca7d9412582e09a963122bda31444',
        '519e75daebf77814260d955991235b6167f2192bfa15d8612b33f35a8081d960',
    ]:
        put('proc/mounts','tmpfs ./usr/bin/hostapd-bridge tmpfs rw 0 0\n')
        mock=f"sha256sum(){{ echo {digest}; }}; "
        test(mock+'busy=1; wifi_migrate; test "$wifi_result" = legacy-busy')
        test(mock+'wifi_migrate; test "$wifi_result" = legacy-removed; wifi_migrate')
    assert Path('calls').read_text().splitlines()==['./usr/bin/hostapd-bridge']*6
    put('proc/net/vlan/config','sta0    | 21  | eth0\nsap0    | 22  | eth0\n')
    for name in ('sta0','sap0'):
        put('sys/class/net/'+name+'/operstate','up\n')
        put('sys/class/net/'+name+'/carrier','1\n')
    put('proc/uptime','100.10 1.00\n')
    put('usr/tesla/UI/apps/AllPlayView/wifi.resume','v1 71\n')
    test('wifi_migrate; wifi_sample; wifi_sample; echo "101.00 1" > proc/uptime; wifi_sample; echo down > sys/class/net/sta0/operstate; wifi_sample')
    log=Path('run/wifi-events.log')
    lines=log.read_text().splitlines()
    assert len(lines)==3 and 'sta0=up/1 sap0=up/1 resume=recent' in lines[0] and 'resume=stale' in lines[1] and 'sta0=down' in lines[2],lines
    put(log,'x'*65536)
    test('wifi_migrate; wifi_sample')
    assert Path(str(log)+'.1').stat().st_size==65536 and log.stat().st_size<512
print('PASS Wi-Fi migration, unknown mount, busy mount, VLAN changes, resume expiry, dedup and rotation')
