import { getAccount, getMint } from "@solana/spl-token";
import {
  DEFAULT_SLIPPAGE,
  DEFAULT_SWAP_AMOUNT,
  getPoolSnapshot,
  loadRaydium,
  openDevnetContext,
  PoolUtils,
  tokenAmountRaw,
  tokenAmountString,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  writeConfig,
} from "./common";
import BN from "bn.js";
import {
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransactionResponse,
} from "@solana/web3.js";

interface PreparedSwap {
  instruction: TransactionInstruction;
  amountIn: BN;
  expectedOut: BN;
  minimumOut: BN;
  remainingAccounts: PublicKey[];
  priceBefore: string;
}

function transactionUsesProgram(
  transaction: VersionedTransactionResponse,
  programId: PublicKey,
): boolean {
  const inner = transaction.meta?.innerInstructions ?? [];
  const accountKeys = transaction.transaction.message.getAccountKeys().staticAccountKeys;
  return inner.some((group) => group.instructions.some((instruction) =>
    accountKeys[instruction.programIdIndex]?.equals(programId),
  ));
}

async function getConfirmedTransaction(
  connection: Awaited<ReturnType<typeof openDevnetContext>>["connection"],
  signature: string,
): Promise<VersionedTransactionResponse> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const transaction = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (transaction?.meta) return transaction;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Transaction was not confirmed within 30 seconds: ${signature}`);
}

async function prepareSwap(
  ctx: Awaited<ReturnType<typeof openDevnetContext>>,
  amountText: string,
): Promise<PreparedSwap> {
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before swapping.");
  const raydium = await loadRaydium(connection, owner);
  const pool = await getPoolSnapshot(connection, raydium, config);
  const rawPool = await raydium.clmm.getPoolInfoFromRpc(config.raydium.pool);
  const tickArrayCache = rawPool.tickData[config.raydium.pool];
  if (!tickArrayCache || Object.keys(tickArrayCache).length === 0) {
    throw new Error("The configured CLMM pool has no initialized tick arrays for quoting.");
  }
  const amountIn = new BN(
    tokenAmountRaw(amountText, config.tokens.primary.decimals).toString(),
  );
  if (amountIn.isZero()) throw new Error("Swap input must be greater than zero.");
  const blockTime = await connection.getBlockTime(await connection.getSlot("confirmed"));
  const quote = PoolUtils.computeAmountOut({
    poolInfo: rawPool.computePoolInfo,
    tickarrayBitmapExtension: rawPool.computePoolInfo.exBitmapInfo,
    tickArrayCache,
    baseMint: new PublicKey(config.tokens.primary.mint),
    epochInfo: await connection.getEpochInfo("confirmed"),
    amountIn,
    slippage: DEFAULT_SLIPPAGE,
    blockTimestamp: blockTime ?? Math.floor(Date.now() / 1000),
    catchLiquidityInsufficient: false,
  });
  if (!quote.allTrade) {
    throw new Error("The SDK quote cannot fill the requested input in the available CLMM range.");
  }
  const expectedOut = quote.amountOut.amount;
  const minimumOut = quote.minAmountOut.amount;
  if (expectedOut.isZero() || minimumOut.isZero() || minimumOut.gt(expectedOut)) {
    throw new Error("Raydium SDK returned an invalid exact-input quote.");
  }

  const remainingAccounts = [...quote.remainingAccounts];
  const bitmapExtension = new PublicKey(config.raydium.tickArrayBitmapExtension);
  if (
    await connection.getAccountInfo(bitmapExtension)
    && !remainingAccounts.some((key) => key.equals(bitmapExtension))
  ) {
    remainingAccounts.unshift(bitmapExtension);
  }
  const tickArrays = quote.remainingAccounts;
  if (tickArrays.length === 0) {
    throw new Error("Raydium SDK returned no tick-array accounts for the quoted swap.");
  }
  for (const address of remainingAccounts) {
    const account = await connection.getAccountInfo(address);
    if (!account || !account.owner.equals(new PublicKey(config.raydium.programId))) {
      throw new Error(`Invalid Raydium remaining account: ${address.toBase58()}`);
    }
  }

  const vaultAccounts = config.accounts;
  const instruction = await program.methods
    .swap(amountIn, minimumOut)
    .accountsPartial({
      vaultState: new PublicKey(vaultAccounts.vaultState),
      vaultTokenAccount: new PublicKey(vaultAccounts.vaultTokenAccount),
      secondaryVaultTokenAccount: new PublicKey(
        vaultAccounts.secondaryVaultTokenAccount,
      ),
      tokenMint: new PublicKey(config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
      shareMint: new PublicKey(vaultAccounts.shareMint),
      raydiumProgram: new PublicKey(config.raydium.programId),
      poolState: new PublicKey(config.raydium.pool),
      ammConfig: new PublicKey(config.raydium.ammConfig),
      poolVault0: new PublicKey(config.raydium.poolVault0),
      poolVault1: new PublicKey(config.raydium.poolVault1),
      observationState: new PublicKey(config.raydium.observationState),
      admin: owner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    })
    .remainingAccounts(remainingAccounts.map((pubkey) => ({
      pubkey,
      isWritable: true,
      isSigner: false,
    })))
    .instruction();

  return {
    instruction,
    amountIn,
    expectedOut,
    minimumOut,
    remainingAccounts,
    priceBefore: pool.rpcData.currentPrice.toString(),
  };
}

async function buildTransaction(
  connection: Awaited<ReturnType<typeof openDevnetContext>>["connection"],
  owner: Awaited<ReturnType<typeof openDevnetContext>>["owner"],
  instruction: TransactionInstruction,
): Promise<Transaction> {
  const latest = await connection.getLatestBlockhash("confirmed");
  const transaction = new Transaction({
    feePayer: owner.publicKey,
    recentBlockhash: latest.blockhash,
  }).add(instruction);
  transaction.sign(owner);
  return transaction;
}

async function main(): Promise<void> {
  const mode = process.argv[2] ?? "success";
  if (mode !== "success" && mode !== "slippage-fail") {
    throw new Error("Usage: yarn swap:devnet [success|slippage-fail] [amount]");
  }
  const amountText = process.argv[3] ?? DEFAULT_SWAP_AMOUNT;
  const ctx = await openDevnetContext();
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before swapping.");

  if (mode === "success" && config.transactions.successfulSwap) {
    console.log(`Successful swap already recorded; skipped: ${config.transactions.successfulSwap}`);
    return;
  }
  if (mode === "slippage-fail" && config.transactions.slippageFailureSwap) {
    console.log(`Slippage-failure transaction already recorded; skipped: ${config.transactions.slippageFailureSwap}`);
    return;
  }

  const state = await program.account.vaultState.fetch(
    new PublicKey(config.accounts.vaultState),
  );
  if (mode === "success" && !state.secondaryTotalTokens.isZero()) {
    throw new Error("The vault already holds the secondary asset; refusing to repeat the swap.");
  }
  if (mode === "slippage-fail" && state.secondaryTotalTokens.isZero()) {
    throw new Error("Run the successful swap before the slippage-failure demonstration.");
  }

  const prepared = await prepareSwap(ctx, amountText);
  const primaryVaultAddress = new PublicKey(config.accounts.vaultTokenAccount);
  const secondaryVaultAddress = new PublicKey(
    config.accounts.secondaryVaultTokenAccount,
  );
  const primaryBefore = (await getAccount(connection, primaryVaultAddress)).amount;
  const secondaryBefore = (await getAccount(connection, secondaryVaultAddress)).amount;
  const sharesBefore = (await getMint(
    connection,
    new PublicKey(config.accounts.shareMint),
    "confirmed",
    TOKEN_PROGRAM_ID,
  )).supply;
  if (primaryBefore < BigInt(prepared.amountIn.toString())) {
    throw new Error("Vault primary-token balance is below the requested swap input.");
  }

  if (mode === "success") {
    const signature = await ctx.provider.sendAndConfirm(
      new Transaction().add(prepared.instruction),
      [owner],
    );

    const transaction = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!transaction?.meta || transaction.meta.err) {
      throw new Error(`Successful swap transaction failed or is unavailable: ${signature}`);
    }
    const afterPool = await getPoolSnapshot(
      connection,
      await loadRaydium(connection, owner),
      config,
    );
    const primaryAfter = (await getAccount(connection, primaryVaultAddress)).amount;
    const secondaryAfter = (await getAccount(connection, secondaryVaultAddress)).amount;
    const sharesAfter = (await getMint(
      connection,
      new PublicKey(config.accounts.shareMint),
      "confirmed",
      TOKEN_PROGRAM_ID,
    )).supply;
    const spent = primaryBefore - primaryAfter;
    const received = secondaryAfter - secondaryBefore;
    const includesCpi = transactionUsesProgram(
      transaction,
      new PublicKey(config.raydium.programId),
    );
    if (
      spent !== BigInt(prepared.amountIn.toString())
      || received < BigInt(prepared.minimumOut.toString())
      || sharesAfter !== sharesBefore
      || !includesCpi
    ) {
      throw new Error("Swap postconditions failed: balances, shares, minimum output, or CPI trace differ.");
    }

    const fee = transaction.meta.fee;
    config.transactions.successfulSwap = signature;
    config.swap = {
      amountIn: prepared.amountIn.toString(),
      expectedAmountOut: prepared.expectedOut.toString(),
      minimumAmountOut: prepared.minimumOut.toString(),
      actualAmountOut: received.toString(),
      poolPriceBefore: prepared.priceBefore,
      poolPriceAfter: afterPool.rpcData.currentPrice.toString(),
      vaultPrimaryBefore: primaryBefore.toString(),
      vaultSecondaryBefore: secondaryBefore.toString(),
      vaultPrimaryAfter: primaryAfter.toString(),
      vaultSecondaryAfter: secondaryAfter.toString(),
      feeLamports: fee.toString(),
      innerRaydiumCpi: includesCpi,
    };
    config.sol ??= {};
    config.sol.afterSuccessfulSwap = tokenAmountString(
      BigInt(await connection.getBalance(owner.publicKey, "confirmed")),
      9,
    );
    writeConfig(config);
    console.log(JSON.stringify({
      signature,
      explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      amountIn: prepared.amountIn.toString(),
      expectedAmountOut: prepared.expectedOut.toString(),
      minimumAmountOut: prepared.minimumOut.toString(),
      actualAmountOut: received.toString(),
      poolPriceBefore: prepared.priceBefore,
      poolPriceAfter: afterPool.rpcData.currentPrice.toString(),
      vaultPrimaryBefore: primaryBefore.toString(),
      vaultPrimaryAfter: primaryAfter.toString(),
      vaultSecondaryBefore: secondaryBefore.toString(),
      vaultSecondaryAfter: secondaryAfter.toString(),
      feeLamports: fee,
      innerRaydiumCpi: includesCpi,
      remainingAccounts: prepared.remainingAccounts.map((key) => key.toBase58()),
    }, null, 2));
    return;
  }

  const highMinimum = prepared.expectedOut.muln(2);
  const failureInstruction = await program.methods
    .swap(prepared.amountIn, highMinimum)
    .accountsPartial({
      vaultState: new PublicKey(config.accounts.vaultState),
      vaultTokenAccount: primaryVaultAddress,
      secondaryVaultTokenAccount: secondaryVaultAddress,
      tokenMint: new PublicKey(config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
      shareMint: new PublicKey(config.accounts.shareMint),
      raydiumProgram: new PublicKey(config.raydium.programId),
      poolState: new PublicKey(config.raydium.pool),
      ammConfig: new PublicKey(config.raydium.ammConfig),
      poolVault0: new PublicKey(config.raydium.poolVault0),
      poolVault1: new PublicKey(config.raydium.poolVault1),
      observationState: new PublicKey(config.raydium.observationState),
      admin: owner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    })
    .remainingAccounts(prepared.remainingAccounts.map((pubkey) => ({
      pubkey,
      isWritable: true,
      isSigner: false,
    })))
    .instruction();
  const transaction = await buildTransaction(
    connection,
    owner,
    failureInstruction,
  );
  const simulation = await connection.simulateTransaction(transaction, [owner]);
  const logs = simulation.value.logs ?? [];
  const raydiumInvoked = logs.some((line) =>
    line.includes(`Program ${config.raydium.programId} invoke`),
  );
  if (!simulation.value.err || !raydiumInvoked) {
    throw new Error(
      `The negative slippage simulation did not fail inside Raydium: `
      + `${JSON.stringify(simulation.value.err)} ${logs.join("\n")}`,
    );
  }

  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    skipPreflight: true,
    maxRetries: 0,
  });
  config.transactions.slippageFailureSwap = signature;
  writeConfig(config);
  const failedTransaction = await getConfirmedTransaction(connection, signature);
  const raydiumProgramId = new PublicKey(config.raydium.programId);
  const includesCpi = transactionUsesProgram(failedTransaction, raydiumProgramId);
  const raydiumSlippageError = (failedTransaction.meta?.logMessages ?? []).some(
    (line) => line.includes(
      "Error Code: TooLittleOutputReceived. Error Number: 6018.",
    ),
  );
  if (
    !failedTransaction.meta?.err
    || !raydiumSlippageError
    || !includesCpi
  ) {
    throw new Error(
      `The transaction did not fail on-chain inside Raydium for insufficient output: `
      + `${JSON.stringify(failedTransaction.meta?.err)} (${signature})`,
    );
  }
  const primaryAfterFailure = (await getAccount(connection, primaryVaultAddress)).amount;
  const secondaryAfterFailure = (await getAccount(connection, secondaryVaultAddress)).amount;
  const sharesAfterFailure = (await getMint(
    connection,
    new PublicKey(config.accounts.shareMint),
    "confirmed",
    TOKEN_PROGRAM_ID,
  )).supply;
  const afterFailurePool = await getPoolSnapshot(
    connection,
    await loadRaydium(connection, owner),
    config,
  );
  if (
    primaryAfterFailure !== primaryBefore
    || secondaryAfterFailure !== secondaryBefore
    || sharesAfterFailure !== sharesBefore
    || afterFailurePool.rpcData.currentPrice.toString() !== prepared.priceBefore
  ) {
    throw new Error("The rejected slippage transaction changed balances, shares, or pool price.");
  }
  config.swap ??= {
    amountIn: prepared.amountIn.toString(),
    expectedAmountOut: prepared.expectedOut.toString(),
    minimumAmountOut: prepared.minimumOut.toString(),
  };
  config.swap.slippageFailure = {
    signature,
    amountIn: prepared.amountIn.toString(),
    expectedAmountOut: prepared.expectedOut.toString(),
    minimumAmountOut: highMinimum.toString(),
    error: JSON.stringify(failedTransaction.meta.err),
    errorCode: 6018,
    errorName: "TooLittleOutputReceived",
    feeLamports: failedTransaction.meta.fee.toString(),
    balancesUnchanged: true,
    poolPriceBefore: prepared.priceBefore,
    poolPriceAfter: afterFailurePool.rpcData.currentPrice.toString(),
    innerRaydiumCpi: includesCpi,
  };
  config.sol ??= {};
  config.sol.final = tokenAmountString(
    BigInt(await connection.getBalance(owner.publicKey, "confirmed")),
    9,
  );
  writeConfig(config);
  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    outcome: "confirmed on-chain failure",
    error: failedTransaction.meta.err,
    feeLamports: failedTransaction.meta.fee,
    simulatedRaydiumInvocation: raydiumInvoked,
    minimumAmountOut: highMinimum.toString(),
    expectedAmountOut: prepared.expectedOut.toString(),
    balancesUnchanged: true,
    poolPriceUnchanged: true,
    innerRaydiumCpi: includesCpi,
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 12 Devnet swap failed:", error);
  process.exitCode = 1;
});
