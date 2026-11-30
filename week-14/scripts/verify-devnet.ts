import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Connection, PublicKey } from '@solana/web3.js';
import { PoolInfoLayout } from '@raydium-io/raydium-sdk-v2';
import { readOrder } from '../src/blockchain/escrow';
import { readVault } from '../src/blockchain/vault-client';
import { devnetVault } from '../src/config/vault';

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const checksum = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
let nextRequest = 0;
const rpc = new Connection(devnetVault.rpc, {
  commitment: 'finalized',
  fetchMiddleware(info, init, fetch) {
    const now = Date.now();
    const slot = Math.max(nextRequest, now);
    nextRequest = slot + 1_000;
    setTimeout(() => fetch(info, init), slot - now);
  },
});
assert.equal(await rpc.getGenesisHash(), devnetVault.genesis);

const programs = [
  { id: devnetVault.programId, data: devnetVault.programData, path: '../../week-13', name: 'liquidity_vault' },
  { id: '2GQrEeMiNQFpzMyESucpfymbcm8dKYwnQEjf9M8sQFmD', data: '5eseZYKsLnN4Jda8ad8xebSWDbcyQbyAg19GpUzTFAhi',
    path: '../escrow', name: 'order_escrow' },
];
const addresses = programs.flatMap(({ id, data }) => [new PublicKey(id), new PublicKey(data)]);
const deployments = await rpc.getMultipleAccountsInfoAndContext(addresses, 'finalized');
const binaries = programs.map(({ id, data, path, name }, index) => {
  const local = read(`${path}/target/deploy/${name}.so`);
  const idl = read(`${path}/idl/${name}.json`);
  assert(idl.equals(read(`${path}/target/idl/${name}.json`)));
  assert.equal(JSON.parse(idl.toString()).address, id);
  const program = deployments.value[index * 2];
  const programData = deployments.value[index * 2 + 1];
  assert(program?.executable && programData);
  assert.equal(program.owner.toBase58(), loader);
  assert.equal(programData.owner.toBase58(), loader);
  assert.equal(program.data.readUInt32LE(), 2);
  assert.equal(new PublicKey(program.data.subarray(4, 36)).toBase58(), data);
  assert.equal(programData.data.readUInt32LE(), 3);
  assert.equal(programData.data[12], 1);
  const elf = programData.data.subarray(45, 45 + local.length);
  assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46');
  assert(elf.equals(local));
  assert(programData.data.subarray(45 + local.length).every((byte) => byte === 0));
  return { id, data, bytes: elf.length, sha256: checksum(elf), idlSha256: checksum(idl),
    upgradeSlot: Number(programData.data.readBigUInt64LE(4)),
    authority: new PublicKey(programData.data.subarray(13, 45)).toBase58() };
});

const documents = ['../CORE_WEB3.md', '../ESCROW.md'].map((path) => read(path).toString());
const historical = JSON.parse(read('../../week-13/devnet-vault.json').toString());
const signatures = [...new Set([
  ...documents.flatMap((doc) => Array.from(doc.matchAll(/explorer\.solana\.com\/tx\/([1-9A-HJ-NP-Za-km-z]+)/g), (m) => m[1])),
  ...Object.values(historical.transactions) as string[],
  ...historical.positions.flatMap((p: { openSignature: string; closeSignature: string }) => [p.openSignature, p.closeSignature]),
  ...historical.operations.map((entry: { signature: string }) => entry.signature),
])];
const { value: statuses } = await rpc.getSignatureStatuses(signatures, { searchTransactionHistory: true });
const savedTransactions = statuses.map((s, i) => ({ signature: signatures[i], slot: s?.slot ?? null,
  status: s?.confirmationStatus ?? null, error: s?.err ?? null }));

const vault = await readVault(rpc, undefined, deployments.context.slot);
const closedPositions = await rpc.getMultipleAccountsInfo(historical.positions.flatMap(
  (p: { personalPosition: string; nftAccount: string }) => [new PublicKey(p.personalPosition), new PublicKey(p.nftAccount)]), 'finalized');
const poolInfo = await rpc.getAccountInfo(new PublicKey(devnetVault.raydium.pool), 'finalized');
assert.equal(poolInfo?.owner.toBase58(), devnetVault.raydium.programId);
const pool = PoolInfoLayout.decode(poolInfo!.data);
const escrowAddresses = [...new Set(Array.from(documents[1]!.matchAll(/explorer\.solana\.com\/address\/([1-9A-HJ-NP-Za-km-z]+)/g), (m) => m[1]!))];
const orders = await Promise.all(escrowAddresses.map(async (address) => {
  const key = new PublicKey(address);
  const order = await readOrder(rpc, key, deployments.context.slot);
  assert(order);
  return { address, status: order.status, amount: order.amount.toString(), balance: await rpc.getBalance(key, 'finalized') };
}));
const sponsorLamports = await rpc.getBalance(new PublicKey(devnetVault.admin), 'finalized');
console.log(JSON.stringify({ cluster: 'devnet', programContextSlot: deployments.context.slot, binaries, savedTransactions,
  vault: { address: devnetVault.accounts.vaultState, primary: `${vault.vault.primary}`, secondary: `${vault.vault.secondary}`,
    supply: `${vault.vault.shares}`, trackedPrimary: vault.state.total_tokens.toString(),
    trackedSecondary: vault.state.secondary_total_tokens.toString(), trackedSupply: vault.state.total_shares.toString(),
    activePosition: vault.state.position_active, positionNonce: vault.state.position_nonce.toString() },
  clmm: { pool: devnetVault.raydium.pool, tick: pool.tickCurrent, liquidity: pool.liquidity.toString(),
    historicalPersonalPositionsAndNftAccountsAbsent: closedPositions.map((account) => account === null) }, orders, sponsorLamports }, null, 2));
