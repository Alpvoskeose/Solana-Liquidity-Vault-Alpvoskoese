import { getAccount } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { closePosition } from "./close-position";
import { openDevnetContext, tokenAmountString, writeConfig } from "./common";
import { executeVaultSwap } from "./swap-devnet";

async function main(): Promise<void> {
  const ctx = await openDevnetContext();
  const { config, connection, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before returning to one asset.");

  const stateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(stateAddress);
  if (state.positionActive) await closePosition(ctx);

  const secondary = await getAccount(
    connection,
    new PublicKey(config.accounts.secondaryVaultTokenAccount),
  );
  if (secondary.amount === 0n) {
    console.log("Vault already holds no secondary tokens; no swap was needed.");
    return;
  }

  const amount = tokenAmountString(
    secondary.amount,
    config.tokens.secondary.decimals,
  );
  const signature = await executeVaultSwap(ctx, true, amount);
  const remaining = await getAccount(
    connection,
    new PublicKey(config.accounts.secondaryVaultTokenAccount),
  );
  if (remaining.amount !== 0n) {
    throw new Error(`Return swap left ${remaining.amount} secondary base units in the Vault.`);
  }

  config.transactions.returnToSingleAsset = signature;
  config.operations.push({
    kind: "return-to-single-asset",
    signature,
    details: {
      secondaryInput: secondary.amount.toString(),
      primaryOutput: config.swap?.actualAmountOut ?? "unavailable",
    },
  });
  writeConfig(config);
  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    secondaryInput: secondary.amount.toString(),
    secondaryRemaining: remaining.amount.toString(),
  }, null, 2));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 return-to-single-asset failed:", error);
    process.exitCode = 1;
  });
}
