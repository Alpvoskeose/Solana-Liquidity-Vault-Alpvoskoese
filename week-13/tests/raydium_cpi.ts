import * as anchor from "@coral-xyz/anchor";
import { ClmmInstrument } from "@raydium-io/raydium-sdk-v2";
import { createAccount, getAccount, getMint, mintTo } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { assert } from "chai";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { DevnetContext, deriveVaultAccounts, readConfig, TOKEN_PROGRAM_ID } from "../scripts/common";
import { buildClosePositionInstruction } from "../scripts/close-position";
import { buildOpenPositionInstruction } from "../scripts/open-position";
import { buildSwapInstruction, calculatePositionPlan, derivePositionAccounts, getValidatedPool } from "../scripts/position-common";
import { prepareRebalanceStep, readRebalanceSnapshot, settleRebalanceStep } from "../scripts/rebalance-chain";
import { RebalanceJournal, resumeRebalance, writeJournal } from "../scripts/rebalance-journal";
import idl from "../idl/liquidity_vault.json";
import { LiquidityVault } from "../target/types/liquidity_vault";

const suite = process.env.RAYDIUM_LOCALNET === "1" ? describe : describe.skip;
const bn = (value: number | string) => new anchor.BN(value);
const key = (value: string) => new PublicKey(value);

suite("Week 13 real Raydium CPI (Localnet, Devnet snapshot)", () => {
  let ctx: DevnetContext;
  let accounts: Record<string, PublicKey>;
  let primarySource: PublicKey;
  let secondarySource: PublicKey;
  let userShareAccount: PublicKey;
  let sequence = 0;

  async function send(instruction: TransactionInstruction, shouldFail = false, minimumCpis = 1, finalized = false) {
    const { connection, owner, program, config } = ctx;
    const block = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({ ...block, feePayer: owner.publicKey })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 + sequence++ }), instruction);
    tx.sign(owner);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
    const confirmation = await connection.confirmTransaction({ signature, ...block }, finalized ? "finalized" : "confirmed");
    const chainTx = await connection.getTransaction(signature, {
      commitment: "confirmed", maxSupportedTransactionVersion: 0,
    });
    assert.exists(chainTx?.meta, signature);
    const staticKeys = chainTx!.transaction.message.staticAccountKeys;
    assert.isTrue(chainTx!.transaction.message.compiledInstructions.some(
      (ix) => staticKeys[ix.programIdIndex].equals(program.programId),
    ), "top-level instruction must target the Vault");
    const raydium = key(config.raydium.programId);
    const cpis = chainTx!.meta!.innerInstructions?.flatMap((group) => group.instructions)
      .filter((ix) => staticKeys[ix.programIdIndex].equals(raydium)) ?? [];
    if (shouldFail) assert.isNotNull(confirmation.value.err);
    else assert.isNull(confirmation.value.err, chainTx!.meta!.logMessages?.join("\n"));
    assert.isAtLeast(cpis.length, minimumCpis, chainTx!.meta!.logMessages?.join("\n"));
    return chainTx!.meta!;
  }

  async function balances() {
    const { connection, program } = ctx;
    const [primary, secondary, shares, state] = await Promise.all([
      getAccount(connection, accounts.vaultTokenAccount),
      getAccount(connection, accounts.secondaryVaultTokenAccount),
      getMint(connection, accounts.shareMint),
      program.account.vaultState.fetch(accounts.vaultState),
    ]);
    assert.equal(primary.amount, BigInt(state.totalTokens.toString()));
    assert.equal(secondary.amount, BigInt(state.secondaryTotalTokens.toString()));
    assert.equal(shares.supply, BigInt(state.totalShares.toString()));
    return { primary: primary.amount, secondary: secondary.amount, shares: shares.supply, state };
  }

  function swapWithMinimum(instruction: TransactionInstruction, minimum: bigint) {
    const data = Buffer.from(instruction.data);
    data.writeBigUInt64LE(minimum, 16);
    return new TransactionInstruction({ keys: instruction.keys, programId: instruction.programId, data });
  }

  before(async () => {
    const env = anchor.AnchorProvider.env();
    const endpoint = new URL(env.connection.rpcEndpoint);
    assert.include(["127.0.0.1", "localhost"], endpoint.hostname, "fixture transactions require Localnet");
    const connection = new anchor.web3.Connection(endpoint.toString(), "confirmed");
    const owner = (env.wallet as anchor.Wallet).payer;
    const provider = new anchor.AnchorProvider(connection, env.wallet, { commitment: "confirmed" });
    const program = new anchor.Program<LiquidityVault>(idl as unknown as LiquidityVault, provider);
    const config = readConfig();
    assert.notEqual(await connection.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
    assert.isTrue((await connection.getAccountInfo(key(config.raydium.programId)))?.executable);

    const tokenMint = key(config.tokens.primary.mint);
    const secondaryTokenMint = key(config.tokens.secondary.mint);
    const local = deriveVaultAccounts(program.programId, tokenMint, secondaryTokenMint, owner.publicKey);
    config.accounts = { ...local, feeWallet: local.feeWallet.toBase58() };
    const feeWallet = await createAccount(connection, owner, tokenMint, owner.publicKey, Keypair.generate());
    config.accounts.feeWallet = feeWallet.toBase58();
    accounts = {
      vaultState: key(local.vaultState), vaultTokenAccount: key(local.vaultTokenAccount),
      secondaryVaultTokenAccount: key(local.secondaryVaultTokenAccount), shareMint: key(local.shareMint),
      tokenMint, secondaryTokenMint, feeWallet, userCard: key(local.userCard),
    };
    ctx = { config, connection, program, owner, provider };
    await program.methods.initializeVault().accountsPartial({
      ...accounts, admin: owner.publicKey, raydiumPool: key(config.raydium.pool),
    }).rpc();
    await program.methods.createUserCard().accountsPartial({ ...accounts, user: owner.publicKey }).rpc();
    primarySource = await createAccount(connection, owner, tokenMint, owner.publicKey, Keypair.generate());
    secondarySource = await createAccount(connection, owner, secondaryTokenMint, owner.publicKey, Keypair.generate());
    userShareAccount = await createAccount(connection, owner, accounts.shareMint, owner.publicKey, Keypair.generate());
    await mintTo(connection, owner, tokenMint, primarySource, owner, 70_000_000n);
    await mintTo(connection, owner, secondaryTokenMint, secondarySource, owner, 50_000_000n);
    await program.methods.deposit(bn(2_000_000)).accountsPartial({
      ...accounts, user: owner.publicKey, userTokenAccount: primarySource, userShareAccount,
    }).rpc();
    assert.equal((await balances()).shares, 1_980_000n);
  });

  it("executes exact-input CPI and rejects slippage atomically with a real Raydium trace", async () => {
    const { instruction, minimumOut } = await buildSwapInstruction(ctx, false, bn(250_000));
    const before = await balances();
    const meta = await send(swapWithMinimum(instruction, (1n << 64n) - 1n), true);
    assert.include(meta.logMessages?.join("\n"), "TooLittleOutputReceived");
    assert.deepEqual(await balances(), before);
    await send(instruction);
    const after = await balances();
    assert.equal(after.primary, before.primary - 250_000n);
    assert.isTrue(after.secondary >= BigInt(minimumOut.toString()));
    assert.equal(after.shares, before.shares);
  });

  it("opens the NFT, blocks accounting while active, and collects real trading fees once", async () => {
    const before = await balances();
    const { pool } = await getValidatedPool(ctx);
    const plan = calculatePositionPlan(ctx, pool);
    const position = derivePositionAccounts(ctx, before.state, plan.tickLower, plan.tickUpper);
    const open = await buildOpenPositionInstruction(ctx, position, plan);
    const badTick = await buildOpenPositionInstruction(ctx, position, { ...plan, tickLower: plan.tickUpper });
    const invalid = await send(badTick, true, 0);
    assert.include(invalid.logMessages?.join("\n"), "InvalidTickRange");
    assert.deepEqual(await balances(), before);
    await send(open, false, 2);
    const opened = await balances();
    assert.isTrue(opened.state.positionActive);
    assert.equal(opened.state.positionNonce.toString(), "1");
    const nft = await getAccount(ctx.connection, position.positionNftAccount);
    assert.isTrue(nft.owner.equals(accounts.vaultState));
    assert.equal(nft.amount, 1n);
    assert.equal((await getMint(ctx.connection, position.positionNftMint)).supply, 1n);
    const duplicate = await send(open, true, 0);
    assert.include(duplicate.logMessages?.join("\n"), "PositionActive");
    for (const method of [ctx.program.methods.deposit(bn(1_000_000)), ctx.program.methods.withdraw(bn(1_000_000))]) {
      const instruction = await method.accountsPartial({
        ...accounts, user: ctx.owner.publicKey, userTokenAccount: primarySource, userShareAccount,
      }).instruction();
      const report = await send(instruction, true, 0);
      assert.include(report.logMessages?.join("\n"), "SecondaryAssetsPresent");
    }
    assert.deepEqual(await balances(), opened);

    const { raydium } = await getValidatedPool(ctx);
    const poolId = key(ctx.config.raydium.pool);
    const raw = await raydium.clmm.getPoolInfoFromRpc(poolId.toBase58());
    const { poolVault0, poolVault1, observationState, ammConfig, tickArrayBitmapExtension, programId } = ctx.config.raydium;
    const currentArray = Object.values(raw.tickData[poolId.toBase58()])
      .sort((a, b) => b.startTickIndex - a.startTickIndex)
      .filter((item) => item.startTickIndex <= raw.computePoolInfo.tickCurrent);
    const trade = ClmmInstrument.swapV2Instruction(
      key(programId), ctx.owner.publicKey, poolId, key(ammConfig), primarySource, secondarySource,
      key(poolVault0), key(poolVault1), accounts.tokenMint, accounts.secondaryTokenMint,
      currentArray.map((item) => item.address), key(observationState), bn(30_000_000), bn(1), bn(0), true,
      key(tickArrayBitmapExtension),
    );
    await ctx.provider.sendAndConfirm(new Transaction().add(trade));

    const collect = await ctx.program.methods.collectPositionFees().accountsPartial(position).instruction();
    await send(collect);
    const collected = await balances();
    const actualFees = collected.primary - opened.primary;
    assert.isTrue(actualFees > 0n, "market swap must accrue real fees");
    assert.equal(collected.state.feesCollectedPrimary.toString(), actualFees.toString());
    assert.equal(collected.shares, opened.shares);
    // A new transaction with the same instruction must not collect the same fee twice.
    await send(collect, false, 1, true);
    assert.deepEqual(await balances(), collected);

    const close = await buildClosePositionInstruction(ctx, position, bn("18446744073709551615"), bn(0));
    await send(close, true, 2);
    assert.deepEqual(await balances(), collected);
    assert.equal((await getAccount(ctx.connection, position.positionNftAccount)).amount, 1n);
  });

  async function startRebalance(): Promise<RebalanceJournal> {
    const snapshot = await readRebalanceSnapshot(ctx);
    assert.isNotNull(snapshot.vault.position);
    return {
      version: 1, vault: accounts.vaultState.toBase58(), program: ctx.program.programId.toBase58(),
      pool: ctx.config.raydium.pool, direction: "primary-to-secondary", amount: "250000",
      positionAmount: "0.2", snapshot, remaining: ["close", "swap", "open"], confirmed: [],
    };
  }

  it("preserves on-chain balances when an unknown signature is outside its validity window", async () => {
    const journal = await startRebalance();
    const pending = await prepareRebalanceStep(ctx, journal, "close", journal.snapshot);
    await settleRebalanceStep(ctx, { ...pending, lastValidBlockHeight: 0 }, journal.snapshot).then(
      () => assert.fail("expected an expired signature to block settlement"),
      (error: Error) => assert.include(error.message, "expired without a known outcome"),
    );
    assert.deepEqual((await readRebalanceSnapshot(ctx)).vault, journal.snapshot.vault);
    assert.isNull((await ctx.connection.getSignatureStatuses([pending.signature])).value[0]);
  });

  it("resumes after finalized close, swap and reopen without resending completed transactions", async () => {
    const journal = await startRebalance();
    const oldPosition = journal.snapshot.vault.position!;
    const directory = mkdtempSync(join(tmpdir(), "vault-cpi-recovery-"));
    const path = join(directory, "journal.json");
    const load = () => JSON.parse(readFileSync(path, "utf8")) as RebalanceJournal;
    try {
      writeJournal(path, journal);
      for (const stage of ["close", "swap", "open", undefined]) {
        const progress = load();
        let interrupted = false;
        const run = resumeRebalance(progress, {
          read: (slot, closed) => readRebalanceSnapshot(ctx, slot, closed),
          prepare: (name, before) => prepareRebalanceStep(ctx, progress, name, before),
          settle: async (pending, before) => {
            const result = await settleRebalanceStep(ctx, pending, before);
            if (pending.effect.stage === stage) {
              interrupted = true;
              throw new Error("test interruption after finalized transaction");
            }
            return result;
          },
          save: (value) => writeJournal(path, value),
        });
        if (stage) {
          await run.then(() => assert.fail("expected a stop"), (error: Error) => {
            assert.isTrue(interrupted, error.message);
          });
          assert.equal(load().pending?.effect.stage, stage);
        } else {
          await run;
          assert.deepEqual(progress.confirmed.map((step) => step.effect.stage), ["close", "swap", "open"]);
          assert.equal(new Set(progress.confirmed.map((step) => step.signature)).size, 3);
          assert.isEmpty(progress.remaining);
          assert.notEqual(progress.snapshot.vault.position?.mint, oldPosition.mint);
          assert.equal(progress.snapshot.vault.nonce, "2");
          assert.equal(progress.snapshot.vault.shares, journal.snapshot.vault.shares);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    assert.isNull(await ctx.connection.getAccountInfo(key(oldPosition.nftAccount)));
    assert.isNull(await ctx.connection.getAccountInfo(key(oldPosition.personal)));
  });

  it("closes the reopened position and swaps back the complete secondary balance via CPI", async () => {
    const before = await balances();
    assert.equal(before.state.positionNonce.toString(), "2");
    const position = derivePositionAccounts(ctx, before.state, before.state.positionTickLower, before.state.positionTickUpper);
    const close = await buildClosePositionInstruction(ctx, position, bn(0), bn(0));
    await send(close, false, 3);
    const afterClose = await balances();
    assert.isFalse(afterClose.state.positionActive);
    assert.isNull(await ctx.connection.getAccountInfo(position.personalPosition));
    assert.isNull(await ctx.connection.getAccountInfo(position.positionNftAccount));
    assert.equal(afterClose.shares, before.shares);
    const reverse = await buildSwapInstruction(ctx, true, bn(afterClose.secondary.toString()));
    await send(reverse.instruction);
    const final = await balances();
    assert.equal(final.secondary, 0n);
    assert.equal(final.shares, before.shares);
    assert.isTrue(final.primary > afterClose.primary);
  });
});
