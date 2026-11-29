import {
  DEFAULT_DEPOSIT,
  deriveVaultAccounts,
  ensureAssociatedTokenAccount,
  estimateAccountRent,
  getPoolSnapshot,
  loadRaydium,
  MINT_SIZE,
  openDevnetContext,
  tokenAmountString,
  TOKEN_ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
  USER_CARD_SIZE,
  verifyMintsAndWalletAccounts,
  VAULT_STATE_SIZE,
  writeConfig,
} from "./common";
import { getAccount, getMint } from "@solana/spl-token";
import BN from "bn.js";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";

async function main(): Promise<void> {
  const ctx = await openDevnetContext();
  const { config, connection, owner, program } = ctx;
  const raydium = await loadRaydium(connection, owner);
  const pool = await getPoolSnapshot(connection, raydium, config);
  await verifyMintsAndWalletAccounts(connection, owner, config);

  const primaryMint = new PublicKey(config.tokens.primary.mint);
  const secondaryMint = new PublicKey(config.tokens.secondary.mint);
  const primaryAta = new PublicKey(config.tokens.primary.walletTokenAccount);
  const derived = deriveVaultAccounts(
    program.programId,
    primaryMint,
    secondaryMint,
    owner.publicKey,
  );
  const accounts = {
    vaultState: new PublicKey(derived.vaultState),
    vaultTokenAccount: new PublicKey(derived.vaultTokenAccount),
    secondaryVaultTokenAccount: new PublicKey(derived.secondaryVaultTokenAccount),
    shareMint: new PublicKey(derived.shareMint),
    userCard: new PublicKey(derived.userCard),
    shareTokenAccount: new PublicKey(derived.shareTokenAccount),
    feeWallet: derived.feeWallet,
  };
  const rentCandidates = [
    [accounts.vaultState, VAULT_STATE_SIZE],
    [accounts.vaultTokenAccount, TOKEN_ACCOUNT_SIZE],
    [accounts.secondaryVaultTokenAccount, TOKEN_ACCOUNT_SIZE],
    [accounts.shareMint, MINT_SIZE],
    [accounts.userCard, USER_CARD_SIZE],
    [accounts.shareTokenAccount, TOKEN_ACCOUNT_SIZE],
  ] as const;
  const existingAccounts = await Promise.all(
    rentCandidates.map(([address]) => connection.getAccountInfo(address)),
  );
  const missingSizes = rentCandidates.flatMap(([_, size], index) =>
    existingAccounts[index] ? [] : [size],
  );
  const solBefore = await connection.getBalance(owner.publicKey, "confirmed");
  const expectedRent = await estimateAccountRent(connection, missingSizes);
  const minimumSol = expectedRent + 10_000_000n;
  if (BigInt(solBefore) < minimumSol) {
    throw new Error(
      `Insufficient Devnet SOL for setup: ${solBefore} lamports available, `
      + `at least ${minimumSol} lamports required (rent estimate ${expectedRent}).`,
    );
  }
  console.log(JSON.stringify({
    network: "devnet",
    solBalanceBefore: solBefore,
    estimatedAccountRentLamports: expectedRent.toString(),
    feeReserveLamports: "10000000",
    primaryBalance: (await getAccount(connection, primaryAta)).amount.toString(),
    poolPriceBPerA: pool.rpcData.currentPrice.toString(),
  }, null, 2));

  const poolKey = new PublicKey(config.raydium.pool);
  let stateInfo = existingAccounts[0];
  if (!stateInfo) {
    const signature = await program.methods
      .initializeVault()
      .accountsPartial({
        vaultState: accounts.vaultState,
        vaultTokenAccount: accounts.vaultTokenAccount,
        secondaryVaultTokenAccount: accounts.secondaryVaultTokenAccount,
        shareMint: accounts.shareMint,
        tokenMint: primaryMint,
        secondaryTokenMint: secondaryMint,
        feeWallet: accounts.feeWallet,
        raydiumPool: poolKey,
        admin: owner.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .rpc();
    config.transactions.initializeVault = signature;
    stateInfo = await connection.getAccountInfo(accounts.vaultState, "confirmed");
    if (!stateInfo) throw new Error("Vault initialization was confirmed but its state account is missing.");
  }

  let vault = await program.account.vaultState.fetch(accounts.vaultState);
  if (
    !vault.admin.equals(owner.publicKey)
    || !vault.tokenMint.equals(primaryMint)
    || !vault.secondaryTokenMint.equals(secondaryMint)
    || !vault.raydiumPool.equals(poolKey)
    || !vault.vaultTokenAccount.equals(accounts.vaultTokenAccount)
    || !vault.secondaryVaultTokenAccount.equals(accounts.secondaryVaultTokenAccount)
    || !vault.shareMint.equals(accounts.shareMint)
    || !vault.feeWallet.equals(accounts.feeWallet)
  ) {
    throw new Error("Existing Week 12 vault does not match the saved Devnet token/pool configuration.");
  }

  const shareAta = await ensureAssociatedTokenAccount(ctx, accounts.shareMint);
  if (shareAta.signature) config.transactions.shareTokenAta = shareAta.signature;

  if (!(await connection.getAccountInfo(accounts.userCard))) {
    const signature = await program.methods
      .createUserCard()
      .accountsPartial({
        vaultState: accounts.vaultState,
        userCard: accounts.userCard,
        user: owner.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    config.transactions.userCard = signature;
  } else {
    const card = await program.account.userCard.fetch(accounts.userCard);
    if (!card.owner.equals(owner.publicKey) || !card.vault.equals(accounts.vaultState)) {
      throw new Error("Existing admin user card does not match this vault.");
    }
  }

  if (vault.totalTokens.isZero() && vault.secondaryTotalTokens.isZero()) {
    const primaryVault = await getAccount(connection, accounts.vaultTokenAccount);
    const secondaryVault = await getAccount(
      connection,
      accounts.secondaryVaultTokenAccount,
    );
    const shareMintInfo = await getMint(connection, accounts.shareMint);
    if (
      primaryVault.amount !== 0n
      || secondaryVault.amount !== 0n
      || shareMintInfo.supply !== 0n
    ) {
      throw new Error("Empty vault accounting does not match its on-chain token balances.");
    }
    const walletBalance = (await getAccount(connection, primaryAta)).amount;
    if (walletBalance < BigInt(DEFAULT_DEPOSIT)) {
      throw new Error(
        `Insufficient ${config.tokens.primary.symbol} balance: ${walletBalance} raw units; `
        + `${DEFAULT_DEPOSIT} required.`,
      );
    }
    const signature = await program.methods
      .deposit(new BN(DEFAULT_DEPOSIT))
      .accountsPartial({
        vaultState: accounts.vaultState,
        vaultTokenAccount: accounts.vaultTokenAccount,
        secondaryVaultTokenAccount: accounts.secondaryVaultTokenAccount,
        shareMint: accounts.shareMint,
        tokenMint: primaryMint,
        secondaryTokenMint: secondaryMint,
        userCard: accounts.userCard,
        userTokenAccount: primaryAta,
        feeWallet: accounts.feeWallet,
        userShareAccount: accounts.shareTokenAccount,
        user: owner.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    config.transactions.deposit = signature;
    vault = await program.account.vaultState.fetch(accounts.vaultState);
  } else if (vault.totalTokens.isZero() || vault.totalShares.isZero()) {
    throw new Error("Vault share/token accounting is inconsistent; refusing another deposit.");
  }

  config.accounts = {
    vaultState: accounts.vaultState.toBase58(),
    vaultTokenAccount: accounts.vaultTokenAccount.toBase58(),
    secondaryVaultTokenAccount: accounts.secondaryVaultTokenAccount.toBase58(),
    shareMint: accounts.shareMint.toBase58(),
    userCard: accounts.userCard.toBase58(),
    shareTokenAccount: accounts.shareTokenAccount.toBase58(),
    feeWallet: accounts.feeWallet.toBase58(),
  };
  const solAfter = await connection.getBalance(owner.publicKey, "confirmed");
  config.sol ??= {};
  config.sol.beforeSetup ??= tokenAmountString(BigInt(solBefore), 9);
  config.sol.afterSetup = tokenAmountString(BigInt(solAfter), 9);
  writeConfig(config);

  console.log(JSON.stringify({
    vault: config.accounts,
    primaryVaultBalance: (await getAccount(connection, accounts.vaultTokenAccount)).amount.toString(),
    secondaryVaultBalance: (await getAccount(connection, accounts.secondaryVaultTokenAccount)).amount.toString(),
    totalShares: (await getMint(connection, accounts.shareMint)).supply.toString(),
    transactions: config.transactions,
    solBalanceAfter: solAfter,
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 12 Devnet setup failed:", error);
  process.exitCode = 1;
});
