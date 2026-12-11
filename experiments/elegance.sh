#!/bin/sh
# Code elegance for the self-improvement loop: lines, mechanisms, dependencies. Smaller wins.
cd "$(dirname "$0")/.."
code() { cat src/*.js src/page/*.js src/page/*.css src/page/*.html src/seed/ui/components/*/*.js src/bin/* | grep -cv '^\s*\(//.*\)\?$'; }
echo "lines of code (no blanks or comments): $(code)"
echo "engine modules: $(ls src/*.js | wc -l)"
echo "page message types: $(grep -o 'case "[a-z]*"' src/page/monad.js | sort -u | wc -l)"
echo "host message types: $(grep -o 'case "[a-z]*"' src/monad.js | sort -u | wc -l)"
echo "agent hooks: $(grep -o 'pi\.on("[a-z_]*"' src/agent.js | sort -u | wc -l)"
echo "dependencies: $(node -e 'const p=require("./package.json");console.log(Object.keys(p.dependencies||{}).length + " + " + Object.keys(p.optionalDependencies||{}).length + " optional")')"
