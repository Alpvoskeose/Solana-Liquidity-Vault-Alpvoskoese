import { utils } from "@coral-xyz/anchor";
import { unpackAccount, unpackMint } from "@solana/spl-token";
import {
  AccountInfo,
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import BN from "bn.js";
import { buildClosePositionInstruction } from "./close-position";
import { DevnetContext, TOKEN_PROGRAM_ID } from "./common";
import { buildOpenPositionInstruction } from "./open-position";
import {
  buildSwapInstruction,
  calculatePositionPlan,
  derivePositionAccounts,
  getPositionAmounts,
  getValidatedPool,
  PersonalPositionLayout,
} from "./position-common";
import {
  ChainPosition,
  FinalizedStep,
  Pending,
  RebalanceJournal,
  requireCurrent,
  Snapshot,
  Stage,
  VaultSnapshot,
} from "./rebalance-journal";

export async function readRebalanceSnapshot(
  ctx: DevnetContext,
  minContextSlot = 0,
  closed?: ChainPosition,
): Promise<Snapshot> {
  const { config, connection, program, owner } = ctx;
  if (!config.accounts) throw new Error("Initialize the Vault before rebalancing.");
  const keys = [
    config.accounts.vaultState, config.accounts.vaultTokenAccount,
    config.accounts.secondaryVaultTokenAccount, config.accounts.shareMint,
  ].map((key) => new PublicKey(key));
  const [vaultKey, primaryKey, secondaryKey, sharesKey] = keys;
  const decode = ([vaultInfo, primaryInfo, secondaryInfo, shareInfo]: Array<AccountInfo<Buffer> | null>) => {
    if (!vaultInfo?.owner.equals(program.programId)) throw new Error("Invalid VaultState owner.");
    const state = program.coder.accounts.decode("vaultState", vaultInfo.data) as
      Awaited<ReturnType<typeof program.account.vaultState.fetch>>;
    const primary = unpackAccount(primaryKey, primaryInfo, TOKEN_PROGRAM_ID);
    const secondary = unpackAccount(secondaryKey, secondaryInfo, TOKEN_PROGRAM_ID);
    const shares = unpackMint(sharesKey, shareInfo, TOKEN_PROGRAM_ID);
    if (
      !state.admin.equals(owner.publicKey) || !state.raydiumPool.equals(new PublicKey(config.raydium.pool))
      || !state.vaultTokenAccount.equals(primaryKey) || !state.secondaryVaultTokenAccount.equals(secondaryKey)
      || !state.shareMint.equals(sharesKey) || !shares.mintAuthority?.equals(vaultKey)
      || !primary.owner.equals(vaultKey) || !secondary.owner.equals(vaultKey)
      || !primary.mint.equals(state.tokenMint) || !secondary.mint.equals(state.secondaryTokenMint)
      || !state.tokenMint.equals(new PublicKey(config.tokens.primary.mint))
      || !state.secondaryTokenMint.equals(new PublicKey(config.tokens.secondary.mint))
      || primary.amount.toString() !== state.totalTokens.toString()
      || secondary.amount.toString() !== state.secondaryTotalTokens.toString()
      || shares.supply.toString() !== state.totalShares.toString()
    ) throw new Error("Finalized Vault accounts, balances or share supply are inconsistent.");

    if (!state.positionActive && (
      !state.positionNftMint.equals(PublicKey.default) || !state.positionNftAccount.equals(PublicKey.default)
      || !state.personalPosition.equals(PublicKey.default) || !state.positionLiquidity.isZero()
      || state.positionTickLower !== 0 || state.positionTickUpper !== 0
    )) throw new Error("Inactive Vault contains active position data.");

    const vault: VaultSnapshot = {
      primary: primary.amount.toString(),
      secondary: secondary.amount.toString(),
      shares: shares.supply.toString(),
      nonce: state.positionNonce.toString(),
      paused: state.paused,
      position: state.positionActive ? {
        mint: state.positionNftMint.toBase58(), nftAccount: state.positionNftAccount.toBase58(),
        personal: state.personalPosition.toBase58(), lower: state.positionTickLower,
        upper: state.positionTickUpper, liquidity: state.positionLiquidity.toString(),
      } : null,
    };
    return vault;
  };

  const first = await connection.getMultipleAccountsInfoAndContext(keys, { commitment: "finalized", minContextSlot });
  const vault = decode(first.value);
  const position = vault.position ?? closed;
  if (!position) return { slot: first.context.slot, vault };
  const extra = [position.nftAccount, position.personal, position.mint].map((key) => new PublicKey(key));
  const second = await connection.getMultipleAccountsInfoAndContext([...keys, ...extra], {
    commitment: "finalized", minContextSlot: first.context.slot,
  });
  requireCurrent(vault, decode(second.value));
  const [nftInfo, personalInfo, mintInfo] = second.value.slice(keys.length);
  if (closed && (vault.position || nftInfo || personalInfo
    || (mintInfo && unpackMint(extra[2], mintInfo, TOKEN_PROGRAM_ID).supply !== 0n)
  )) throw new Error("Closed position accounts are still live.");

  if (vault.position) {
    const accounts = derivePositionAccounts(ctx, { positionNonce: vault.nonce, positionActive: true },
      position.lower, position.upper);
    if (!accounts.positionNftMint.equals(extra[2]) || !accounts.positionNftAccount.equals(extra[0])
      || !accounts.personalPosition.equals(extra[1]) || !personalInfo?.owner.equals(accounts.raydiumProgram)
    ) throw new Error("Active CLMM position addresses or owner are inconsistent.");
    const nft = unpackAccount(extra[0], nftInfo, TOKEN_PROGRAM_ID);
    const mint = unpackMint(extra[2], mintInfo, TOKEN_PROGRAM_ID);
    const personal = PersonalPositionLayout.decode(personalInfo.data);
    if (!nft.owner.equals(vaultKey) || !nft.mint.equals(extra[2]) || nft.amount !== 1n
      || mint.supply !== 1n || mint.decimals !== 0 || !personal.nftMint.equals(extra[2])
      || !personal.poolId.equals(accounts.poolState) || personal.tickLower !== position.lower
      || personal.tickUpper !== position.upper || personal.liquidity.isZero()
      || personal.liquidity.toString() !== position.liquidity
    ) throw new Error("Active CLMM NFT, ticks or liquidity do not match VaultState.");
  }
  return { slot: second.context.slot, vault };
}

export async function prepareRebalanceStep(
  ctx: DevnetContext, journal: RebalanceJournal, stage: Stage, before: Snapshot,
): Promise<Pending> {
  const position = before.vault.position;
  const nonce = { positionNonce: before.vault.nonce, positionActive: position !== null };
  let instruction: TransactionInstruction;
  let effect: Pending["effect"];
  switch (stage) {
    case "close": {
      if (!position) throw new Error("No active position to close.");
      const { pool } = await getValidatedPool(ctx);
      const amounts = await getPositionAmounts(ctx, pool, new BN(position.liquidity), position.lower, position.upper);
      const amountsAvailable = journal.direction === "secondary-to-primary"
        ? BigInt(before.vault.secondary) + BigInt(amounts.minimumB.toString())
        : BigInt(before.vault.primary) + BigInt(amounts.minimumA.toString());
      if (BigInt(journal.amount) > amountsAvailable) {
        throw new Error("Swap input exceeds the balance available after the quoted close.");
      }
      const accounts = derivePositionAccounts(ctx, nonce, position.lower, position.upper);
      instruction = await buildClosePositionInstruction(ctx, accounts, amounts.minimumA, amounts.minimumB);
      effect = { stage };
      break;
    }
    case "swap": {
      const reverse = journal.direction === "secondary-to-primary";
      if (BigInt(journal.amount) > BigInt(reverse ? before.vault.secondary : before.vault.primary)) {
        throw new Error("Insufficient finalized balance for the intended swap.");
      }
      const quote = await buildSwapInstruction(ctx, reverse, new BN(journal.amount));
      instruction = quote.instruction;
      effect = {
        stage, minimumOut: quote.minimumOut.toString(), expectedOut: quote.expectedOut.toString(),
        priceBefore: quote.priceBefore,
      };
      break;
    }
    case "open": {
      const { pool } = await getValidatedPool(ctx);
      const plan = calculatePositionPlan(ctx, pool, journal.positionAmount);
      if (BigInt(before.vault.primary) < BigInt(plan.amount0Max.toString())
        || BigInt(before.vault.secondary) < BigInt(plan.amount1Max.toString())
      ) throw new Error("Insufficient finalized two-sided balance for the intended position.");
      const accounts = derivePositionAccounts(ctx, nonce, plan.tickLower, plan.tickUpper);
      instruction = await buildOpenPositionInstruction(ctx, accounts, plan);
      effect = { stage, position: {
        mint: accounts.positionNftMint.toBase58(), nftAccount: accounts.positionNftAccount.toBase58(),
        personal: accounts.personalPosition.toBase58(), lower: plan.tickLower,
        upper: plan.tickUpper, liquidity: plan.liquidity.toString(),
      } };
      break;
    }
  }

  const block = await ctx.connection.getLatestBlockhash({ commitment: "confirmed", minContextSlot: before.slot });
  const tx = new Transaction({ ...block, feePayer: ctx.owner.publicKey })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), instruction);
  // Simulate before journaling to catch deterministic failures with no outstanding signature.
  const simulated = await ctx.connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
    commitment: "confirmed", minContextSlot: before.slot,
  });
  if (simulated.value.err) {
    throw new Error(`${stage} simulation failed: ${JSON.stringify(simulated.value.err)}\n${simulated.value.logs?.join("\n")}`);
  }
  tx.sign(ctx.owner);
  return {
    effect,
    signature: utils.bytes.bs58.encode(tx.signature!),
    wire: tx.serialize().toString("base64"),
    lastValidBlockHeight: block.lastValidBlockHeight,
  };
}

export async function settleRebalanceStep(
  ctx: DevnetContext, pending: Pending, before: Snapshot,
): Promise<FinalizedStep> {
  const { connection, config, owner } = ctx;
  if (!config.accounts) throw new Error("Vault accounts are missing.");
  const bytes = Buffer.from(pending.wire, "base64");
  const tx = Transaction.from(bytes);
  if (!tx.signature || utils.bytes.bs58.encode(tx.signature) !== pending.signature
    || !tx.verifySignatures() || !tx.feePayer?.equals(owner.publicKey)
  ) throw new Error("Journal contains an invalid signed transaction.");
  const checkStatus = async () => (await connection.getSignatureStatuses(
    [pending.signature], { searchTransactionHistory: true },
  )).value[0];

  let status = await checkStatus();
  if (!status) {
    const current = await readRebalanceSnapshot(ctx, before.slot);
    requireCurrent(before.vault, current.vault);
    const blockHeight = await connection.getBlockHeight({ commitment: "confirmed", minContextSlot: current.slot });
    if (blockHeight > pending.lastValidBlockHeight) {
      throw new Error(`Signature ${pending.signature} expired without a known outcome. Journal retained for manual reconciliation.`);
    }
    const sent = await connection.sendRawTransaction(bytes, {
      minContextSlot: current.slot, preflightCommitment: "confirmed", maxRetries: 2,
    });
    if (sent !== pending.signature) throw new Error("RPC returned a different transaction signature.");
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (status?.confirmationStatus === "finalized") {
      if (status.err) return { slot: status.slot, failed: true };
      const chainTx = await connection.getTransaction(pending.signature, {
        commitment: "finalized", maxSupportedTransactionVersion: 0,
      });
      const keys = chainTx?.transaction.message.staticAccountKeys;
      if (!chainTx?.meta || chainTx.meta.err || !chainTx.meta.innerInstructions?.some((group) =>
        group.instructions.some((ix) => keys?.[ix.programIdIndex]?.toBase58() === config.raydium.programId),
      )) throw new Error(`Finalized ${pending.signature}: Raydium CPI evidence is missing or unavailable.`);
      const { meta } = chainTx;
      const reconcileBalance = (address: string, expected: string): string => {
        const index = keys?.findIndex((key) => key.toBase58() === address);
        const entry = (balances: typeof meta.preTokenBalances) =>
          balances?.find((balance) => balance.accountIndex === index)?.uiTokenAmount.amount;
        const pre = entry(meta.preTokenBalances);
        const post = entry(meta.postTokenBalances);
        if (pre !== expected || post === undefined) {
          throw new Error(`Finalized ${pending.signature} has unexpected token balance evidence for ${address}.`);
        }
        return post;
      };
      return {
        slot: chainTx.slot, failed: false,
        postBalances: {
          primary: reconcileBalance(config.accounts.vaultTokenAccount, before.vault.primary),
          secondary: reconcileBalance(config.accounts.secondaryVaultTokenAccount, before.vault.secondary),
        },
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    status = await checkStatus();
  }
  throw new Error(`Finalization pending for ${pending.signature}. Run position:rebalance --resume.`);
}
