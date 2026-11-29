import { closePosition } from "./close-position";
import { openPosition } from "./open-position";
import { openDevnetContext, writeConfig } from "./common";
import { executeVaultSwap } from "./swap-devnet";

async function main(): Promise<void> {
  const direction = process.argv[2] ?? "primary-to-secondary";
  if (direction !== "primary-to-secondary" && direction !== "secondary-to-primary") {
    throw new Error(
      "Usage: yarn position:rebalance <primary-to-secondary|secondary-to-primary> <amount>",
    );
  }
  const amountText = process.argv[3] ?? "0.25";
  const ctx = await openDevnetContext();
  const { config, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before rebalancing.");

  const state = await program.account.vaultState.fetch(config.accounts.vaultState);
  if (state.positionActive) await closePosition(ctx);

  const swapSignature = await executeVaultSwap(
    ctx,
    direction === "secondary-to-primary",
    amountText,
  );
  await openPosition(ctx);

  config.operations.push({
    kind: "rebalance",
    signature: swapSignature,
    details: {
      direction,
      amount: amountText,
      reopenedPosition: config.position?.personalPosition ?? "no active position",
    },
  });
  writeConfig(config);
  console.log(JSON.stringify({
    swapSignature,
    explorer: `https://explorer.solana.com/tx/${swapSignature}?cluster=devnet`,
    position: config.position?.personalPosition ?? null,
  }, null, 2));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 rebalance failed:", error);
    process.exitCode = 1;
  });
}
