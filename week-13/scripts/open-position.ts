import * as anchor from "@coral-xyz/anchor";
import { getAccount } from "@solana/spl-token";
import { getMint, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { METADATA_PROGRAM_ID } from "@raydium-io/raydium-sdk-v2";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  DEFAULT_POSITION_AMOUNT,
  calculatePositionPlan,
  derivePositionAccounts,
  getValidatedPool,
  PersonalPositionLayout,
  PositionPlan,
  PositionAccountSet,
} from "./position-common";
import {
  MINT_SIZE,
  DevnetContext,
  openDevnetContext,
  TOKEN_ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
  PositionRecord,
  writeConfig,
} from "./common";

async function main(): Promise<void> {
  const amountText = process.argv[2] ?? DEFAULT_POSITION_AMOUNT;
  await openPosition(await openDevnetContext(), amountText);
}

export async function openPosition(
  ctx: DevnetContext,
  amountText = DEFAULT_POSITION_AMOUNT,
): Promise<void> {
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before opening a position.");
  const vaultStateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(vaultStateAddress);

  if (state.positionActive) {
    console.log(`Position already active; skipped: ${state.personalPosition.toBase58()}`);
    return;
  }
  if (state.paused) throw new Error("Vault is paused.");
  if (
    state.totalTokens.isZero()
    || state.totalShares.isZero()
    || (await getMint(
      connection,
      new PublicKey(config.accounts.shareMint),
      "confirmed",
      TOKEN_PROGRAM_ID,
    )).supply === 0n
  ) {
    throw new Error("Vault must have deposited primary assets and outstanding shares.");
  }

  const primaryVault = await getAccount(
    connection,
    new PublicKey(config.accounts.vaultTokenAccount),
  );
  const secondaryVault = await getAccount(
    connection,
    new PublicKey(config.accounts.secondaryVaultTokenAccount),
  );
  if (
    primaryVault.amount !== BigInt(state.totalTokens.toString())
    || secondaryVault.amount !== BigInt(state.secondaryTotalTokens.toString())
  ) {
    throw new Error("Vault SPL balances do not match on-chain accounting.");
  }

  const { pool } = await getValidatedPool(ctx);
  const plan: PositionPlan = calculatePositionPlan(ctx, pool, amountText);
  if (
    primaryVault.amount < BigInt(plan.amount0Max.toString())
    || secondaryVault.amount < BigInt(plan.amount1Max.toString())
  ) {
    throw new Error(
      `Insufficient two-sided Vault balance. Need at most ${plan.amount0Max.toString()} `
      + `primary and ${plan.amount1Max.toString()} secondary base units; `
      + `available ${primaryVault.amount} and ${secondaryVault.amount}. `
      + "Swap part of the primary balance to the secondary token before opening.",
    );
  }

  const accounts = derivePositionAccounts(
    ctx,
    state,
    plan.tickLower,
    plan.tickUpper,
  );
  for (const [label, address] of [
    ["lower tick array", accounts.tickArrayLower],
    ["upper tick array", accounts.tickArrayUpper],
  ] as const) {
    const account = await connection.getAccountInfo(address);
    if (!account || !account.owner.equals(accounts.raydiumProgram)) {
      throw new Error(`The Raydium ${label} is not initialized: ${address.toBase58()}`);
    }
  }
  if (await connection.getAccountInfo(accounts.positionNftMint)) {
    throw new Error("The deterministic position NFT mint PDA already exists; refusing to reuse it.");
  }

  const [mintRent, tokenRent, positionRent, walletLamports] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(MINT_SIZE),
    connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE),
    connection.getMinimumBalanceForRentExemption(281),
    connection.getBalance(owner.publicKey, "confirmed"),
  ]);
  const expectedRent = BigInt(mintRent + tokenRent + positionRent);
  const reserve = 10_000_000n;
  if (BigInt(walletLamports) < expectedRent + reserve) {
    throw new Error(
      `Insufficient Devnet SOL for position accounts: ${walletLamports} lamports available; `
      + `${expectedRent.toString()} rent plus ${reserve.toString()} lamports fee reserve required.`,
    );
  }

  console.log(JSON.stringify({
    currentPriceBPerA: pool.rpcData.currentPrice.toString(),
    tickRange: [plan.tickLower, plan.tickUpper],
    priceRangeBPerA: [plan.lowerPrice, plan.upperPrice],
    liquidity: plan.liquidity.toString(),
    maximumTokenAmounts: [plan.amount0Max.toString(), plan.amount1Max.toString()],
    estimatedRentLamports: expectedRent.toString(),
    ownerLamportsBefore: walletLamports,
    positionNftMint: accounts.positionNftMint.toBase58(),
  }, null, 2));

  const instruction = await buildOpenPositionInstruction(ctx, accounts, plan);
  const signature = await ctx.provider.sendAndConfirm(new Transaction().add(instruction));

  const [updated, positionInfo, nft] = await Promise.all([
    program.account.vaultState.fetch(vaultStateAddress),
    connection.getAccountInfo(accounts.personalPosition, "confirmed"),
    getAccount(connection, accounts.positionNftAccount, "confirmed", TOKEN_PROGRAM_ID),
  ]);
  if (
    !updated.positionActive
    || !updated.positionNftMint.equals(accounts.positionNftMint)
    || !updated.personalPosition.equals(accounts.personalPosition)
    || !positionInfo?.owner.equals(accounts.raydiumProgram)
    || !nft.owner.equals(vaultStateAddress)
    || !nft.mint.equals(accounts.positionNftMint)
    || nft.amount !== 1n
  ) {
    throw new Error("Confirmed open-position transaction failed on-chain account verification.");
  }
  const finalPosition = PersonalPositionLayout.decode(positionInfo.data);
  if (
    !finalPosition.poolId.equals(accounts.poolState)
    || !finalPosition.nftMint.equals(accounts.positionNftMint)
    || finalPosition.tickLower !== plan.tickLower
    || finalPosition.tickUpper !== plan.tickUpper
    || finalPosition.liquidity.isZero()
  ) {
    throw new Error("Personal-position state does not match the confirmed Vault operation.");
  }

  const positionRecord: PositionRecord = {
    nftMint: accounts.positionNftMint.toBase58(),
    nftAccount: accounts.positionNftAccount.toBase58(),
    personalPosition: accounts.personalPosition.toBase58(),
    protocolPosition: accounts.protocolPosition.toBase58(),
    metadataAccount: accounts.metadataAccount.toBase58(),
    tickArrayLower: accounts.tickArrayLower.toBase58(),
    tickArrayUpper: accounts.tickArrayUpper.toBase58(),
    tickLower: plan.tickLower,
    tickUpper: plan.tickUpper,
    lowerPrice: plan.lowerPrice,
    upperPrice: plan.upperPrice,
    liquidity: finalPosition.liquidity.toString(),
    openSignature: signature,
  };
  config.position = positionRecord;
  config.positions ??= [];
  config.positions.push({ ...positionRecord });
  config.transactions.positionOpen = signature;
  config.operations.push({
    kind: "open-position",
    signature,
    details: {
      liquidity: finalPosition.liquidity.toString(),
      tickLower: plan.tickLower,
      tickUpper: plan.tickUpper,
    },
  });
  writeConfig(config);

  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    position: config.position,
    primaryBalanceAfter: (await getAccount(connection, accounts.vaultTokenAccount)).amount.toString(),
    secondaryBalanceAfter: (await getAccount(connection, accounts.secondaryVaultTokenAccount)).amount.toString(),
    ownerLamportsAfter: await connection.getBalance(owner.publicKey, "confirmed"),
  }, null, 2));
}

export function buildOpenPositionInstruction(
  ctx: Pick<DevnetContext, "program">,
  accounts: PositionAccountSet,
  plan: Pick<PositionPlan, "tickLower" | "tickUpper" | "liquidity" | "amount0Max" | "amount1Max">,
) {
  return ctx.program.methods
    .openPosition(
      plan.tickLower,
      plan.tickUpper,
      plan.liquidity,
      plan.amount0Max,
      plan.amount1Max,
    )
    .accountsPartial({
      vaultState: accounts.vaultState,
      vaultTokenAccount: accounts.vaultTokenAccount,
      secondaryVaultTokenAccount: accounts.secondaryVaultTokenAccount,
      shareMint: accounts.shareMint,
      tokenMint: accounts.tokenMint,
      secondaryTokenMint: accounts.secondaryTokenMint,
      raydiumProgram: accounts.raydiumProgram,
      poolState: accounts.poolState,
      ammConfig: accounts.ammConfig,
      poolVault0: accounts.poolVault0,
      poolVault1: accounts.poolVault1,
      positionNftMint: accounts.positionNftMint,
      positionNftAccount: accounts.positionNftAccount,
      metadataAccount: accounts.metadataAccount,
      protocolPosition: accounts.protocolPosition,
      tickArrayLower: accounts.tickArrayLower,
      tickArrayUpper: accounts.tickArrayUpper,
      personalPosition: accounts.personalPosition,
      admin: accounts.admin,
      rent: anchor.web3.SYSVAR_RENT_PUBKEY,
      systemProgram: accounts.systemProgram,
      tokenProgram: accounts.tokenProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      metadataProgram: METADATA_PROGRAM_ID,
      tokenProgram2022: accounts.tokenProgram2022,
    })
    .instruction();
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 position opening failed:", error);
    process.exitCode = 1;
  });
}
