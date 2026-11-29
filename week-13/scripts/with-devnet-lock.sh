#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .devnet-tmp
exec 9>.devnet-tmp/rebalance.lock
if ! flock -n 9; then
  echo "Another Week 13 Devnet writer holds the Vault lock." >&2
  exit 1
fi
if [ "$1" != scripts/rebalance.ts ] && [ -f .devnet-tmp/rebalance.json ]; then
  node -e '
    const journal = require("./.devnet-tmp/rebalance.json");
    if (journal.pending || (!journal.aborted && journal.remaining.length)) {
      console.error("Rebalance is in progress. Resolve it with yarn position:rebalance --resume or --abort.");
      process.exit(1);
    }
  '
fi
exec ./node_modules/.bin/ts-node "$@"
