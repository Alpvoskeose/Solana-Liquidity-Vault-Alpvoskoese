import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  connectDevnet,
  readConfig,
  TokenRecord,
  tokenAmountRaw,
  Week11Config,
  writeConfig,
} from "./common";

async function ensureToken(
  connection: Awaited<ReturnType<typeof connectDevnet>>["connection"],
  owner: Keypair,
  config: Week11Config,
  token: TokenRecord,
): Promise<void> {
  let mint = token.mint ? new PublicKey(token.mint) : undefined;
  let mintAccount = mint ? await connection.getAccountInfo(mint) : null;

  if (!mintAccount) {
    const mintSigner = Keypair.generate();
    mint = mintSigner.publicKey;
    token.mint = mint.toBase58();
    writeConfig(config);

    const lamports = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
    const signature = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: owner.publicKey,
          newAccountPubkey: mint,
          space: MINT_SIZE,
          lamports,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(mint, token.decimals, owner.publicKey, null, TOKEN_PROGRAM_ID),
      ),
      [owner, mintSigner],
      { commitment: "confirmed" },
    );
    token.mintSignature = signature;
    writeConfig(config);
    console.log(`${token.symbol} mint: ${mint.toBase58()} (${signature})`);
  }

  if (!mint) throw new Error(`Failed to initialize ${token.symbol} mint.`);
  const resolvedMint = mint;
  if (mintAccount) {
    const mintInfo = await getMint(connection, resolvedMint, "confirmed", TOKEN_PROGRAM_ID);
    if (mintInfo.decimals !== token.decimals || !mintInfo.mintAuthority?.equals(owner.publicKey)) {
      throw new Error(`Existing ${token.symbol} mint has unexpected decimals or authority.`);
    }
    if (!token.mintSignature) {
      const history = await connection.getSignaturesForAddress(resolvedMint, { limit: 100 });
      token.mintSignature = history[history.length - 1]?.signature;
    }
  }

  token.mint = resolvedMint.toBase58();
  const ata = getAssociatedTokenAddressSync(
    resolvedMint,
    owner.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  token.ata = ata.toBase58();
  const tokenAccount = await connection.getAccountInfo(ata);
  if (!tokenAccount) {
    const signature = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        createAssociatedTokenAccountIdempotentInstruction(
          owner.publicKey,
          ata,
          owner.publicKey,
          resolvedMint,
          TOKEN_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        ),
      ),
      [owner],
      { commitment: "confirmed" },
    );
    token.ataSignature = signature;
    console.log(`${token.symbol} ATA: ${ata.toBase58()} (${signature})`);
  } else {
    const account = await getAccount(connection, ata, "confirmed", TOKEN_PROGRAM_ID);
    if (!account.mint.equals(resolvedMint) || !account.owner.equals(owner.publicKey)) {
      throw new Error(`Existing ${token.symbol} associated token account is not owned by the wallet.`);
    }
    if (!token.ataSignature) {
      const history = await connection.getSignaturesForAddress(ata, { limit: 100 });
      token.ataSignature = history[history.length - 1]?.signature;
    }
  }
  writeConfig(config);

  const desiredSupply = tokenAmountRaw(BigInt(token.supply), token.decimals);
  const mintInfo = await getMint(connection, resolvedMint, "confirmed", TOKEN_PROGRAM_ID);
  if (mintInfo.supply < desiredSupply) {
    const amountToMint = desiredSupply - mintInfo.supply;
    const signature = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(createMintToInstruction(resolvedMint, ata, owner.publicKey, amountToMint)),
      [owner],
      { commitment: "confirmed" },
    );
    token.mintToSignature = signature;
    console.log(`${token.symbol} minted ${amountToMint.toString()} base units (${signature})`);
  } else if (!token.mintToSignature) {
    const history = await connection.getSignaturesForAddress(ata, { limit: 1 });
    token.mintToSignature = history[0]?.signature;
  }
  writeConfig(config);
}

async function main(): Promise<void> {
  const config = readConfig();
  const { connection, owner } = await connectDevnet(config);
  await ensureToken(connection, owner, config, config.tokens.alpha);
  await ensureToken(connection, owner, config, config.tokens.beta);

  for (const token of [config.tokens.alpha, config.tokens.beta]) {
    const mint = await getMint(connection, new PublicKey(token.mint!), "confirmed");
    const account = await getAccount(connection, new PublicKey(token.ata!), "confirmed");
    console.log(`${token.symbol}: mint=${token.mint}, wallet balance=${account.amount.toString()}, supply=${mint.supply.toString()}`);
  }
}

main().catch((error: unknown) => {
  console.error("Devnet token creation failed:", error);
  process.exitCode = 1;
});
