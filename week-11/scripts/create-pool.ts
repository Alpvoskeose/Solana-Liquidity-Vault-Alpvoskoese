import Decimal from "decimal.js";
import {
  DEV_API_URLS,
  DEVNET_PROGRAM_ID,
  Raydium,
  toApiV3Token,
  TxVersion,
} from "@raydium-io/raydium-sdk-v2";
import { PublicKey } from "@solana/web3.js";
import {
  AMM_CONFIG_ID,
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
  if (!config.tokens.alpha.mint || !config.tokens.beta.mint) {
    throw new Error("Run `yarn tokens:devnet` before creating the CLMM pool.");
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

  if (config.pool) {
    const existing = await connection.getAccountInfo(new PublicKey(config.pool.id));
    if (existing) {
      const { poolInfo, rpcData } = await raydium.clmm.getSimplePoolInfo(config.pool.id);
      if (
        poolInfo.programId !== CLMM_PROGRAM_ID.toBase58()
        || poolInfo.config.id !== config.raydium.ammConfigId
        || poolInfo.config.tickSpacing !== config.raydium.tickSpacing
        || poolInfo.mintA.address !== config.pool.mintA
        || poolInfo.mintB.address !== config.pool.mintB
      ) {
        throw new Error("Existing configured pool does not match the Week 11 token pair/program.");
      }
      if (!config.pool.createSignature) {
        const history = await connection.getSignaturesForAddress(new PublicKey(config.pool.id), { limit: 100 });
        config.pool.createSignature = history[history.length - 1]?.signature;
      }
      config.pool.currentPriceMintAperMintB = rpcData.currentPrice.toString();
      config.pool.liquidity = rpcData.liquidity.toString();
      writeConfig(config);
      console.log(`Pool already exists; skipped creation: ${config.pool.id}`);
      console.log(`Current mint A / mint B price: ${config.pool.currentPriceMintAperMintB}`);
      return;
    }
  }

  const configs = await raydium.api.getClmmConfigs();
  const selectedConfig = configs.find((item) => item.id === AMM_CONFIG_ID.toBase58());
  if (!selectedConfig || selectedConfig.tickSpacing !== config.raydium.tickSpacing) {
    throw new Error("The selected 0.25% Devnet AMM config is unavailable or has changed.");
  }
  const ammConfig = {
    ...selectedConfig,
    id: new PublicKey(selectedConfig.id),
    fundOwner: "",
    description: "Devnet 0.25% fee tier; 60-tick spacing",
  };

  const tokenAAddress = new PublicKey(config.tokens.alpha.mint);
  const tokenBAddress = new PublicKey(config.tokens.beta.mint);
  const [mint1Address, mint2Address] = tokenAAddress.toBuffer().compare(tokenBAddress.toBuffer()) < 0
    ? [tokenAAddress, tokenBAddress]
    : [tokenBAddress, tokenAAddress];
  const tokenByAddress = new Map([
    [tokenAAddress.toBase58(), config.tokens.alpha],
    [tokenBAddress.toBase58(), config.tokens.beta],
  ]);
  const mint1Record = tokenByAddress.get(mint1Address.toBase58());
  const mint2Record = tokenByAddress.get(mint2Address.toBase58());
  if (!mint1Record || !mint2Record) throw new Error("Unable to resolve sorted token mints.");

  const mint1 = toApiV3Token({
    address: mint1Address.toBase58(),
    programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    decimals: mint1Record.decimals,
    symbol: mint1Record.symbol,
    name: mint1Record.name,
  });
  const mint2 = toApiV3Token({
    address: mint2Address.toBase58(),
    programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    decimals: mint2Record.decimals,
    symbol: mint2Record.symbol,
    name: mint2Record.name,
  });

  const { execute, extInfo } = await raydium.clmm.createPool({
    programId: DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID,
    mint1,
    mint2,
    ammConfig,
    initialPrice: new Decimal(config.pool?.initialPriceMintAperMintB ?? "1"),
    txVersion: TxVersion.V0,
    computeBudgetConfig: {
      units: 600_000,
      microLamports: 100_000,
    },
  });

  const poolId = extInfo.address.id;
  config.pool = {
    id: poolId,
    mintA: extInfo.address.mintA.address,
    mintB: extInfo.address.mintB.address,
    tokenVaultA: extInfo.address.vault.A,
    tokenVaultB: extInfo.address.vault.B,
    observationState: extInfo.address.observationId,
    tickArrayBitmapExtension: extInfo.address.exBitmapAccount,
    initialPriceMintAperMintB: config.pool?.initialPriceMintAperMintB ?? "1",
    tickSpacing: selectedConfig.tickSpacing,
  };
  writeConfig(config);

  const { txId } = await execute({ sendAndConfirm: true });
  config.pool.createSignature = txId;
  writeConfig(config);

  const { poolInfo, rpcData } = await raydium.clmm.getSimplePoolInfo(poolId);
  if (
    poolInfo.programId !== CLMM_PROGRAM_ID.toBase58()
    || poolInfo.config.id !== config.raydium.ammConfigId
    || poolInfo.config.tickSpacing !== selectedConfig.tickSpacing
    || poolInfo.mintA.address !== config.pool.mintA
    || poolInfo.mintB.address !== config.pool.mintB
  ) {
    throw new Error("Created pool failed the on-chain program or mint-order verification.");
  }
  config.pool.currentPriceMintAperMintB = rpcData.currentPrice.toString();
  config.pool.liquidity = rpcData.liquidity.toString();
  writeConfig(config);

  console.log(`Pool created: ${poolId}`);
  console.log(`Pool transaction: ${txId}`);
  console.log(`Mint A: ${poolInfo.mintA.address}`);
  console.log(`Mint B: ${poolInfo.mintB.address}`);
  console.log(`Initial price (mint A / mint B): ${config.pool.initialPriceMintAperMintB}`);
  console.log(`Current price (mint A / mint B): ${config.pool.currentPriceMintAperMintB}`);
}

main().catch((error: unknown) => {
  console.error("Devnet CLMM pool creation failed:", error);
  process.exitCode = 1;
});
