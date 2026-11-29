import { getAccount } from "@solana/spl-token";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import {
  derivePositionAccounts,
  getPositionAmounts,
  getValidatedPool,
} from "./position-common";
import { DevnetContext, openDevnetContext, writeConfig } from "./common";

async function main(): Promise<void> {
  await closePosition(await openDevnetContext());
}

export async function closePosition(ctx: DevnetContext): Promise<void> {
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before closing a position.");
  const stateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(stateAddress);
  if (!state.positionActive) {
    if (!config.position) {
      console.log("No active position; skipped.");
      return;
    }
    throw new Error("Saved position record exists but the Vault reports no active position.");
  }
  if (!config.position || state.positionLiquidity.isZero()) {
    throw new Error("Active position state or its public position record is incomplete.");
  }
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
    accounts.personalPosition.toBase58() !== config.position.personalPosition
    || accounts.positionNftMint.toBase58() !== config.position.nftMint
  ) {
    throw new Error("Derived position addresses differ from the saved configuration.");
  }
  const before = await Promise.all([
    getAccount(connection, accounts.vaultTokenAccount),
    getAccount(connection, accounts.secondaryVaultTokenAccount),
  ]);
  const signature = await program.methods
    .closePosition(amounts.minimumA, amounts.minimumB)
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
      admin: owner.publicKey,
      systemProgram: accounts.systemProgram,
      tokenProgram: accounts.tokenProgram,
      tokenProgram2022: accounts.tokenProgram2022,
      memoProgram: accounts.memoProgram,
    })
    .rpc();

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
    (position) => position.nftMint === config.position?.nftMint,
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

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 position close failed:", error);
    process.exitCode = 1;
  });
}
