#!/bin/sh
# Gives every file a new address after a change, so browsers never run a stale mix of old and new code.
V=$(date +%Y%m%d%H%M)
sed -i '' -E "s#src=\"app.js[^\"]*\"#src=\"app.js?v=$V\"#; s#href=\"style.css[^\"]*\"#href=\"style.css?v=$V\"#" index.html
sed -i '' -E "s#from './(drive|render|config)\.js[^']*'#from './\1.js?v=$V'#g" app.js
