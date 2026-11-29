import { utils } from '@coral-xyz/anchor';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  ACCOUNT_SIZE, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  TOKEN_PROGRAM_ID, unpackAccount, unpackMint,
} from '@solana/spl-token';
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import { canDeposit, decodeVaultState, deriveDemoUser } from '../src/blockchain/vault';
import { devnetVault, explorerTransaction } from '../src/config/vault';

const terms = {
  wallet: { type: 'string', multiple: true },
  mode: { type: 'string', default: 'check' },
  apply: { type: 'boolean' },
  signer: { type: 'string' },
  'target-raw': { type: 'string' },
} as const;
const rpcUrl = process.env.SOLANA_RPC_URL ?? devnetVault.rpc;
const address = (key: string) => new PublicKey(key);

async function main() {
  const { values } = parseArgs({ options: terms });
  const { mode, apply, signer } = values;
  if (!['check', 'create-atas', 'distribute'].includes(mode)) throw new Error('Unknown --mode.');
  if (apply && (mode === 'check' || !signer || !values.wallet?.length)) {
    throw new Error('Writes require a write mode, --apply, --signer and explicit --wallet addresses.');
  }
  if (!apply && signer) throw new Error('--signer is only used with --apply.');
  if (mode === 'distribute' && !/^[1-9]\d{0,19}$/.test(values['target-raw'] ?? '')) {
    throw new Error('Distribute requires --target-raw in positive integer SPL units.');
  }
  const target = BigInt(values['target-raw'] ?? '1000000');
  if (target < 1n || target > (1n << 64n) - 1n) throw new Error('Target is outside u64.');
  const addresses = [...new Set(values.wallet ?? [devnetVault.admin])];
  if (!addresses.length || addresses.length > 5) throw new Error('Use one to five distinct wallets per run.');
  const users = addresses.map((key) => {
    const owner = address(key);
    if (!PublicKey.isOnCurve(owner.toBytes())) throw new Error('Demo wallets must be on-curve public keys.');
    return { owner, ...deriveDemoUser(owner) };
  });

  let nextRequest = 0;
  const connection = new Connection(rpcUrl, {
    commitment: 'finalized',
    fetchMiddleware(info, init, fetch) {
      const scheduled = Math.max(Date.now(), nextRequest);
      nextRequest = scheduled + 1_000;
      setTimeout(() => fetch(info, init), scheduled - Date.now());
    },
  });
  if (await connection.getGenesisHash() !== devnetVault.genesis) throw new Error('Expected Solana Devnet.');
  const program = address(devnetVault.programId);
  const vaultAddress = address(devnetVault.accounts.vaultState);
  const mints = [devnetVault.tokens.primary, devnetVault.tokens.secondary, devnetVault.tokens.shares].map(
    (token) => address(token.mint),
  );
  const [primaryMint] = mints as [PublicKey, PublicKey, PublicKey];
  const secondaryVault = address(devnetVault.accounts.secondaryVault);
  const result = await connection.getMultipleAccountsInfoAndContext([
    program, vaultAddress, ...mints, secondaryVault,
    ...users.flatMap((user) => [user.owner, user.primaryAta, user.secondaryAta, user.shareAta, user.userCard]),
  ], apply ? 'confirmed' : 'finalized');
  const [programInfo, vaultInfo, primary, secondary, shares, secondaryVaultInfo] = result.value;
  if (!programInfo?.executable || !vaultInfo?.owner.equals(program)) throw new Error('Devnet Vault is unavailable.');
  const state = decodeVaultState(vaultInfo.data);
  if (!state.admin.equals(address(devnetVault.admin)) || !state.token_mint.equals(primaryMint)
      || !state.secondary_token_mint.equals(mints[1]!) || !state.share_mint.equals(mints[2]!)
      || !state.raydium_pool.equals(address(devnetVault.raydium.pool))) throw new Error('Unexpected Vault configuration.');
  const actualSecondary = unpackAccount(secondaryVault, secondaryVaultInfo ?? null, TOKEN_PROGRAM_ID);
  if (!actualSecondary.owner.equals(vaultAddress) || !actualSecondary.mint.equals(mints[1]!)) {
    throw new Error('Unexpected secondary Vault token account.');
  }
  [primary, secondary, shares].forEach((info, index) => {
    const expected = [devnetVault.tokens.primary, devnetVault.tokens.secondary, devnetVault.tokens.shares][index]!;
    if (unpackMint(mints[index]!, info ?? null, TOKEN_PROGRAM_ID).decimals !== expected.decimals) {
      throw new Error('Unexpected SPL mint decimals.');
    }
  });
  const checks = users.map((user, index) => {
    const [system, ...others] = result.value.slice(6 + index * 5, 11 + index * 5);
    const keys = [user.primaryAta, user.secondaryAta, user.shareAta];
    const existing = keys.map((key, i) => {
      const info = others[i];
      if (!info) return null;
      const account = unpackAccount(key, info, TOKEN_PROGRAM_ID);
      if (!account.owner.equals(user.owner) || !account.mint.equals(mints[i]!) || !account.isInitialized || account.isFrozen) {
        throw new Error(`Unexpected or frozen ATA for ${user.owner.toBase58()}.`);
      }
      return account.amount;
    });
    const lamports = system?.lamports ?? 0;
    const deficit = target - (existing[0] ?? 0n);
    return {
      user, keys, existing, lamports, deficit: deficit > 0n ? deficit : 0n,
      userCard: others[3]?.owner.equals(program) ?? false,
    };
  });

  const report = checks.map(({ user, lamports, existing, deficit, userCard }) => ({
    wallet: user.owner.toBase58(), lamports, userCard,
    atas: { primary: existing[0]?.toString() ?? null, secondary: existing[1]?.toString() ?? null, shares: existing[2]?.toString() ?? null },
    primaryTopUpRaw: deficit.toString(),
    fundedForUserFee: lamports >= 5_000,
    ready: lamports >= 5_000 && userCard && deficit === 0n && (existing[0] ?? 0n) >= 10n ** BigInt(devnetVault.tokens.primary.decimals)
      && existing.every((value) => value !== null)
      && canDeposit(state, actualSecondary.amount),
  }));
  console.log(JSON.stringify({ mode, dryRun: !apply, slot: result.context.slot, depositPaused: state.paused,
    positionActive: state.position_active, wallets: report }, null, 2));
  if (!apply || !signer) return;

  let bytes: unknown;
  try {
    bytes = JSON.parse(await readFile(signer, 'utf8'));
  } catch {
    throw new Error('Could not read the supplied Solana CLI signer file.');
  }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error('Expected a Solana CLI signer file.');
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(bytes));
  const transaction = new Transaction({ feePayer: payer.publicKey });
  const source = deriveDemoUser(payer.publicKey).primaryAta;
  let units = 0n;
  let ataCount = 0;
  for (const check of checks) {
    check.keys.forEach((key, index) => {
      if (check.existing[index] === null) {
        transaction.add(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, key, check.user.owner, mints[index]!));
        ataCount += 1;
      }
    });
    if (mode === 'distribute' && check.deficit > 0n) {
      if (check.user.primaryAta.equals(source)) throw new Error('Source wallet cannot top up its own token account.');
      units += check.deficit;
      transaction.add(createTransferCheckedInstruction(
        source, primaryMint, check.user.primaryAta, payer.publicKey, check.deficit, devnetVault.tokens.primary.decimals,
      ));
    }
  }
  if (!transaction.instructions.length) return;
  const [balance, sourceInfo, rent] = await Promise.all([
    connection.getBalance(payer.publicKey, 'confirmed'),
    units > 0n ? connection.getAccountInfo(source, 'confirmed') : null,
    ataCount > 0 ? connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE) : 0,
  ]);
  if (units > 0n) {
    const tokens = unpackAccount(source, sourceInfo);
    if (!tokens.owner.equals(payer.publicKey) || !tokens.mint.equals(primaryMint) || tokens.isFrozen || tokens.amount < units) {
      throw new Error('Signer source ATA cannot fund the requested top-up.');
    }
  }
  const block = await connection.getLatestBlockhash('confirmed');
  transaction.recentBlockhash = block.blockhash;
  const fee = (await connection.getFeeForMessage(transaction.compileMessage(), 'confirmed')).value;
  if (fee === null || balance < fee + ataCount * rent) throw new Error('Signer lacks SOL for fees and ATA rent.');
  transaction.sign(payer);
  if (!transaction.signature) throw new Error('Missing transaction signature.');
  const signature = utils.bytes.bs58.encode(transaction.signature);
  console.log(JSON.stringify({ signature, explorer: explorerTransaction(signature, 'devnet') }));
  const submitted = await connection.sendRawTransaction(transaction.serialize(), { preflightCommitment: 'confirmed', maxRetries: 2 });
  if (submitted !== signature) throw new Error('Unexpected RPC transaction signature. Inspect the printed signature.');
  const confirmation = await connection.confirmTransaction({ ...block, signature }, 'finalized');
  if (confirmation.value.err) throw new Error('Transaction finalized with an error. Inspect the printed signature.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Demo setup failed.';
  console.error(message.replaceAll(rpcUrl, '[configured RPC]').replace(/https?:\/\/\S+/g, '[RPC URL]'));
  process.exitCode = 1;
});
