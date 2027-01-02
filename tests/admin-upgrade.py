"""Use a private fixture, synthetic PIDs, and a simulated console. Never run a vehicle command."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess, json, hashlib, os, shutil, sys, tarfile
script=Path('deploy/admin-upgrade.sh').read_text()
def make_release(folder,build):
    files={'root-cockpit.mjs':build,'index.html':build,'custom.cockpit/config':'fixed',
           'cockpit-supervisor.sh':'PACKAGE_SWITCH_CONTRACT=1\n','package-upgrade.mjs':build,
           'package-transaction.mjs':'shared','scripts/patch.sh':build,'fc_payload.json':'default',
           'scripts/xpin_register.sh':'unchanged'}
    if build=='bbbbbbbbbb':
        files['admin-upgrade.sh']='new'
        files['scripts/sub/extra.sh']='echo ok\n'
    for name,value in files.items():
        file=folder/name
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_text(value)
    (folder/'release.json').write_text(json.dumps(dict(build=build,files={k:hashlib.sha256(v.encode()).hexdigest() for k,v in files.items()},modes={}),indent=2)+'\n')
def execute(scenario,archives=None):
  with TemporaryDirectory() as d:
    top=Path(d).resolve()
    home=top/'home'; base=home/'root-cockpit'; src=top/'deploy'; run=top/'run'
    run.mkdir();home.mkdir()
    if archives:
        for folder,archive in zip([base,src],archives):
            with tarfile.open(archive) as tar:
                for m in tar:
                    if m.isfile():
                        path=Path(m.name).relative_to('deploy')
                        assert not path.is_absolute() and '..' not in path.parts
                        f=folder/path;f.parent.mkdir(parents=True,exist_ok=True)
                        f.write_bytes(tar.extractfile(m).read());f.chmod(m.mode)
    else:
        make_release(base,'aaaaaaaaaa');make_release(src,'bbbbbbbbbb')
    get=lambda f:json.loads((f/'release.json').read_text())['build']
    if scenario=='compact':
        f=base/'release.json'
        f.write_text(json.dumps(json.loads(f.read_text()),separators=(',',':')))
    old=get(base);new=get(src)
    assert old!=new
    for item in ['scripts','root-cockpit.mjs','package-upgrade.mjs','package-transaction.mjs','release.json']:
        if item=='scripts': shutil.copytree(base/item,run/item)
        else: shutil.copy2(base/item,run/item)
    (run/'supervisor.pid').write_text('909')
    protected=[home/f for f in ['fc_payload.json','xpin_register.sh','tailscaled.state','authorized_keys','cockpit_cfg.json']]+[base/'preferences.json']
    for f in protected:f.write_text('keep')
    saved=[f.stat().st_ino for f in protected]
    (top/'active').write_text(old)
    # Remove all real process inspection and signalling from the fixture.
    text=script.replace('/home/tesla',str(home)).replace('/run/cockpit',str(run)).replace('/proc/',str(top)+'/proc/')
    def stub(start,end,body):
        nonlocal text
        text=text[:text.index(start)]+body+'\n'+text[text.index(end,text.index(start)):]
    stub('parked() {','manifest() {','parked() { [ "$CASE" != driving ] || exit 1; }')
    stub('identity() {','check_services() {','''identity() { echo "$1"; }
pidof() { echo 701 702; }
health() { [ "$(cat "$TOP/active")" = "$1" ]; }
sync() { :; }
sleep() { :; }''')
    stub('reload() {','wait_for_build() {','''reload() {
        id=$(build "$run")
        if [ "$CASE" = failure ] && [ "$id" = "$NEW" ]; then echo bad > "$TOP/active"; else echo "$id" > "$TOP/active"; fi
    }''')
    text=text.replace('    cmp "$src/$name" "$dir/$name"','''    cmp "$src/$name" "$dir/$name"
    if [ "$CASE" = interrupt ]; then kill -KILL "$$"; fi''')
    assert 'kill -TERM' not in text and '/usr/local/bin/lv' not in text
    (src/'admin-fixture.sh').write_text(text)
    def call(case,mode):
        return subprocess.run(['sh',str(src/'admin-fixture.sh'),mode],env=dict(os.environ,CASE=case,TOP=str(top),NEW=new),capture_output=True,text=True,timeout=35)
    if scenario=='modified':(base/'index.html').write_text('local change')
    if scenario=='damaged':(src/'index.html').write_text('bad')
    if scenario=='busy':(run/'package-upgrade.lock').mkdir()
    if scenario=='success':
        (home/'.teslalab-offline').mkdir(exist_ok=True)
        (home/'.teslalab-offline'/'stale').write_text('old')
    result=call(scenario,'--offline-upgrade')
    if scenario=='interrupt':
        assert result.returncode==-9,result
        result=call('recovery','--recover-offline')
        assert not list(run.glob('offline-stale.*')),list(run.glob('offline-stale.*'))
    assert (result.returncode==0)==(scenario in ('success','compact','interrupt')),result
    if scenario=='success':
        assert not list(home.glob('tl-maintenance.*')),list(home.glob('tl-maintenance.*'))
        assert (base/'scripts/sub/extra.sh').read_text()=='echo ok\n'
    if scenario=='failure':assert '已回退' in result.stdout,result
    if scenario=='modified':assert (base/'index.html').read_text()=='local change'
    expected=new if scenario in ('success','compact') else old
    assert get(base)==get(run)==(top/'active').read_text().strip()==expected
    assert all(f.read_text()=='keep' and f.stat().st_ino==ino for f,ino in zip(protected,saved))
    if scenario!='modified':
        installed=json.loads((base/'release.json').read_text())
        for name,digest in installed['files'].items():
            assert hashlib.sha256((base/name).read_bytes()).hexdigest()==digest,name
    print('PASS offline',scenario,old,expected)
if len(sys.argv)>1:
    for scenario in ['success','failure','interrupt']:execute(scenario,sys.argv[1:])
else:
    for scenario in ['success','compact','failure','interrupt','modified','driving','busy','damaged']:execute(scenario)
