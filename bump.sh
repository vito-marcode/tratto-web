#!/bin/sh
# Gives every file a new address after a change, so browsers never run a stale mix of old and new code.
# Every import of a module must carry the same version, or the browser loads it twice.
V=$(date +%Y%m%d%H%M)
sed -i '' -E "s#src=\"app.js[^\"]*\"#src=\"app.js?v=$V\"#; s#href=\"style.css[^\"]*\"#href=\"style.css?v=$V\"#" index.html
sed -i '' -E "s#from './(drive|render|config|sync)\.js[^']*'#from './\1.js?v=$V'#g" app.js sync.js
