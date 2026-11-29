import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "fs";
import { dirname } from "path";
import { isDeepStrictEqual } from "util";

export type Stage = "close" | "swap" | "open";
export type Direction = "primary-to-secondary" | "secondary-to-primary";

export interface ChainPosition {
  mint: string;
  nftAccount: string;
  personal: string;
  lower: number;
  upper: number;
  liquidity: string;
}

export interface VaultSnapshot {
  primary: string;
  secondary: string;
  shares: string;
  nonce: string;
  paused: boolean;
  position: ChainPosition | null;
}

export interface Snapshot {
  slot: number;
  vault: VaultSnapshot;
}

export type FinalizedStep =
  | { slot: number; failed: true }
  | { slot: number; failed: false; postBalances: Pick<VaultSnapshot, "primary" | "secondary"> };

type ExpectedEffect =
  | { stage: "close" }
  | { stage: "swap"; minimumOut: string; expectedOut: string; priceBefore: string }
  | { stage: "open"; position: ChainPosition };

export interface Pending {
  effect: ExpectedEffect;
  signature: string;
  wire: string;
  lastValidBlockHeight: number;
}

export interface RebalanceJournal {
  version: 1;
  vault: string;
  program: string;
  pool: string;
  direction: Direction;
  amount: string;
  positionAmount: string;
  snapshot: Snapshot;
  remaining: Stage[];
  confirmed: Array<{ effect: ExpectedEffect; signature: string; before: Snapshot; snapshot: Snapshot }>;
  pending?: Pending;
  aborted?: true;
}

export interface RebalanceIO {
  read: (minSlot: number, closed?: ChainPosition) => Promise<Snapshot>;
  prepare: (stage: Stage, before: Snapshot) => Promise<Pending>;
  settle: (pending: Pending, before: Snapshot) => Promise<FinalizedStep>;
  save: (journal: RebalanceJournal) => void;
}

export function writeJournal(path: string, journal: RebalanceJournal): void {
  const temporary = `${path}.tmp`;
  const file = openSync(temporary, "w", 0o600);
  try {
    writeFileSync(file, `${JSON.stringify(journal, null, 2)}\n`);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export function requireCurrent(expected: VaultSnapshot, actual: VaultSnapshot): void {
  if (!isDeepStrictEqual(expected, actual)) {
    throw new Error("Finalized Vault state changed outside the rebalance journal. Inspect it before continuing.");
  }
}

function verifyEffect(journal: RebalanceJournal, effect: ExpectedEffect, after: VaultSnapshot): void {
  const before = journal.snapshot.vault;
  const primaryDelta = BigInt(after.primary) - BigInt(before.primary);
  const secondaryDelta = BigInt(after.secondary) - BigInt(before.secondary);
  const nonceChanged = before.nonce !== after.nonce;
  let matches = before.shares === after.shares && before.paused === after.paused;
  switch (effect.stage) {
    case "close":
      matches &&= before.position !== null && after.position === null && !nonceChanged
        && primaryDelta >= 0n && secondaryDelta >= 0n;
      break;
    case "swap": {
      const reverse = journal.direction === "secondary-to-primary";
      const input = reverse ? secondaryDelta : primaryDelta;
      const output = reverse ? primaryDelta : secondaryDelta;
      matches &&= before.position === null && after.position === null && !nonceChanged
        && input === -BigInt(journal.amount) && output >= BigInt(effect.minimumOut);
      break;
    }
    case "open":
      matches &&= before.position === null && isDeepStrictEqual(after.position, effect.position)
        && BigInt(after.nonce) === BigInt(before.nonce) + 1n
        && primaryDelta <= 0n && secondaryDelta <= 0n;
      break;
  }
  if (!matches) throw new Error(`Finalized Vault state does not match the signed ${effect.stage} step.`);
}

export async function resumeRebalance(journal: RebalanceJournal, io: RebalanceIO): Promise<void> {
  while (journal.remaining.length > 0 && !journal.aborted) {
    const stage = journal.remaining[0];
    if (!journal.pending) {
      const current = await io.read(journal.snapshot.slot);
      requireCurrent(journal.snapshot.vault, current.vault);
      journal.pending = await io.prepare(stage, current);
      io.save(journal);
    }
    const pending = journal.pending;
    if (pending.effect.stage !== stage) throw new Error("Pending journal step is out of order.");
    const result = await io.settle(pending, journal.snapshot);
    const closed = stage === "close" && !result.failed ? journal.snapshot.vault.position : null;
    const after = await io.read(Math.max(result.slot, journal.snapshot.slot), closed ?? undefined);
    if (result.failed) {
      requireCurrent(journal.snapshot.vault, after.vault);
      delete journal.pending;
      io.save(journal);
      throw new Error(`Finalized ${stage} failed (${pending.signature}). Resume to quote the step again.`);
    }
    if (after.vault.primary !== result.postBalances.primary || after.vault.secondary !== result.postBalances.secondary) {
      throw new Error("Finalized Vault balances differ from the signed transaction's post-token balances.");
    }
    verifyEffect(journal, pending.effect, after.vault);
    journal.confirmed.push({ effect: pending.effect, signature: pending.signature, before: journal.snapshot, snapshot: after });
    journal.snapshot = after;
    journal.remaining.shift();
    delete journal.pending;
    io.save(journal);
  }
}
