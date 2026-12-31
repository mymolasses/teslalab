from pathlib import Path
import json,hashlib,tarfile,base64,re,tempfile
root=Path(__file__).resolve().parent
version=(root/'VERSION').read_text().strip()
dest=root/'dist'
path=dest/f'root-cockpit-full-{version}.tar.gz'
def check(ok,msg):
    if not ok:raise ValueError(msg)
digest=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
check((dest/'SHA256SUMS').read_text()==digest(path)+'  '+path.name+'\n','archive SHA')
original=json.loads((root/'tests/baseline/3.1.1.json').read_text())['files']
previous=json.loads((root/'tests/baseline/3.4.3.json').read_text())['files']
check(set(original).issubset(previous),'legacy files missing from reference')
with tempfile.TemporaryDirectory() as tmp:
    with tarfile.open(path) as archive:
        names=set()
        for m in archive:
            check((m.isfile() or m.isdir()) and Path(m.name).parts[0]=='deploy' and '..' not in Path(m.name).parts and m.name not in names,m.name)
            names.add(m.name)
        archive.extractall(tmp,filter='data')
    d=Path(tmp)/'deploy'
    m=json.loads((d/'release.json').read_text())
    check(m['version']==version and m['media']=='tl-'+version,'release version')
    files={str(f.relative_to(d)):digest(f) for f in d.rglob('*') if f.is_file()}
    check(files=={str(f.relative_to(root/'deploy')):digest(f) for f in (root/'deploy').rglob('*') if f.is_file()},'source tree')
    proxy=d/'gemini-proxy/gemini-proxy'
    check(m['gemini_proxy']==version and version.encode() in proxy.read_bytes(),'proxy version')
    for f in (proxy,proxy.parent/'libunbuf.so'):
        b=f.read_bytes()
        check(b[:5]==b'\x7fELF\x02' and b[18:20]==b'\x3e\x00' and f.stat().st_mode & 0o111,'Linux x86-64 '+f.name)
    check(digest(proxy.parent/'libunbuf.so')==original['gemini-proxy/libunbuf.so'],'proxy library')
    check((d/'bin/remote-screen-rtc').read_bytes()[:5]==b'\x7fELF\x02','RTC ELF')
    check(set(previous).issubset(files),'baseline files missing')
    files.pop('release.json')
    check(files==m['files'],'manifest')
    check({k:(d/k).stat().st_mode & 0o777 for k in files}==m['modes'],'permissions')
    main=(d/'root-cockpit.mjs').read_text()
    check("build: '"+m['build']+"'" in main,'backend build mismatch')
    check(set(json.loads((root/'tests/baseline/3.4.9.json').read_text())['files']) <= files.keys(), '3.4.9 files missing')
    check(base64.b64decode(re.search(r'const UI_HTML_B64 = "([^"]+)"',main)[1])==(d/'index.html').read_bytes()==(root/'src/ui/index.html').read_bytes(),'embedded UI')
    check(digest(d/'lib/libteslahook.so')==previous['lib/libteslahook.so'],'native library changed')
    print('PASS',len(files)+1,'files incl. manifest, original native library, UI and SHA256')
