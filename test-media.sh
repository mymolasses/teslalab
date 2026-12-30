#!/bin/sh
set -eu
cd "$(dirname "$0")"
python3 tests/width.py
for t in nav music spotify transition lyrics network parts stop retention; do
 echo "=== $t"
 node "tests/$t.cjs"
done
node tests/browser.cjs
