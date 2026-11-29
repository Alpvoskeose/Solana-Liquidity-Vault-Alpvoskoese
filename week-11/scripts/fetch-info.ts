import {
  getAccount,
  getMint,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  DEV_API_URLS,
  PersonalPositionLayout,
  Raydium,
} from "@raydium-io/raydium-sdk-v2";
import { PublicKey } from "@solana/web3.js";
import {
  CLMM_PROGRAM_ID,
  connectDevnet,
  readConfig,
  requireClmmProgram,
  writeConfig,
} from "./common";

async function main(): Promise<void> {
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config);
  await requireClmmProgram(connection);
  if (!config.pool?.position) {
    throw new Error("Pool or position is missing. Run the pool and position scripts first.");
  }

  const raydium = await Raydium.load({
    owner,
    connection,
    cluster: "devnet",
    urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "confirmed",
  });
  const poolAddress = new PublicKey(config.pool.id);
  const poolAccountInfo = await connection.getAccountInfo(poolAddress);
  if (!poolAccountInfo || !poolAccountInfo.owner.equals(CLMM_PROGRAM_ID)) {
    throw new Error("Configured pool account is missing or is not owned by the Devnet CLMM program.");
  }

  const { poolInfo, rpcData } = await raydium.clmm.getSimplePoolInfo(config.pool.id);
  if (
    poolInfo.mintA.address !== config.pool.mintA
    || poolInfo.mintB.address !== config.pool.mintB
    || poolInfo.programId !== CLMM_PROGRAM_ID.toBase58()
    || poolInfo.config.id !== config.raydium.ammConfigId
    || poolInfo.config.tickSpacing !== config.raydium.tickSpacing
  ) {
    throw new Error("On-chain pool mints, AMM config, or program do not match the saved configuration.");
  }
  if (
    config.pool.tickLower === undefined
    || config.pool.tickUpper === undefined
    || rpcData.tickCurrent < config.pool.tickLower
    || rpcData.tickCurrent >= config.pool.tickUpper
  ) {
    throw new Error("The current pool price is outside the configured position range.");
  }

  const mintReports = [];
  for (const token of [config.tokens.alpha, config.tokens.beta]) {
    if (!token.mint || !token.ata) throw new Error(`Missing ${token.symbol} mint or associated token account.`);
    const mint = await getMint(connection, new PublicKey(token.mint), "confirmed", TOKEN_PROGRAM_ID);
    const account = await getAccount(connection, new PublicKey(token.ata), "confirmed", TOKEN_PROGRAM_ID);
    if (mint.decimals !== token.decimals || !mint.mintAuthority?.equals(owner.publicKey)) {
      throw new Error(`${token.symbol} mint verification failed.`);
    }
    if (!account.owner.equals(owner.publicKey) || !account.mint.equals(mint.address)) {
      throw new Error(`${token.symbol} wallet token-account verification failed.`);
    }
    mintReports.push({
      symbol: token.symbol,
      mint: token.mint,
      decimals: mint.decimals,
      supply: mint.supply.toString(),
      walletBalance: account.amount.toString(),
    });
  }

  if (
    !rpcData.vaultA.equals(new PublicKey(config.pool.tokenVaultA))
    || !rpcData.vaultB.equals(new PublicKey(config.pool.tokenVaultB))
  ) {
    throw new Error("Saved pool vault addresses do not match the on-chain CLMM pool state.");
  }
  const vaultA = await getAccount(connection, new PublicKey(config.pool.tokenVaultA), "confirmed", TOKEN_PROGRAM_ID);
  const vaultB = await getAccount(connection, new PublicKey(config.pool.tokenVaultB), "confirmed", TOKEN_PROGRAM_ID);
  if (
    !vaultA.mint.equals(new PublicKey(config.pool.mintA))
    || !vaultB.mint.equals(new PublicKey(config.pool.mintB))
    || vaultA.amount === 0n
    || vaultB.amount === 0n
  ) {
    throw new Error("Pool token vaults are empty or do not match the configured mint order.");
  }
  if (rpcData.liquidity.isZero()) {
    throw new Error("The CLMM pool has zero liquidity.");
  }

  const personalPositionAccount = await connection.getAccountInfo(
    new PublicKey(config.pool.position.personalPosition),
  );
  if (!personalPositionAccount?.owner.equals(CLMM_PROGRAM_ID)) {
    throw new Error("The configured personal-position account is missing or not owned by the CLMM program.");
  }
  const position = PersonalPositionLayout.decode(personalPositionAccount.data);
  if (
    !position.nftMint.equals(new PublicKey(config.pool.position.nftMint))
    || !position.poolId.equals(new PublicKey(config.pool.id))
    || position.tickLower !== config.pool.position.tickLower
    || position.tickUpper !== config.pool.position.tickUpper
    || position.liquidity.isZero()
  ) {
    throw new Error("The configured on-chain position does not match the pool, NFT, range, or liquidity.");
  }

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
    throw new Error("Position NFT is not held by the configured wallet.");
  }
  config.pool.position.protocolPositionInitialized = Boolean(
    await connection.getAccountInfo(new PublicKey(config.pool.position.protocolPosition)),
  );
  config.pool.position.metadataAccountInitialized = config.pool.position.metadataAccount
    ? Boolean(await connection.getAccountInfo(new PublicKey(config.pool.position.metadataAccount)))
    : false;

  const signatures = [
    config.tokens.alpha.mintSignature,
    config.tokens.alpha.ataSignature,
    config.tokens.alpha.mintToSignature,
    config.tokens.beta.mintSignature,
    config.tokens.beta.ataSignature,
    config.tokens.beta.mintToSignature,
    config.pool.createSignature,
    config.pool.position.openSignature,
  ].filter((signature): signature is string => Boolean(signature));
  const statuses = signatures.length
    ? await connection.getSignatureStatuses(signatures, { searchTransactionHistory: true })
    : { value: [] };
  const transactionReports = signatures.map((signature, index) => {
    const status = statuses.value[index];
    if (!status || status.err) throw new Error(`Transaction is missing or failed: ${signature}`);
    return { signature, confirmationStatus: status.confirmationStatus, err: status.err };
  });
  if (signatures.length !== 8) {
    throw new Error(`Expected 8 recorded successful transaction signatures; found ${signatures.length}.`);
  }

  config.pool.currentPriceMintAperMintB = rpcData.currentPrice.toString();
  config.pool.liquidity = rpcData.liquidity.toString();
  config.pool.position.liquidity = position.liquidity.toString();
  writeConfig(config);

  console.log(JSON.stringify({
    cluster: config.cluster,
    wallet: owner.publicKey.toBase58(),
    tokens: mintReports,
    pool: {
      id: config.pool.id,
      programId: poolInfo.programId,
      ammConfig: config.raydium.ammConfigId,
      mintA: config.pool.mintA,
      mintB: config.pool.mintB,
      vaultA: config.pool.tokenVaultA,
      vaultABalance: vaultA.amount.toString(),
      vaultB: config.pool.tokenVaultB,
      vaultBBalance: vaultB.amount.toString(),
      liquidity: rpcData.liquidity.toString(),
      initialPriceMintAperMintB: config.pool.initialPriceMintAperMintB,
      currentPriceMintAperMintB: rpcData.currentPrice.toString(),
      tickSpacing: config.pool.tickSpacing,
      tickLower: config.pool.tickLower,
      tickUpper: config.pool.tickUpper,
      currentTick: rpcData.tickCurrent,
      lowerPrice: config.pool.lowerPrice,
      upperPrice: config.pool.upperPrice,
    },
    position: {
      personalPosition: config.pool.position.personalPosition,
      nftMint: config.pool.position.nftMint,
      nftAccount: config.pool.position.nftAccount,
      metadataAccount: config.pool.position.metadataAccount,
      nftOwner: nftAccount.owner.toBase58(),
      liquidity: position.liquidity.toString(),
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
    },
    transactions: transactionReports,
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Devnet pool/position verification failed:", error);
  process.exitCode = 1;
});
