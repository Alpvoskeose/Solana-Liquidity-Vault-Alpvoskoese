import { BN, BorshAccountsCoder, BorshInstructionCoder, utils, type Idl } from '@coral-xyz/anchor';
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, TransactionInstruction, type Connection } from '@solana/web3.js';
import idl from '../../escrow/idl/order_escrow.json';
import { parseAmount } from './amounts';
import type { PendingTransaction } from './transaction';
import type { Operation } from './vault-client';

export const escrowProgram = new PublicKey(idl.address);
export const maxOrderSeconds = 30 * 86400;
export const maxArbitrationSeconds = 7 * 86400;
const coder = new BorshAccountsCoder(idl as Idl);
const encoder = new BorshInstructionCoder(idl as Idl);
const discriminator = idl.accounts.find(({ name }) => name === 'Order')!.discriminator;
export type EscrowAction = 'fundOrder' | 'releaseOrder' | 'refundOrder';
export type OrderStatus = 'funded' | 'released' | 'refunded';
type Settlement = 'releaseOrder' | 'refundOrder';

export interface EscrowOrder {
  address: PublicKey;
  id: string;
  client: PublicKey;
  maker: PublicKey;
  arbiter: PublicKey;
  amount: bigint;
  createdAt: number;
  deadline: number;
  arbitrationEnd: number;
  status: OrderStatus;
}

interface OrderRecord {
  client: PublicKey; maker: PublicKey; arbiter: PublicKey; order_id: number[];
  amount: BN; created_at: BN; deadline: BN; arbitration_end: BN;
  status: Record<string, unknown>; bump: number;
}

export function orderIdBytes(id: string): Buffer {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('escrowId');
  const bytes = Buffer.from(id.replaceAll('-', ''), 'hex');
  if (bytes.every((byte) => byte === 0)) throw new Error('escrowId');
  return bytes;
}

function formatId(bytes: number[]): string {
  const hex = Buffer.from(bytes).toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function orderPda(client: PublicKey, id: string) {
  return PublicKey.findProgramAddressSync([Buffer.from('order'), client.toBuffer(), orderIdBytes(id)], escrowProgram);
}

export function orderAddress(client: PublicKey, id: string) { return orderPda(client, id)[0]; }

function decode(address: PublicKey, owner: PublicKey, data: Buffer): EscrowOrder {
  if (!owner.equals(escrowProgram)) throw new Error('escrowConfig');
  const value = coder.decode<OrderRecord>('Order', data);
  const status = Object.keys(value.status)[0]?.toLowerCase();
  const id = formatId(value.order_id);
  const [pda, bump] = orderPda(value.client, id);
  if (!pda.equals(address) || value.bump !== bump || (status !== 'funded' && status !== 'released' && status !== 'refunded')) {
    throw new Error('escrowConfig');
  }
  return {
    address, id, status, client: value.client, maker: value.maker, arbiter: value.arbiter,
    amount: BigInt(value.amount.toString()), createdAt: value.created_at.toNumber(),
    deadline: value.deadline.toNumber(), arbitrationEnd: value.arbitration_end.toNumber(),
  };
}

export async function readOrder(connection: Connection, address: PublicKey, minContextSlot?: number) {
  const account = await connection.getAccountInfo(address, { commitment: 'finalized', minContextSlot });
  return account ? decode(address, account.owner, account.data) : null;
}

export async function readEscrowClock(connection: Connection) {
  const account = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, 'confirmed');
  if (!account || account.data.length !== 40) throw new Error('escrowConfig');
  const unix = Number(account.data.readBigInt64LE(32));
  if (!Number.isSafeInteger(unix) || unix <= 0) throw new Error('escrowConfig');
  return unix;
}

export async function findOrders(connection: Connection, wallet: PublicKey, minContextSlot?: number) {
  const result = new Map<string, EscrowOrder>();
  // client, maker and arbiter are the first 3 fields after the 8-byte discriminator.
  const accounts = await Promise.all([8, 40, 72].map((offset) =>
    connection.getProgramAccounts(escrowProgram, {
      commitment: 'finalized', minContextSlot,
      filters: [
        { dataSize: 154 },
        { memcmp: { offset: 0, bytes: utils.bytes.bs58.encode(Buffer.from(discriminator)) } },
        { memcmp: { offset, bytes: wallet.toBase58() } },
      ],
    })));
  for (const { pubkey, account } of accounts.flat()) {
    const order = decode(pubkey, account.owner, account.data);
    if ([order.client, order.maker, order.arbiter].some((key) => key.equals(wallet))) result.set(pubkey.toBase58(), order);
  }
  return [...result.values()].sort((left, right) => right.createdAt - left.createdAt);
}

export function orderPhase(order: EscrowOrder, now: number) {
  if (order.status !== 'funded') return order.status;
  if (now < order.deadline) return 'funded';
  return now < order.arbitrationEnd ? 'arbitration' : 'returnWindow';
}

export function availableActions(order: EscrowOrder, signer: PublicKey, now: number): Settlement[] {
  switch (orderPhase(order, now)) {
    case 'funded':
      if (signer.equals(order.client)) return ['releaseOrder'];
      return signer.equals(order.maker) ? ['refundOrder'] : [];
    case 'arbitration':
      return signer.equals(order.arbiter) ? ['releaseOrder', 'refundOrder'] : [];
    case 'returnWindow':
      return signer.equals(order.client) ? ['refundOrder'] : [];
    default:
      return [];
  }
}

function instruction(name: string, args: Record<string, unknown>, accounts: Record<string, PublicKey>) {
  const definition = idl.instructions.find((item) => item.name === name);
  if (!definition) throw new Error('escrowConfig');
  return new TransactionInstruction({
    programId: escrowProgram, data: encoder.encode(name, args),
    keys: definition.accounts.map((account) => {
      const pubkey = accounts[account.name];
      if (!pubkey) throw new Error('escrowConfig');
      return { pubkey, isSigner: 'signer' in account && !!account.signer, isWritable: 'writable' in account && !!account.writable };
    }),
  });
}

export interface FundingTerms {
  id: string; client: PublicKey; maker: PublicKey; arbiter: PublicKey;
  amount: bigint; deadline: number; arbitrationSeconds: number;
}
export function termsKey(terms: Pick<FundingTerms, 'client' | 'maker' | 'arbiter' | 'amount' | 'deadline'> & { arbitrationEnd: number }) {
  return [terms.client, terms.maker, terms.arbiter, terms.amount, terms.deadline, terms.arbitrationEnd].map(String).join(':');
}

export function escrowOutcomeObserved(actual: EscrowOrder | null, pending: PendingTransaction): boolean {
  if (!actual || actual.address.toBase58() !== pending.target || termsKey(actual) !== pending.expectedTerms) return false;
  if (pending.action === 'fundOrder') return true;
  return (pending.action === 'releaseOrder' || pending.action === 'refundOrder') && actual.status !== 'funded';
}

export function buildFundOrder(terms: FundingTerms, now: number): Operation {
  const { id, client, maker, arbiter, amount, deadline, arbitrationSeconds } = terms;
  if (amount < 1n || amount > (1n << 64n) - 1n) throw new Error('escrowAmount');
  if (!Number.isSafeInteger(deadline) || deadline <= now || deadline - now > maxOrderSeconds
    || !Number.isInteger(arbitrationSeconds) || arbitrationSeconds < 1 || arbitrationSeconds > maxArbitrationSeconds) {
    throw new Error('escrowSchedule');
  }
  const participants = [client, maker, arbiter];
  if (new Set(participants.map((key) => key.toBase58())).size < 3
    || participants.some((key) => key.equals(PublicKey.default) || !PublicKey.isOnCurve(key.toBytes()))) {
    throw new Error('escrowParticipants');
  }
  const order = orderAddress(client, id);
  return {
    action: 'fundOrder', createdAt: Date.now(), target: order.toBase58(),
    expectedTerms: termsKey({ ...terms, arbitrationEnd: deadline + arbitrationSeconds }), details: [],
    instructions: [instruction('create_and_fund_order', {
      order_id: [...orderIdBytes(id)], amount: new BN(amount.toString()), deadline: new BN(deadline),
      arbitration_seconds: new BN(arbitrationSeconds),
    }, { order, client, maker, arbiter, system_program: SystemProgram.programId })],
  };
}

export function buildSettlement(order: EscrowOrder, signer: PublicKey, now: number, action: Settlement): Operation {
  if (!availableActions(order, signer, now).includes(action)) throw new Error('escrowUnauthorized');
  return {
    action, target: order.address.toBase58(), expectedTerms: termsKey(order), createdAt: Date.now(), details: [],
    instructions: [instruction(action === 'releaseOrder' ? 'release_payment' : 'refund_order', {}, {
      order: order.address, authority: signer, destination: action === 'releaseOrder' ? order.maker : order.client,
    })],
  };
}

export const parseSol = (value: string) => parseAmount(value, 9);
