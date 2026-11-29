import {
  getAccount,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  getPdaMetadataKey,
  getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress,
  getPdaTickArrayAddress,
  LiquidityMathUtil,
  PersonalPositionLayout,
  PoolUtils,
  TickArrayUtil,
  TickUtil,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import Decimal from "decimal.js";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  DevnetContext,
  getPoolSnapshot,
  loadRaydium,
  PoolSnapshot,
  TOKEN_2022_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  tokenAmountRaw,
  TOKEN_PROGRAM_ID as SPL_TOKEN_PROGRAM_ID,
} from "./common";

export const DEFAULT_POSITION_AMOUNT = "0.2";
export const POSITION_SLIPPAGE = 0.01;
type ReadonlyDevnetContext = Pick<DevnetContext, "config" | "connection" | "owner">;

export interface PositionPlan {
  tickLower: number;
  tickUpper: number;
  lowerPrice: string;
  upperPrice: string;
  liquidity: BN;
  amount0Max: BN;
  amount1Max: BN;
  amountA: BN;
  amountB: BN;
}

export interface PositionAccountSet {
  vaultState: PublicKey;
  vaultTokenAccount: PublicKey;
  secondaryVaultTokenAccount: PublicKey;
  shareMint: PublicKey;
  tokenMint: PublicKey;
  secondaryTokenMint: PublicKey;
  raydiumProgram: PublicKey;
  poolState: PublicKey;
  ammConfig: PublicKey;
  poolVault0: PublicKey;
  poolVault1: PublicKey;
  positionNftMint: PublicKey;
  positionNftAccount: PublicKey;
  personalPosition: PublicKey;
  protocolPosition: PublicKey;
  metadataAccount: PublicKey;
  tickArrayLower: PublicKey;
  tickArrayUpper: PublicKey;
  admin: PublicKey;
  systemProgram: PublicKey;
  tokenProgram: PublicKey;
  tokenProgram2022: PublicKey;
  memoProgram: PublicKey;
}

export async function getValidatedPool(
  ctx: ReadonlyDevnetContext,
): Promise<{ raydium: Awaited<ReturnType<typeof loadRaydium>>; pool: PoolSnapshot }> {
  const raydium = await loadRaydium(ctx.connection, ctx.owner);
  const pool = await getPoolSnapshot(ctx.connection, raydium, ctx.config);
  const rawPool = await raydium.clmm.getPoolInfoFromRpc(ctx.config.raydium.pool);
  const hasConfiguredRewards = rawPool.computePoolInfo.rewardInfos.some(
    (reward) => !reward.mint.equals(PublicKey.default),
  );
  if (hasConfiguredRewards) {
    throw new Error(
      "This Vault supports fee collection only; the configured CLMM pool has reward emissions.",
    );
  }
  return { raydium, pool };
}

export function calculatePositionPlan(
  ctx: ReadonlyDevnetContext,
  pool: PoolSnapshot,
  amountText = DEFAULT_POSITION_AMOUNT,
): PositionPlan {
  const { config } = ctx;
  const { poolInfo, rpcData } = pool;
  const currentPrice = new Decimal(rpcData.currentPrice.toString());
  const lowerPriceDecimal = currentPrice.mul(0.95);
  const upperPriceDecimal = currentPrice.mul(1.05);
  const tickSpacing = poolInfo.config.tickSpacing;
  const tickLower = TickUtil.toTickIndex(
    TickUtil.priceToTick(
      lowerPriceDecimal,
      poolInfo.mintA.decimals,
      poolInfo.mintB.decimals,
    ),
    tickSpacing,
  );
  const tickUpper = TickUtil.toTickIndex(
    TickUtil.priceToTick(
      upperPriceDecimal,
      poolInfo.mintA.decimals,
      poolInfo.mintB.decimals,
    ),
    tickSpacing,
  );
  if (
    tickLower >= tickUpper
    || tickLower % tickSpacing !== 0
    || tickUpper % tickSpacing !== 0
    || rpcData.tickCurrent < tickLower
    || rpcData.tickCurrent >= tickUpper
  ) {
    throw new Error("Calculated tick range is invalid or does not contain the current CLMM price.");
  }
  if (
    poolInfo.mintA.address !== config.tokens.primary.mint
    || poolInfo.mintB.address !== config.tokens.secondary.mint
  ) {
    throw new Error("Pool token order differs from the configured primary/secondary token order.");
  }

  const baseAmount = new BN(
    tokenAmountRaw(amountText, config.tokens.primary.decimals).toString(),
  );
  if (baseAmount.isZero()) throw new Error("Position base amount must be greater than zero.");
  const sqrtPriceCurrentX64 = TickUtil.priceToSqrtPriceX64(
    currentPrice,
    poolInfo.mintA.decimals,
    poolInfo.mintB.decimals,
  );
  const sqrtPriceLowerX64 = TickUtil.getSqrtPriceAtTick(tickLower);
  const sqrtPriceUpperX64 = TickUtil.getSqrtPriceAtTick(tickUpper);
  const amounts = LiquidityMathUtil.getLiquidityAndAmountsFromAmount({
    sqrtPriceCurrentX64,
    sqrtPriceLowerX64,
    sqrtPriceUpperX64,
    amountInfo: { type: "amountA", amount: baseAmount },
  });
  if (amounts.liquidity.isZero() || amounts.amountA.isZero() || amounts.amountB.isZero()) {
    throw new Error("The selected base amount does not produce in-range two-sided liquidity.");
  }
  const amount0Max = amounts.amountA.muln(10_100).divn(10_000).addn(1);
  const amount1Max = amounts.amountB.muln(10_100).divn(10_000).addn(1);
  return {
    tickLower,
    tickUpper,
    lowerPrice: TickUtil.tickToPrice(
      tickLower,
      poolInfo.mintA.decimals,
      poolInfo.mintB.decimals,
    ).toString(),
    upperPrice: TickUtil.tickToPrice(
      tickUpper,
      poolInfo.mintA.decimals,
      poolInfo.mintB.decimals,
    ).toString(),
    liquidity: amounts.liquidity,
    amount0Max,
    amount1Max,
    amountA: amounts.amountA,
    amountB: amounts.amountB,
  };
}

export function derivePositionAccounts(
  ctx: DevnetContext,
  state: {
    positionNonce: { toString(): string };
    positionActive: boolean;
  },
  tickLower: number,
  tickUpper: number,
): PositionAccountSet {
  if (!ctx.config.accounts) throw new Error("Run `yarn setup:devnet` before position operations.");
  const { config, program, owner } = ctx;
  const vaultState = new PublicKey(ctx.config.accounts.vaultState);
  const nonce = BigInt(state.positionNonce.toString()) - (state.positionActive ? 1n : 0n);
  if (nonce < 0n) throw new Error("Vault position nonce is invalid for the active position state.");
  const nonceBytes = Buffer.alloc(8);
  nonceBytes.writeBigUInt64LE(nonce);
  const [positionNftMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("position_nft"), vaultState.toBuffer(), nonceBytes],
    program.programId,
  );
  const positionNftAccount = getAssociatedTokenAddressSync(
    positionNftMint,
    vaultState,
    true,
    TOKEN_PROGRAM_ID,
  );
  const raydiumProgram = new PublicKey(config.raydium.programId);
  const poolState = new PublicKey(config.raydium.pool);
  const personalPosition = getPdaPersonalPositionAddress(
    raydiumProgram,
    positionNftMint,
  ).publicKey;
  const protocolPosition = getPdaProtocolPositionAddress(
    raydiumProgram,
    poolState,
    tickLower,
    tickUpper,
  ).publicKey;
  const tickArrayLowerStart = TickArrayUtil.getTickArrayStartIndex(
    tickLower,
    config.raydium.tickSpacing,
  );
  const tickArrayUpperStart = TickArrayUtil.getTickArrayStartIndex(
    tickUpper,
    config.raydium.tickSpacing,
  );
  return {
    vaultState,
    vaultTokenAccount: new PublicKey(ctx.config.accounts.vaultTokenAccount),
    secondaryVaultTokenAccount: new PublicKey(
      ctx.config.accounts.secondaryVaultTokenAccount,
    ),
    shareMint: new PublicKey(ctx.config.accounts.shareMint),
    tokenMint: new PublicKey(config.tokens.primary.mint),
    secondaryTokenMint: new PublicKey(config.tokens.secondary.mint),
    raydiumProgram,
    poolState,
    ammConfig: new PublicKey(config.raydium.ammConfig),
    poolVault0: new PublicKey(config.raydium.poolVault0),
    poolVault1: new PublicKey(config.raydium.poolVault1),
    positionNftMint,
    positionNftAccount,
    personalPosition,
    protocolPosition,
    metadataAccount: getPdaMetadataKey(positionNftMint).publicKey,
    tickArrayLower: getPdaTickArrayAddress(
      raydiumProgram,
      poolState,
      tickArrayLowerStart,
    ).publicKey,
    tickArrayUpper: getPdaTickArrayAddress(
      raydiumProgram,
      poolState,
      tickArrayUpperStart,
    ).publicKey,
    admin: owner.publicKey,
    systemProgram: SystemProgram.programId,
    tokenProgram: SPL_TOKEN_PROGRAM_ID,
    tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    memoProgram: MEMO_PROGRAM_ID,
  };
}

export async function buildSwapInstruction(
  ctx: DevnetContext,
  inputSecondary: boolean,
  amountIn: BN,
  slippage = POSITION_SLIPPAGE,
): Promise<{
  instruction: TransactionInstruction;
  expectedOut: BN;
  minimumOut: BN;
  remainingAccounts: PublicKey[];
  priceBefore: string;
}> {
  if (!ctx.config.accounts) throw new Error("Run `yarn setup:devnet` before swapping.");
  if (amountIn.isZero()) throw new Error("Swap input must be greater than zero.");
  const { raydium, pool } = await getValidatedPool(ctx);
  const rawPool = await raydium.clmm.getPoolInfoFromRpc(ctx.config.raydium.pool);
  const tickArrayCache = rawPool.tickData[ctx.config.raydium.pool];
  if (!tickArrayCache || Object.keys(tickArrayCache).length === 0) {
    throw new Error("The configured CLMM pool has no initialized tick arrays for quoting.");
  }
  const inputMint = new PublicKey(
    inputSecondary ? ctx.config.tokens.secondary.mint : ctx.config.tokens.primary.mint,
  );
  const [blockSlot, epochInfo] = await Promise.all([
    ctx.connection.getSlot("confirmed"),
    ctx.connection.getEpochInfo("confirmed"),
  ]);
  const quote = PoolUtils.computeAmountOut({
    poolInfo: rawPool.computePoolInfo,
    tickarrayBitmapExtension: rawPool.computePoolInfo.exBitmapInfo,
    tickArrayCache,
    baseMint: inputMint,
    epochInfo,
    amountIn,
    slippage,
    blockTimestamp: (await ctx.connection.getBlockTime(blockSlot)) ?? Math.floor(Date.now() / 1000),
    catchLiquidityInsufficient: false,
  });
  const expectedOut = quote.amountOut.amount;
  const minimumOut = quote.minAmountOut.amount;
  if (
    !quote.allTrade
    || expectedOut.isZero()
    || minimumOut.isZero()
    || minimumOut.gt(expectedOut)
  ) {
    throw new Error("Raydium SDK could not produce a complete, valid exact-input quote.");
  }
  const remainingAccounts = [...quote.remainingAccounts];
  const bitmapExtension = new PublicKey(ctx.config.raydium.tickArrayBitmapExtension);
  if (
    await ctx.connection.getAccountInfo(bitmapExtension)
    && !remainingAccounts.some((key) => key.equals(bitmapExtension))
  ) {
    remainingAccounts.unshift(bitmapExtension);
  }
  if (remainingAccounts.length < 1) {
    throw new Error("Raydium SDK returned no tick-array accounts for the quoted swap.");
  }
  for (const address of remainingAccounts) {
    const account = await ctx.connection.getAccountInfo(address);
    if (!account || !account.owner.equals(new PublicKey(ctx.config.raydium.programId))) {
      throw new Error(`Invalid Raydium remaining account: ${address.toBase58()}`);
    }
  }
  const accounts = ctx.config.accounts;
  const instruction = await ctx.program.methods
    .swap(amountIn, minimumOut, inputSecondary)
    .accountsPartial({
      vaultState: new PublicKey(accounts.vaultState),
      vaultTokenAccount: new PublicKey(accounts.vaultTokenAccount),
      secondaryVaultTokenAccount: new PublicKey(accounts.secondaryVaultTokenAccount),
      tokenMint: new PublicKey(ctx.config.tokens.primary.mint),
      secondaryTokenMint: new PublicKey(ctx.config.tokens.secondary.mint),
      shareMint: new PublicKey(accounts.shareMint),
      raydiumProgram: new PublicKey(ctx.config.raydium.programId),
      poolState: new PublicKey(ctx.config.raydium.pool),
      ammConfig: new PublicKey(ctx.config.raydium.ammConfig),
      poolVault0: new PublicKey(ctx.config.raydium.poolVault0),
      poolVault1: new PublicKey(ctx.config.raydium.poolVault1),
      observationState: new PublicKey(ctx.config.raydium.observationState),
      admin: ctx.owner.publicKey,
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
    expectedOut,
    minimumOut,
    remainingAccounts,
    priceBefore: pool.rpcData.currentPrice.toString(),
  };
}

export async function getPositionAmounts(
  ctx: DevnetContext,
  pool: PoolSnapshot,
  positionLiquidity: BN,
  tickLower: number,
  tickUpper: number,
): Promise<{ amountA: BN; amountB: BN; minimumA: BN; minimumB: BN }> {
  const sqrtPriceCurrentX64 = pool.rpcData.sqrtPriceX64;
  const sqrtPriceLowerX64 = TickUtil.getSqrtPriceAtTick(tickLower);
  const sqrtPriceUpperX64 = TickUtil.getSqrtPriceAtTick(tickUpper);
  const amounts = LiquidityMathUtil.getAmountsForLiquidity(
    sqrtPriceCurrentX64,
    sqrtPriceLowerX64,
    sqrtPriceUpperX64,
    positionLiquidity,
    false,
  );
  const minimums = LiquidityMathUtil.getAmountsFromLiquidityWithSlippage(
    sqrtPriceCurrentX64,
    sqrtPriceLowerX64,
    sqrtPriceUpperX64,
    positionLiquidity,
    false,
    false,
    POSITION_SLIPPAGE,
  );
  return {
    amountA: amounts.amountA,
    amountB: amounts.amountB,
    minimumA: minimums.amountSlippageA,
    minimumB: minimums.amountSlippageB,
  };
}

export async function readVaultBalances(ctx: DevnetContext): Promise<{
  primary: bigint;
  secondary: bigint;
}> {
  if (!ctx.config.accounts) throw new Error("Vault accounts have not been initialized.");
  const [primary, secondary] = await Promise.all([
    getAccount(ctx.connection, new PublicKey(ctx.config.accounts.vaultTokenAccount)),
    getAccount(
      ctx.connection,
      new PublicKey(ctx.config.accounts.secondaryVaultTokenAccount),
    ),
  ]);
  return { primary: primary.amount, secondary: secondary.amount };
}

export { PersonalPositionLayout, PoolUtils };
