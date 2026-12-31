"""Generate a data-only delta; verify an offline merge using the exact base manifest."""
from pathlib import Path
import json,hashlib,tarfile,gzip,io,os
os.chdir(Path(__file__).resolve().parent)
import argparse,re
args=argparse.ArgumentParser()
args.add_argument('--base',type=Path,default=Path('tests/baseline/3.1.1.json'))
source=args.parse_args().base
base=json.loads(source.read_text())
if not re.fullmatch(r'[0-9]+[.][0-9]+[.][0-9]+(?:-rc[0-9]+|-beta[.][0-9]+)?',base['version']): raise ValueError('invalid baseline version')
if base.get('variant')=='lite':raise ValueError('select a full baseline')
target=json.loads(Path('deploy/release.json').read_text())
version=Path('VERSION').read_text().strip()
if version!=target['version'] or base['version']==version:raise ValueError('build full release first')
if set(base['files'])-set(target['files']):raise ValueError('removals require a full release')
dest=Path('dist')
out=dest/f"root-cockpit-delta-{base['version']}-to-{version}.tar.gz"
old_modes=base.get('modes')
if old_modes is None:
    old_modes=json.loads(source.with_suffix('.modes.json').read_text()) if source.with_suffix('.modes.json').exists() else {}
changed=sorted(k for k,v in target['files'].items() if base['files'].get(k)!=v or old_modes.get(k)!=target['modes'][k])
def digest(b):return hashlib.sha256(b).hexdigest()
tmp=out.with_suffix('.tmp')
with tmp.open('wb') as raw,gzip.GzipFile(filename='',fileobj=raw,mode='wb',mtime=0) as gz,tarfile.open(fileobj=gz,mode='w',format=tarfile.GNU_FORMAT) as t:
    for f in [source,*[Path('deploy')/x for x in changed+['release.json']]]:
        if f.is_symlink():raise ValueError(f)
        info=t.gettarinfo(str(f))
        if f==source:info.name='required-base.json'
        info.mtime=info.uid=info.gid=0
        info.uname=info.gname=''
        t.addfile(info,io.BytesIO(f.read_bytes()))
with tarfile.open(tmp) as t:
    merged=json.load(t.extractfile('required-base.json'))['files']
    for k in changed:
        merged[k]=digest(t.extractfile('deploy/'+k).read())
        if t.getmember('deploy/'+k).mode!=target['modes'][k]:raise ValueError('mode mismatch')
    if merged!=target['files'] or json.load(t.extractfile('deploy/release.json'))!=target:raise ValueError('delta mismatch')
tmp.replace(out)
(dest/('DELTA.sha256' if base['version']=='3.1.1' else out.name+'.sha256')).write_text(digest(out.read_bytes())+'  '+out.name+'\n')
print('PASS delta',len(changed),'changed files + manifest',out)
