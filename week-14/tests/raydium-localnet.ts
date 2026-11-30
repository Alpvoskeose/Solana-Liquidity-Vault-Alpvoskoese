import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAssociatedTokenAccountIdempotentInstruction, createBurnInstruction, createMintToInstruction } from '@solana/spl-token';
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { displayAmount } from '../src/blockchain/amounts';
import { buildAdminOperation } from '../src/blockchain/clmm';
import { addresses as a, vaultInstruction } from '../src/blockchain/instructions';
import { prepareTransaction, recoverSignature } from '../src/blockchain/transaction';
import { deriveDemoUser } from '../src/blockchain/vault';
import { buildUserOperation, readVault, sumBalance, type Operation } from '../src/blockchain/vault-client';
import { devnetVault, isLocalGenesis } from '../src/config/vault';

const endpoint = new URL(process.env.FIXTURE_URL ?? '');
assert.equal(endpoint.hostname, '127.0.0.1');
const rpc = new Connection(endpoint.toString(), 'confirmed');
assert(isLocalGenesis(await rpc.getGenesisHash()));
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.FIXTURE_WALLET!, 'utf8'))));
const owner = payer.publicKey;
const outsider = Keypair.generate().publicKey;
const addresses = deriveDemoUser(owner);
const initial = new Transaction().add(
  SystemProgram.transfer({ fromPubkey: owner, toPubkey: outsider, lamports: 10_000_000 }),
  createAssociatedTokenAccountIdempotentInstruction(owner, a.fee_wallet, new PublicKey(devnetVault.admin), a.token_mint),
  createAssociatedTokenAccountIdempotentInstruction(owner, addresses.primaryAta, owner, a.token_mint),
  createMintToInstruction(a.token_mint, addresses.primaryAta, owner, 4_000_000),
  vaultInstruction('initialize_vault', {}, { ...a, admin: owner, raydium_pool: a.pool_state }),
);
await sendAndConfirmTransaction(rpc, initial, [payer], { commitment: 'confirmed' });

async function send(operation: Operation, requireCpi = false) {
  const { tx, lastValidBlockHeight } = await prepareTransaction(rpc, owner, operation);
  const message = tx.serializeMessage();
  tx.sign(payer);
  const signature = recoverSignature(message, tx);
  assert.equal(await rpc.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' }), signature);
  const summary = await rpc.confirmTransaction({ blockhash: tx.recentBlockhash!, lastValidBlockHeight, signature }, 'confirmed');
  assert.equal(summary.value.err, null);
  if (requireCpi) {
    let receipt = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      receipt = await rpc.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      if (receipt) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert(receipt, 'Confirmed Localnet transaction did not become available from RPC');
    const raydium = new PublicKey(devnetVault.raydium.programId);
    assert(receipt?.meta?.innerInstructions?.some(({ instructions }) => instructions.some(
      (ix) => receipt.transaction.message.staticAccountKeys[ix.programIdIndex]?.equals(raydium),
    )));
  }
  console.log(operation.action, signature);
}

let snap = await readVault(rpc, owner);
assert.equal(snap.card, null);
assert.equal(snap.vault.shares, 0n);
await send(buildUserOperation(snap, owner, 'deposit', '3'));
snap = await readVault(rpc, owner);
assert(snap.card);
assert.equal(snap.vault.shares, 2_970_000n);
assert.equal(sumBalance(snap.balances.shares), snap.vault.shares);
await assert.rejects(() => buildAdminOperation(rpc, snap, outsider, 'swap', '0.4'), /unauthorized/);
const swap = await buildAdminOperation(rpc, snap, owner, 'swap', '0.4');
const otherSigner = {
  ...swap, instructions: swap.instructions.map((ix) => new TransactionInstruction({
    programId: ix.programId, data: ix.data, keys: ix.keys.map((key) => ({
      ...key, pubkey: key.isSigner && key.pubkey.equals(owner) ? outsider : key.pubkey,
    })),
  })),
};
await assert.rejects(() => prepareTransaction(rpc, outsider, otherSigner), /unauthorized/);
await send(swap, true);
snap = await readVault(rpc, owner);
assert.equal(snap.vault.primary, 2_570_000n);
assert(snap.vault.secondary > 0n);
await send(await buildAdminOperation(rpc, snap, owner, 'open', '0.2'), true);
snap = await readVault(rpc, owner);
assert(snap.state.position_active);
assert.equal(snap.state.position_nonce.toString(), '1');
assert.throws(() => buildUserOperation(snap, owner, 'withdraw', '1'), /activeBlocked/);
await send(await buildAdminOperation(rpc, snap, owner, 'collect', ''), true);
snap = await readVault(rpc, owner);
await send(await buildAdminOperation(rpc, snap, owner, 'close', ''), true);
snap = await readVault(rpc, owner);
assert(!snap.state.position_active);
await send(await buildAdminOperation(rpc, snap, owner, 'swap', displayAmount(snap.vault.secondary), true), true);
snap = await readVault(rpc, owner);
assert.equal(snap.vault.secondary, 0n);
await send(buildUserOperation(snap, owner, 'withdraw', displayAmount(snap.vault.shares)));
snap = await readVault(rpc, owner);
assert.equal(snap.vault.shares, 0n);
assert.equal(snap.vault.primary, 0n);
console.log('Localnet real CPI lifecycle and final redemption passed.');

// Keep the availability check at the end. This validator is discarded by the test runner.
await send(buildUserOperation(snap, owner, 'deposit', '2'));
snap = await readVault(rpc, owner);
await send(await buildAdminOperation(rpc, snap, owner, 'swap', '0.4'), true);
snap = await readVault(rpc, owner);
await send(await buildAdminOperation(rpc, snap, owner, 'open', '0.2'), true);
const active = await readVault(rpc, owner);
const settlement = await Promise.all((['collect', 'close'] as const).map((action) => buildAdminOperation(rpc, active, owner, action, '')));
await sendAndConfirmTransaction(rpc, new Transaction().add(
  createBurnInstruction(addresses.shareAta, a.share_mint, owner, 1n),
), [payer], { commitment: 'confirmed' });
const afterBurn = await readVault(rpc, owner);
assert.equal(afterBurn.vault.shares, active.vault.shares - 1n);
assert.deepEqual({ ...afterBurn.vault, shares: active.vault.shares }, active.vault);
assert(afterBurn.state.position_active);
assert.throws(() => buildUserOperation(afterBurn, owner, 'withdraw', '1'), /activeBlocked/);
for (const { instructions } of settlement) {
  const tx = new Transaction({ feePayer: owner, ...await rpc.getLatestBlockhash() }).add(...instructions);
  const simulated = await rpc.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false });
  assert(simulated.value.err);
  assert.match(simulated.value.logs?.join('\n') ?? '', /InvalidVaultState/);
}
console.log('Localnet availability regression: external SPL burn reduced live supply; active CLMM settlement rejected while Vault token balances stayed intact.');
