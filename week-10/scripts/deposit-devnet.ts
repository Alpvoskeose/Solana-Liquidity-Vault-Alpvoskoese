import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  createAccount,
  createMint,
  getAccount,
  getMint,
  mintTo,
} from "@solana/spl-token";
import { strict as assert } from "node:assert";
import { LiquidityVault } from "../target/types/liquidity_vault";

async function main(): Promise<void> {
  const env = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(
    new anchor.web3.Connection(env.connection.rpcEndpoint, "confirmed"),
    env.wallet,
    { commitment: "confirmed", preflightCommitment: "confirmed" },
  );
  anchor.setProvider(provider);

  const program = anchor.workspace.LiquidityVault as Program<LiquidityVault>;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const connection = provider.connection;

  assert.match(connection.rpcEndpoint, /devnet/i, "RPC endpoint must be devnet");
  const balance = await connection.getBalance(payer.publicKey, "confirmed");
  assert.ok(balance > 0, "test wallet needs devnet SOL");

  const tokenMint = await createMint(
    connection,
    payer,
    payer.publicKey,
    null,
    6,
  );
  const [vaultState] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), tokenMint.toBuffer()],
    program.programId,
  );
  const [vaultTokenAccount] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("vault_tokens"), tokenMint.toBuffer()],
    program.programId,
  );
  const [shareMint] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("share_mint"), tokenMint.toBuffer()],
    program.programId,
  );
  const [userCard] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("user_card"), vaultState.toBuffer(), payer.publicKey.toBuffer()],
    program.programId,
  );

  const feeWallet = await createAccount(
    connection,
    payer,
    tokenMint,
    payer.publicKey,
    anchor.web3.Keypair.generate(),
  );
  const userTokenAccount = await createAccount(
    connection,
    payer,
    tokenMint,
    payer.publicKey,
    anchor.web3.Keypair.generate(),
  );

  const initializeSignature = await program.methods
    .initializeVault()
    .accountsPartial({
      vaultState,
      vaultTokenAccount,
      shareMint,
      tokenMint,
      feeWallet,
      admin: payer.publicKey,
      tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
      rent: anchor.web3.SYSVAR_RENT_PUBKEY,
    })
    .rpc();

  const userShareAccount = await createAccount(
    connection,
    payer,
    shareMint,
    payer.publicKey,
    anchor.web3.Keypair.generate(),
  );

  const cardSignature = await program.methods
    .createUserCard()
    .accountsPartial({
      vaultState,
      userCard,
      user: payer.publicKey,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();

  await mintTo(connection, payer, tokenMint, userTokenAccount, payer, 100_000_000);

  const beforeUserToken = await getAccount(connection, userTokenAccount);
  const beforeUserShares = await getAccount(connection, userShareAccount);
  const beforeFee = await getAccount(connection, feeWallet);

  const depositSignature = await program.methods
    .deposit(new anchor.BN(100_000_000))
    .accountsPartial({
      vaultState,
      vaultTokenAccount,
      shareMint,
      tokenMint,
      userCard,
      userTokenAccount,
      feeWallet,
      userShareAccount,
      user: payer.publicKey,
      tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
    })
    .rpc();

  const afterUserToken = await getAccount(connection, userTokenAccount);
  const afterUserShares = await getAccount(connection, userShareAccount);
  const afterFee = await getAccount(connection, feeWallet);
  const afterVaultTokens = await getAccount(connection, vaultTokenAccount);
  const shareMintData = await getMint(connection, shareMint, "confirmed");
  const vault = await program.account.vaultState.fetch(vaultState, "confirmed");
  const card = await program.account.userCard.fetch(userCard, "confirmed");

  assert.equal(beforeUserToken.amount, 100_000_000n);
  assert.equal(beforeUserShares.amount, 0n);
  assert.equal(beforeFee.amount, 0n);
  assert.equal(afterUserToken.amount, 0n);
  assert.equal(afterUserShares.amount, 99_000_000n);
  assert.equal(afterFee.amount, 1_000_000n);
  assert.equal(afterVaultTokens.amount, 99_000_000n);
  assert.equal(shareMintData.supply, 99_000_000n);
  assert.equal(vault.totalTokens.toString(), "99000000");
  assert.equal(vault.totalShares.toString(), "99000000");
  assert.equal(card.deposited.toString(), "99000000");
  assert.equal(card.shares.toString(), "99000000");

  const addressLink = (address: string) =>
    `https://explorer.solana.com/address/${address}?cluster=devnet`;
  const transactionLink = (signature: string) =>
    `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

  console.log(
    JSON.stringify(
      {
        cluster: "devnet",
        programId: program.programId.toBase58(),
        admin: payer.publicKey.toBase58(),
        tokenMint: tokenMint.toBase58(),
        vaultState: vaultState.toBase58(),
        shareMint: shareMint.toBase58(),
        vaultTokenAccount: vaultTokenAccount.toBase58(),
        feeWallet: feeWallet.toBase58(),
        userTokenAccount: userTokenAccount.toBase58(),
        userShareAccount: userShareAccount.toBase58(),
        userCard: userCard.toBase58(),
        balancesBefore: {
          userToken: beforeUserToken.amount.toString(),
          userShares: beforeUserShares.amount.toString(),
          feeWallet: beforeFee.amount.toString(),
        },
        balancesAfter: {
          userToken: afterUserToken.amount.toString(),
          userShares: afterUserShares.amount.toString(),
          feeWallet: afterFee.amount.toString(),
          vaultTokens: afterVaultTokens.amount.toString(),
          shareMintSupply: shareMintData.supply.toString(),
          accountingTokens: vault.totalTokens.toString(),
          totalShares: vault.totalShares.toString(),
          cardDeposited: card.deposited.toString(),
          cardShares: card.shares.toString(),
        },
        confirmedTransactions: {
          initializeVault: {
            signature: initializeSignature,
            url: transactionLink(initializeSignature),
          },
          createUserCard: {
            signature: cardSignature,
            url: transactionLink(cardSignature),
          },
          deposit: {
            signature: depositSignature,
            url: transactionLink(depositSignature),
          },
        },
        addresses: {
          tokenMint: addressLink(tokenMint.toBase58()),
          vaultState: addressLink(vaultState.toBase58()),
          shareMint: addressLink(shareMint.toBase58()),
          vaultTokenAccount: addressLink(vaultTokenAccount.toBase58()),
          feeWallet: addressLink(feeWallet.toBase58()),
          userTokenAccount: addressLink(userTokenAccount.toBase58()),
          userShareAccount: addressLink(userShareAccount.toBase58()),
          userCard: addressLink(userCard.toBase58()),
        },
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error("Devnet deposit failed:", error);
  process.exitCode = 1;
});
