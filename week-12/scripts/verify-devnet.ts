import { getAccount, getMint } from "@solana/spl-token";
import {
  connectDevnet,
  getPoolSnapshot,
  loadRaydium,
  openDevnetContext,
  readConfig,
  tokenAmountString,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  MEMO_PROGRAM_ID,
} from "./common";
import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransactionResponse,
} from "@solana/web3.js";

function usesProgram(
  transaction: VersionedTransactionResponse,
  programId: PublicKey,
): boolean {
  const accountKeys = transaction.transaction.message.getAccountKeys().staticAccountKeys;
  return (transaction.meta?.innerInstructions ?? []).some((group) =>
    group.instructions.some((instruction) =>
      accountKeys[instruction.programIdIndex]?.equals(programId),
    ),
  );
}

async function simulate(
  ctx: Awaited<ReturnType<typeof openDevnetContext>>,
  instruction: anchor.web3.TransactionInstruction,
  extraSigners: Keypair[] = [],
): Promise<{ err: unknown; logs: string[] }> {
  const latest = await ctx.connection.getLatestBlockhash("confirmed");
  const transaction = new Transaction({
    feePayer: ctx.owner.publicKey,
    recentBlockhash: latest.blockhash,
  }).add(instruction);
  transaction.sign(ctx.owner, ...extraSigners);
  const response = await ctx.connection.simulateTransaction(
    transaction,
    [ctx.owner, ...extraSigners],
  );
  return { err: response.value.err, logs: response.value.logs ?? [] };
}

function assertSimulationError(
  result: { err: unknown; logs: string[] },
  code: string,
): void {
  if (
    !result.err
    || !result.logs.some((line) => line.includes(`Error Code: ${code}.`))
  ) {
    throw new Error(
      `Expected simulated ${code} rejection, got ${JSON.stringify(result.err)}: `
      + result.logs.join("\n"),
    );
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config);
  const raydium = await loadRaydium(connection, owner);
  const pool = await getPoolSnapshot(connection, raydium, config);
  const tokenBalances = await Promise.all([
    getAccount(connection, new PublicKey(config.tokens.primary.walletTokenAccount)),
    getAccount(connection, new PublicKey(config.tokens.secondary.walletTokenAccount)),
  ]);
  const result: Record<string, unknown> = {
    cluster: config.cluster,
    wallet: owner.publicKey.toBase58(),
    solLamports: await connection.getBalance(owner.publicKey, "confirmed"),
    tokens: [
      {
        symbol: config.tokens.primary.symbol,
        mint: config.tokens.primary.mint,
        decimals: config.tokens.primary.decimals,
        walletRawBalance: tokenBalances[0].amount.toString(),
      },
      {
        symbol: config.tokens.secondary.symbol,
        mint: config.tokens.secondary.mint,
        decimals: config.tokens.secondary.decimals,
        walletRawBalance: tokenBalances[1].amount.toString(),
      },
    ],
    pool: {
      id: config.raydium.pool,
      programId: config.raydium.programId,
      mintA: pool.poolInfo.mintA.address,
      mintB: pool.poolInfo.mintB.address,
      priceBPerA: pool.rpcData.currentPrice.toString(),
      liquidity: pool.rpcData.liquidity.toString(),
      vaultA: pool.rpcData.vaultA.toBase58(),
      vaultB: pool.rpcData.vaultB.toBase58(),
    },
  };

  if (!config.accounts) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const ctx = await openDevnetContext();
  const accounts = config.accounts;
  const vaultStateAddress = new PublicKey(accounts.vaultState);
  const primaryVaultAddress = new PublicKey(accounts.vaultTokenAccount);
  const secondaryVaultAddress = new PublicKey(accounts.secondaryVaultTokenAccount);
  const shareMintAddress = new PublicKey(accounts.shareMint);
  const [vault, primaryVault, secondaryVault, shareMint] = await Promise.all([
    ctx.program.account.vaultState.fetch(vaultStateAddress),
    getAccount(connection, primaryVaultAddress),
    getAccount(connection, secondaryVaultAddress),
    getMint(connection, shareMintAddress, "confirmed", TOKEN_PROGRAM_ID),
  ]);
  if (
    primaryVault.amount !== BigInt(vault.totalTokens.toString())
    || secondaryVault.amount !== BigInt(vault.secondaryTotalTokens.toString())
    || shareMint.supply !== BigInt(vault.totalShares.toString())
  ) {
    throw new Error("Vault state, SPL balances, and share supply are inconsistent.");
  }
  result.vault = {
    state: accounts.vaultState,
    primaryTokenAccount: accounts.vaultTokenAccount,
    secondaryTokenAccount: accounts.secondaryVaultTokenAccount,
    primaryBalance: tokenAmountString(
      primaryVault.amount,
      config.tokens.primary.decimals,
    ),
    secondaryBalance: tokenAmountString(
      secondaryVault.amount,
      config.tokens.secondary.decimals,
    ),
    shareMint: accounts.shareMint,
    shareSupply: shareMint.supply.toString(),
    raydiumPool: vault.raydiumPool.toBase58(),
  };

  const raydiumProgram = new PublicKey(config.raydium.programId);
  if (config.transactions.successfulSwap) {
    const tx = await connection.getTransaction(
      config.transactions.successfulSwap,
      { commitment: "confirmed", maxSupportedTransactionVersion: 0 },
    );
    if (!tx?.meta || tx.meta.err || !usesProgram(tx, raydiumProgram)) {
      throw new Error("Recorded successful swap is missing or has no confirmed Raydium CPI.");
    }
    if (
      config.swap?.actualAmountOut
      && BigInt(config.swap.actualAmountOut) < BigInt(config.swap.minimumAmountOut)
    ) {
      throw new Error("Recorded successful output is below its minimum.");
    }
    result.successfulSwap = {
      signature: config.transactions.successfulSwap,
      explorer: `https://explorer.solana.com/tx/${config.transactions.successfulSwap}?cluster=devnet`,
      feeLamports: tx.meta.fee,
      confirmed: true,
      innerRaydiumCpi: true,
      report: config.swap,
    };
  }

  if (config.transactions.slippageFailureSwap) {
    const tx = await connection.getTransaction(
      config.transactions.slippageFailureSwap,
      { commitment: "confirmed", maxSupportedTransactionVersion: 0 },
    );
    if (
      !tx?.meta?.err
      || !usesProgram(tx, raydiumProgram)
      || !tx.meta.logMessages?.some((line) => line.includes(
        "Error Code: TooLittleOutputReceived. Error Number: 6018.",
      ))
    ) {
      throw new Error("Recorded slippage failure is not an on-chain Raydium slippage CPI rejection.");
    }
    result.slippageFailure = {
      signature: config.transactions.slippageFailureSwap,
      explorer: `https://explorer.solana.com/tx/${config.transactions.slippageFailureSwap}?cluster=devnet`,
      error: tx.meta.err,
      feeLamports: tx.meta.fee,
      innerRaydiumCpi: true,
    };
  }

  if (secondaryVault.amount > 0n) {
    const swapAccounts = {
      vaultState: vaultStateAddress,
      vaultTokenAccount: primaryVaultAddress,
      secondaryVaultTokenAccount: secondaryVaultAddress,
      tokenMint: new PublicKey(config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
      shareMint: shareMintAddress,
      raydiumProgram,
      poolState: new PublicKey(config.raydium.pool),
      ammConfig: new PublicKey(config.raydium.ammConfig),
      poolVault0: new PublicKey(config.raydium.poolVault0),
      poolVault1: new PublicKey(config.raydium.poolVault1),
      observationState: new PublicKey(config.raydium.observationState),
      admin: owner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    };
    const unauthorized = Keypair.generate();
    const unauthorizedInstruction = await ctx.program.methods
      .swap(new BN(1), new BN(1))
      .accountsPartial({ ...swapAccounts, admin: unauthorized.publicKey })
      .instruction();
    const unauthorizedResult = await simulate(
      ctx,
      unauthorizedInstruction,
      [unauthorized],
    );
    assertSimulationError(unauthorizedResult, "Unauthorized");

    const zeroInstruction = await ctx.program.methods
      .swap(new BN(0), new BN(1))
      .accountsPartial(swapAccounts)
      .instruction();
    assertSimulationError(
      await simulate(ctx, zeroInstruction),
      "ZeroAmount",
    );

    const excessiveInstruction = await ctx.program.methods
      .swap(vault.totalTokens.addn(1), new BN(1))
      .accountsPartial(swapAccounts)
      .instruction();
    assertSimulationError(
      await simulate(ctx, excessiveInstruction),
      "InsufficientTokens",
    );

    const freezeDeposit = await ctx.program.methods
      .deposit(new BN(1_000_000))
      .accountsPartial({
        vaultState: vaultStateAddress,
        vaultTokenAccount: primaryVaultAddress,
        secondaryVaultTokenAccount: secondaryVaultAddress,
        shareMint: shareMintAddress,
        tokenMint: new PublicKey(config.tokens.primary.mint),
        secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
        userCard: new PublicKey(accounts.userCard),
        userTokenAccount: new PublicKey(config.tokens.primary.walletTokenAccount),
        feeWallet: new PublicKey(accounts.feeWallet),
        userShareAccount: new PublicKey(accounts.shareTokenAccount),
        user: owner.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    assertSimulationError(
      await simulate(ctx, freezeDeposit),
      "SecondaryAssetsPresent",
    );

    const freezeWithdraw = await ctx.program.methods
      .withdraw(new BN(1_000_000))
      .accountsPartial({
        vaultState: vaultStateAddress,
        vaultTokenAccount: primaryVaultAddress,
        secondaryVaultTokenAccount: secondaryVaultAddress,
        shareMint: shareMintAddress,
        tokenMint: new PublicKey(config.tokens.primary.mint),
        secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
        userCard: new PublicKey(accounts.userCard),
        userShareAccount: new PublicKey(accounts.shareTokenAccount),
        userTokenAccount: new PublicKey(config.tokens.primary.walletTokenAccount),
        user: owner.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    assertSimulationError(
      await simulate(ctx, freezeWithdraw),
      "SecondaryAssetsPresent",
    );
    result.rejectionSimulations = {
      unauthorized: "Unauthorized",
      zeroAmount: "ZeroAmount",
      excessiveAmount: "InsufficientTokens",
      depositWhileSecondaryBalanceExists: "SecondaryAssetsPresent",
      withdrawWhileSecondaryBalanceExists: "SecondaryAssetsPresent",
    };
  }

  if (config.sol?.final) result.finalSol = config.sol.final;
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 12 Devnet verification failed:", error);
  process.exitCode = 1;
});
