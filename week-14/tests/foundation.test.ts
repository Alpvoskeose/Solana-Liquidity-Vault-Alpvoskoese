import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PublicKey } from '@solana/web3.js';
import { canDeposit, canWithdraw, deriveDemoUser, deriveVaultAccounts, isEcoPatron } from '../src/blockchain/vault';
import { devnetVault, explorerTransaction, isLocalGenesis, vaultIdl } from '../src/config/vault';
import { isLocale, messages, pageFromHash, pages } from '../src/localization/messages';
import { demoDesignProvider } from '../src/services/design';

test('IDL and PDA addresses match published Week 13 configuration', () => {
  const p = deriveVaultAccounts(new PublicKey(devnetVault.programId), new PublicKey(devnetVault.tokens.primary.mint));
  assert.equal(vaultIdl.address, devnetVault.programId);
  assert.equal(p.vaultState.toBase58(), devnetVault.accounts.vaultState);
  assert.equal(p.primaryVault.toBase58(), devnetVault.accounts.primaryVault);
  assert.equal(p.secondaryVault.toBase58(), devnetVault.accounts.secondaryVault);
  assert.equal(p.shareMint.toBase58(), devnetVault.tokens.shares.mint);
  assert.equal(deriveDemoUser(new PublicKey(devnetVault.admin)).primaryAta.toBase58(), devnetVault.accounts.fee);
});

test('Vault mode gates preserve paused withdrawals and block both flows with secondary assets', () => {
  const state = { paused: false, position_active: false, secondary_total_tokens: 0n };
  assert.equal(canDeposit(state, 0n), true);
  assert.equal(canDeposit({ ...state, paused: true }, 0n), false);
  assert.equal(canWithdraw({ ...state, paused: true }, 0n), true);
  assert.equal(canWithdraw({ ...state, position_active: true }, 0n), false);
  assert.equal(canWithdraw({ ...state, secondary_total_tokens: 1n }, 0n), false);
  assert.equal(canDeposit(state, 1n), false);
  assert.equal(isEcoPatron(1n), true);
  assert.equal(isEcoPatron(0n), false);
  assert.match(explorerTransaction('signature', 'devnet'), /cluster=devnet/);
  assert.equal(isLocalGenesis(devnetVault.genesis), false);
  assert.equal(isLocalGenesis('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2dMd'), false);
});

test('all routes have all three translations and demo concepts are labelled', async () => {
  assert.equal(isLocale('kk'), true);
  assert.equal(isLocale('toString'), false);
  for (const page of pages) {
    assert.equal(pageFromHash(`#/${page}`), page);
    for (const locale of Object.values(messages)) assert.ok(locale.pages[page].description);
  }
  assert.equal(pageFromHash('#/unknown'), 'home');
  const designs = await demoDesignProvider.list({ garment: 'denim-jacket', style: 'workwear' });
  assert.equal(designs.length, 1);
  assert.equal(designs[0]?.source, 'demo');
});
