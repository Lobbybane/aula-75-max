#!/usr/bin/env bash
# Stamp a release version into every file URL so browsers fetch fresh copies after a deploy.
# GitHub Pages lets browsers cache files for 10 minutes; a new ?v= value makes every URL new.
# Usage: tools/release.sh 2026.12.25-1
set -euo pipefail
cd "$(dirname "$0")/.."
v="${1:?usage: tools/release.sh VERSION}"
[[ "$v" =~ ^[0-9A-Za-z.-]+$ ]] || { echo "version may only contain letters, digits, dots and dashes" >&2; exit 1; }

# index.html: the stylesheet and the entry module
sed -E -i "s#href=\"style\.css(\?v=[^\"]*)?\"#href=\"style.css?v=$v\"#; s#src=\"js/app\.js(\?v=[^\"]*)?\"#src=\"js/app.js?v=$v\"#" index.html
# every relative module import in js/
sed -E -i "s#from '\./([a-z0-9_-]+)\.js(\?v=[^']*)?'#from './\1.js?v=$v'#g" js/*.js
# the version shown in the footer
sed -E -i "s#^const RELEASE = '[^']*';#const RELEASE = '$v';#" js/app.js

echo "stamped $v:"
grep -c "?v=$v" index.html js/*.js | grep -v ':0$'
