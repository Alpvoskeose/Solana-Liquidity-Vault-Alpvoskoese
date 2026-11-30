#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
: "${PLAYWRIGHT_MODULE:?Set PLAYWRIGHT_MODULE to the absolute path of Playwright's index.mjs}"
fixture="$(mktemp -d)"
validator=
site=
cleanup() {
  for pid in $site $validator; do kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; done
  rm -rf "$fixture"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$fixture/accounts"
solana-keygen new --silent --no-bip39-passphrase -o "$fixture/payer.json" >/dev/null
payer="$(solana-keygen pubkey "$fixture/payer.json")"
(cd ../week-13 && ./node_modules/.bin/ts-node tests/fixtures/prepare-raydium.ts "$fixture" "$payer")
vault="$(node -p 'require("../week-13/devnet-vault.json").programId')"
raydium="$(node -p 'require("../week-13/devnet-vault.json").raydium.programId')"
escrow="$(node -p 'require("./escrow/idl/order_escrow.json").address')"
metadata=metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
solana-test-validator --ledger "$fixture/ledger" --rpc-port 8899 --faucet-port 19950 --bind-address 127.0.0.1 \
  --ticks-per-slot 12 --mint "$payer" --account-dir "$fixture/accounts" \
  --bpf-program "$vault" ../week-13/target/deploy/liquidity_vault.so --bpf-program "$escrow" escrow/target/deploy/order_escrow.so \
  --bpf-program "$raydium" "$fixture/$raydium.so" --bpf-program "$metadata" "$fixture/$metadata.so" \
  > "$fixture/validator.log" 2>&1 &
validator=$!
if [ -z "${BROWSER_AUDIT_SITE:-}" ]; then
  VITE_APPCYCLING_CLUSTER=localnet ./node_modules/.bin/vite build --outDir "$fixture/site" > "$fixture/build.log" 2>&1 || { cat "$fixture/build.log" >&2; exit 1; }
fi
./node_modules/.bin/vite preview --host 127.0.0.1 --port 4175 --strictPort --outDir "${BROWSER_AUDIT_SITE:-$fixture/site}" > "$fixture/site.log" 2>&1 &
site=$!
for attempt in $(seq 1 30); do
  if ! kill -0 "$validator" 2>/dev/null; then tail -40 "$fixture/validator.log" >&2; exit 1; fi
  if ! kill -0 "$site" 2>/dev/null; then cat "$fixture/site.log" >&2; exit 1; fi
  if solana --url http://127.0.0.1:8899 account "$payer" >/dev/null 2>&1 && curl -fsS http://127.0.0.1:4175/ >/dev/null 2>&1; then
    BROWSER_AUDIT_WALLET="$fixture/payer.json" node --import tsx tests/browser-audit.ts
    exit
  fi
  sleep 1
done
tail -40 "$fixture/validator.log" >&2
exit 1
