import { getAccount } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import {
  derivePositionAccounts,
  getValidatedPool,
} from "./position-common";
import { openDevnetContext, writeConfig } from "./common";

async function main(): Promise<void> {
  const ctx = await openDevnetContext();
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before collecting fees.");
  const stateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(stateAddress);
  if (!state.positionActive) throw new Error("The Vault has no active CLMM position.");
  if (!config.position) throw new Error("Public position configuration is missing.");
  await getValidatedPool(ctx);

  const accounts = derivePositionAccounts(
    ctx,
    state,
    state.positionTickLower,
    state.positionTickUpper,
  );
  if (
    accounts.positionNftMint.toBase58() !== config.position.nftMint
    || accounts.personalPosition.toBase58() !== config.position.personalPosition
  ) {
    throw new Error("Derived position addresses differ from the saved position record.");
  }
  const before = await Promise.all([
    getAccount(connection, accounts.vaultTokenAccount),
    getAccount(connection, accounts.secondaryVaultTokenAccount),
  ]);
  const signature = await program.methods
    .collectPositionFees()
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

  const [updated, after] = await Promise.all([
    program.account.vaultState.fetch(stateAddress),
    Promise.all([
      getAccount(connection, accounts.vaultTokenAccount),
      getAccount(connection, accounts.secondaryVaultTokenAccount),
    ]),
  ]);
  if (
    !updated.positionActive
    || after[0].amount !== BigInt(updated.totalTokens.toString())
    || after[1].amount !== BigInt(updated.secondaryTotalTokens.toString())
  ) {
    throw new Error("Fee collection confirmed but Vault accounting or position state is inconsistent.");
  }
  config.position.collectFeesSignatures ??= [];
  config.position.collectFeesSignatures.push(signature);
  const positionHistory = config.positions?.find(
    (position) => position.nftMint === config.position?.nftMint,
  );
  if (positionHistory) {
    positionHistory.collectFeesSignatures ??= [];
    positionHistory.collectFeesSignatures.push(signature);
  }
  config.transactions.positionCollectFees = signature;
  config.operations.push({
    kind: "collect-fees",
    signature,
    details: {
      primaryCollected: (after[0].amount - before[0].amount).toString(),
      secondaryCollected: (after[1].amount - before[1].amount).toString(),
    },
  });
  writeConfig(config);
  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    primaryCollected: (after[0].amount - before[0].amount).toString(),
    secondaryCollected: (after[1].amount - before[1].amount).toString(),
    feesCollectedPrimaryTotal: updated.feesCollectedPrimary.toString(),
    feesCollectedSecondaryTotal: updated.feesCollectedSecondary.toString(),
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 13 fee collection failed:", error);
  process.exitCode = 1;
});
