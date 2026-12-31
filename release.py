"""One isolated build, followed by verification of the exact archives to distribute."""
from pathlib import Path
import argparse, json, os, shutil, subprocess, tempfile
parser=argparse.ArgumentParser()
parser.add_argument('--sync',action='store_true',help='also update tracked deployment snapshots after success')
opts=parser.parse_args()
root=Path(__file__).resolve().parent
os.chdir(root)
if not __debug__ or os.getenv('PYTHONOPTIMIZE'): raise RuntimeError('Enable assertions for release checks')
with tempfile.TemporaryDirectory(prefix='tl-release-') as tmp:
    work=Path(tmp)
    paths=['VERSION','deploy','src','tests','remote-screen-rtc','gemini-proxy','allplay-provenance.json',
           'release_checks.sh','build.py','verify.py','test-media.sh','package_variants.py','delta.py']
    for name in paths:
        src=root/name
        if src.is_dir():
            shutil.copytree(src,work/name,ignore=shutil.ignore_patterns('.DS_Store','__pycache__','.git','*.bak','*.log','*.tmp','node_modules'))
        else: shutil.copy2(src,work/name)
    baseline=set(json.loads((root/'tests/baseline/3.4.9.json').read_text())['files'])
    allowed=baseline|{'allplay/NOTICE.txt','release.json','tailscale-kit/bin/kit.sha256','tailscale-kit/bin/install-kit.sh'}
    actual={str(p.relative_to(work/'deploy')) for p in (work/'deploy').rglob('*') if p.is_file()}
    if actual-allowed: raise ValueError('Review unexpected release files: '+str(actual-allowed))
    env=dict(os.environ)
    env['NODE_PATH']=os.pathsep.join([str(root/'node_modules'),env.get('NODE_PATH','')])
    subprocess.run(['sh','release_checks.sh'],cwd=work,check=True,env=env)
    if opts.sync:
        for tree in ['deploy','src','remote-screen-rtc']:
            for f in (work/tree).rglob('*'):
                if f.is_file():
                    target=root/f.relative_to(work)
                    if not target.exists() or target.read_bytes()!=f.read_bytes(): shutil.copy2(f,target)
    out=root/'dist'
    out.mkdir(exist_ok=True)
    for archive in (work/'dist').iterdir():
        temp=out/(archive.name+'.tmp')
        shutil.copy2(archive,temp)
        temp.replace(out/archive.name)
    print('Verified archives:',out)
