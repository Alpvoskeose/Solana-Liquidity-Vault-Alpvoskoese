import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  burn as burnTokens,
  createAccount,
  createMint,
  getAccount,
  getMint,
  mintTo,
  transfer as transferTokens,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import { LiquidityVault } from "../target/types/liquidity_vault";

describe("liquidity_vault week 13", () => {
  const env = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(
    new anchor.web3.Connection(env.connection.rpcEndpoint, "confirmed"),
    env.wallet,
    { commitment: "confirmed", preflightCommitment: "confirmed" },
  );
  anchor.setProvider(provider);

  const program = anchor.workspace.LiquidityVault as Program<LiquidityVault>;
  const admin = (provider.wallet as anchor.Wallet).payer;
  const ONE = 1_000_000;

  let tokenMint: PublicKey;
  let secondaryTokenMint: PublicKey;
  let vaultState: PublicKey;
  let vaultTokenAccount: PublicKey;
  let secondaryVaultTokenAccount: PublicKey;
  let shareMint: PublicKey;
  let feeWallet: PublicKey;

  async function expectFailure(action: () => Promise<unknown>): Promise<void> {
    let failed = false;
    try {
      await action();
    } catch {
      failed = true;
    }
    assert.isTrue(failed, "expected the operation to fail");
  }

  async function fundUser(user: Keypair): Promise<void> {
    const transaction = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: admin.publicKey,
        toPubkey: user.publicKey,
        lamports: 100_000_000,
      }),
    );
    await provider.sendAndConfirm(transaction, [admin]);
  }

  async function createUser(user: Keypair, initialTokens: number) {
    const [card] = PublicKey.findProgramAddressSync(
      [Buffer.from("user_card"), vaultState.toBuffer(), user.publicKey.toBuffer()],
      program.programId,
    );
    await program.methods
      .createUserCard()
      .accountsPartial({
        vaultState,
        userCard: card,
        user: user.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([user])
      .rpc();

    const tokenAccount = await createAccount(
      provider.connection,
      admin,
      tokenMint,
      user.publicKey,
      Keypair.generate(),
    );
    const shareAccount = await createAccount(
      provider.connection,
      admin,
      shareMint,
      user.publicKey,
      Keypair.generate(),
    );
    await mintTo(
      provider.connection,
      admin,
      tokenMint,
      tokenAccount,
      admin,
      initialTokens * ONE,
    );
    return { card, tokenAccount, shareAccount };
  }

  async function deposit(
    user: Keypair,
    card: PublicKey,
    tokenAccount: PublicKey,
    shareAccount: PublicKey,
    amount: number,
  ) {
    return program.methods
      .deposit(new anchor.BN(amount))
      .accountsPartial({
        vaultState,
        vaultTokenAccount,
        secondaryVaultTokenAccount,
        shareMint,
        tokenMint,
        secondaryTokenMint,
        userCard: card,
        userTokenAccount: tokenAccount,
        feeWallet,
        userShareAccount: shareAccount,
        user: user.publicKey,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      })
      .signers([user])
      .rpc();
  }

  async function withdraw(
    user: Keypair,
    card: PublicKey,
    shareAccount: PublicKey,
    tokenAccount: PublicKey,
    shares: number,
  ) {
    return program.methods
      .withdraw(new anchor.BN(shares))
      .accountsPartial({
        vaultState,
        vaultTokenAccount,
        secondaryVaultTokenAccount,
        shareMint,
        tokenMint,
        secondaryTokenMint,
        userCard: card,
        userShareAccount: shareAccount,
        userTokenAccount: tokenAccount,
        user: user.publicKey,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      })
      .signers([user])
      .rpc();
  }

  async function prepareVault() {
    tokenMint = await createMint(
      provider.connection,
      admin,
      admin.publicKey,
      null,
      6,
    );
    secondaryTokenMint = await createMint(
      provider.connection,
      admin,
      admin.publicKey,
      null,
      6,
    );
    [vaultState] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), tokenMint.toBuffer()],
      program.programId,
    );
    [vaultTokenAccount] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), tokenMint.toBuffer()],
      program.programId,
    );
    [secondaryVaultTokenAccount] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens_b"), tokenMint.toBuffer()],
      program.programId,
    );
    [shareMint] = PublicKey.findProgramAddressSync(
      [Buffer.from("share_mint"), tokenMint.toBuffer()],
      program.programId,
    );
    feeWallet = await createAccount(
      provider.connection,
      admin,
      tokenMint,
      admin.publicKey,
    );
  }

  async function initializeVault() {
    await program.methods
      .initializeVault()
      .accountsPartial({
        vaultState,
        vaultTokenAccount,
        secondaryVaultTokenAccount,
        shareMint,
        tokenMint,
        secondaryTokenMint,
        feeWallet,
        raydiumPool: SystemProgram.programId,
        admin: admin.publicKey,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
      })
      .rpc();
  }

  before(async () => {
    assert.include(["127.0.0.1", "localhost"], new URL(provider.connection.rpcEndpoint).hostname,
      "the accounting suite requires an isolated Localnet");
    assert.notEqual(await provider.connection.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
    await prepareVault();
  });

  it("initializes vault and fee wallet with zero balances", async () => {
    await initializeVault();
    const vault = await program.account.vaultState.fetch(vaultState);
    assert.equal(vault.admin.toBase58(), admin.publicKey.toBase58());
    assert.equal(vault.tokenMint.toBase58(), tokenMint.toBase58());
    assert.equal(vault.vaultTokenAccount.toBase58(), vaultTokenAccount.toBase58());
    assert.equal(vault.secondaryTokenMint.toBase58(), secondaryTokenMint.toBase58());
    assert.equal(
      vault.secondaryVaultTokenAccount.toBase58(),
      secondaryVaultTokenAccount.toBase58(),
    );
    assert.equal(vault.shareMint.toBase58(), shareMint.toBase58());
    assert.equal(vault.feeWallet.toBase58(), feeWallet.toBase58());
    assert.equal(vault.totalTokens.toString(), "0");
    assert.equal(vault.secondaryTotalTokens.toString(), "0");
    assert.equal(vault.totalShares.toString(), "0");
    assert.isFalse(vault.paused);

    const share = await getMint(provider.connection, shareMint);
    assert.equal(share.decimals, 6);
    assert.equal(share.mintAuthority?.toBase58(), vaultState.toBase58());
  });

  it("creates cards and rejects repeated cards", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    const [card] = PublicKey.findProgramAddressSync(
      [Buffer.from("user_card"), vaultState.toBuffer(), user.publicKey.toBuffer()],
      program.programId,
    );
    const accounts = {
      vaultState,
      userCard: card,
      user: user.publicKey,
      systemProgram: SystemProgram.programId,
    };
    await program.methods.createUserCard().accountsPartial(accounts).signers([user]).rpc();
    await expectFailure(() =>
      program.methods.createUserCard().accountsPartial(accounts).signers([user]).rpc(),
    );
  });

  it("rejects zero, sub-one-token, and deposits without a card", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    await expectFailure(async () => {
      const card = PublicKey.findProgramAddressSync(
        [Buffer.from("user_card"), vaultState.toBuffer(), user.publicKey.toBuffer()],
        program.programId,
      )[0];
      const tokenAccount = await createAccount(
        provider.connection,
        admin,
        tokenMint,
        user.publicKey,
        Keypair.generate(),
      );
      const shareAccount = await createAccount(
        provider.connection,
        admin,
        shareMint,
        user.publicKey,
        Keypair.generate(),
      );
      await deposit(user, card, tokenAccount, shareAccount, ONE);
    });

    const setup = await createUser(user, 10);
    await expectFailure(() => deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, 0));
    await expectFailure(() => deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, ONE - 1));
  });

  it("deposits three users and verifies fee, shares, cards, and SPL balances", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    const c = Keypair.generate();
    await fundUser(a);
    await fundUser(b);
    await fundUser(c);

    const setupA = await createUser(a, 100);
    const setupB = await createUser(b, 200);
    const setupC = await createUser(c, 300);

    await deposit(a, setupA.card, setupA.tokenAccount, setupA.shareAccount, 100 * ONE);
    await deposit(b, setupB.card, setupB.tokenAccount, setupB.shareAccount, 200 * ONE);
    await deposit(c, setupC.card, setupC.tokenAccount, setupC.shareAccount, 300 * ONE);

    const vault = await program.account.vaultState.fetch(vaultState);
    assert.equal(vault.totalTokens.toString(), String(594 * ONE));
    assert.equal(vault.totalShares.toString(), String(594 * ONE));

    const fee = await getAccount(provider.connection, feeWallet);
    assert.equal(fee.amount, BigInt(6 * ONE));

    const vaultTokens = await getAccount(provider.connection, vaultTokenAccount);
    assert.equal(vaultTokens.amount, BigInt(594 * ONE));

    const expected = [
      [setupA, 99],
      [setupB, 198],
      [setupC, 297],
    ] as const;
    for (const [setup, shares] of expected) {
      const card = await program.account.userCard.fetch(setup.card);
      const shareAccount = await getAccount(provider.connection, setup.shareAccount);
      assert.equal(card.shares.toString(), String(shares * ONE));
      assert.equal(card.deposited.toString(), String(shares * ONE));
      assert.equal(shareAccount.amount, BigInt(shares * ONE));
    }

    const shareMintAccount = await getMint(provider.connection, shareMint);
    assert.equal(shareMintAccount.supply, BigInt(594 * ONE));
  });

  it("rejects insufficient balance atomically", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    const setup = await createUser(user, 1);
    const vaultBefore = await program.account.vaultState.fetch(vaultState);
    await expectFailure(() => deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, 2 * ONE));
    const vaultAfter = await program.account.vaultState.fetch(vaultState);
    assert.equal(vaultAfter.totalTokens.toString(), vaultBefore.totalTokens.toString());
  });

  it("supports pause, rejects unauthorized pause, and resumes after unpause", async () => {
    const outsider = Keypair.generate();
    await fundUser(outsider);

    await expectFailure(() =>
      program.methods
        .setPaused(true)
        .accountsPartial({ vaultState, admin: outsider.publicKey })
        .signers([outsider])
        .rpc(),
    );

    await program.methods
      .setPaused(true)
      .accountsPartial({ vaultState, admin: admin.publicKey })
      .rpc();

    const user = Keypair.generate();
    await fundUser(user);
    const setup = await createUser(user, 2);
    await expectFailure(() => deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, ONE));

    await program.methods
      .setPaused(false)
      .accountsPartial({ vaultState, admin: admin.publicKey })
      .rpc();

    await deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, ONE);
  });

  it("rejects substituted fee wallet, share account, and user card", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    const setup = await createUser(user, 2);
    const wrongFeeWallet = await createAccount(
      provider.connection,
      admin,
      tokenMint,
      admin.publicKey,
      Keypair.generate(),
    );

    await expectFailure(() =>
      program.methods
        .deposit(new anchor.BN(ONE))
        .accountsPartial({
          vaultState,
          vaultTokenAccount,
          secondaryVaultTokenAccount,
          shareMint,
          tokenMint,
          secondaryTokenMint,
          userCard: setup.card,
          userTokenAccount: setup.tokenAccount,
          feeWallet: wrongFeeWallet,
          userShareAccount: setup.shareAccount,
          user: user.publicKey,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        })
        .signers([user])
        .rpc(),
    );

    const victim = Keypair.generate();
    await fundUser(victim);
    const victimSetup = await createUser(victim, 2);
    await expectFailure(() =>
      program.methods
        .deposit(new anchor.BN(ONE))
        .accountsPartial({
          vaultState,
          vaultTokenAccount,
          secondaryVaultTokenAccount,
          shareMint,
          tokenMint,
          secondaryTokenMint,
          userCard: victimSetup.card,
          userTokenAccount: setup.tokenAccount,
          feeWallet,
          userShareAccount: setup.shareAccount,
          user: user.publicKey,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        })
        .signers([user])
        .rpc(),
    );
  });

  it("supports partial and full withdrawal with matching SPL and vault accounting", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    const setup = await createUser(user, 100);
    const vaultBeforeDeposit = await program.account.vaultState.fetch(vaultState);
    await deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, 100 * ONE);

    await withdraw(user, setup.card, setup.shareAccount, setup.tokenAccount, 50 * ONE);
    let vault = await program.account.vaultState.fetch(vaultState);
    let card = await program.account.userCard.fetch(setup.card);
    assert.equal(vault.totalTokens.toString(), vault.totalShares.toString());
    assert.equal(
      (await getAccount(provider.connection, vaultTokenAccount)).amount,
      BigInt(vault.totalTokens.toString()),
    );
    assert.equal(
      (await getMint(provider.connection, shareMint)).supply,
      BigInt(vault.totalShares.toString()),
    );
    assert.equal((await getAccount(provider.connection, setup.tokenAccount)).amount, BigInt(50 * ONE));
    assert.equal((await getAccount(provider.connection, setup.shareAccount)).amount, BigInt(49 * ONE));
    assert.equal(card.withdrawnTokens.toString(), String(50 * ONE));
    assert.equal(card.burnedShares.toString(), String(50 * ONE));

    await withdraw(user, setup.card, setup.shareAccount, setup.tokenAccount, 49 * ONE);
    vault = await program.account.vaultState.fetch(vaultState);
    card = await program.account.userCard.fetch(setup.card);
    assert.equal(vault.totalTokens.toString(), vaultBeforeDeposit.totalTokens.toString());
    assert.equal(vault.totalShares.toString(), vaultBeforeDeposit.totalShares.toString());
    assert.equal(
      (await getAccount(provider.connection, vaultTokenAccount)).amount,
      BigInt(vaultBeforeDeposit.totalTokens.toString()),
    );
    assert.equal(
      (await getMint(provider.connection, shareMint)).supply,
      BigInt(vaultBeforeDeposit.totalShares.toString()),
    );
    assert.equal((await getAccount(provider.connection, setup.tokenAccount)).amount, BigInt(99 * ONE));
    assert.equal((await getAccount(provider.connection, setup.shareAccount)).amount, 0n);
    assert.equal(card.deposited.toString(), String(99 * ONE));
    assert.equal(card.shares.toString(), String(99 * ONE));
    assert.equal(card.withdrawnTokens.toString(), String(99 * ONE));
    assert.equal(card.burnedShares.toString(), String(99 * ONE));
  });

  it("withdraws proportionally for multiple users", async () => {
    const userA = Keypair.generate();
    const userB = Keypair.generate();
    await fundUser(userA);
    await fundUser(userB);
    const setupA = await createUser(userA, 100);
    const setupB = await createUser(userB, 200);
    await deposit(userA, setupA.card, setupA.tokenAccount, setupA.shareAccount, 100 * ONE);
    await deposit(userB, setupB.card, setupB.tokenAccount, setupB.shareAccount, 200 * ONE);

    const userABefore = await getAccount(provider.connection, setupA.tokenAccount);
    await withdraw(userB, setupB.card, setupB.shareAccount, setupB.tokenAccount, 99 * ONE);

    assert.equal((await getAccount(provider.connection, setupA.tokenAccount)).amount, userABefore.amount);
    assert.equal((await getAccount(provider.connection, setupA.shareAccount)).amount, BigInt(99 * ONE));
    assert.equal((await getAccount(provider.connection, setupB.tokenAccount)).amount, BigInt(99 * ONE));
    assert.equal((await getAccount(provider.connection, setupB.shareAccount)).amount, BigInt(99 * ONE));
    const vault = await program.account.vaultState.fetch(vaultState);
    assert.equal(vault.totalTokens.toString(), vault.totalShares.toString());
    assert.equal((await getAccount(provider.connection, vaultTokenAccount)).amount, BigInt(vault.totalTokens.toString()));
    assert.equal((await getMint(provider.connection, shareMint)).supply, BigInt(vault.totalShares.toString()));
  });

  it("allows redemption of transferred shares without treating the card as a token balance", async () => {
    const owner = Keypair.generate();
    const recipient = Keypair.generate();
    await fundUser(owner);
    await fundUser(recipient);
    const ownerSetup = await createUser(owner, 100);
    const recipientSetup = await createUser(recipient, 1);
    await deposit(owner, ownerSetup.card, ownerSetup.tokenAccount, ownerSetup.shareAccount, 100 * ONE);

    await transferTokens(
      provider.connection,
      admin,
      ownerSetup.shareAccount,
      recipientSetup.shareAccount,
      owner,
      20 * ONE,
    );
    const recipientTokensBefore = await getAccount(
      provider.connection,
      recipientSetup.tokenAccount,
    );
    await withdraw(
      recipient,
      recipientSetup.card,
      recipientSetup.shareAccount,
      recipientSetup.tokenAccount,
      20 * ONE,
    );

    const recipientCard = await program.account.userCard.fetch(recipientSetup.card);
    assert.equal(recipientCard.shares.toString(), "0");
    assert.equal(recipientCard.burnedShares.toString(), String(20 * ONE));
    assert.equal(recipientCard.withdrawnTokens.toString(), String(20 * ONE));
    assert.equal(
      (await getAccount(provider.connection, recipientSetup.tokenAccount)).amount,
      recipientTokensBefore.amount + BigInt(20 * ONE),
    );
    assert.equal((await getAccount(provider.connection, recipientSetup.shareAccount)).amount, 0n);
  });

  it("rejects zero, excessive, foreign-card, and substituted-token withdrawals atomically", async () => {
    const user = Keypair.generate();
    const other = Keypair.generate();
    await fundUser(user);
    await fundUser(other);
    const setup = await createUser(user, 10);
    const otherSetup = await createUser(other, 10);
    await deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, 10 * ONE);

    const vaultBefore = await program.account.vaultState.fetch(vaultState);
    const userTokenBefore = await getAccount(provider.connection, setup.tokenAccount);
    const userSharesBefore = await getAccount(provider.connection, setup.shareAccount);

    await expectFailure(() => withdraw(user, setup.card, setup.shareAccount, setup.tokenAccount, 0));
    await expectFailure(() => withdraw(user, setup.card, setup.shareAccount, setup.tokenAccount, 1_000 * ONE));
    await expectFailure(() => withdraw(user, otherSetup.card, setup.shareAccount, setup.tokenAccount, ONE));
    await expectFailure(() => withdraw(user, setup.card, otherSetup.shareAccount, setup.tokenAccount, ONE));
    await expectFailure(() => withdraw(user, setup.card, setup.shareAccount, otherSetup.tokenAccount, ONE));

    const vaultAfter = await program.account.vaultState.fetch(vaultState);
    assert.equal(vaultAfter.totalTokens.toString(), vaultBefore.totalTokens.toString());
    assert.equal(vaultAfter.totalShares.toString(), vaultBefore.totalShares.toString());
    assert.equal((await getAccount(provider.connection, setup.tokenAccount)).amount, userTokenBefore.amount);
    assert.equal((await getAccount(provider.connection, setup.shareAccount)).amount, userSharesBefore.amount);
  });

  it("blocks deposits and withdrawals when secondary assets are present", async () => {
    const user = Keypair.generate();
    await fundUser(user);
    const setup = await createUser(user, 10);
    await deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, 10 * ONE);

    const secondarySource = await createAccount(
      provider.connection,
      admin,
      secondaryTokenMint,
      admin.publicKey,
      Keypair.generate(),
    );
    await mintTo(
      provider.connection,
      admin,
      secondaryTokenMint,
      secondarySource,
      admin,
      ONE,
    );
    await transferTokens(
      provider.connection,
      admin,
      secondarySource,
      secondaryVaultTokenAccount,
      admin,
      ONE,
    );

    const before = {
      vault: await program.account.vaultState.fetch(vaultState),
      userTokens: await getAccount(provider.connection, setup.tokenAccount),
      userShares: await getAccount(provider.connection, setup.shareAccount),
      shareMint: await getMint(provider.connection, shareMint),
    };
    await expectFailure(() =>
      deposit(user, setup.card, setup.tokenAccount, setup.shareAccount, ONE),
    );
    await expectFailure(() =>
      withdraw(user, setup.card, setup.shareAccount, setup.tokenAccount, ONE),
    );

    const after = {
      vault: await program.account.vaultState.fetch(vaultState),
      userTokens: await getAccount(provider.connection, setup.tokenAccount),
      userShares: await getAccount(provider.connection, setup.shareAccount),
      shareMint: await getMint(provider.connection, shareMint),
    };
    assert.equal(after.vault.totalTokens.toString(), before.vault.totalTokens.toString());
    assert.equal(after.vault.totalShares.toString(), before.vault.totalShares.toString());
    assert.equal(after.userTokens.amount, before.userTokens.amount);
    assert.equal(after.userShares.amount, before.userShares.amount);
    assert.equal(after.shareMint.supply, before.shareMint.supply);
    assert.equal(
      (await getAccount(provider.connection, secondaryVaultTokenAccount)).amount,
      BigInt(ONE),
    );
  });
  it("Crash Test: preserves three users' funds through rounding, retries and final redemption", async () => {
    await prepareVault();
    await initializeVault();
    const users = await Promise.all(Array.from({ length: 3 }, async () => {
      const signer = Keypair.generate();
      await fundUser(signer);
      const setup = await createUser(signer, 10);
      return { signer, ...setup, tokens: 10_000_000n, shares: 0n, deposited: 0n,
        issued: 0n, redeemed: 0n, burned: 0n };
    }));
    let tokens = 0n;
    let shares = 0n;
    let fees = 0n;
    let roundedDeposit = false;
    let roundedWithdraw = false;

    async function verify() {
      const state = await program.account.vaultState.fetch(vaultState);
      assert.equal(state.totalTokens.toString(), tokens.toString());
      assert.equal(state.totalShares.toString(), shares.toString());
      assert.equal((await getAccount(provider.connection, vaultTokenAccount)).amount, tokens);
      assert.equal((await getMint(provider.connection, shareMint)).supply, shares);
      assert.equal((await getAccount(provider.connection, feeWallet)).amount, fees);
      assert.equal((await getAccount(provider.connection, secondaryVaultTokenAccount)).amount, 0n);
      let userFunds = 0n;
      let userShares = 0n;
      for (const user of users) {
        const [card, source, share] = await Promise.all([
          program.account.userCard.fetch(user.card),
          getAccount(provider.connection, user.tokenAccount),
          getAccount(provider.connection, user.shareAccount),
        ]);
        assert.equal(source.amount, user.tokens);
        assert.equal(share.amount, user.shares);
        assert.equal(card.deposited.toString(), user.deposited.toString());
        assert.equal(card.shares.toString(), user.issued.toString());
        assert.equal(card.withdrawnTokens.toString(), user.redeemed.toString());
        assert.equal(card.burnedShares.toString(), user.burned.toString());
        userFunds += source.amount;
        userShares += share.amount;
      }
      assert.equal(userFunds + fees + tokens, 30_000_000n);
      assert.equal(userShares, shares);
    }

    async function add(user: typeof users[number], gross: bigint) {
      const fee = gross / 100n;
      const net = gross - fee;
      const issued = shares === 0n ? net : net * shares / tokens;
      if (shares !== 0n) roundedDeposit ||= net * shares % tokens !== 0n;
      await deposit(user.signer, user.card, user.tokenAccount, user.shareAccount, Number(gross));
      user.tokens -= gross;
      user.shares += issued;
      user.deposited += net;
      user.issued += issued;
      tokens += net;
      shares += issued;
      fees += fee;
      await verify();
    }

    async function redeem(user: typeof users[number], quantity: bigint) {
      const redeemed = quantity * tokens / shares;
      roundedWithdraw ||= quantity * tokens % shares !== 0n;
      await withdraw(user.signer, user.card, user.shareAccount, user.tokenAccount, Number(quantity));
      user.tokens += redeemed;
      user.shares -= quantity;
      user.redeemed += redeemed;
      user.burned += quantity;
      tokens -= redeemed;
      shares -= quantity;
      await verify();
    }

    const [alice, bob, carol] = users;
    await add(alice, 2_001_111n);
    await add(bob, 3_002_222n);
    const donation = 123_457n;
    await transferTokens(provider.connection, admin, alice.tokenAccount, vaultTokenAccount, alice.signer, donation);
    alice.tokens -= donation;
    tokens += donation;
    await add(alice, 1_234_567n);

    // The SPL holder can burn shares independently of the Vault program; card counters track Vault redemptions.
    const voluntaryBurn = 101n;
    await burnTokens(provider.connection, admin, bob.shareAccount, shareMint, bob.signer, voluntaryBurn);
    bob.shares -= voluntaryBurn;
    shares -= voluntaryBurn;
    await redeem(bob, 111_113n);
    await add(carol, 1_000_003n);
    await redeem(alice, 250_003n);
    await add(carol, 1_000_003n);
    assert.isTrue(roundedDeposit);
    assert.isTrue(roundedWithdraw);

    for (const amount of [0, ONE - 1, Number(alice.tokens + 1n)]) {
      await expectFailure(() => deposit(alice.signer, alice.card, alice.tokenAccount, alice.shareAccount, amount));
      await verify();
    }
    for (const amount of [0, Number(bob.shares + 1n)]) {
      await expectFailure(() => withdraw(bob.signer, bob.card, bob.shareAccount, bob.tokenAccount, amount));
      await verify();
    }

    for (const user of users) await redeem(user, user.shares);
    assert.equal(tokens, 0n, "last redemption returns all remaining primary dust");
    assert.equal(shares, 0n);
    await expectFailure(() => withdraw(bob.signer, bob.card, bob.shareAccount, bob.tokenAccount, 111_113));
    await verify();
    await add(bob, 1_000_003n);
    await redeem(bob, bob.shares);
  });

});
