"""Compare actual files and permissions after applying the delta in memory."""
from pathlib import Path
import sys, tarfile, hashlib

def files(path):
    result = {}
    with tarfile.open(path, 'r|gz') as archive:
        for member in archive:
            if member.isfile():
                assert member.name not in result
                data = archive.extractfile(member).read()
                result[member.name] = hashlib.sha256(data).hexdigest(), member.mode
    return result

version = Path('VERSION').read_text().strip()
base = files(sys.argv[1])
baseline = sys.argv[2] if len(sys.argv)>2 else '3.1.1'
delta = files(f'dist/root-cockpit-delta-{baseline}-to-{version}.tar.gz')
target = files(f'dist/root-cockpit-deploy-{version}.tar.gz')
assert delta.pop('required-base.json')[0] == base['deploy/release.json'][0]
base.update(delta)
assert base == target, [k for k in base.keys() | target.keys() if base.get(k)!=target.get(k)]
print('PASS offline merge',len(base),'files and modes')
