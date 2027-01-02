from pathlib import Path
import base64, hashlib, re, tarfile, subprocess, os
root=Path(__file__).resolve().parent
os.chdir(root)
deploy=Path('deploy')
import json,gzip,io
if not __debug__:raise RuntimeError("Build checks require Python without -O")
version=(root/'VERSION').read_text().strip()
if not re.fullmatch(r'\d+\.\d+\.\d+(?:-rc\d+|-beta\.\d+|-fix\d*)?',version):raise ValueError(version)
tag='tl-'+version
(deploy/'tailscale-kit/bin/manager.version').write_text(version+'\n')
# Source components stay separate; the deployed pages run without module loading.
def inline(where, component):
    file=Path(where)
    begin='// BEGIN '+component+'\n'
    end='// END '+component
    text=file.read_text()
    assert text.count(begin)==text.count(end)==1
    value=Path('src/components',component+'.js').read_text().rstrip()+'\n'
    file.write_text(text.split(begin)[0]+begin+value+end+text.split(end)[1])
for script, modules in [
    ('deploy/cockpit-supervisor.sh',['app-workers','console-worker','gemini-worker']),
    ('deploy/am-lossless/bridge/am-supervisor.sh',['app-workers','music-worker'])]:
    file=Path(script)
    text=file.read_text()
    for name in modules:
        begin,end='# BEGIN '+name+'\n','# END '+name
        assert text.count(begin)==text.count(end)==1
        text=text.split(begin)[0]+begin+Path('src/components',name+'.sh').read_text()+end+text.split(end)[1]
    file.write_text(text)
for where in ('src/components/wifi-channels.js','deploy/scripts/start_allplay.sh'):
    path=Path(where)
    text=path.read_text()
    start,end='# BEGIN wifi-value\n','# END wifi-value'
    assert text.count(start)==text.count(end)==1
    path.write_text(text.split(start)[0]+start+Path('src/components/wifi-value.sh').read_text()+end+text.split(end)[1])
for path in map(Path,['deploy/cockpit-supervisor.sh','deploy/tailscale-kit/bin/start-sshd.sh','deploy/root-cockpit.mjs']):
    start,end='# BEGIN ssh-state\n','# END ssh-state'
    text=path.read_text()
    assert text.count(start)==text.count(end)==1
    path.write_text(text.split(start)[0]+start+Path('src/components/ssh-state.sh').read_text()+end+text.split(end)[1])
inline('deploy/root-cockpit.mjs','network-diagnostics')
inline('deploy/root-cockpit.mjs','resources')
inline('src/ui/index.html','resource-panel')
inline('src/ui/index.html','dashboard')
inline('src/ui/index.html','carplay-controls')
inline('deploy/root-cockpit.mjs','voice-lifecycle')
inline('deploy/root-cockpit.mjs','wifi-channels')
inline('deploy/am-lossless/bridge/am-lossless-bridge.mjs','download-queue')
inline('deploy/am-lossless/webapp/apple-lossless-ui.js','retention-client')

provenance=json.loads(Path('allplay-provenance.json').read_text())
actual={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in Path('deploy/allplay').rglob('*') if f.is_file()}
if provenance['sha256']!=actual: raise ValueError('AllPlay files differ from allplay-provenance.json')
# Refuse mixed firmware or launcher names, even after manifest regeneration.
ap=deploy/'allplay'
view=(ap/'apps/AllPlayView/libAllPlayView.so').read_bytes()
for expected in ('c21fcac2164ca9884cc31bef9b8083fc172442c0','53113154a44b964212a9d756792645ac682ded0b','118ff227547a3546149b26cb24839423503523a1'):
    if expected.encode() not in view: raise ValueError('Expected 200.11 QtCar libraries')
assert 'name="CarPlay"' in (ap/'apps/AllPlayView/app.conf').read_text()
assert all(b'CarPlay\0' in b for b in (view,(ap/'inject/allplay_sched4.so').read_bytes()))
receiver=(ap/'bin/carplay-allplay').read_bytes()
assert all(k in receiver for k in (b'phone-state/speed_hud',b'phone-state/display_dpi',b'ALLPLAY_WIRED',b'ALLPLAY_MEDIA_CARD'))
assert b'ALLPLAY_DISPLAY_DPI' in (ap/'bin/allplay-rootd').read_bytes()
# Generate both menus from the encoder presets, including the true frame rate.
labels={'relay':'省流','fast':'流畅','balanced':'高清','native':'原画'}
specs=re.findall(r'Name: "(\w+)", Width: (\d+), Height: (\d+), FPS: (\d+),',Path('remote-screen-rtc/main.go').read_text())
assert [s[0] for s in specs]==list(labels)
for page,selector,indent in [('remote-screen-rtc/index.html','profileSel','    '),('src/ui/index.html','vncProfileSel','                ')]:
    path=Path(page)
    text=path.read_text()
    anchor='<select id="'+selector+'"'
    if selector=='vncProfileSel': anchor='<select class="inp" id="vncProfileSel"'
    assert text.count(anchor)==1
    start=text.index('\n',text.index(anchor))+1
    end=text.rindex('\n',start,text.index('</select>',start))+1
    assert re.findall(r'<option value="([^"]+)"',text[start:end])==list(labels)
    menu=''.join(indent+f'<option value="{n}"'+(' selected' if n=='balanced' else '')+f'>{labels[n]} {w}×{h} {fps}fps</option>\n' for n,w,h,fps in specs)
    path.write_text(text[:start]+menu+text[end:])
proxy=Path('gemini-proxy')
target=deploy/proxy
target.mkdir(exist_ok=True)
for args in [['vet','./...'],['test','-race','-timeout=30s','./...']]:
    subprocess.run(['go',*args],cwd=proxy,check=True)
subprocess.run(['go','build','-trimpath','-buildvcs=false','-ldflags','-s -w -buildid= -X main.version='+version,'-o',str((target/proxy).resolve()),'.'],cwd=proxy,env=dict(os.environ,GOOS='linux',GOARCH='amd64',CGO_ENABLED='0'),check=True)
assert (target/'libunbuf.so').is_file()
assert set(x.name for x in target.iterdir())=={'libunbuf.so','libwaketap.so','gemini-proxy'}
rtc_src=Path('remote-screen-rtc')
if (rtc_src/'main.go').exists():
    for args in [['vet','./...'],['test','-race','-timeout=40s','./...']]:
        subprocess.run(['go',*args],cwd=rtc_src,check=True)
    subprocess.run(['node','--check','-'],input=(rtc_src/'index.html').read_bytes().split(b'<script>')[1].split(b'</script>')[0],check=True)
    bin_dir=deploy/'bin'
    bin_dir.mkdir(exist_ok=True)
    subprocess.run(['go','build','-trimpath','-buildvcs=false','-ldflags','-s -w -buildid=','-o',str((bin_dir/'remote-screen-rtc').resolve()),'.'],cwd=rtc_src,env=dict(os.environ,GOOS='linux',GOARCH='amd64',CGO_ENABLED='0'),check=True)

def replace(path,pattern,value):
    old=path.read_text()
    new,n=re.subn(pattern,lambda m:value,old)
    if not n:raise ValueError((path,pattern))
    if new!=old:path.write_text(new)
replace(deploy/'root-cockpit.mjs',"const TESLALAB_VERSION = '[^']+';",f"const TESLALAB_VERSION = '{version}';")
replace(deploy/'am-lossless/bridge/am-lossless-bridge.mjs','const VERSION = "[^"]+";',f'const VERSION = "{version}";')
replace(deploy/'update-media-ui.sh',r'teslalab-media-backup-\d+\.\d+\.\d+(?:-rc\d+|-beta\.\d+|-fix\d*)?',f'teslalab-media-backup-{version}')
replace(Path('src/ui/index.html'),r'(?<=id="appVerTag">v)\d+\.\d+\.\d+(?:-rc\d+|-beta\.\d+|-fix\d*)?',version)
for path in [Path('src/ui/index.html'),deploy/'scripts/patch_am_native.sh',deploy/'update-media-ui.sh',
             deploy/'am-lossless/webapp/apple-lossless-ui.js',deploy/'am-lossless/webapp/_am_wasm/am-wasm-player.js']:
    replace(path,r'(?:patch)?113rc\d+(?:sp\d+)?|tl-\d+\.\d+\.\d+(?:-rc\d+|-beta\.\d+|-fix\d*)?',tag)
# Existing TSV is authoritative. Only project its existing records into the JSON view.
rows=[]
for line in (deploy/'am-lossless/am-native-patches.tsv').read_text().splitlines():
    if not line.strip():continue
    target,name,offset,size,orig,patch,alt=line.split('\t')
    row=dict(target=target,name=name,offset=int(offset),len=int(size),orig=orig,patch=patch)
    if alt:row['alt']=alt
    rows.append(row)
assert len(set((r['target'],r['name']) for r in rows))==len(rows)
assert set(r['target'] for r in rows)=={'gui','media_v2'}
(deploy/'am-lossless/am-native-patches.json').write_text(json.dumps(rows,indent=2)+'\n')
kit=deploy/'tailscale-kit/bin'
(kit/'kit.sha256').write_text(''.join(hashlib.sha256((kit/name).read_bytes()).hexdigest()+'  '+name+'\n' for name in ('tailscale','tailscaled')))
ui=Path('src/ui/index.html').read_bytes()
(deploy/'index.html').write_bytes(ui)
main=deploy/'root-cockpit.mjs'
code=main.read_text()
for key,data in [('UI_HTML',ui),('FC_PAYLOAD',(deploy/'fc_payload.json').read_bytes())]:
    code,n=re.subn('const '+key+'_B64 = "[^"]*";','const '+key+'_B64 = "'+base64.b64encode(data).decode()+'";',code)
    assert n==1
# Hash normalized deployment content to distinguish builds with the same version.
code=re.sub(r"    build: '[^']+',","    build: 'BUILD',",code)
fingerprint=hashlib.sha256(code.encode())
for f in sorted(deploy.rglob('*')):
    if f.is_file() and f!=main and f!=deploy/'release.json':
        fingerprint.update(str(f).encode()+hashlib.sha256(f.read_bytes()).digest())
build_id=fingerprint.hexdigest()[:10]
main.write_text(code.replace("    build: 'BUILD',",f"    build: '{build_id}',"))
for p in deploy.rglob('*'):
    if p.suffix=='.sh': subprocess.run(['sh','-n',str(p)],check=True)
    if p.suffix in ['.js','.mjs']:subprocess.run(['node','--check',str(p)],check=True)
for js in re.findall(b'<script>(.*?)</script>',ui,re.S):subprocess.run(['node','--check','-'],input=js,check=True)
for file in ['admin-upgrade.py','fsd-status.cjs','continuity.cjs','channels.cjs','voice-stage.py','upgrade-coexistence.py','network-service-ownership.py','package-upgrade.mjs','package-recovery.mjs','voice.cjs','queue.cjs','regression.cjs','usb.py','install.py','media-state.cjs','restore.py']:
    subprocess.run(['node' if file.endswith(('.cjs', '.mjs')) else 'python3',str(root/'tests'/file)],check=True)
dest=root/'dist'
dest.mkdir(exist_ok=True)
out=dest/f'root-cockpit-full-{version}.tar.gz'
digest=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
mf=deploy/'release.json'
assert '__TESLALAB_MEDIA_VERSION__ = "'+tag+'"' in (deploy/'am-lossless/webapp/apple-lossless-ui.js').read_text()
assert ('v'+version+'</span>').encode() in ui
assert 'AmNav' not in (deploy/'am-lossless/uiml/media_browse.uiml').read_text()
for rel in ('am-lossless/bridge/usb-http-handler.sh','am-lossless/bridge/am-lossless-bridge.mjs'):
    assert not re.search('pending[-_]tab', (deploy/rel).read_text())

files=sorted(f for f in deploy.rglob('*') if f.is_file() and f!=mf)
manifest=dict(variant='full',version=version,build=build_id,gemini_proxy=version,media=tag,files={str(f.relative_to(deploy)):digest(f) for f in files})
manifest['modes']={str(f.relative_to(deploy)):f.stat().st_mode & 0o777 for f in files}
mf.write_text(json.dumps(manifest,indent=2)+'\n')
tmp=out.with_suffix('.tmp')
with tmp.open('wb') as raw,gzip.GzipFile(filename='',fileobj=raw,mode='wb',mtime=0,compresslevel=6) as gz,tarfile.open(fileobj=gz,mode='w',format=tarfile.GNU_FORMAT) as t:
    for f in [deploy,*sorted(deploy.rglob('*'))]:
        assert not f.is_symlink()
        info=t.gettarinfo(str(f))
        info.mtime=info.uid=info.gid=0
        info.uname=info.gname=''
        t.addfile(info,io.BytesIO(f.read_bytes()) if f.is_file() else None)
with tarfile.open(tmp) as t:
    assert {m.name for m in t if m.isfile()}=={str(f) for f in files+[mf]}
    for m in t:
        if m.isfile():assert t.extractfile(m).read()==Path(m.name).read_bytes()
tmp.replace(out)
(dest/'SHA256SUMS').write_text(digest(out)+'  '+out.name+'\n')
print(out)
