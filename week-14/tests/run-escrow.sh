#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dir="$(mktemp -d)"
validator=
cleanup() {
  if [ -n "$validator" ]; then kill "$validator" 2>/dev/null || true; wait "$validator" 2>/dev/null || true; fi
  rm -rf "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
solana-keygen new --silent --no-bip39-passphrase -o "$dir/payer.json" >/dev/null
payer="$(solana-keygen pubkey "$dir/payer.json")"
program="$(node -p 'require("./escrow/idl/order_escrow.json").address')"
port="${ESCROW_RPC_PORT:-38899}"
rpc="http://127.0.0.1:$port"
solana-test-validator --ledger "$dir/ledger" --rpc-port "$port" --faucet-port "${ESCROW_FAUCET_PORT:-39900}" --bind-address 127.0.0.1 \
  --ticks-per-slot 12 --mint "$payer" --bpf-program "$program" escrow/target/deploy/order_escrow.so > "$dir/validator.log" 2>&1 &
validator=$!
for attempt in $(seq 1 30); do
  if ! kill -0 "$validator" 2>/dev/null; then tail -40 "$dir/validator.log"; exit 1; fi
  if solana --url "$rpc" account "$payer" >/dev/null 2>&1; then
    ESCROW_LOCALNET="$rpc" ESCROW_PAYER="$dir/payer.json" node --import tsx tests/escrow-localnet.ts
    exit
  fi
  sleep 1
done
tail -40 "$dir/validator.log"
exit 1
