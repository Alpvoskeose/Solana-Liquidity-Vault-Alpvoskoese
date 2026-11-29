#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
directory="$(mktemp -d)"
validator=
cleanup() {
  if [ -n "$validator" ]; then
    kill "$validator" 2>/dev/null || true
    wait "$validator" 2>/dev/null || true
  fi
  rm -rf "$directory"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$directory/accounts"
solana-keygen new --no-bip39-passphrase --silent -o "$directory/payer.json"
payer="$(solana-keygen pubkey "$directory/payer.json")"
./node_modules/.bin/ts-node tests/fixtures/prepare-raydium.ts "$directory" "$payer"

vault="$(node -p 'require("./devnet-vault.json").programId')"
raydium="$(node -p 'require("./devnet-vault.json").raydium.programId')"
metadata=metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
port="${RAYDIUM_RPC_PORT:-18899}"
rpc="http://127.0.0.1:$port"
solana-test-validator --ledger "$directory/ledger" --rpc-port "$port" \
  --faucet-port "${RAYDIUM_FAUCET_PORT:-19900}" --bind-address 127.0.0.1 \
  --ticks-per-slot 16 --mint "$payer" --account-dir "$directory/accounts" \
  --bpf-program "$vault" target/deploy/liquidity_vault.so \
  --bpf-program "$raydium" "$directory/$raydium.so" \
  --bpf-program "$metadata" "$directory/$metadata.so" --quiet >"$directory/validator.log" 2>&1 &
validator=$!
for attempt in $(seq 1 30); do
  if ! kill -0 "$validator" 2>/dev/null; then
    cat "$directory/validator.log" >&2
    exit 1
  fi
  if solana --url "$rpc" account "$payer" >/dev/null 2>&1; then
    ANCHOR_PROVIDER_URL="$rpc" ANCHOR_WALLET="$directory/payer.json" RAYDIUM_LOCALNET=1 \
      ./node_modules/.bin/ts-mocha -p tsconfig.json -t 180000 tests/raydium_cpi.ts
    exit
  fi
  sleep 1
done
cat "$directory/validator.log" >&2
exit 1
