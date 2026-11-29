import { getAccount, getMint } from "@solana/spl-token";
import BN from "bn.js";
import {
  PublicKey,
  Transaction,
  VersionedTransactionResponse,
} from "@solana/web3.js";
import {
  DevnetContext,
  openDevnetContext,
  tokenAmountRaw,
  tokenAmountString,
  TOKEN_PROGRAM_ID,
  writeConfig,
} from "./common";
import {
  buildSwapInstruction,
  getValidatedPool,
} from "./position-common";

function transactionUsesProgram(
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

async function getConfirmedTransaction(
  ctx: DevnetContext,
  signature: string,
): Promise<VersionedTransactionResponse> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const transaction = await ctx.connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (transaction?.meta) return transaction;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Swap transaction was not confirmed within 30 seconds: ${signature}`);
}

export async function executeVaultSwap(
  ctx: DevnetContext,
  inputSecondary: boolean,
  amountText: string,
): Promise<string> {
  const { config, connection, owner, program } = ctx;
  if (!config.accounts) throw new Error("Run `yarn setup:devnet` before swapping.");
  const stateAddress = new PublicKey(config.accounts.vaultState);
  const state = await program.account.vaultState.fetch(stateAddress);
  if (state.positionActive) {
    throw new Error("Close the CLMM position before swapping the Vault balances.");
  }
  const balances = await Promise.all([
    getAccount(connection, new PublicKey(config.accounts.vaultTokenAccount)),
    getAccount(connection, new PublicKey(config.accounts.secondaryVaultTokenAccount)),
  ]);
  if (
    balances[0].amount !== BigInt(state.totalTokens.toString())
    || balances[1].amount !== BigInt(state.secondaryTotalTokens.toString())
  ) {
    throw new Error("Vault SPL balances do not match on-chain accounting.");
  }
  const inputBalance = inputSecondary ? balances[1].amount : balances[0].amount;
  const decimals = inputSecondary
    ? config.tokens.secondary.decimals
    : config.tokens.primary.decimals;
  const amountInRaw = tokenAmountRaw(amountText, decimals);
  if (amountInRaw === 0n) throw new Error("Swap input must be greater than zero.");
  if (amountInRaw > inputBalance) {
    throw new Error(
      `Requested ${amountInRaw} raw units, but the selected Vault account has ${inputBalance}.`,
    );
  }
  const shareSupplyBefore = (await getMint(
    connection,
    new PublicKey(config.accounts.shareMint),
    "confirmed",
    TOKEN_PROGRAM_ID,
  )).supply;
  const { instruction, expectedOut, minimumOut, remainingAccounts, priceBefore } =
    await buildSwapInstruction(ctx, inputSecondary, new BN(amountInRaw.toString()));
  const signature = await ctx.provider.sendAndConfirm(
    new Transaction().add(instruction),
    [owner],
  );
  const transaction = await getConfirmedTransaction(ctx, signature);
  const raydiumProgram = new PublicKey(config.raydium.programId);
  const innerCpi = transactionUsesProgram(transaction, raydiumProgram);
  if (transaction.meta?.err || !innerCpi) {
    throw new Error(`Swap failed or did not invoke Raydium CLMM through CPI: ${signature}`);
  }

  const [afterBalances, afterState, afterShares, afterPool] = await Promise.all([
    Promise.all([
      getAccount(connection, new PublicKey(config.accounts.vaultTokenAccount)),
      getAccount(connection, new PublicKey(config.accounts.secondaryVaultTokenAccount)),
    ]),
    program.account.vaultState.fetch(stateAddress),
    getMint(connection, new PublicKey(config.accounts.shareMint), "confirmed", TOKEN_PROGRAM_ID),
    getValidatedPool(ctx),
  ]);
  const inputIndex = inputSecondary ? 1 : 0;
  const outputIndex = inputSecondary ? 0 : 1;
  const actualInput = balances[inputIndex].amount - afterBalances[inputIndex].amount;
  const actualOutput = afterBalances[outputIndex].amount - balances[outputIndex].amount;
  const priceAfter = afterPool.pool.rpcData.currentPrice.toString();
  if (
    actualInput !== amountInRaw
    || actualOutput < BigInt(minimumOut.toString())
    || afterShares.supply !== shareSupplyBefore
    || afterBalances[0].amount !== BigInt(afterState.totalTokens.toString())
    || afterBalances[1].amount !== BigInt(afterState.secondaryTotalTokens.toString())
  ) {
    throw new Error("Post-swap balance, share-supply, or slippage checks failed.");
  }

  const inputSymbol = inputSecondary
    ? config.tokens.secondary.symbol
    : config.tokens.primary.symbol;
  const outputSymbol = inputSecondary
    ? config.tokens.primary.symbol
    : config.tokens.secondary.symbol;
  config.transactions.successfulSwap = signature;
  config.swap = {
    amountIn: amountInRaw.toString(),
    expectedAmountOut: expectedOut.toString(),
    minimumAmountOut: minimumOut.toString(),
    actualAmountOut: actualOutput.toString(),
    poolPriceBefore: priceBefore,
    poolPriceAfter: priceAfter,
    vaultPrimaryBefore: balances[0].amount.toString(),
    vaultSecondaryBefore: balances[1].amount.toString(),
    vaultPrimaryAfter: afterBalances[0].amount.toString(),
    vaultSecondaryAfter: afterBalances[1].amount.toString(),
    feeLamports: transaction.meta!.fee.toString(),
    innerRaydiumCpi: true,
  };
  config.operations.push({
    kind: "swap",
    signature,
    details: {
      input: `${tokenAmountString(amountInRaw, decimals)} ${inputSymbol}`,
      output: `${tokenAmountString(actualOutput, inputSecondary
        ? config.tokens.primary.decimals
        : config.tokens.secondary.decimals)} ${outputSymbol}`,
      expectedOutput: expectedOut.toString(),
      minimumOutput: minimumOut.toString(),
      priceBefore,
      priceAfter,
    },
  });
  config.sol ??= {};
  config.sol.afterSuccessfulSwap = tokenAmountString(
    BigInt(await connection.getBalance(owner.publicKey, "confirmed")),
    9,
  );
  writeConfig(config);
  console.log(JSON.stringify({
    signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    input: `${tokenAmountString(amountInRaw, decimals)} ${inputSymbol}`,
    expectedOutput: expectedOut.toString(),
    minimumOutput: minimumOut.toString(),
    actualOutput: tokenAmountString(actualOutput, inputSecondary
      ? config.tokens.primary.decimals
      : config.tokens.secondary.decimals),
    priceBefore,
    priceAfter,
    feeLamports: transaction.meta!.fee,
    innerRaydiumCpi: true,
    remainingAccounts: remainingAccounts.map((key) => key.toBase58()),
  }, null, 2));
  return signature;
}

async function main(): Promise<void> {
  const direction = process.argv[2] ?? "primary-to-secondary";
  if (direction !== "primary-to-secondary" && direction !== "secondary-to-primary") {
    throw new Error(
      "Usage: yarn swap:devnet <primary-to-secondary|secondary-to-primary> <amount>",
    );
  }
  const inputSecondary = direction === "secondary-to-primary";
  const defaultAmount = "0.25";
  const amountText = process.argv[3] ?? defaultAmount;
  await executeVaultSwap(await openDevnetContext(), inputSecondary, amountText);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 Vault swap failed:", error);
    process.exitCode = 1;
  });
}
