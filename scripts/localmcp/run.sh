#!/bin/sh
# MCP clients start this with an arbitrary working directory; ts-node needs the repo's tsconfig.json.
cd "$(dirname "$0")/../.." || exit 1
TS_NODE_TRANSPILE_ONLY=1 exec node_modules/.bin/ts-node -r ./scripts/localmcp/nodeCompat.js "scripts/localmcp/$1.ts"
