import { readFileSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";
import path from "path";
import * as anchor from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  DEV_API_URLS,
  PoolUtils,
  Raydium,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import {
  Connection,
  Keypair,
  PublicKey,
} from "@solana/web3.js";
import { LiquidityVault } from "../target/types/liquidity_vault";
import idl from "../idl/liquidity_vault.json";

export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_RPC_INTERVAL_MS = 1_000;
export const TOKEN_2022_PROGRAM_ID = new PublicKey(
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
);
export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);
export const CONFIG_PATH = path.resolve(__dirname, "..", "devnet-vault.json");
export const VAULT_STATE_SIZE = 451;
export const TOKEN_ACCOUNT_SIZE = 165;
export const MINT_SIZE = 82;
export const USER_CARD_SIZE = 8 + (32 * 2) + (8 * 4) + 1;
export const DEFAULT_DEPOSIT = 2_000_000;
export const DEFAULT_SWAP_AMOUNT = "0.25";
export const DEFAULT_SLIPPAGE = 0.01;

export interface VaultAccounts {
  vaultState: string;
  vaultTokenAccount: string;
  secondaryVaultTokenAccount: string;
  shareMint: string;
  userCard: string;
  shareTokenAccount: string;
  feeWallet: string;
}

export interface DerivedVaultAccounts extends Omit<VaultAccounts, "feeWallet"> {
  feeWallet: PublicKey;
}

export interface SwapReport {
  amountIn: string;
  expectedAmountOut: string;
  minimumAmountOut: string;
  actualAmountOut?: string;
  poolPriceBefore?: string;
  poolPriceAfter?: string;
  vaultPrimaryBefore?: string;
  vaultSecondaryBefore?: string;
  vaultPrimaryAfter?: string;
  vaultSecondaryAfter?: string;
  feeLamports?: string;
  innerRaydiumCpi?: boolean;
  slippageFailure?: {
    signature: string;
    amountIn: string;
    expectedAmountOut: string;
    minimumAmountOut: string;
    error: string;
    errorCode: number;
    errorName: string;
    feeLamports: string;
    balancesUnchanged: boolean;
    poolPriceBefore: string;
    poolPriceAfter: string;
    innerRaydiumCpi: boolean;
  };
}

export interface PositionRecord {
  nftMint: string;
  nftAccount: string;
  personalPosition: string;
  protocolPosition: string;
  metadataAccount: string;
  tickArrayLower: string;
  tickArrayUpper: string;
  tickLower: number;
  tickUpper: number;
  lowerPrice: string;
  upperPrice: string;
  liquidity: string;
  openSignature?: string;
  collectFeesSignatures?: string[];
  closeSignature?: string;
}

export interface Week13Config {
  cluster: "devnet";
  rpcUrl: string;
  wallet: string;
  programId: string;
  raydium: {
    programId: string;
    ammConfig: string;
    pool: string;
    poolVault0: string;
    poolVault1: string;
    observationState: string;
    tickArrayBitmapExtension: string;
    tickSpacing: number;
  };
  tokens: {
    primary: { symbol: string; mint: string; decimals: number; walletTokenAccount: string };
    secondary: { symbol: string; mint: string; decimals: number; walletTokenAccount: string };
  };
  accounts: VaultAccounts | null;
  transactions: {
    feeWalletAta?: string;
    programDeploy?: string;
    externalTraderFunding?: string;
    externalSwapPrimaryToSecondary?: string;
    externalSwapSecondaryToPrimary?: string;
    externalTraderTokenCleanup?: string;
    externalTraderCleanup?: string;
    initializeVault?: string;
    shareTokenAta?: string;
    userCard?: string;
    deposit?: string;
    successfulSwap?: string;
    slippageFailureSwap?: string;
    positionOpen?: string;
    positionCollectFees?: string;
    positionClose?: string;
    returnToSingleAsset?: string;
    resumedDeposit?: string;
    resumedWithdraw?: string;
  };
  position: PositionRecord | null;
  positions?: PositionRecord[];
  externalTraderAddress?: string;
  deployment?: {
    programDataAddress: string;
    programDataLength: number;
    binarySha256: string;
    transport: "tpu";
    slot: number;
  };
  operations: Array<{
    kind: "open-position"
      | "collect-fees"
      | "close-position"
      | "swap"
      | "external-swap"
      | "deposit"
      | "withdraw"
      | "rebalance"
      | "return-to-single-asset";
    signature: string;
    details?: Record<string, string | number | boolean>;
  }>;
  swap: SwapReport | null;
  sol: {
    beforeDeployment?: string;
    afterDeployment?: string;
    beforeSetup?: string;
    afterSetup?: string;
    afterSuccessfulSwap?: string;
    final?: string;
  } | null;
}

export interface DevnetContext {
  config: Week13Config;
  connection: Connection;
  owner: Keypair;
  provider: anchor.AnchorProvider;
  program: anchor.Program<LiquidityVault>;
}

export interface PoolSnapshot {
  poolInfo: Awaited<ReturnType<Raydium["clmm"]["getSimplePoolInfo"]>>["poolInfo"];
  rpcData: Awaited<ReturnType<Raydium["clmm"]["getSimplePoolInfo"]>>["rpcData"];
}

export function readConfig(): Week13Config {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Week13Config;
}

export function writeConfig(config: Week13Config): void {
  const temporaryPath = `${CONFIG_PATH}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o644,
  });
  renameSync(temporaryPath, CONFIG_PATH);
}

export function tokenAmountRaw(amount: string, decimals: number): bigint {
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(amount)) {
    throw new Error(`Invalid token amount: ${amount}`);
  }
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > decimals) {
    throw new Error(`Amount ${amount} has more than ${decimals} decimal places.`);
  }
  const raw = BigInt(whole) * 10n ** BigInt(decimals)
    + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (raw > (1n << 64n) - 1n) throw new Error("Token amount exceeds u64.");
  return raw;
}

export function tokenAmountString(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function devnetConnection(
  rpcUrl: string,
  requestIntervalMs = 0,
): Connection {
  let nextRequestAt = 0;
  return new Connection(rpcUrl, {
    commitment: "confirmed",
    fetchMiddleware: requestIntervalMs > 0
      ? (_info, _init, fetch) => {
        const requestAt = Math.max(Date.now(), nextRequestAt);
        nextRequestAt = requestAt + requestIntervalMs;
        setTimeout(() => fetch(_info, _init), requestAt - Date.now());
      }
      : undefined,
  });
}

export async function connectDevnet(
  config: Week13Config,
  requestIntervalMs = DEVNET_RPC_INTERVAL_MS,
): Promise<{
  connection: Connection;
  owner: Keypair;
}> {
  if (config.cluster !== "devnet") {
    throw new Error("Refusing to run outside Solana Devnet.");
  }
  const connection = devnetConnection(process.env.SOLANA_RPC_URL ?? config.rpcUrl, requestIntervalMs);
  const genesisHash = await connection.getGenesisHash();
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new Error(`RPC is not Solana Devnet (genesis hash ${genesisHash}).`);
  }

  const walletPath = process.env.ANCHOR_WALLET
    ?? path.join(homedir(), ".config/solana/id.json");
  const secretKey = JSON.parse(readFileSync(walletPath, "utf8")) as number[];
  const owner = Keypair.fromSecretKey(Uint8Array.from(secretKey));
  if (config.wallet !== owner.publicKey.toBase58()) {
    throw new Error("Configured wallet does not match ANCHOR_WALLET.");
  }
  return { connection, owner };
}

export async function openDevnetContext(
  requestIntervalMs = DEVNET_RPC_INTERVAL_MS,
): Promise<DevnetContext> {
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config, requestIntervalMs);
  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(owner),
    { commitment: "confirmed", preflightCommitment: "confirmed" },
  );
  const program = new anchor.Program<LiquidityVault>(idl as unknown as LiquidityVault, provider);
  if (!program.programId.equals(new PublicKey(config.programId))) {
    throw new Error("Anchor IDL Program ID does not match devnet-vault.json.");
  }
  const programAccount = await connection.getAccountInfo(program.programId);
  if (!programAccount?.executable) {
    throw new Error(`Week 13 program is not deployed: ${program.programId.toBase58()}`);
  }
  return { config, connection, owner, provider, program };
}

export async function loadRaydium(
  connection: Connection,
  owner: Keypair,
): Promise<Raydium> {
  return Raydium.load({
    owner,
    connection,
    cluster: "devnet",
    urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "confirmed",
  });
}

export async function getPoolSnapshot(
  connection: Connection,
  raydium: Raydium,
  config: Week13Config,
): Promise<PoolSnapshot> {
  const poolId = new PublicKey(config.raydium.pool);
  const poolAccount = await connection.getAccountInfo(poolId);
  if (
    !poolAccount
    || !poolAccount.owner.equals(new PublicKey(config.raydium.programId))
  ) {
    throw new Error("Configured pool is missing or is not owned by the Devnet CLMM program.");
  }
  const snapshot = await raydium.clmm.getSimplePoolInfo(poolId);
  if (
    snapshot.poolInfo.programId !== config.raydium.programId
    || snapshot.poolInfo.config.id !== config.raydium.ammConfig
    || snapshot.poolInfo.config.tickSpacing !== config.raydium.tickSpacing
    || snapshot.poolInfo.mintA.address !== config.tokens.primary.mint
    || snapshot.poolInfo.mintB.address !== config.tokens.secondary.mint
    || !snapshot.rpcData.vaultA.equals(new PublicKey(config.raydium.poolVault0))
    || !snapshot.rpcData.vaultB.equals(new PublicKey(config.raydium.poolVault1))
    || !snapshot.rpcData.liquidity.gt(new BN(0))
  ) {
    throw new Error("On-chain pool program, mints, config, or liquidity do not match the saved configuration.");
  }
  return snapshot;
}

export async function verifyMintsAndWalletAccounts(
  connection: Connection,
  owner: Keypair,
  config: Week13Config,
): Promise<void> {
  for (const token of [config.tokens.primary, config.tokens.secondary]) {
    const mint = await getMint(
      connection,
      new PublicKey(token.mint),
      "confirmed",
      TOKEN_PROGRAM_ID,
    );
    const walletAccount = await getAccount(
      connection,
      new PublicKey(token.walletTokenAccount),
      "confirmed",
      TOKEN_PROGRAM_ID,
    );
    if (
      mint.decimals !== token.decimals
      || !mint.mintAuthority?.equals(owner.publicKey)
      || !walletAccount.owner.equals(owner.publicKey)
      || !walletAccount.mint.equals(mint.address)
    ) {
      throw new Error(`${token.symbol} mint or wallet token account does not match the saved configuration.`);
    }
  }
}

export function deriveVaultAccounts(
  programId: PublicKey,
  primaryMint: PublicKey,
  secondaryMint: PublicKey,
  admin: PublicKey,
): DerivedVaultAccounts {
  const [vaultState] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), primaryMint.toBuffer()],
    programId,
  );
  const [vaultTokenAccount] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_tokens"), primaryMint.toBuffer()],
    programId,
  );
  const [secondaryVaultTokenAccount] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_tokens_b"), primaryMint.toBuffer()],
    programId,
  );
  const [shareMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("share_mint"), primaryMint.toBuffer()],
    programId,
  );
  const [userCard] = PublicKey.findProgramAddressSync(
    [Buffer.from("user_card"), vaultState.toBuffer(), admin.toBuffer()],
    programId,
  );
  const shareTokenAccount = getAssociatedTokenAddressSync(
    shareMint,
    admin,
    false,
    TOKEN_PROGRAM_ID,
  );
  const feeWallet = getAssociatedTokenAddressSync(
    primaryMint,
    admin,
    false,
    TOKEN_PROGRAM_ID,
  );
  if (primaryMint.equals(secondaryMint)) {
    throw new Error("Vault token mints must be different.");
  }
  return {
    vaultState: vaultState.toBase58(),
    vaultTokenAccount: vaultTokenAccount.toBase58(),
    secondaryVaultTokenAccount: secondaryVaultTokenAccount.toBase58(),
    shareMint: shareMint.toBase58(),
    userCard: userCard.toBase58(),
    shareTokenAccount: shareTokenAccount.toBase58(),
    feeWallet,
  };
}

export async function ensureAssociatedTokenAccount(
  ctx: DevnetContext,
  mint: PublicKey,
): Promise<{ address: PublicKey; signature?: string }> {
  const address = getAssociatedTokenAddressSync(
    mint,
    ctx.owner.publicKey,
    false,
    TOKEN_PROGRAM_ID,
  );
  if (await ctx.connection.getAccountInfo(address)) return { address };

  const transaction = new anchor.web3.Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      ctx.owner.publicKey,
      address,
      ctx.owner.publicKey,
      mint,
      TOKEN_PROGRAM_ID,
    ),
  );
  const signature = await ctx.provider.sendAndConfirm(transaction, [ctx.owner]);
  return { address, signature };
}

export async function estimateAccountRent(
  connection: Connection,
  accountSizes: number[],
): Promise<bigint> {
  const rents = await Promise.all(
    accountSizes.map((size) => connection.getMinimumBalanceForRentExemption(size)),
  );
  return rents.reduce((sum, lamports) => sum + BigInt(lamports), 0n);
}

export async function createTransaction(
  ctx: DevnetContext,
  instruction: anchor.web3.TransactionInstruction,
): Promise<string> {
  const transaction = new anchor.web3.Transaction().add(instruction);
  return ctx.provider.sendAndConfirm(transaction, [ctx.owner]);
}

export { PoolUtils, BN, TOKEN_PROGRAM_ID };
