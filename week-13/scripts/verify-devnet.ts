import { getAccount, getMint } from "@solana/spl-token";
import { PublicKey, VersionedTransactionResponse } from "@solana/web3.js";
import { connectDevnet, openDevnetContext, readConfig, tokenAmountString, TOKEN_PROGRAM_ID } from "./common";
import {
  derivePositionAccounts,
  getValidatedPool,
  PersonalPositionLayout,
} from "./position-common";

function usesProgram(
  transaction: VersionedTransactionResponse,
  programId: PublicKey,
): boolean {
  const keys = transaction.transaction.message.getAccountKeys().staticAccountKeys;
  return (transaction.meta?.innerInstructions ?? []).some((group) =>
    group.instructions.some((instruction) =>
      keys[instruction.programIdIndex]?.equals(programId),
    ),
  );
}

function topLevelUsesProgram(
  transaction: VersionedTransactionResponse,
  programId: PublicKey,
): boolean {
  const message = transaction.transaction.message;
  const keys = message.getAccountKeys().staticAccountKeys;
  return message.compiledInstructions.some((instruction) =>
    keys[instruction.programIdIndex]?.equals(programId),
  );
}

async function main(): Promise<void> {
  const rpcRequestIntervalMs = 1_000;
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config, rpcRequestIntervalMs);
  const pool = await getValidatedPool({
    config,
    connection,
    owner,
  });
  const walletBalances = await Promise.all([
    getAccount(connection, new PublicKey(config.tokens.primary.walletTokenAccount)),
    getAccount(connection, new PublicKey(config.tokens.secondary.walletTokenAccount)),
  ]);
  const result: Record<string, unknown> = {
    cluster: config.cluster,
    wallet: owner.publicKey.toBase58(),
    solLamports: await connection.getBalance(owner.publicKey, "confirmed"),
    tokenBalances: {
      primary: walletBalances[0].amount.toString(),
      secondary: walletBalances[1].amount.toString(),
    },
    pool: {
      id: config.raydium.pool,
      programId: config.raydium.programId,
      mintA: pool.pool.poolInfo.mintA.address,
      mintB: pool.pool.poolInfo.mintB.address,
      priceBPerA: pool.pool.rpcData.currentPrice.toString(),
      liquidity: pool.pool.rpcData.liquidity.toString(),
    },
  };
  if (!config.accounts) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const ctx = await openDevnetContext(rpcRequestIntervalMs);
  const vaultStateAddress = new PublicKey(config.accounts.vaultState);
  const [vault, primary, secondary, shares] = await Promise.all([
    ctx.program.account.vaultState.fetch(vaultStateAddress),
    getAccount(connection, new PublicKey(config.accounts.vaultTokenAccount)),
    getAccount(connection, new PublicKey(config.accounts.secondaryVaultTokenAccount)),
    getMint(connection, new PublicKey(config.accounts.shareMint), "confirmed", TOKEN_PROGRAM_ID),
  ]);
  if (
    primary.amount !== BigInt(vault.totalTokens.toString())
    || secondary.amount !== BigInt(vault.secondaryTotalTokens.toString())
    || shares.supply !== BigInt(vault.totalShares.toString())
  ) {
    throw new Error("Vault state, SPL balances, and share supply are inconsistent.");
  }
  result.vault = {
    state: vaultStateAddress.toBase58(),
    primaryTokenAccount: config.accounts.vaultTokenAccount,
    secondaryTokenAccount: config.accounts.secondaryVaultTokenAccount,
    primaryBalance: tokenAmountString(primary.amount, config.tokens.primary.decimals),
    secondaryBalance: tokenAmountString(secondary.amount, config.tokens.secondary.decimals),
    shareMint: config.accounts.shareMint,
    shareSupply: shares.supply.toString(),
    activePosition: vault.positionActive,
  };
  if (config.positions?.length) {
    result.positionHistory = config.positions.map((position) => ({
      nftMint: position.nftMint,
      nftAccount: position.nftAccount,
      personalPosition: position.personalPosition,
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity,
      openSignature: position.openSignature,
      openExplorer: position.openSignature
        ? `https://explorer.solana.com/tx/${position.openSignature}?cluster=devnet`
        : undefined,
      collectFeesSignatures: position.collectFeesSignatures ?? [],
      closeSignature: position.closeSignature,
      closeExplorer: position.closeSignature
        ? `https://explorer.solana.com/tx/${position.closeSignature}?cluster=devnet`
        : undefined,
    }));
  }

  if (vault.positionActive) {
    if (!config.position) {
      throw new Error("Vault has an active position but devnet-vault.json has no position record.");
    }
    const accounts = derivePositionAccounts(
      ctx,
      vault,
      vault.positionTickLower,
      vault.positionTickUpper,
    );
    if (
      accounts.positionNftMint.toBase58() !== config.position.nftMint
      || accounts.personalPosition.toBase58() !== config.position.personalPosition
      || accounts.positionNftAccount.toBase58() !== config.position.nftAccount
    ) {
      throw new Error("Saved position addresses differ from the Vault's deterministic PDAs.");
    }
    const [nft, positionInfo] = await Promise.all([
      getAccount(connection, accounts.positionNftAccount),
      connection.getAccountInfo(accounts.personalPosition, "confirmed"),
    ]);
    if (
      !nft.owner.equals(vaultStateAddress)
      || !nft.mint.equals(accounts.positionNftMint)
      || nft.amount !== 1n
      || !positionInfo?.owner.equals(accounts.raydiumProgram)
    ) {
      throw new Error("Position NFT ownership or Raydium personal-position account is invalid.");
    }
    const position = PersonalPositionLayout.decode(positionInfo.data);
    if (
      !position.poolId.equals(accounts.poolState)
      || !position.nftMint.equals(accounts.positionNftMint)
      || position.tickLower !== vault.positionTickLower
      || position.tickUpper !== vault.positionTickUpper
      || position.liquidity.toString() !== vault.positionLiquidity.toString()
      || position.liquidity.isZero()
    ) {
      throw new Error("Raydium personal-position state differs from the Vault's stored position.");
    }
    result.position = {
      nftMint: accounts.positionNftMint.toBase58(),
      nftAccount: accounts.positionNftAccount.toBase58(),
      personalPosition: accounts.personalPosition.toBase58(),
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity.toString(),
      explorer: `https://explorer.solana.com/address/${accounts.personalPosition.toBase58()}?cluster=devnet`,
    };
  } else if (config.position) {
    throw new Error("The Vault has no active position but the saved position record is still present.");
  }

  const raydiumProgram = new PublicKey(config.raydium.programId);
  const operationChecks = [];
  for (const operation of config.operations) {
    const transaction = await connection.getTransaction(operation.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!transaction?.meta || transaction.meta.err) {
      throw new Error(`Recorded ${operation.kind} transaction is missing or failed: ${operation.signature}`);
    }
    const hasRaydiumCpi = usesProgram(transaction, raydiumProgram);
    const hasTopLevelRaydium = topLevelUsesProgram(transaction, raydiumProgram);
    if (
      [
        "open-position",
        "collect-fees",
        "close-position",
        "swap",
        "rebalance",
        "return-to-single-asset",
      ].includes(operation.kind)
      && !hasRaydiumCpi
    ) {
      throw new Error(`Recorded ${operation.kind} transaction has no Raydium CPI trace.`);
    }
    if (
      operation.kind === "external-swap"
      && (
        !hasTopLevelRaydium
        || !config.externalTraderAddress
        || !transaction.transaction.message
          .getAccountKeys().staticAccountKeys[0]
          ?.equals(new PublicKey(config.externalTraderAddress))
      )
    ) {
      throw new Error(`Recorded external swap is not signed by the separate trader directly to Raydium: ${operation.signature}`);
    }
    operationChecks.push({
      kind: operation.kind,
      signature: operation.signature,
      explorer: `https://explorer.solana.com/tx/${operation.signature}?cluster=devnet`,
      feeLamports: transaction.meta.fee,
      innerRaydiumCpi: hasRaydiumCpi,
      topLevelRaydiumInstruction: hasTopLevelRaydium,
      ...(operation.kind === "external-swap"
        ? { trader: config.externalTraderAddress }
        : {}),
    });
  }
  result.operations = operationChecks;
  if (config.sol?.final) result.finalSol = config.sol.final;
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error("Week 13 Devnet verification failed:", error);
  process.exitCode = 1;
});
