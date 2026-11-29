import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Keypair, SystemProgram, Transaction, type Connection } from '@solana/web3.js';
import { displayAmount, parseAmount } from '../src/blockchain/amounts';
import { addresses as a, programId } from '../src/blockchain/instructions';
import { inspectTransaction, loadPending, prepareTransaction, recoverSignature } from '../src/blockchain/transaction';
import { deriveDemoUser, type VaultState } from '../src/blockchain/vault';
import { adminBlock, buildUserOperation, operationBlock, sumBalance, type VaultSnapshot } from '../src/blockchain/vault-client';
import { vaultIdl } from '../src/config/vault';
import { AdminTab, DataRows } from '../src/pages/VaultPage';
import { vaultText } from '../src/localization/vault';

const payer = Keypair.generate();
const admin = Keypair.generate();
const user = deriveDemoUser(payer.publicKey);
const state: VaultState = {
  admin: admin.publicKey,
  token_mint: a.token_mint, secondary_token_mint: a.secondary_token_mint, vault_token_account: a.vault_token_account,
  secondary_vault_token_account: a.secondary_vault_token_account, share_mint: a.share_mint, raydium_pool: a.pool_state,
  fee_wallet: a.fee_wallet, position_active: false, paused: false, total_tokens: 1_979_067n, secondary_total_tokens: 0n,
  total_shares: 1_980_000n, position_nft_mint: SystemProgram.programId, position_nft_account: SystemProgram.programId,
  personal_position: SystemProgram.programId, position_nonce: 2n, position_tick_lower: 0, position_tick_upper: 0,
  position_liquidity: 0n, fees_collected_primary: 0n, fees_collected_secondary: 0n,
};
const base: VaultSnapshot = {
  owner: payer.publicKey, card: null, lamports: 20_000_000n, state,
  vault: { primary: 1_979_067n, secondary: 0n, shares: 1_980_000n },
  balances: {
    primary: [{ address: user.primaryAta, amount: 3_000_000n, frozen: false }],
    secondary: [],
    shares: [{ address: Keypair.generate().publicKey, amount: 1_500_000n, frozen: false }],
  },
};

test('integer amounts accept localized separators and reject zero, exponent, extra precision and overflow', () => {
  assert.equal(parseAmount('1,000001'), 1_000_001n);
  assert.equal(displayAmount(1_000_001n), '1.000001');
  assert.equal(parseAmount('18446744073709.551615'), (1n << 64n) - 1n);
  for (const input of ['0', '-1', '1e2', '1.1234567', '18446744073709.551616']) assert.throws(() => parseAmount(input), /amount/);
});

test('deposit uses real IDL bytes and adds missing user card and share ATA atomically', () => {
  const pending = buildUserOperation(base, payer.publicKey, 'deposit', '1');
  const [card, ata, deposit] = pending.instructions;
  assert.equal(pending.instructions.length, 3);
  assert(card?.keys.some((key) => key.pubkey.equals(user.userCard)));
  assert(!ata?.programId.equals(programId));
  assert(deposit?.programId.equals(programId));
  assert.deepEqual(deposit?.data.subarray(0, 8), Buffer.from(vaultIdl.instructions.find(({ name }) => name === 'deposit')!.discriminator));
  assert.equal(deposit?.data.readBigUInt64LE(8), 1_000_000n);
  assert(pending.details.some(([key, value]) => key === 'depositFee' && value === '10000'));
  assert.throws(() => buildUserOperation(base, payer.publicKey, 'deposit', '0.5'), /minimumDeposit/);
});

test('withdraw uses a non-ATA share source, allows pause exits and refuses inconsistent state', () => {
  const paused = { ...base, state: { ...state, paused: true } };
  assert.equal(operationBlock(paused, 'deposit'), 'pausedBlocked');
  const result = buildUserOperation(paused, payer.publicKey, 'withdraw', '1');
  assert(result.instructions.at(-1)?.keys.some((key) => key.pubkey.equals(base.balances.shares[0]!.address)));
  assert.equal(sumBalance(base.balances.shares), 1_500_000n);
  assert.equal(operationBlock({ ...base, vault: { ...base.vault, secondary: 1n } }, 'withdraw'), 'secondaryBlocked');
  assert.equal(operationBlock({ ...base, vault: { ...base.vault, shares: 0n } }, 'deposit'), 'accountingBlocked');
  assert.throws(() => buildUserOperation(base, admin.publicKey, 'withdraw', '1'), /walletChanged/);
});

test('rendered Admin control agrees with on-chain authority and localized metrics are escaped', () => {
  const tab = (owner: typeof payer.publicKey) => renderToStaticMarkup(createElement(AdminTab, {
    allowed: adminBlock(base, owner, 'swap') !== 'unauthorized',
    active: true, label: vaultText('kk', 'admin'), show() {},
  }));
  assert.equal(tab(payer.publicKey), '');
  assert.match(tab(admin.publicKey), /aria-pressed="true".*Әкімшілік/);
  const metric = renderToStaticMarkup(createElement(DataRows, { items: [[vaultText('ru', 'shares'), '1.98']] }));
  assert.match(metric, /Доли.*1\.98/);
  assert.notEqual(vaultText('kk', 'rejected'), vaultText('en', 'rejected'));
});

test('signed output must match preview, and RPC simulation blocks slippage before signing', async () => {
  const op = buildUserOperation(base, payer.publicKey, 'deposit', '1');
  const fake = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 99 }),
    simulateTransaction: async () => ({ value: { err: {}, logs: ['TooLittleOutputReceived'] } }),
  } as unknown as Connection;
  await assert.rejects(prepareTransaction(fake, payer.publicKey, op), /slippageError/);
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(...op.instructions);
  const message = tx.serializeMessage();
  tx.sign(payer);
  assert.match(recoverSignature(message, tx), /^[1-9A-HJ-NP-Za-km-z]+$/);
  assert.throws(() => recoverSignature(Buffer.alloc(message.length), tx), /invalidSignature/);
});

test('unknown signature status never authorizes replay, and finalized failures are recognized', async () => {
  const pending = { action: 'deposit' as const, signature: '1'.repeat(87), lastValidBlockHeight: 10 };
  const expired = {
    getSignatureStatuses: async () => ({ value: [null] }), getBlockHeight: async () => 11, getTransaction: async () => null,
  };
  assert.deepEqual(await inspectTransaction(expired as unknown as Connection, pending), { status: 'unknown' });
  const observed = { ...expired, getSignatureStatuses: async () => ({ value: [
    { confirmationStatus: 'finalized', slot: 18, err: { InstructionError: [0, 'InvalidArgument'] } },
  ] }) };
  assert.equal((await inspectTransaction(observed as unknown as Connection, pending)).status, 'failed');
  assert.deepEqual(loadPending({ getItem: () => JSON.stringify(pending) }, 'key'), pending);
  assert.throws(() => loadPending({ getItem: () => '{}' }, 'key'), /storageBlocked/);
});
