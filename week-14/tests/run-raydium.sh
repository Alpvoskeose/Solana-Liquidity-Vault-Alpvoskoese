#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
fixture="$(mktemp -d)"
validator=
cleanup() {
  if [ -n "$validator" ]; then kill "$validator" 2>/dev/null || true; wait "$validator" 2>/dev/null || true; fi
  rm -rf "$fixture"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$fixture/accounts"
solana-keygen new --silent --no-bip39-passphrase -o "$fixture/payer.json"
payer="$(solana-keygen pubkey "$fixture/payer.json")"
(cd ../week-13 && ./node_modules/.bin/ts-node tests/fixtures/prepare-raydium.ts "$fixture" "$payer")
vault="$(node -p 'require("../week-13/devnet-vault.json").programId')"
raydium="$(node -p 'require("../week-13/devnet-vault.json").raydium.programId')"
metadata=metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
port="${RAYDIUM_RPC_PORT:-18899}"
rpc="http://127.0.0.1:$port"
solana-test-validator --ledger "$fixture/ledger" --rpc-port "$port" --faucet-port "${RAYDIUM_FAUCET_PORT:-19900}" --bind-address 127.0.0.1 \
  --ticks-per-slot 16 --mint "$payer" --account-dir "$fixture/accounts" \
  --bpf-program "$vault" ../week-13/target/deploy/liquidity_vault.so \
  --bpf-program "$raydium" "$fixture/$raydium.so" --bpf-program "$metadata" "$fixture/$metadata.so" \
  --quiet > "$fixture/validator.log" 2>&1 &
validator=$!
for attempt in $(seq 1 30); do
  if ! kill -0 "$validator" 2>/dev/null; then cat "$fixture/validator.log" >&2; exit 1; fi
  if solana --url "$rpc" account "$payer" >/dev/null 2>&1; then
    FIXTURE_URL="$rpc" FIXTURE_WALLET="$fixture/payer.json" node --import tsx tests/raydium-localnet.ts
    exit
  fi
  sleep 1
done
cat "$fixture/validator.log" >&2
exit 1
