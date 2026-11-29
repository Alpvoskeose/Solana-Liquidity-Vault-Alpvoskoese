import { existsSync, readFileSync } from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import { TickUtil } from "@raydium-io/raydium-sdk-v2";
import { DevnetContext, openDevnetContext, tokenAmountRaw, writeConfig } from "./common";
import { DEFAULT_POSITION_AMOUNT, derivePositionAccounts } from "./position-common";
import { prepareRebalanceStep, readRebalanceSnapshot, settleRebalanceStep } from "./rebalance-chain";
import { RebalanceJournal, requireCurrent, resumeRebalance, writeJournal } from "./rebalance-journal";

const journalPath = path.resolve(__dirname, "../.devnet-tmp/rebalance.json");
const usage = "Usage: yarn position:rebalance [--new] [primary-to-secondary|secondary-to-primary] [swapAmount] [positionAmount], or --resume / --abort";

function project(ctx: DevnetContext, journal: RebalanceJournal): void {
  if (!journal.confirmed.length) return;
  const { config } = ctx;
  const previous = JSON.stringify(config);
  const record = (kind: typeof config.operations[number]["kind"], signature: string) => {
    if (!config.operations.some((op) => op.kind === kind && op.signature === signature)) {
      config.operations.push({ kind, signature });
    }
  };
  for (const { effect, signature, before, snapshot } of journal.confirmed) {
    if (effect.stage === "close") {
      const saved = config.positions?.find((item) => item.nftMint === before.vault.position?.mint);
      if (saved) saved.closeSignature = signature;
      config.transactions.positionClose = signature;
      record("close-position", signature);
    } else if (effect.stage === "swap") {
      config.transactions.successfulSwap = signature;
      const output = journal.direction === "primary-to-secondary" ? "secondary" : "primary";
      config.swap = {
        amountIn: journal.amount, expectedAmountOut: effect.expectedOut, minimumAmountOut: effect.minimumOut,
        actualAmountOut: (BigInt(snapshot.vault[output]) - BigInt(before.vault[output])).toString(),
        poolPriceBefore: effect.priceBefore, innerRaydiumCpi: true,
        vaultPrimaryBefore: before.vault.primary, vaultSecondaryBefore: before.vault.secondary,
        vaultPrimaryAfter: snapshot.vault.primary, vaultSecondaryAfter: snapshot.vault.secondary,
      };
      record("swap", signature);
    } else if (snapshot.vault.position) {
      const position = snapshot.vault.position;
      const accounts = derivePositionAccounts(ctx, { positionNonce: snapshot.vault.nonce, positionActive: true },
        position.lower, position.upper);
      const { primary, secondary } = config.tokens;
      config.positions ??= [];
      let saved = config.positions.find((item) => item.nftMint === position.mint);
      if (!saved) {
        saved = {
          nftMint: position.mint, nftAccount: position.nftAccount, personalPosition: position.personal,
          protocolPosition: accounts.protocolPosition.toBase58(), metadataAccount: accounts.metadataAccount.toBase58(),
          tickArrayLower: accounts.tickArrayLower.toBase58(), tickArrayUpper: accounts.tickArrayUpper.toBase58(),
          tickLower: position.lower, tickUpper: position.upper, liquidity: position.liquidity,
          lowerPrice: TickUtil.tickToPrice(position.lower, primary.decimals, secondary.decimals).toString(),
          upperPrice: TickUtil.tickToPrice(position.upper, primary.decimals, secondary.decimals).toString(),
          openSignature: signature,
        };
        config.positions.push(saved);
      }
      config.position = { ...saved };
      config.transactions.positionOpen = signature;
      record("open-position", signature);
    }
  }
  if (!journal.snapshot.vault.position) config.position = null;
  const swap = journal.confirmed.find(({ effect }) => effect.stage === "swap");
  if (!journal.remaining.length && swap) record("rebalance", swap.signature);
  if (JSON.stringify(config) !== previous) writeConfig(config);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mode = args[0]?.startsWith("--") ? args.shift() : undefined;
  if ((mode && !["--new", "--resume", "--abort"].includes(mode))
    || args.length > 3 || ((mode === "--abort" || mode === "--resume") && args.length)
  ) throw new Error(usage);
  const saved = existsSync(journalPath)
    ? JSON.parse(readFileSync(journalPath, "utf8")) as RebalanceJournal : undefined;
  const continuing = mode === "--resume" || mode === "--abort";
  if (continuing && !saved) throw new Error("No rebalance journal exists.");
  if (!continuing && saved && (mode !== "--new" || (saved.remaining.length && !saved.aborted))) {
    throw new Error("Rebalance journal exists. Use --resume, or --new after completion or abort.");
  }

  const ctx = await openDevnetContext();
  if (!ctx.config.accounts) throw new Error("Initialize the Vault before rebalancing.");
  const identity = {
    vault: ctx.config.accounts.vaultState, program: ctx.program.programId.toBase58(), pool: ctx.config.raydium.pool,
  };
  if (saved && (saved.version !== 1 || saved.vault !== identity.vault
    || saved.program !== identity.program || saved.pool !== identity.pool
  )) throw new Error("Rebalance journal does not match the configured Vault.");

  let journal: RebalanceJournal;
  if (continuing && saved) {
    journal = saved;
  } else {
    const [direction = "primary-to-secondary", amountText = "0.25", positionAmount = DEFAULT_POSITION_AMOUNT] = args;
    if (direction !== "primary-to-secondary" && direction !== "secondary-to-primary") throw new Error(usage);
    const reverse = direction === "secondary-to-primary";
    const { primary, secondary } = ctx.config.tokens;
    const amount = tokenAmountRaw(amountText, reverse ? secondary.decimals : primary.decimals);
    if (amount === 0n || tokenAmountRaw(positionAmount, primary.decimals) === 0n) {
      throw new Error("Swap and position amounts must be positive.");
    }
    const snapshot = await readRebalanceSnapshot(ctx);
    if (snapshot.vault.paused || snapshot.vault.shares === "0") throw new Error("Vault is paused or empty.");
    journal = {
      version: 1, ...identity, direction, amount: amount.toString(), positionAmount, snapshot,
      remaining: snapshot.vault.position ? ["close", "swap", "open"] : ["swap", "open"], confirmed: [],
    };
    writeJournal(journalPath, journal);
  }

  if (mode === "--abort" && journal.remaining.length && !journal.aborted) {
    if (journal.pending) throw new Error("Resolve the pending transaction with --resume before aborting.");
    journal.aborted = true;
    writeJournal(journalPath, journal);
  }
  if (!journal.aborted && !journal.pending) {
    const current = await readRebalanceSnapshot(ctx, journal.snapshot.slot);
    if (isDeepStrictEqual(journal.snapshot.vault, current.vault)) {
      project(ctx, journal);
    } else if (journal.remaining.length) {
      requireCurrent(journal.snapshot.vault, current.vault);
    }
  }
  await resumeRebalance(journal, {
    read: (slot, closed) => readRebalanceSnapshot(ctx, slot, closed),
    prepare: (stage, before) => prepareRebalanceStep(ctx, journal, stage, before),
    settle: (pending, before) => settleRebalanceStep(ctx, pending, before),
    save: (progress) => {
      writeJournal(journalPath, progress);
      if (!progress.pending) project(ctx, progress);
    },
  });
  console.log(JSON.stringify({
    aborted: journal.aborted ?? false, steps: journal.confirmed,
    lastVerifiedPosition: journal.snapshot.vault.position,
  }, null, 2));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error("Week 13 rebalance failed:", error);
    process.exitCode = 1;
  });
}
