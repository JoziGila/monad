#!/bin/sh
# Code elegance for the self-improvement loop: lines, mechanisms, dependencies. Smaller wins.
cd "$(dirname "$0")/.."
code() { cat host/*.js page/*.js page/*.css page/*.html world/ui/*.css world/ui/components/*/*.js world/bin/* | grep -cv '^\s*\(//.*\)\?$'; }
echo "lines of code (no blanks or comments): $(code)"
echo "host modules: $(ls host/*.js | wc -l)"
echo "page message types: $(grep -o 'case "[a-z]*"' page/monad.js | sort -u | wc -l)"
echo "host message types: $(grep -o 'case "[a-z]*"' host/monad.js | sort -u | wc -l)"
echo "agent hooks: $(grep -o 'pi\.on("[a-z_]*"' host/agent.js | sort -u | wc -l)"
echo "dependencies: $(node -e 'const p=require("./package.json");console.log(Object.keys(p.dependencies||{}).length + " + " + Object.keys(p.optionalDependencies||{}).length + " optional")')"
