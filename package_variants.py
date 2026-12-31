"""Run from the repo root after building the official archive. No edits to deploy/."""
from pathlib import Path
import hashlib, json, tarfile, io, gzip, copy, subprocess
out=Path('dist')
subprocess.run(['python3','verify.py'],check=True)
v=Path('VERSION').read_text().strip()
base=Path(f'dist/root-cockpit-full-{v}.tar.gz')
mf='deploy/release.json'
def sha(b):return hashlib.sha256(b).hexdigest()
binaries={'deploy/tailscale-kit/bin/tailscale','deploy/tailscale-kit/bin/tailscaled'}
def addon(name):return name in binaries
def check(cond):
    if not cond: raise ValueError("manifest or archive mismatch")
def read(path):
    with tarfile.open(path) as t:
        items={}
        for m in t:
            if m.isdir(): continue
            check(m.isfile() and m.name not in items)
            items[m.name]=(sha(t.extractfile(m).read()),m.mode)
        data=json.load(t.extractfile(mf))
        return items,data
orig,manifest=read(base)
lite=copy.deepcopy(manifest)
lite['files']={k:h for k,h in manifest['files'].items() if not addon('deploy/'+k)}
lite['modes']={k:m for k,m in manifest['modes'].items() if k in lite['files']}
lite['variant']='lite'
lite['omitted']=sorted(x[7:] for x in binaries)
component=dict(version=v,variant='tailscale-kit',build=manifest['build'])
for k in ['files','modes']:
    component[k]={name:value for name,value in manifest[k].items() if addon('deploy/'+name)}
packages=[]
for kit in (False,True):
    label='tailscale-kit' if kit else 'deploy'
    path=out/f'root-cockpit-{label}-{v}.tar.gz'
    tmp=path.with_suffix('.tmp')
    with tarfile.open(base,'r|gz') as src,tmp.open('wb') as f,gzip.GzipFile(filename='',mode='wb',fileobj=f,mtime=0,compresslevel=6) as g,tarfile.open(fileobj=g,mode='w|',format=tarfile.GNU_FORMAT) as dst:
        for m in src:
            if m.name!=mf and addon(m.name)!=kit:continue
            if m.isdir():dst.addfile(m);continue
            b=src.extractfile(m).read()
            if m.name==mf:b=(json.dumps(component if kit else lite,indent=2)+'\n').encode()
            m.size=len(b)
            dst.addfile(m,io.BytesIO(b))
    tmp.replace(path)
    packages.append(path)
a,ma=read(packages[0]);b,mb=read(packages[1])
check(ma==lite and mb==component and {k:v for k,v in (a|b).items() if k!=mf}=={k:v for k,v in orig.items() if k!=mf} and a.keys()&b.keys()=={mf})
check({k[7:]:h for k,(h,mode) in a.items() if k!=mf}==lite['files'])
check(not any(addon(k) for k in a))
check(set(b)==binaries|{mf} and 'deploy/tailscale-kit/bin/start-tailscaled.sh' in a)
(out/'PACKAGES.sha256').write_text(''.join(sha(p.read_bytes())+'  '+p.name+'\n' for p in [base,*packages]))
print('PASS file hashes and modes',len(a),len(b),len(orig))
for p in [base,*packages]: print(p.name,p.stat().st_size)
