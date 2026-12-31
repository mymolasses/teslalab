#!/bin/sh
set -eu
cd "$(dirname "$0")"
python3 tests/wifi.py
python3 build.py
python3 tests/maintenance.py
python3 tests/workers.py
python3 tests/services.py
python3 package_variants.py
node tests/layout.cjs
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
