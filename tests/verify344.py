"""Audit the full distribution against the preserved 3.4.3 Git release."""
from pathlib import Path
import json, hashlib, tarfile
root=Path(__file__).resolve().parent.parent
def check(tree,version):
    bundle=tree/f'dist/root-cockpit-deploy-{version}.tar.gz'
    sha=hashlib.sha256(bundle.read_bytes()).hexdigest()
    assert (tree/'dist/SHA256SUMS').read_text().split()[0]==sha
    with tarfile.open(bundle) as t:
        manifest=json.loads(t.extractfile('deploy/release.json').read())
        assert manifest['version']==version
        assert len([f for f in t if f.isfile()])==len(manifest['files'])+1
        for k,h in manifest['files'].items():
            f=t.getmember('deploy/'+k)
            assert f.mode==manifest['modes'][k] and hashlib.sha256(t.extractfile(f).read()).hexdigest()==h
    print(version,manifest['build'],sha)
    return manifest
a=check(root.parent/'before','3.4.3')
b=check(root,'3.4.4')
assert a['modes']==b['modes'] and a['files'].keys()==b['files'].keys()
for name,value in a['files'].items():
    if b['files'][name]==value:continue
    if name in ('index.html','root-cockpit.mjs','gemini-proxy/gemini-proxy'):continue
    assert (root.parent/'before/deploy'/name).read_bytes().replace(b'3.4.3',b'3.4.4')==(root/'deploy'/name).read_bytes(),name
print('PASS files, modes, and unchanged non-voice components excluding version markers')
