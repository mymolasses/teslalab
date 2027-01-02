"""Publish only the three verified archives from a clean, tagged release checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
REPO = 'mymolasses/teslalab'
API = 'https://api.github.com/repos/' + REPO

def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()

def check(condition, message):
    if not condition:
        raise RuntimeError(message)

def packages(version):
    dist = ROOT/'dist'
    listing = dist/'PACKAGES.sha256'
    hashes = {}
    for line in listing.read_text().splitlines():
        digest, name = line.split('  ')
        check(name not in hashes, 'Duplicate asset')
        hashes[name] = digest
    variants = {'deploy': 'lite', 'full': 'full', 'tailscale-kit': 'tailscale-kit'}
    check(len(hashes)==len(variants), 'Unexpected package count')
    source = json.loads(Path('deploy/release.json').read_text())
    check(source['version']==version,'Snapshot version mismatch')
    for name, digest in source['files'].items():
        with (ROOT/'deploy'/name).open('rb') as f:
            check(hashlib.file_digest(f,'sha256').hexdigest()==digest,'Changed snapshot: '+name)
    for label, variant in variants.items():
        name = f'root-cockpit-{label}-{version}.tar.gz'
        with (dist/name).open('rb') as f:
            check(hashlib.file_digest(f,'sha256').hexdigest()==hashes[name], name)
        with tarfile.open(dist/name) as archive:
            manifest = json.load(archive.extractfile('deploy/release.json'))
            check(manifest['version']==version and manifest['build']==source['build']
                  and manifest['variant']==variant, 'Stale build or wrong variant')
            expected=set(source['files'])
            kit={'tailscale-kit/bin/tailscale','tailscale-kit/bin/tailscaled'}
            if variant=='lite': expected-=kit
            if variant=='tailscale-kit': expected=kit
            check(set(manifest['files'])==expected,'Missing package files')
            actual = {}
            for member in archive:
                if member.isdir():
                    continue
                check(member.isfile() and member.name.startswith('deploy/'), member.name)
                if member.name=='deploy/release.json':
                    continue
                key=member.name[7:]
                check(key not in actual and key in source['files'], key)
                digest=hashlib.file_digest(archive.extractfile(member),'sha256').hexdigest()
                check(digest==source['files'][key] and member.mode==source['modes'][key],key)
                actual[key]=digest
            check(actual==manifest['files'],name)
    hashes[listing.name]=hashlib.sha256(listing.read_bytes()).hexdigest()
    return hashes

def token():
    if os.getenv('GH_TOKEN'):
        return os.environ['GH_TOKEN']
    credential=subprocess.check_output(['git','credential','fill'],text=True,
        input=f'protocol=https\nhost=github.com\npath={REPO}.git\n\n',
        env=dict(os.environ,GIT_TERMINAL_PROMPT='0'))
    return dict(line.split('=',1) for line in credential.splitlines() if '=' in line)['password']

def publish(tag, hashes):
    prerelease=bool(re.search(r'-(?:beta\.\d+|rc\d+)$',tag))
    head=git('rev-parse','HEAD')
    check(not git('status','--porcelain'), 'Working tree has uncommitted changes')
    check(git('rev-parse',tag+'^{commit}')==head, 'Check out the release tag')
    auth=token()
    def request(route, data=None, method=None):
        binary=isinstance(data,bytes)
        headers={'Authorization':'Bearer '+auth,'Accept':'application/vnd.github+json',
                 'Content-Type':'application/octet-stream' if binary else 'application/json',
                 'User-Agent':'TeslaLab-release'}
        url=('https://uploads.github.com/repos/'+REPO if binary else API)+route
        body=data if binary or data is None else json.dumps(data).encode()
        req=urllib.request.Request(url,headers=headers,data=body,method=method)
        with urllib.request.urlopen(req,timeout=300) as response:
            return json.load(response)
    check(request('/commits/'+tag)['sha']==head, 'Remote tag differs')
    existing=next((r for r in request('/releases?per_page=100') if r['tag_name']==tag),None)
    check(not existing or existing['draft'], 'Release already published')
    notes=Path('CHANGELOG.md').read_text().split('## '+tag[1:]+'\n',1)[1].split('\n## ',1)[0].strip()
    draft=existing or request('/releases',dict(tag_name=tag,name='TeslaLab '+tag,body=notes,draft=True,prerelease=prerelease))
    route='/releases/'+str(draft['id'])
    assets={a['name']:a for a in draft['assets']}
    check(assets.keys()<=hashes.keys(), 'Unexpected draft asset')
    for name,digest in hashes.items():
        print('Checking',name,flush=True)
        asset=assets.get(name) or request(route+'/assets?name='+name,(ROOT/'dist'/name).read_bytes())
        check(asset['state']=='uploaded' and asset.get('digest')=='sha256:'+digest,name)
    remote=request(route)['assets']
    check(len(remote)==len(hashes) and {a['name']:a['digest'] for a in remote}==
          {k:'sha256:'+v for k,v in hashes.items()}, 'Remote package mismatch')
    print(request(route,{'draft':False,'prerelease':prerelease,'make_latest':'false' if prerelease else 'true'},'PATCH')['html_url'])

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--publish',action='store_true',help='upload a tagged build and publish after digest verification')
    args=parser.parse_args()
    version=Path('VERSION').read_text().strip()
    check(re.fullmatch(r'\d+\.\d+\.\d+(?:-beta\.\d+|-rc\d+|-fix\d*)?',version),'Invalid release version')
    files=packages(version)
    print('PASS release assets',list(files),flush=True)
    if args.publish:
        publish('v'+version,files)
