import { getAccount, getMint } from "@solana/spl-token";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import {
  openDevnetContext,
  TOKEN_PROGRAM_ID,
  writeConfig,
} from "./common";

const DEPOSIT_AMOUNT = 1_000_000;

async function main(): Promise<void> {
  const ctx = await openDevnetContext();
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before the accounting test.");
  if (config.transactions.resumedDeposit && config.transactions.resumedWithdraw) {
    console.log("The post-position deposit/withdraw check is already recorded; skipped.");
    return;
  }
  if (config.transactions.resumedDeposit || config.transactions.resumedWithdraw) {
    throw new Error("A previous deposit/withdraw check was only partially recorded; inspect Devnet before retrying.");
  }

  const accounts = config.accounts;
  const stateAddress = new PublicKey(accounts.vaultState);
  const primaryVaultAddress = new PublicKey(accounts.vaultTokenAccount);
  const secondaryVaultAddress = new PublicKey(accounts.secondaryVaultTokenAccount);
  const shareMintAddress = new PublicKey(accounts.shareMint);
  const shareAccountAddress = new PublicKey(accounts.shareTokenAccount);
  const userTokenAddress = new PublicKey(config.tokens.primary.walletTokenAccount);
  const state = await program.account.vaultState.fetch(stateAddress);
  const [primaryVault, secondaryVault, shares, shareMint, userTokens] = await Promise.all([
    getAccount(connection, primaryVaultAddress),
    getAccount(connection, secondaryVaultAddress),
    getAccount(connection, shareAccountAddress),
    getMint(connection, shareMintAddress, "confirmed", TOKEN_PROGRAM_ID),
    getAccount(connection, userTokenAddress),
  ]);
  if (
    state.paused
    || state.positionActive
    || !state.secondaryTotalTokens.isZero()
    || primaryVault.amount !== BigInt(state.totalTokens.toString())
    || secondaryVault.amount !== 0n
    || shares.amount !== BigInt(state.totalShares.toString())
    || shareMint.supply !== BigInt(state.totalShares.toString())
    || userTokens.amount < BigInt(DEPOSIT_AMOUNT)
  ) {
    throw new Error("Vault must be unpaused, single-asset, and fully accounted before resuming deposit/withdraw.");
  }

  const signatureDeposit = await program.methods
    .deposit(new BN(DEPOSIT_AMOUNT))
    .accountsPartial({
      vaultState: stateAddress,
      vaultTokenAccount: primaryVaultAddress,
      secondaryVaultTokenAccount: secondaryVaultAddress,
      shareMint: shareMintAddress,
      tokenMint: new PublicKey(config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
      userCard: new PublicKey(accounts.userCard),
      userTokenAccount: userTokenAddress,
      feeWallet: new PublicKey(accounts.feeWallet),
      userShareAccount: shareAccountAddress,
      user: owner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();
  config.transactions.resumedDeposit = signatureDeposit;
  writeConfig(config);

  const [afterDeposit, sharesAfterDeposit] = await Promise.all([
    program.account.vaultState.fetch(stateAddress),
    getAccount(connection, shareAccountAddress),
  ]);
  const mintedShares = sharesAfterDeposit.amount - shares.amount;
  if (mintedShares <= 0n) {
    throw new Error("Deposit succeeded but did not mint additional shares.");
  }

  const signatureWithdraw = await program.methods
    .withdraw(new BN(mintedShares.toString()))
    .accountsPartial({
      vaultState: stateAddress,
      vaultTokenAccount: primaryVaultAddress,
      secondaryVaultTokenAccount: secondaryVaultAddress,
      shareMint: shareMintAddress,
      tokenMint: new PublicKey(config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
      userCard: new PublicKey(accounts.userCard),
      userShareAccount: shareAccountAddress,
      userTokenAccount: userTokenAddress,
      user: owner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();
  config.transactions.resumedWithdraw = signatureWithdraw;
  writeConfig(config);

  const [finalState, finalPrimary, finalSecondary, finalShares, finalMint, finalUserTokens] =
    await Promise.all([
      program.account.vaultState.fetch(stateAddress),
      getAccount(connection, primaryVaultAddress),
      getAccount(connection, secondaryVaultAddress),
      getAccount(connection, shareAccountAddress),
      getMint(connection, shareMintAddress, "confirmed", TOKEN_PROGRAM_ID),
      getAccount(connection, userTokenAddress),
    ]);
  if (
    finalState.positionActive
    || finalSecondary.amount !== 0n
    || finalPrimary.amount !== BigInt(finalState.totalTokens.toString())
    || finalShares.amount !== BigInt(finalState.totalShares.toString())
    || finalMint.supply !== BigInt(finalState.totalShares.toString())
    || finalShares.amount !== shares.amount
  ) {
    throw new Error("Deposit/withdraw did not restore consistent single-asset Vault accounting.");
  }

  config.operations.push(
    {
      kind: "deposit",
      signature: signatureDeposit,
      details: {
        amount: DEPOSIT_AMOUNT.toString(),
        sharesMinted: mintedShares.toString(),
      },
    },
    {
      kind: "withdraw",
      signature: signatureWithdraw,
      details: {
        sharesBurned: mintedShares.toString(),
        userTokenDelta: (finalUserTokens.amount - userTokens.amount).toString(),
      },
    },
  );
  config.sol ??= {};
  config.sol.final = (await connection.getBalance(owner.publicKey, "confirmed") / 1_000_000_000)
    .toString();
  writeConfig(config);
  console.log(JSON.stringify({
    deposit: {
      signature: signatureDeposit,
      explorer: `https://explorer.solana.com/tx/${signatureDeposit}?cluster=devnet`,
      amount: DEPOSIT_AMOUNT.toString(),
      sharesMinted: mintedShares.toString(),
    },
    withdraw: {
      signature: signatureWithdraw,
      explorer: `https://explorer.solana.com/tx/${signatureWithdraw}?cluster=devnet`,
      sharesBurned: mintedShares.toString(),
      userTokenDelta: (finalUserTokens.amount - userTokens.amount).toString(),
    },
    vault: {
      primaryBalance: finalPrimary.amount.toString(),
      secondaryBalance: finalSecondary.amount.toString(),
      shareSupply: finalMint.supply.toString(),
    },
    solLamportsAfter: await connection.getBalance(owner.publicKey, "confirmed"),
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 13 deposit/withdraw resume check failed:", error);
  process.exitCode = 1;
});
