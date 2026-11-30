import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { availableActions, buildFundOrder, buildSettlement, escrowOutcomeObserved, findOrders, orderAddress, readEscrowClock, readOrder, termsKey, type EscrowOrder } from '../src/blockchain/escrow';
import { isLocalGenesis } from '../src/config/vault';
import type { Operation } from '../src/blockchain/vault-client';

const rpc = new Connection(process.env.ESCROW_LOCALNET!, 'confirmed');
assert.equal(new URL(rpc.rpcEndpoint).hostname, '127.0.0.1');
assert(isLocalGenesis(await rpc.getGenesisHash()));
const feePayer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.ESCROW_PAYER!, 'utf8'))));
const client = Keypair.generate();
const maker = Keypair.generate();
const arbiter = Keypair.generate();
const outsider = Keypair.generate();
const amount = 3_000_000n;
const balance = async (key: PublicKey) => BigInt(await rpc.getBalance(key, 'finalized'));

async function send(instructions: TransactionInstruction[], ...signers: Keypair[]) {
  const block = await rpc.getLatestBlockhash('confirmed');
  const tx = new Transaction({ ...block, feePayer: feePayer.publicKey }).add(...instructions);
  tx.sign(feePayer, ...signers);
  const signature = await rpc.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' });
  const confirmation = await rpc.confirmTransaction({ ...block, signature }, 'finalized');
  assert.equal(confirmation.value.err, null);
  return signature;
}

async function reject(op: Operation, pattern: RegExp) {
  const tx = new Transaction({ ...await rpc.getLatestBlockhash(), feePayer: feePayer.publicKey }).add(...op.instructions);
  const result = await rpc.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
    sigVerify: false, commitment: 'confirmed',
  });
  assert(result.value.err, 'expected on-chain rejection');
  assert.match(result.value.logs?.join('\n') ?? '', pattern);
}

await send([client, maker, arbiter, outsider].map((role) => SystemProgram.transfer({
  fromPubkey: feePayer.publicKey, toPubkey: role.publicKey, lamports: 100_000_000,
})));

function fund(now: number, wait: number, period: number) {
  const id = randomUUID();
  const op = buildFundOrder({
    id, client: client.publicKey, maker: maker.publicKey, arbiter: arbiter.publicKey,
    amount, deadline: now + wait, arbitrationSeconds: period,
  }, now);
  return { op, address: orderAddress(client.publicKey, id) };
}

function replace(op: Operation, change: (ix: TransactionInstruction) => TransactionInstruction): Operation {
  return { ...op, instructions: op.instructions.map(change) };
}

function mutateData(op: Operation, write: (data: Buffer) => void) {
  return replace(op, (ix) => {
    const data = Buffer.from(ix.data);
    write(data);
    return new TransactionInstruction({ programId: ix.programId, keys: ix.keys, data });
  });
}

function withAccount(op: Operation, index: number, key: PublicKey) {
  return replace(op, (ix) => new TransactionInstruction({
    programId: ix.programId, data: ix.data,
    keys: ix.keys.map((meta, i) => i === index ? { ...meta, pubkey: key } : meta),
  }));
}

const now = await readEscrowClock(rpc);
const first = fund(now, 120, 60);
const second = fund(now, 120, 60);
const invalid = fund(now, 120, 60);
const clientBefore = await balance(client.publicKey);
await reject(mutateData(invalid.op, (data) => data.writeBigUInt64LE(0n, 24)), /InvalidAmount/);
await reject(mutateData(invalid.op, (data) => data.writeBigInt64LE(BigInt(now - 1), 32)), /InvalidSchedule/);
await reject(mutateData(invalid.op, (data) => data.writeBigInt64LE(0n, 40)), /InvalidSchedule/);
await reject(mutateData(invalid.op, (data) => data.writeBigUInt64LE(300_000_000n, 24)), /insufficient|Transfer: insufficient/i);
const failedBlock = await rpc.getLatestBlockhash();
const unfunded = new Transaction({ ...failedBlock, feePayer: feePayer.publicKey }).add(
  ...mutateData(invalid.op, (data) => data.writeBigUInt64LE(300_000_000n, 24)).instructions,
);
unfunded.sign(feePayer, client);
const failedSignature = await rpc.sendRawTransaction(unfunded.serialize(), { skipPreflight: true });
const failed = await rpc.confirmTransaction({ ...failedBlock, signature: failedSignature }, 'finalized');
assert(failed.value.err, 'insufficient funding must roll back PDA initialization');
assert.equal(await readOrder(rpc, invalid.address), null);
assert.equal(await balance(client.publicKey), clientBefore);
await send([...first.op.instructions, ...second.op.instructions], client);
const rent = BigInt(await rpc.getMinimumBalanceForRentExemption(154));
assert.equal(clientBefore - await balance(client.publicKey), 2n * (amount + rent));
assert.equal(await balance(first.address), amount + rent);
assert.equal(await balance(second.address), amount + rent);
await reject(first.op, /already in use|already initialized/i);
const firstOnChain = (await readOrder(rpc, first.address))!;
const secondOnChain = (await readOrder(rpc, second.address))!;
assert.equal(firstOnChain.status, 'funded');
assert.equal(termsKey(firstOnChain), first.op.expectedTerms);
for (const role of [client, maker, arbiter]) {
  assert.equal((await findOrders(rpc, role.publicKey)).length, 2);
}
assert.deepEqual(await findOrders(rpc, outsider.publicKey), []);
// Ignore the submission acknowledgement and reconcile only from the finalized order PDA.
const lostAcknowledgement = {
  action: 'fundOrder' as const, signature: '1'.repeat(87), lastValidBlockHeight: 0,
  target: first.address.toBase58(), expectedTerms: first.op.expectedTerms,
};
assert(escrowOutcomeObserved(await readOrder(rpc, first.address), lostAcknowledgement));
assert(!escrowOutcomeObserved(await readOrder(rpc, invalid.address), lostAcknowledgement));
assert(!escrowOutcomeObserved(await readOrder(rpc, second.address), lostAcknowledgement));

const release = buildSettlement(firstOnChain, client.publicKey, now, 'releaseOrder');
await reject(withAccount(release, 0, outsider.publicKey), /EscrowUnauthorized/);
await reject(withAccount(release, 2, outsider.publicKey), /WrongDestination/);
await reject(withAccount(release, 0, arbiter.publicKey), /EscrowUnauthorized/);
await send([SystemProgram.transfer({ fromPubkey: feePayer.publicKey, toPubkey: first.address, lamports: 12_345 })]);
const makerBefore = await balance(maker.publicKey);
await send(release.instructions, client);
assert.equal(await balance(maker.publicKey) - makerBefore, amount);
assert.equal(await balance(first.address), rent + 12_345n);
assert.equal((await readOrder(rpc, first.address))?.status, 'released');
await reject(release, /TerminalOrder/);
await reject(first.op, /already in use|already initialized/i);
const refund = buildSettlement(secondOnChain, maker.publicKey, now, 'refundOrder');
await reject(withAccount(refund, 2, outsider.publicKey), /WrongDestination/);
const refundedBalance = await balance(client.publicKey);
await send(refund.instructions, maker);
assert.equal(await balance(client.publicKey) - refundedBalance, amount);
assert.equal(await balance(second.address), rent);
assert.equal((await readOrder(rpc, second.address))?.status, 'refunded');
await reject(refund, /TerminalOrder/);

const phaseNow = await readEscrowClock(rpc);
const timed = [fund(phaseNow, 8, 8), fund(phaseNow, 8, 8), fund(phaseNow, 8, 8)];
await send(timed.flatMap(({ op }) => op.instructions), client);
const [timedRelease, timedRefund, timedExpiry] = await Promise.all(timed.map(async ({ address }) => (await readOrder(rpc, address))!)) as [EscrowOrder, EscrowOrder, EscrowOrder];
const potentialRelease = buildSettlement(timedRelease, arbiter.publicKey, timedRelease.deadline, 'releaseOrder');
const potentialRefund = buildSettlement(timedRefund, arbiter.publicKey, timedRefund.deadline, 'refundOrder');
await reject(potentialRelease, /EscrowUnauthorized/);
const waitUntil = async (boundary: number) => {
  for (let n = 0; n < 120; n++) {
    if (await readEscrowClock(rpc) >= boundary) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Localnet clock did not reach boundary');
};
await waitUntil(timedRelease.deadline);
await reject(withAccount(potentialRelease, 0, client.publicKey), /EscrowUnauthorized/);
await reject(withAccount(potentialRefund, 0, maker.publicKey), /EscrowUnauthorized/);
const [clientPrior, makerPrior, arbiterPrior] = await Promise.all(
  [client, maker, arbiter].map((role) => balance(role.publicKey)),
);
await send([...potentialRelease.instructions, ...potentialRefund.instructions], arbiter);
assert.equal(await balance(client.publicKey) - clientPrior!, amount);
assert.equal(await balance(maker.publicKey) - makerPrior!, amount);
assert.equal(await balance(arbiter.publicKey), arbiterPrior);
assert.equal(await balance(timedRelease.address), rent);
assert.equal(await balance(timedRefund.address), rent);
assert.equal((await readOrder(rpc, timedRelease.address))?.status, 'released');
assert.equal((await readOrder(rpc, timedRefund.address))?.status, 'refunded');
const expiredRelease = buildSettlement(timedExpiry, arbiter.publicKey, timedExpiry.deadline, 'releaseOrder');
const expiredRefund = buildSettlement(timedExpiry, client.publicKey, timedExpiry.arbitrationEnd, 'refundOrder');
await waitUntil(timedExpiry.arbitrationEnd);
await reject(expiredRelease, /EscrowUnauthorized/);
const beforeExpiryRefund = await balance(client.publicKey);
await send(expiredRefund.instructions, client);
assert.equal(await balance(client.publicKey) - beforeExpiryRefund, amount);
assert.equal(await balance(timedExpiry.address), rent);
assert.deepEqual(availableActions((await readOrder(rpc, timedExpiry.address))!, client.publicKey, timedExpiry.arbitrationEnd), []);
console.log('Escrow Localnet passed: 5 independent orders, lamport accounting, PDA recovery, guard failures, arbitration and timeout.');
