import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { assert } from "chai";
import {
  FinalizedStep, Pending, RebalanceIO, RebalanceJournal, Snapshot, resumeRebalance, writeJournal,
} from "../scripts/rebalance-journal";
import { tokenAmountRaw } from "../scripts/common";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const position = { mint: "mint", nftAccount: "nft", personal: "position", lower: -60, upper: 60, liquidity: "100" };

function setup(directory: string) {
  const path = join(directory, "journal.json");
  const initial: Snapshot = {
    slot: 1, vault: { primary: "1000", secondary: "10", shares: "800", nonce: "1", paused: false, position },
  };
  const journal: RebalanceJournal = {
    version: 1, vault: "vault", program: "program", pool: "pool", direction: "primary-to-secondary",
    amount: "100", positionAmount: "0.2", snapshot: initial, remaining: ["close", "swap", "open"], confirmed: [],
  };
  writeJournal(path, journal);
  const chain = {
    snapshot: copy(initial),
    landed: new Map<string, FinalizedStep>(),
    signed: [] as string[],
    submitted: [] as string[],
    stopBeforeSend: false,
    stopAfterSend: false,
    failNext: false,
    wrongSwapDelta: false,
  };
  const io: RebalanceIO = {
    read: async (slot) => {
      assert.isAtLeast(chain.snapshot.slot, slot);
      return copy(chain.snapshot);
    },
    prepare: async (stage) => {
      const signature = `${stage}-${chain.signed.length}`;
      chain.signed.push(signature);
      const effect: Pending["effect"] = stage === "close" ? { stage }
        : stage === "swap" ? { stage, minimumOut: "85", expectedOut: "90", priceBefore: "1" }
        : { stage, position: { ...position, mint: "next", personal: "next-position", nftAccount: "next-nft" } };
      return { signature, effect, wire: signature, lastValidBlockHeight: 100 };
    },
    settle: async (pending) => {
      const saved = load();
      assert.deepEqual(saved.pending, pending, "signed bytes must be durable before a send");
      const previous = chain.landed.get(pending.signature);
      if (previous) return previous;
      if (chain.stopBeforeSend) throw new Error("interrupted before send");
      chain.submitted.push(pending.wire);
      const slot = ++chain.snapshot.slot;
      if (!chain.failNext) {
        const vault = chain.snapshot.vault;
        switch (pending.effect.stage) {
          case "close":
            Object.assign(vault, { position: null, primary: "1200", secondary: "20" });
            break;
          case "swap":
            Object.assign(vault, { primary: "1100", secondary: chain.wrongSwapDelta ? "90" : "110" });
            break;
          case "open":
            Object.assign(vault, { primary: "1050", secondary: "60", nonce: "2", position: pending.effect.position });
            break;
        }
      }
      const { primary, secondary } = chain.snapshot.vault;
      const result: FinalizedStep = chain.failNext ? { slot, failed: true }
        : { slot, failed: false, postBalances: { primary, secondary } };
      chain.landed.set(pending.signature, result);
      if (chain.stopAfterSend) throw new Error("interrupted after send");
      return result;
    },
    save: (value) => writeJournal(path, value),
  };
  function load(): RebalanceJournal {
    return JSON.parse(readFileSync(path, "utf8")) as RebalanceJournal;
  }
  return { chain, load, io };
}

async function rejects(action: Promise<unknown>, message: string) {
  await action.then(
    () => assert.fail(`expected rejection containing ${message}`),
    (error: Error) => assert.include(error.message, message),
  );
}

describe("Week 13 recovery — mocked RPC and transitions, real journal writes", () => {
  let directory: string;
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "vault-rebalance-test-")); });
  afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

  it("persists intent before sending and resumes using the same signed wire", async () => {
    const { chain, load, io } = setup(directory);
    chain.stopBeforeSend = true;
    await rejects(resumeRebalance(load(), io), "before send");
    assert.deepEqual(chain.signed, ["close-0"]);
    assert.isEmpty(chain.submitted);
    chain.stopBeforeSend = false;
    chain.stopAfterSend = true;
    await rejects(resumeRebalance(load(), io), "after send");
    assert.deepEqual(chain.signed, ["close-0"]);
    assert.deepEqual(chain.submitted, ["close-0"]);
    chain.stopAfterSend = false;
    await resumeRebalance(load(), io);
    await resumeRebalance(load(), io);
    assert.deepEqual(chain.submitted, ["close-0", "swap-1", "open-2"]);
    assert.deepEqual(load().confirmed.map((record) => record.effect.stage), ["close", "swap", "open"]);
    assert.isEmpty(load().remaining);
  });

  it("stops before signing after a finalized balance, pause or nonce change", async () => {
    const { chain, load, io } = setup(directory);
    const original = copy(chain.snapshot.vault);
    for (const change of [{ primary: "1001" }, { shares: "799" }, { paused: true }, { nonce: "2" }]) {
      chain.snapshot.vault = { ...original, ...change };
      await rejects(resumeRebalance(load(), io), "outside the rebalance journal");
      assert.isEmpty(chain.signed);
      assert.isEmpty(chain.submitted);
    }
  });

  it("rebuilds only a finalized failed step with a matching rollback snapshot", async () => {
    const { chain, load, io } = setup(directory);
    chain.failNext = true;
    await rejects(resumeRebalance(load(), io), "Finalized close failed");
    assert.isUndefined(load().pending);
    assert.lengthOf(load().confirmed, 0);
    chain.failNext = false;
    await resumeRebalance(load(), io);
    assert.deepEqual(chain.submitted, ["close-0", "close-1", "swap-2", "open-3"]);
  });

  it("preserves an ambiguous journal across repeated RPC timeouts", async () => {
    const { chain, load, io } = setup(directory);
    const ambiguous = { ...io, settle: async () => { throw new Error("RPC outcome unavailable"); } };
    await rejects(resumeRebalance(load(), ambiguous), "unavailable");
    const pending = load().pending;
    await rejects(resumeRebalance(load(), ambiguous), "unavailable");
    assert.deepEqual(load().pending, pending);
    assert.deepEqual(chain.signed, ["close-0"]);
    assert.isEmpty(chain.submitted);
  });

  it("refuses finalized success with inconsistent swap deltas and never signs open", async () => {
    const { chain, load, io } = setup(directory);
    chain.wrongSwapDelta = true;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await rejects(resumeRebalance(load(), io), "does not match the signed swap");
      assert.equal(load().pending?.signature, "swap-1");
      assert.deepEqual(chain.submitted, ["close-0", "swap-1"]);
    }
  });

  it("stops when a later transaction changes balances after the finalized step", async () => {
    const { chain, load, io } = setup(directory);
    const changed = {
      ...io,
      settle: async (pending: Pending, before: Snapshot) => {
        const receipt = await io.settle(pending, before);
        chain.snapshot.vault.primary = "1201";
        return receipt;
      },
    };
    await rejects(resumeRebalance(load(), changed), "post-token balances");
    assert.deepEqual(chain.submitted, ["close-0"]);
    assert.equal(load().pending?.signature, "close-0");
  });

  it("keeps exact integer swap units and rejects invalid precision, sign and u64 overflow", () => {
    assert.equal(tokenAmountRaw("0.250001", 6), 250001n);
    assert.equal(tokenAmountRaw("18446744073709.551615", 6), (1n << 64n) - 1n);
    for (const invalid of ["-0.25", "1e-1", "0.0000001", "18446744073709.551616"]) {
      assert.throws(() => tokenAmountRaw(invalid, 6));
    }
  });
});
