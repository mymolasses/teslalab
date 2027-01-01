#!/bin/sh
set -eu
cd "$(dirname "$0")"
python3 tests/wifi.py
python3 build.py
node tests/carplay-options.cjs
python3 tests/maintenance.py
python3 tests/workers.py
python3 tests/services.py
python3 package_variants.py
node tests/layout.cjs
node tests/confirm5.cjs
node tests/ape6.cjs
node tests/settings.cjs
node tests/voice343.cjs
node tests/voice344.cjs
node tests/resources.cjs
node tests/rtc-profile.cjs
node tests/rtc-loopback.cjs
sh test-media.sh
python3 delta.py
python3 delta.py --base tests/baseline/3.2.3.json
python3 delta.py --base tests/baseline/3.2.5.json
python3 tests/variants.py
python3 tests/release-package.py
python3 delta.py --base tests/baseline/3.4.9.json
python3 - <<'PY'
from pathlib import Path
s=Path('deploy/cockpit-supervisor.sh').read_text()
assert s.split('# BEGIN gemini-worker\n')[1].split('# END gemini-worker')[0]==Path('src/components/gemini-worker.sh').read_text()
print('PASS Gemini worker source and deployed snapshot')
PY
