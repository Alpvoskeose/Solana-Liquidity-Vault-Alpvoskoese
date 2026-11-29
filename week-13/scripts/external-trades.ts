import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PoolUtils, TxVersion } from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  rmdirSync,
} from "fs";
import path from "path";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransactionResponse,
} from "@solana/web3.js";
import {
  DevnetContext,
  loadRaydium,
  openDevnetContext,
  TOKEN_PROGRAM_ID,
  writeConfig,
} from "./common";
import { getValidatedPool } from "./position-common";

const TRADE_AMOUNT = 25_000_000n;
const SLIPPAGE = 0.03;
const TRADER_SOL_FUNDING = 50_000_000;
const TRADER_KEY_DIRECTORY = path.resolve(__dirname, "..", ".devnet-tmp");
const TRADER_KEY_PATH = path.join(TRADER_KEY_DIRECTORY, "external-trader-keypair.json");

function getTraderKeypair(): Keypair {
  mkdirSync(TRADER_KEY_DIRECTORY, { recursive: true, mode: 0o700 });
  if (existsSync(TRADER_KEY_PATH)) {
    chmodSync(TRADER_KEY_PATH, 0o600);
    return Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(readFileSync(TRADER_KEY_PATH, "utf8")) as number[]),
    );
  }
  const trader = Keypair.generate();
  writeFileSync(TRADER_KEY_PATH, `${JSON.stringify(Array.from(trader.secretKey))}\n`, {
    mode: 0o600,
  });
  return trader;
}

function hasTopLevelProgram(
  transaction: VersionedTransactionResponse,
  programId: PublicKey,
): boolean {
  const message = transaction.transaction.message;
  const keys = message.getAccountKeys().staticAccountKeys;
  const instructions = message.compiledInstructions;
  return instructions.some((instruction) =>
    keys[instruction.programIdIndex]?.equals(programId),
  );
}

async function swapFromTrader(
  ctx: DevnetContext,
  trader: Keypair,
  inputSecondary: boolean,
  traderTokenA: PublicKey,
  traderTokenB: PublicKey,
): Promise<{
  signature: string;
  amountIn: string;
  expectedOut: string;
  minimumOut: string;
  actualOut: string;
  priceBefore: string;
  priceAfter: string;
  feeLamports: string;
}> {
  const { config, connection } = ctx;
  const raydium = await loadRaydium(connection, trader);
  const validatedPool = await getValidatedPool(ctx);
  const poolId = config.raydium.pool;
  const rawPool = await raydium.clmm.getPoolInfoFromRpc(poolId);
  const tickArrayCache = rawPool.tickData[poolId];
  if (!tickArrayCache || Object.keys(tickArrayCache).length === 0) {
    throw new Error("Raydium returned no initialized tick arrays for the external swap.");
  }

  const inputMint = new PublicKey(
    inputSecondary ? config.tokens.secondary.mint : config.tokens.primary.mint,
  );
  const inputAccount = inputSecondary ? traderTokenB : traderTokenA;
  const outputAccount = inputSecondary ? traderTokenA : traderTokenB;
  const inputBefore = await getAccount(connection, inputAccount);
  const outputBefore = await getAccount(connection, outputAccount);
  if (inputBefore.amount < TRADE_AMOUNT) {
    throw new Error("Separate trader wallet does not have enough tokens for the configured swap.");
  }
  const [epochInfo, slot] = await Promise.all([
    connection.getEpochInfo("confirmed"),
    connection.getSlot("confirmed"),
  ]);
  const quote = PoolUtils.computeAmountOut({
    poolInfo: rawPool.computePoolInfo,
    tickarrayBitmapExtension: rawPool.computePoolInfo.exBitmapInfo,
    tickArrayCache,
    baseMint: inputMint,
    epochInfo,
    amountIn: new BN(TRADE_AMOUNT.toString()),
    slippage: SLIPPAGE,
    blockTimestamp: (await connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000),
    catchLiquidityInsufficient: false,
  });
  if (!quote.allTrade || quote.amountOut.amount.isZero() || quote.minAmountOut.amount.isZero()) {
    throw new Error("Raydium SDK could not quote a complete external swap.");
  }
  const remainingAccounts = [...quote.remainingAccounts];
  const bitmapExtension = new PublicKey(config.raydium.tickArrayBitmapExtension);
  if (
    await connection.getAccountInfo(bitmapExtension)
    && !remainingAccounts.some((key) => key.equals(bitmapExtension))
  ) {
    remainingAccounts.unshift(bitmapExtension);
  }
  for (const address of remainingAccounts) {
    const account = await connection.getAccountInfo(address);
    if (!account || !account.owner.equals(new PublicKey(config.raydium.programId))) {
      throw new Error(`Invalid Raydium remaining account: ${address.toBase58()}`);
    }
  }

  const beforePrice = validatedPool.pool.rpcData.currentPrice.toString();
  const swap = await raydium.clmm.swap({
    poolInfo: validatedPool.pool.poolInfo,
    inputMint,
    amountIn: new BN(TRADE_AMOUNT.toString()),
    amountOutMin: quote.minAmountOut.amount,
    observationId: new PublicKey(config.raydium.observationState),
    ownerInfo: { feePayer: trader.publicKey },
    remainingAccounts,
    associatedOnly: true,
    txVersion: TxVersion.LEGACY,
  });
  const { txId } = await swap.execute({ sendAndConfirm: true });
  const confirmed = await connection.getTransaction(txId, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const staticKeys = confirmed?.transaction.message.getAccountKeys().staticAccountKeys ?? [];
  if (
    !confirmed?.meta
    || confirmed.meta.err
    || !hasTopLevelProgram(confirmed, new PublicKey(config.raydium.programId))
    || !staticKeys[0]?.equals(trader.publicKey)
  ) {
    throw new Error(`Separate-wallet Raydium swap did not confirm successfully: ${txId}`);
  }

  const [inputAfter, outputAfter] = await Promise.all([
    getAccount(connection, inputAccount),
    getAccount(connection, outputAccount),
  ]);
  const actualInput = inputBefore.amount - inputAfter.amount;
  const actualOut = outputAfter.amount - outputBefore.amount;
  if (
    actualInput !== TRADE_AMOUNT
    || actualOut < BigInt(quote.minAmountOut.amount.toString())
  ) {
    throw new Error(`Separate-wallet swap token deltas violated the SDK quote: ${txId}`);
  }
  const afterPool = await getValidatedPool(ctx);
  return {
    signature: txId,
    amountIn: actualInput.toString(),
    expectedOut: quote.amountOut.amount.toString(),
    minimumOut: quote.minAmountOut.amount.toString(),
    actualOut: actualOut.toString(),
    priceBefore: beforePrice,
    priceAfter: afterPool.pool.rpcData.currentPrice.toString(),
    feeLamports: confirmed.meta.fee.toString(),
  };
}

async function cleanupTrader(
  ctx: DevnetContext,
  trader: Keypair,
  tokenA: PublicKey,
  tokenB: PublicKey,
): Promise<{ tokenCleanupSignature?: string; solCleanupSignature?: string }> {
  const { connection, owner, provider } = ctx;
  const cleanup = new Transaction();
  for (const [accountAddress, mint] of [
    [tokenA, new PublicKey(ctx.config.tokens.primary.mint)],
    [tokenB, new PublicKey(ctx.config.tokens.secondary.mint)],
  ] as const) {
    const accountInfo = await connection.getAccountInfo(accountAddress);
    if (!accountInfo) continue;
    const account = await getAccount(connection, accountAddress);
    const ownerAta = getAssociatedTokenAddressSync(mint, owner.publicKey, false, TOKEN_PROGRAM_ID);
    if (account.amount > 0n) {
      cleanup.add(createTransferInstruction(
        accountAddress,
        ownerAta,
        trader.publicKey,
        account.amount,
        [],
        TOKEN_PROGRAM_ID,
      ));
    }
    cleanup.add(createCloseAccountInstruction(
      accountAddress,
      owner.publicKey,
      trader.publicKey,
      [],
      TOKEN_PROGRAM_ID,
    ));
  }
  const tokenCleanupSignature = cleanup.instructions.length > 0
    ? await provider.sendAndConfirm(cleanup, [trader])
    : undefined;

  const traderLamports = await connection.getBalance(trader.publicKey, "confirmed");
  let solCleanupSignature: string | undefined;
  if (traderLamports > 0) {
    solCleanupSignature = await provider.sendAndConfirm(
      new Transaction().add(SystemProgram.transfer({
        fromPubkey: trader.publicKey,
        toPubkey: owner.publicKey,
        lamports: traderLamports,
      })),
      [trader],
    );
  }
  const [remainingLamports, accountA, accountB] = await Promise.all([
    connection.getBalance(trader.publicKey, "confirmed"),
    connection.getAccountInfo(tokenA),
    connection.getAccountInfo(tokenB),
  ]);
  if (remainingLamports !== 0 || accountA || accountB) {
    throw new Error("Separate trader cleanup could not return all assets and close its token accounts.");
  }
  return { tokenCleanupSignature, solCleanupSignature };
}

async function main(): Promise<void> {
  const ctx = await openDevnetContext();
  const { config, connection, owner, program, provider } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before external trades.");
  const vault = await program.account.vaultState.fetch(config.accounts.vaultState);
  if (!vault.positionActive || !config.position) {
    throw new Error("Open a Vault CLMM position before generating fees with an external trader.");
  }
  if (
    config.transactions.externalSwapPrimaryToSecondary
    && config.transactions.externalSwapSecondaryToPrimary
    && config.transactions.externalTraderCleanup
  ) {
    console.log("Both external swaps and trader cleanup are already recorded; skipped.");
    return;
  }
  if (
    config.transactions.externalTraderCleanup
    && (!config.transactions.externalSwapPrimaryToSecondary
      || !config.transactions.externalSwapSecondaryToPrimary)
  ) {
    throw new Error("A previous partial external-trade run was already cleaned; refusing to repeat it.");
  }
  if (config.externalTraderAddress && !existsSync(TRADER_KEY_PATH)) {
    throw new Error("The separate trader signer is missing; refusing to create a replacement wallet.");
  }

  const trader = getTraderKeypair();
  if (trader.publicKey.equals(owner.publicKey)) {
    throw new Error("The separate trader key unexpectedly matches the Vault administrator.");
  }
  if (
    config.externalTraderAddress
    && config.externalTraderAddress !== trader.publicKey.toBase58()
  ) {
    throw new Error("The local temporary signer does not match the saved external trader address.");
  }
  const mintA = new PublicKey(config.tokens.primary.mint);
  const mintB = new PublicKey(config.tokens.secondary.mint);
  const ownerTokenA = new PublicKey(config.tokens.primary.walletTokenAccount);
  const ownerTokenB = new PublicKey(config.tokens.secondary.walletTokenAccount);
  const traderTokenA = getAssociatedTokenAddressSync(mintA, trader.publicKey);
  const traderTokenB = getAssociatedTokenAddressSync(mintB, trader.publicKey);
  const [ownerBalanceA, ownerBalanceB] = await Promise.all([
    getAccount(connection, ownerTokenA),
    getAccount(connection, ownerTokenB),
  ]);
  if (
    ownerBalanceA.amount < TRADE_AMOUNT
    || ownerBalanceB.amount < TRADE_AMOUNT
    || (await connection.getBalance(owner.publicKey, "confirmed")) < 50_000_000
  ) {
    throw new Error("Administrator wallet lacks tokens or SOL to fund the separate Devnet trader.");
  }

  config.externalTraderAddress = trader.publicKey.toBase58();
  let fundingSignature = config.transactions.externalTraderFunding;
  if (!fundingSignature) {
    const funding = new Transaction()
      .add(createAssociatedTokenAccountIdempotentInstruction(
        owner.publicKey,
        traderTokenA,
        trader.publicKey,
        mintA,
        TOKEN_PROGRAM_ID,
      ))
      .add(createAssociatedTokenAccountIdempotentInstruction(
        owner.publicKey,
        traderTokenB,
        trader.publicKey,
        mintB,
        TOKEN_PROGRAM_ID,
      ))
      .add(SystemProgram.transfer({
        fromPubkey: owner.publicKey,
        toPubkey: trader.publicKey,
        lamports: TRADER_SOL_FUNDING,
      }))
      .add(createTransferInstruction(
        ownerTokenA,
        traderTokenA,
        owner.publicKey,
        TRADE_AMOUNT,
      ))
      .add(createTransferInstruction(
        ownerTokenB,
        traderTokenB,
        owner.publicKey,
        TRADE_AMOUNT,
      ));
    fundingSignature = await provider.sendAndConfirm(funding, [owner]);
    config.transactions.externalTraderFunding = fundingSignature;
    writeConfig(config);
  } else {
    const [existingA, existingB] = await Promise.all([
      connection.getAccountInfo(traderTokenA),
      connection.getAccountInfo(traderTokenB),
    ]);
    if (!existingA || !existingB) {
      throw new Error("Saved trader funding exists but one of its token accounts is missing.");
    }
  }

  let tradeError: unknown;
  try {
    if (!config.transactions.externalSwapPrimaryToSecondary) {
      const primaryToSecondary = await swapFromTrader(
        ctx,
        trader,
        false,
        traderTokenA,
        traderTokenB,
      );
      config.transactions.externalSwapPrimaryToSecondary = primaryToSecondary.signature;
      config.operations.push({
        kind: "external-swap",
        signature: primaryToSecondary.signature,
        details: {
          trader: trader.publicKey.toBase58(),
          direction: "W11A-to-W11B",
          amountIn: primaryToSecondary.amountIn,
          expectedOut: primaryToSecondary.expectedOut,
          minimumOut: primaryToSecondary.minimumOut,
          actualOut: primaryToSecondary.actualOut,
          priceBefore: primaryToSecondary.priceBefore,
          priceAfter: primaryToSecondary.priceAfter,
          feeLamports: primaryToSecondary.feeLamports,
        },
      });
      writeConfig(config);
    }

    if (!config.transactions.externalSwapSecondaryToPrimary) {
      const secondaryToPrimary = await swapFromTrader(
        ctx,
        trader,
        true,
        traderTokenA,
        traderTokenB,
      );
      config.transactions.externalSwapSecondaryToPrimary = secondaryToPrimary.signature;
      config.operations.push({
        kind: "external-swap",
        signature: secondaryToPrimary.signature,
        details: {
          trader: trader.publicKey.toBase58(),
          direction: "W11B-to-W11A",
          amountIn: secondaryToPrimary.amountIn,
          expectedOut: secondaryToPrimary.expectedOut,
          minimumOut: secondaryToPrimary.minimumOut,
          actualOut: secondaryToPrimary.actualOut,
          priceBefore: secondaryToPrimary.priceBefore,
          priceAfter: secondaryToPrimary.priceAfter,
          feeLamports: secondaryToPrimary.feeLamports,
        },
      });
      writeConfig(config);
    }
  } catch (error) {
    tradeError = error;
  }

  const cleanup = await cleanupTrader(ctx, trader, traderTokenA, traderTokenB);
  config.transactions.externalTraderTokenCleanup = cleanup.tokenCleanupSignature;
  config.transactions.externalTraderCleanup = cleanup.solCleanupSignature;
  writeConfig(config);
  if (cleanup.solCleanupSignature) {
    unlinkSync(TRADER_KEY_PATH);
    rmdirSync(TRADER_KEY_DIRECTORY);
  }
  if (tradeError !== undefined) throw tradeError;

  console.log(JSON.stringify({
    separateTrader: trader.publicKey.toBase58(),
    fundingSignature,
    primaryToSecondary: config.transactions.externalSwapPrimaryToSecondary,
    secondaryToPrimary: config.transactions.externalSwapSecondaryToPrimary,
    tokenCleanupSignature: cleanup.tokenCleanupSignature,
    solCleanupSignature: cleanup.solCleanupSignature,
    explorer: {
      funding: `https://explorer.solana.com/tx/${fundingSignature}?cluster=devnet`,
      primaryToSecondary: config.transactions.externalSwapPrimaryToSecondary
        ? `https://explorer.solana.com/tx/${config.transactions.externalSwapPrimaryToSecondary}?cluster=devnet`
        : null,
      secondaryToPrimary: config.transactions.externalSwapSecondaryToPrimary
        ? `https://explorer.solana.com/tx/${config.transactions.externalSwapSecondaryToPrimary}?cluster=devnet`
        : null,
    },
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Separate-wallet Raydium trades failed:", error);
  process.exitCode = 1;
});
