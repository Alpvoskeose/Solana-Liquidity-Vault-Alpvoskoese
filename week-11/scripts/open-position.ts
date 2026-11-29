import {
  getAccount,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  DEV_API_URLS,
  DEVNET_PROGRAM_ID,
  getPdaMetadataKey,
  LiquidityMathUtil,
  PersonalPositionLayout,
  Raydium,
  TickUtil,
  TxVersion,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import Decimal from "decimal.js";
import { PublicKey } from "@solana/web3.js";
import {
  CLMM_PROGRAM_ID,
  connectDevnet,
  POSITION_BASE_AMOUNT,
  RANGE_LOWER,
  RANGE_UPPER,
  readConfig,
  requireClmmProgram,
  tokenAmountRaw,
  writeConfig,
} from "./common";

function publicKeyString(value: PublicKey): string {
  return value.toBase58();
}

async function main(): Promise<void> {
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config);
  await requireClmmProgram(connection);
  if (!config.pool) throw new Error("Run `yarn pool:devnet` before opening a position.");

  const raydium = await Raydium.load({
    owner,
    connection,
    cluster: "devnet",
    urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "confirmed",
  });
  const { poolInfo, rpcData } = await raydium.clmm.getSimplePoolInfo(config.pool.id);
  if (
    poolInfo.programId !== CLMM_PROGRAM_ID.toBase58()
    || poolInfo.config.id !== config.raydium.ammConfigId
    || poolInfo.config.tickSpacing !== config.raydium.tickSpacing
    || poolInfo.mintA.address !== config.pool.mintA
    || poolInfo.mintB.address !== config.pool.mintB
  ) {
    throw new Error("Pool program or sorted mint order does not match the saved Devnet configuration.");
  }

  const tickSpacing = poolInfo.config.tickSpacing;
  const currentPrice = new Decimal(rpcData.currentPrice);
  const tickLower = TickUtil.toTickIndex(
    TickUtil.priceToTick(new Decimal(RANGE_LOWER), poolInfo.mintA.decimals, poolInfo.mintB.decimals),
    tickSpacing,
  );
  const tickUpper = TickUtil.toTickIndex(
    TickUtil.priceToTick(new Decimal(RANGE_UPPER), poolInfo.mintA.decimals, poolInfo.mintB.decimals),
    tickSpacing,
  );
  if (
    tickLower >= tickUpper
    || tickLower % tickSpacing !== 0
    || tickUpper % tickSpacing !== 0
    || rpcData.tickCurrent < tickLower
    || rpcData.tickCurrent >= tickUpper
  ) {
    throw new Error("Tick range is invalid, misaligned, or does not contain the current pool price.");
  }

  if (config.pool.position) {
    const savedPositionAccount = await connection.getAccountInfo(
      new PublicKey(config.pool.position.personalPosition),
    );
    if (!savedPositionAccount?.owner.equals(CLMM_PROGRAM_ID)) {
      throw new Error("Saved personal-position account is missing or not owned by the CLMM program.");
    }
    const savedPosition = PersonalPositionLayout.decode(savedPositionAccount.data);
    if (
      !savedPosition.poolId.equals(new PublicKey(config.pool.id))
      || !savedPosition.nftMint.equals(new PublicKey(config.pool.position.nftMint))
      || savedPosition.tickLower !== tickLower
      || savedPosition.tickUpper !== tickUpper
      || savedPosition.liquidity.isZero()
    ) {
      throw new Error("Saved personal-position account does not match the configured pool, NFT, range, or liquidity.");
    }
    config.pool.position.metadataAccount ??= getPdaMetadataKey(
      new PublicKey(config.pool.position.nftMint),
    ).publicKey.toBase58();
    config.pool.position.protocolPositionInitialized = Boolean(
      await connection.getAccountInfo(new PublicKey(config.pool.position.protocolPosition)),
    );
    config.pool.position.metadataAccountInitialized = config.pool.position.metadataAccount
      ? Boolean(await connection.getAccountInfo(new PublicKey(config.pool.position.metadataAccount)))
      : false;
    const nftAccount = await getAccount(
      connection,
      new PublicKey(config.pool.position.nftAccount),
      "confirmed",
      TOKEN_2022_PROGRAM_ID,
    );
    if (
      !nftAccount.owner.equals(owner.publicKey)
      || !nftAccount.mint.equals(new PublicKey(config.pool.position.nftMint))
      || nftAccount.amount !== 1n
    ) {
      throw new Error("Saved position NFT is not held by the configured wallet.");
    }
    if (!config.pool.position.openSignature) {
      const history = await connection.getSignaturesForAddress(
        new PublicKey(config.pool.position.nftMint),
        { limit: 1 },
      );
      config.pool.position.openSignature = history[0]?.signature;
    }
    config.pool.currentPriceMintAperMintB = currentPrice.toString();
    config.pool.liquidity = rpcData.liquidity.toString();
    config.pool.position.liquidity = savedPosition.liquidity.toString();
    writeConfig(config);
    console.log(`Position already exists; skipped opening: ${config.pool.position.nftMint}`);
    console.log(`Position NFT owner: ${owner.publicKey.toBase58()}`);
    return;
  }

  const mintA = new PublicKey(poolInfo.mintA.address);
  const mintB = new PublicKey(poolInfo.mintB.address);
  const ownerAtaA = getAssociatedTokenAddressSync(mintA, owner.publicKey, false, TOKEN_PROGRAM_ID);
  const ownerAtaB = getAssociatedTokenAddressSync(mintB, owner.publicKey, false, TOKEN_PROGRAM_ID);
  const balanceA = await getAccount(connection, ownerAtaA, "confirmed", TOKEN_PROGRAM_ID);
  const balanceB = await getAccount(connection, ownerAtaB, "confirmed", TOKEN_PROGRAM_ID);

  const baseAmount = new BN(tokenAmountRaw(POSITION_BASE_AMOUNT, poolInfo.mintA.decimals).toString());
  const sqrtPriceCurrentX64 = TickUtil.priceToSqrtPriceX64(
    currentPrice,
    poolInfo.mintA.decimals,
    poolInfo.mintB.decimals,
  );
  const sqrtPriceLowerX64 = TickUtil.getSqrtPriceAtTick(tickLower);
  const sqrtPriceUpperX64 = TickUtil.getSqrtPriceAtTick(tickUpper);
  const { liquidity, amountB } = LiquidityMathUtil.getLiquidityAndAmountsFromAmount({
    sqrtPriceCurrentX64,
    sqrtPriceLowerX64,
    sqrtPriceUpperX64,
    amountInfo: { type: "amountA", amount: baseAmount },
  });
  const otherAmountMax = amountB.muln(10_100).divn(10_000).addn(1);
  if (balanceA.amount < BigInt(baseAmount.toString()) || balanceB.amount < BigInt(otherAmountMax.toString())) {
    throw new Error(
      `Insufficient position tokens: mint A has ${balanceA.amount}, mint B has ${balanceB.amount}; `
      + `required at most ${baseAmount.toString()} and ${otherAmountMax.toString()} base units.`,
    );
  }

  const { execute, extInfo } = await raydium.clmm.openPositionFromBase({
    poolInfo,
    poolKeys: {
      vault: {
        A: config.pool.tokenVaultA,
        B: config.pool.tokenVaultB,
      },
    },
    tickLower,
    tickUpper,
    base: "MintA",
    baseAmount,
    otherAmountMax,
    liquidity: new BN(0),
    nft2022: true,
    ownerInfo: { useSOLBalance: true },
    txVersion: TxVersion.V0,
    computeBudgetConfig: {
      units: 600_000,
      microLamports: 100_000,
    },
  });

  const lowerPrice = TickUtil.tickToPrice(tickLower, poolInfo.mintA.decimals, poolInfo.mintB.decimals).toString();
  const upperPrice = TickUtil.tickToPrice(tickUpper, poolInfo.mintA.decimals, poolInfo.mintB.decimals).toString();
  config.pool.tickSpacing = tickSpacing;
  config.pool.tickLower = tickLower;
  config.pool.tickUpper = tickUpper;
  config.pool.lowerPrice = lowerPrice;
  config.pool.upperPrice = upperPrice;
  config.pool.position = {
    nftMint: publicKeyString(extInfo.nftMint),
    nftAccount: publicKeyString(extInfo.positionNftAccount),
    personalPosition: publicKeyString(extInfo.personalPosition),
    protocolPosition: publicKeyString(extInfo.protocolPosition),
    protocolPositionInitialized: false,
    metadataAccount: publicKeyString(extInfo.metadataAccount),
    metadataAccountInitialized: false,
    tickArrayLower: publicKeyString(extInfo.tickArrayLower),
    tickArrayUpper: publicKeyString(extInfo.tickArrayUpper),
    lowerPrice,
    upperPrice,
    tickLower,
    tickUpper,
    liquidity: liquidity.toString(),
  };
  writeConfig(config);

  const { txId } = await execute({ sendAndConfirm: true });
  config.pool.position.openSignature = txId;
  writeConfig(config);

  const personalPositionAccount = await connection.getAccountInfo(
    new PublicKey(config.pool.position.personalPosition),
  );
  if (!personalPositionAccount?.owner.equals(CLMM_PROGRAM_ID)) {
    throw new Error("Position transaction confirmed, but the personal-position account is missing.");
  }
  const openedPosition = PersonalPositionLayout.decode(personalPositionAccount.data);
  if (
    !openedPosition.poolId.equals(new PublicKey(config.pool.id))
    || !openedPosition.nftMint.equals(new PublicKey(config.pool.position.nftMint))
    || openedPosition.tickLower !== tickLower
    || openedPosition.tickUpper !== tickUpper
    || openedPosition.liquidity.isZero()
  ) {
    throw new Error("Confirmed personal-position account failed the on-chain state verification.");
  }
  const positionNft = await getAccount(
    connection,
    new PublicKey(config.pool.position.nftAccount),
    "confirmed",
    TOKEN_2022_PROGRAM_ID,
  );
  if (!positionNft.owner.equals(owner.publicKey) || positionNft.amount !== 1n) {
    throw new Error("Position NFT ownership check failed.");
  }
  config.pool.position.protocolPositionInitialized = Boolean(
    await connection.getAccountInfo(new PublicKey(config.pool.position.protocolPosition)),
  );
  config.pool.position.metadataAccountInitialized = Boolean(
    await connection.getAccountInfo(new PublicKey(config.pool.position.metadataAccount!)),
  );

  const refreshed = await raydium.clmm.getSimplePoolInfo(config.pool.id);
  config.pool.currentPriceMintAperMintB = refreshed.rpcData.currentPrice.toString();
  config.pool.liquidity = refreshed.rpcData.liquidity.toString();
  config.pool.position.liquidity = openedPosition.liquidity.toString();
  writeConfig(config);

  console.log(`Position opened: ${config.pool.position.personalPosition}`);
  console.log(`Position NFT: ${config.pool.position.nftMint}`);
  console.log(`NFT transaction: ${txId}`);
  console.log(`Ticks: ${tickLower} .. ${tickUpper} (spacing ${tickSpacing})`);
  console.log(`Actual range: ${lowerPrice} .. ${upperPrice} mint B per mint A`);
  console.log(`Current mint A / mint B price: ${config.pool.currentPriceMintAperMintB}`);
  console.log(`Pool liquidity: ${config.pool.liquidity}`);
}

main().catch((error: unknown) => {
  console.error("Devnet CLMM position opening failed:", error);
  process.exitCode = 1;
});
