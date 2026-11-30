import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Keypair, SystemProgram, type PublicKey } from '@solana/web3.js';
import {
  availableActions, buildFundOrder, buildSettlement, escrowOutcomeObserved, escrowProgram, maxOrderSeconds,
  orderAddress, orderIdBytes, orderPhase, parseSol, termsKey, type EscrowOrder, type FundingTerms,
} from '../src/blockchain/escrow';
import { programId as vaultProgram } from '../src/blockchain/instructions';
import type { PendingTransaction } from '../src/blockchain/transaction';
import { escrowText } from '../src/localization/escrow';
import idl from '../escrow/idl/order_escrow.json';

const client = Keypair.generate().publicKey;
const maker = Keypair.generate().publicKey;
const arbiter = Keypair.generate().publicKey;
const outsider = Keypair.generate().publicKey;
const id = '5f68f8e4-3ea7-4e12-97b7-50a6acf5a844';
const terms: FundingTerms = { id, client, maker, arbiter, amount: 1_000_000n, deadline: 200, arbitrationSeconds: 20 };
const order: EscrowOrder = {
  ...terms, address: orderAddress(client, id), createdAt: 100, arbitrationEnd: 220, status: 'funded',
};

test('Escrow is independent of Vault and creation encodes exact SOL, UUID and immutable recipients', () => {
  assert(!escrowProgram.equals(vaultProgram));
  assert.notEqual(orderAddress(outsider, id).toBase58(), order.address.toBase58());
  assert.equal(parseSol('0,001000001'), 1_000_001n);
  const [ix] = buildFundOrder(terms, 100).instructions;
  assert(ix?.programId.equals(escrowProgram));
  assert.deepEqual(ix?.data.subarray(0, 8), Buffer.from(idl.instructions[0]!.discriminator));
  assert.deepEqual(ix?.data.subarray(8, 24), orderIdBytes(id));
  assert.equal(ix?.data.readBigUInt64LE(24), terms.amount);
  assert.equal(ix?.data.readBigInt64LE(32), 200n);
  assert.equal(ix?.data.readBigInt64LE(40), 20n);
  assert.deepEqual(ix?.keys.map((item) => item.pubkey.toBase58()),
    [client, maker, arbiter, order.address, SystemProgram.programId].map((key) => key.toBase58()));
  assert(ix?.keys[0]?.isSigner);
  assert.throws(() => buildFundOrder({ ...terms, amount: 0n }, 100), /escrowAmount/);
  assert.throws(() => buildFundOrder({ ...terms, maker: client }, 100), /escrowParticipants/);
  assert.throws(() => buildFundOrder({ ...terms, deadline: 100 + maxOrderSeconds + 1 }, 100), /escrowSchedule/);
});

test('available actions obey signer and disjoint time intervals; terminal state has no actions', () => {
  const actions = (actor: PublicKey, now: number) => availableActions(order, actor, now);
  assert.deepEqual(actions(client, 199), ['releaseOrder']);
  assert.deepEqual(actions(maker, 199), ['refundOrder']);
  assert.deepEqual(actions(arbiter, 199), []);
  assert.equal(orderPhase(order, 200), 'arbitration');
  assert.deepEqual(actions(arbiter, 200), ['releaseOrder', 'refundOrder']);
  assert.deepEqual(actions(arbiter, 219), ['releaseOrder', 'refundOrder']);
  assert.deepEqual(actions(client, 200), []);
  assert.equal(orderPhase(order, 220), 'returnWindow');
  assert.deepEqual(actions(arbiter, 220), []);
  assert.deepEqual(actions(client, 220), ['refundOrder']);
  assert.deepEqual(actions(outsider, 220), []);
  assert.deepEqual(availableActions({ ...order, status: 'refunded' }, client, 240), []);
  assert.throws(() => buildSettlement(order, outsider, 220, 'refundOrder'), /escrowUnauthorized/);
  assert(buildSettlement(order, client, 199, 'releaseOrder').instructions[0]?.keys[2]?.pubkey.equals(maker));
  assert(buildSettlement(order, maker, 199, 'refundOrder').instructions[0]?.keys[2]?.pubkey.equals(client));
});

test('unknown outcomes reconcile only against the exact on-chain PDA and original economic terms', () => {
  const pending: PendingTransaction = {
    signature: '1'.repeat(87), lastValidBlockHeight: 1, action: 'fundOrder',
    target: order.address.toBase58(), expectedTerms: termsKey(order),
  };
  assert(!escrowOutcomeObserved(null, pending));
  assert(!escrowOutcomeObserved({ ...order, maker: outsider }, pending));
  assert(!escrowOutcomeObserved({ ...order, address: outsider }, pending));
  assert(escrowOutcomeObserved(order, pending));
  assert(!escrowOutcomeObserved(order, { ...pending, action: 'refundOrder' }));
  assert(escrowOutcomeObserved({ ...order, status: 'refunded' }, { ...pending, action: 'refundOrder' }));
  assert.notEqual(escrowText('kk', 'escrowReconciled'), escrowText('en', 'escrowReconciled'));
});
