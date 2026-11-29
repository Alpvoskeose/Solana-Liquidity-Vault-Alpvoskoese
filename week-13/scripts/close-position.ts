import { getAccount } from "@solana/spl-token";
import BN from "bn.js";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  derivePositionAccounts,
  PositionAccountSet,
  getPositionAmounts,
  getValidatedPool,
} from "./position-common";
import { DevnetContext, openDevnetContext, writeConfig } from "./common";

async function main(): Promise<void> {
  await closePosition(await openDevnetContext());
}

export async function closePosition(ctx: DevnetContext): Promise<void> {
  const { config, connection, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before closing a position.");
  const stateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(stateAddress);
  if (!state.positionActive) {
    if (config.position) {
      config.position = null;
      writeConfig(config);
    }
    console.log("No active position; skipped.");
    return;
  }
  if (state.positionLiquidity.isZero()) throw new Error("Active position has zero liquidity.");
  const { pool } = await getValidatedPool(ctx);
  const amounts = await getPositionAmounts(
    ctx,
    pool,
    new BN(state.positionLiquidity.toString()),
    state.positionTickLower,
    state.positionTickUpper,
  );
  const accounts = derivePositionAccounts(
    ctx,
    state,
    state.positionTickLower,
    state.positionTickUpper,
  );
  if (
    !accounts.personalPosition.equals(state.personalPosition)
    || !accounts.positionNftMint.equals(state.positionNftMint)
    || !accounts.positionNftAccount.equals(state.positionNftAccount)
  ) {
    throw new Error("Derived position addresses differ from VaultState.");
  }
  const before = await Promise.all([
    getAccount(connection, accounts.vaultTokenAccount),
    getAccount(connection, accounts.secondaryVaultTokenAccount),
  ]);
  const instruction = await buildClosePositionInstruction(ctx, accounts, amounts.minimumA, amounts.minimumB);
  const signature = await ctx.provider.sendAndConfirm(new Transaction().add(instruction));

  const [updated, after, personalPositionInfo] = await Promise.all([
    program.account.vaultState.fetch(stateAddress),
    Promise.all([
      getAccount(connection, accounts.vaultTokenAccount),
      getAccount(connection, accounts.secondaryVaultTokenAccount),
    ]),
    connection.getAccountInfo(accounts.personalPosition, "confirmed"),
  ]);
  if (
    updated.positionActive
    || !updated.positionNftMint.equals(PublicKey.default)
    || !updated.positionLiquidity.isZero()
    || after[0].amount !== BigInt(updated.totalTokens.toString())
    || after[1].amount !== BigInt(updated.secondaryTotalTokens.toString())
    || personalPositionInfo !== null
  ) {
    throw new Error("Confirmed close-position transaction did not fully close and reconcile the position.");
  }

  const primaryReturned = after[0].amount - before[0].amount;
  const secondaryReturned = after[1].amount - before[1].amount;
  const closedPosition = config.positions?.find(
    (position) => position.nftMint === accounts.positionNftMint.toBase58(),
  );
  if (closedPosition) closedPosition.closeSignature = signature;
  config.position = null;
  config.transactions.positionClose = signature;
  config.operations.push({
    kind: "close-position",
    signature,
    details: {
      primaryReturned: primaryReturned.toString(),
      secondaryReturned: secondaryReturned.toString(),
      minimumAmount0: amounts.minimumA.toString(),
      minimumAmount1: amounts.minimumB.toString(),
    },
  });
  writeConfig(config);
  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    primaryReturned: primaryReturned.toString(),
    secondaryReturned: secondaryReturned.toString(),
    minimumToken0: amounts.minimumA.toString(),
    minimumToken1: amounts.minimumB.toString(),
    feesCollectedPrimaryTotal: updated.feesCollectedPrimary.toString(),
    feesCollectedSecondaryTotal: updated.feesCollectedSecondary.toString(),
  }, null, 2));
}

export function buildClosePositionInstruction(
  ctx: Pick<DevnetContext, "program">,
  accounts: PositionAccountSet,
  minimumA: BN,
  minimumB: BN,
) {
  return ctx.program.methods
    .closePosition(minimumA, minimumB)
    .accountsPartial({
      vaultState: accounts.vaultState,
      vaultTokenAccount: accounts.vaultTokenAccount,
      secondaryVaultTokenAccount: accounts.secondaryVaultTokenAccount,
      shareMint: accounts.shareMint,
      tokenMint: accounts.tokenMint,
      secondaryTokenMint: accounts.secondaryTokenMint,
      raydiumProgram: accounts.raydiumProgram,
      poolState: accounts.poolState,
      ammConfig: accounts.ammConfig,
      poolVault0: accounts.poolVault0,
      poolVault1: accounts.poolVault1,
      positionNftMint: accounts.positionNftMint,
      positionNftAccount: accounts.positionNftAccount,
      personalPosition: accounts.personalPosition,
      protocolPosition: accounts.protocolPosition,
      tickArrayLower: accounts.tickArrayLower,
      tickArrayUpper: accounts.tickArrayUpper,
      admin: accounts.admin,
      systemProgram: accounts.systemProgram,
      tokenProgram: accounts.tokenProgram,
      tokenProgram2022: accounts.tokenProgram2022,
      memoProgram: accounts.memoProgram,
    })
    .instruction();
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 position close failed:", error);
    process.exitCode = 1;
  });
}
