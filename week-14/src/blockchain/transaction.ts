import { utils } from '@coral-xyz/anchor';
import { Transaction, VersionedTransaction, type Connection, type PublicKey, type VersionedTransactionResponse } from '@solana/web3.js';
import { addresses } from './instructions';
import type { Operation } from './vault-client';

export interface PendingTransaction {
  signature: string;
  lastValidBlockHeight: number;
  action: Operation['action'];
  target?: string;
  expectedTerms?: string;
}

export interface TransactionAmounts {
  fee?: bigint;
  primaryDelta?: bigint;
  secondaryDelta?: bigint;
}

export type Receipt =
  | ({ status: 'confirmed' | 'failed'; slot: number } & TransactionAmounts)
  | { status: 'pending' | 'unknown' };

function confirmedAmounts(tx: VersionedTransactionResponse | null): TransactionAmounts {
  const meta = tx?.meta;
  if (!tx || !meta) return {};
  const delta = (address: PublicKey) => {
    const index = tx.transaction.message.staticAccountKeys.findIndex((key) => key.equals(address));
    const pre = meta.preTokenBalances?.find((item) => item.accountIndex === index)?.uiTokenAmount.amount;
    const post = meta.postTokenBalances?.find((item) => item.accountIndex === index)?.uiTokenAmount.amount;
    return pre !== undefined && post !== undefined ? BigInt(post) - BigInt(pre) : undefined;
  };
  return {
    fee: BigInt(meta.fee),
    primaryDelta: delta(addresses.vault_token_account),
    secondaryDelta: delta(addresses.secondary_vault_token_account),
  };
}

export async function inspectTransaction(connection: Connection, pending: PendingTransaction): Promise<Receipt> {
  const status = (await connection.getSignatureStatuses([pending.signature], { searchTransactionHistory: true })).value[0];
  if (status?.confirmationStatus === 'finalized') {
    const tx = await connection.getTransaction(pending.signature, {
      commitment: 'finalized', maxSupportedTransactionVersion: 0,
    }).catch(() => null);
    return { status: status.err ? 'failed' : 'confirmed', slot: status.slot, ...confirmedAmounts(tx) };
  }
  if (status || await connection.getBlockHeight('finalized') <= pending.lastValidBlockHeight) return { status: 'pending' };
  const tx = await connection.getTransaction(pending.signature, {
    commitment: 'finalized', maxSupportedTransactionVersion: 0,
  });
  return tx?.meta
    ? { status: tx.meta.err ? 'failed' : 'confirmed', slot: tx.slot, ...confirmedAmounts(tx) }
    : { status: 'unknown' };
}

export function pendingKey(cluster: string, program: PublicKey, wallet: PublicKey): string {
  return `appcycling.pending.v1.${cluster}.${program.toBase58()}.${wallet.toBase58()}`;
}

export function loadPending(storage: Pick<Storage, 'getItem'>, key: string): PendingTransaction | null {
  const entry = storage.getItem(key);
  if (entry === null) return null;
  const value = JSON.parse(entry) as Partial<PendingTransaction>;
  if (!value.signature || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(value.signature)
    || !Number.isSafeInteger(value.lastValidBlockHeight) || !value.action) throw new Error('storageBlocked');
  return value as PendingTransaction;
}

export async function prepareTransaction(connection: Connection, owner: PublicKey, operation: Operation) {
  const block = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: owner, ...block }).add(...operation.instructions);
  const simulation = await connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
    commitment: 'confirmed', sigVerify: false,
  });
  if (simulation.value.err) {
    const reason = simulation.value.logs?.join('\n') ?? '';
    if (/TooLittleOutputReceived|PriceSlippageCheck|SlippageExceeded/i.test(reason)) throw new Error('slippageError');
    if (/insufficient funds|AccountNotFound/i.test(reason)) throw new Error('insufficient');
    if (/EscrowUnauthorized/.test(reason)) throw new Error('escrowUnauthorized');
    if (/InvalidSchedule/.test(reason)) throw new Error('escrowSchedule');
    if (/TerminalOrder/.test(reason)) throw new Error('escrowSettled');
    if (/Unauthorized/i.test(reason)) throw new Error('unauthorized');
    throw new Error('simulation');
  }
  return { tx, lastValidBlockHeight: block.lastValidBlockHeight };
}

export function recoverSignature(unsignedMessage: Buffer, signed: Transaction): string {
  if (!unsignedMessage.equals(signed.serializeMessage()) || !signed.signature || !signed.verifySignatures()) {
    throw new Error('invalidSignature');
  }
  return utils.bytes.bs58.encode(signed.signature);
}
