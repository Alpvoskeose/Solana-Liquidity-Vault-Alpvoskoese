import { readFileSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";
import path from "path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { DEVNET_PROGRAM_ID, METADATA_PROGRAM_ID } from "@raydium-io/raydium-sdk-v2";

export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
export const CONFIG_PATH = path.resolve(__dirname, "..", "devnet-pool.json");
export const CLMM_PROGRAM_ID = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
export const AMM_CONFIG_ID = new PublicKey("CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu");
export const DECIMALS = 6;
export const TOKEN_SUPPLY = 10_000n;
export const POSITION_BASE_AMOUNT = 100n;
export const RANGE_LOWER = "0.9";
export const RANGE_UPPER = "1.1";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

export interface TokenRecord {
  mint?: string;
  ata?: string;
  symbol: string;
  name: string;
  decimals: number;
  supply: string;
  mintSignature?: string;
  ataSignature?: string;
  mintToSignature?: string;
}

export interface Week11Config {
  cluster: "devnet";
  rpcUrl: string;
  wallet?: string;
  raydium: {
    clmmProgramId: string;
    ammConfigId: string;
    tickSpacing: number;
    tradeFeeRate: number;
  };
  programs: {
    tokenProgramId: string;
    token2022ProgramId: string;
    associatedTokenProgramId: string;
    metadataProgramId: string;
    systemProgramId: string;
  };
  tokens: {
    alpha: TokenRecord;
    beta: TokenRecord;
  };
  pool?: {
    id: string;
    mintA: string;
    mintB: string;
    tokenVaultA: string;
    tokenVaultB: string;
    observationState: string;
    tickArrayBitmapExtension: string;
    initialPriceMintAperMintB: string;
    currentPriceMintAperMintB?: string;
    tickSpacing: number;
    tickLower?: number;
    tickUpper?: number;
    lowerPrice?: string;
    upperPrice?: string;
    liquidity?: string;
    createSignature?: string;
    position?: {
      nftMint: string;
      nftAccount: string;
      personalPosition: string;
      protocolPosition: string;
      protocolPositionInitialized?: boolean;
      metadataAccount?: string;
      metadataAccountInitialized?: boolean;
      tickArrayLower: string;
      tickArrayUpper: string;
      lowerPrice: string;
      upperPrice: string;
      tickLower: number;
      tickUpper: number;
      liquidity?: string;
      openSignature?: string;
    };
  };
}

export function readConfig(): Week11Config {
  try {
    const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Partial<Week11Config>;
    const defaults = defaultConfig();
    return {
      ...defaults,
      ...saved,
      raydium: { ...defaults.raydium, ...saved.raydium },
      programs: { ...defaults.programs, ...saved.programs },
      tokens: {
        alpha: { ...defaults.tokens.alpha, ...saved.tokens?.alpha },
        beta: { ...defaults.tokens.beta, ...saved.tokens?.beta },
      },
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return defaultConfig();
  }
}

function defaultConfig(): Week11Config {
  return {
    cluster: "devnet",
    rpcUrl: DEVNET_RPC_URL,
    raydium: {
      clmmProgramId: CLMM_PROGRAM_ID.toBase58(),
      ammConfigId: AMM_CONFIG_ID.toBase58(),
      tickSpacing: 60,
      tradeFeeRate: 2500,
    },
    programs: {
      tokenProgramId: TOKEN_PROGRAM_ID.toBase58(),
      token2022ProgramId: TOKEN_2022_PROGRAM_ID.toBase58(),
      associatedTokenProgramId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      metadataProgramId: METADATA_PROGRAM_ID.toBase58(),
      systemProgramId: SYSTEM_PROGRAM_ID,
    },
    tokens: {
      alpha: {
        symbol: "W11A",
        name: "Week 11 Token Alpha",
        decimals: DECIMALS,
        supply: TOKEN_SUPPLY.toString(),
      },
      beta: {
        symbol: "W11B",
        name: "Week 11 Token Beta",
        decimals: DECIMALS,
        supply: TOKEN_SUPPLY.toString(),
      },
    },
  };
}

export function writeConfig(config: Week11Config): void {
  const temporaryPath = `${CONFIG_PATH}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o644 });
  renameSync(temporaryPath, CONFIG_PATH);
}

export async function connectDevnet(config: Week11Config): Promise<{
  connection: Connection;
  owner: Keypair;
}> {
  if (config.cluster !== "devnet") throw new Error("Refusing to run outside Devnet.");
  const rpcUrl = process.env.SOLANA_RPC_URL ?? DEVNET_RPC_URL;
  const connection = new Connection(rpcUrl, "confirmed");
  const genesisHash = await connection.getGenesisHash();
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new Error(`RPC is not Solana Devnet (genesis hash ${genesisHash}).`);
  }

  const walletPath = process.env.ANCHOR_WALLET ?? path.join(homedir(), ".config/solana/id.json");
  const secretKey = JSON.parse(readFileSync(walletPath, "utf8")) as number[];
  const owner = Keypair.fromSecretKey(Uint8Array.from(secretKey));
  if (config.wallet && config.wallet !== owner.publicKey.toBase58()) {
    throw new Error("Configured wallet does not match ANCHOR_WALLET.");
  }
  config.wallet = owner.publicKey.toBase58();
  config.rpcUrl = rpcUrl;
  writeConfig(config);

  return { connection, owner };
}

export async function requireClmmProgram(connection: Connection): Promise<void> {
  const account = await connection.getAccountInfo(CLMM_PROGRAM_ID);
  if (!account?.executable) {
    throw new Error(`Raydium CLMM program is missing on Devnet: ${CLMM_PROGRAM_ID.toBase58()}`);
  }
}

export function tokenAmountRaw(amount: bigint, decimals: number): bigint {
  return amount * 10n ** BigInt(decimals);
}
