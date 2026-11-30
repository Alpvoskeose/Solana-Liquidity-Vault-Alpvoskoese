import { BN } from '@coral-xyz/anchor';
import {
  createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID, unpackAccount, unpackMint,
} from '@solana/spl-token';
import { type Connection, type PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { canDeposit, canWithdraw, decodeUserCard, decodeVaultState, deriveDemoUser } from './vault';
import { addresses as a, programId, vaultInstruction } from './instructions';
import { parseAmount } from './amounts';

export type VaultAction = 'card' | 'deposit' | 'withdraw' | 'swap' | 'open' | 'close' | 'collect';
export interface Operation {
  action: VaultAction | 'fundOrder' | 'releaseOrder' | 'refundOrder';
  target?: string;
  expectedTerms?: string;
  instructions: TransactionInstruction[];
  details: Array<[label: string, value: string]>;
  createdAt: number;
}
export type TokenBalance = { address: PublicKey; amount: bigint; frozen: boolean };

export async function readVault(connection: Connection, owner?: PublicKey, minContextSlot?: number) {
  const user = owner ? deriveDemoUser(owner) : null;
  const result = await connection.getMultipleAccountsInfoAndContext([
    programId, a.vault_state, a.vault_token_account, a.secondary_vault_token_account, a.share_mint,
    ...(owner && user ? [owner, user.userCard] : []),
  ], { commitment: 'confirmed', minContextSlot });
  const [program, vault, primary, secondary, mint, wallet, cardInfo] = result.value;
  if (!program?.executable || !vault?.owner.equals(programId)) throw new Error('configuration');
  const state = decodeVaultState(vault.data);
  if (!state.vault_token_account.equals(a.vault_token_account) || !state.token_mint.equals(a.token_mint)
    || !state.secondary_vault_token_account.equals(a.secondary_vault_token_account)
    || !state.secondary_token_mint.equals(a.secondary_token_mint) || !state.share_mint.equals(a.share_mint)
    || !state.fee_wallet.equals(a.fee_wallet) || !state.raydium_pool.equals(a.pool_state)) {
    throw new Error('configuration');
  }
  const p = unpackAccount(a.vault_token_account, primary ?? null, TOKEN_PROGRAM_ID);
  const s = unpackAccount(a.secondary_vault_token_account, secondary ?? null, TOKEN_PROGRAM_ID);
  const shares = unpackMint(a.share_mint, mint ?? null, TOKEN_PROGRAM_ID);
  if (!p.owner.equals(a.vault_state) || !p.mint.equals(a.token_mint) || !s.owner.equals(a.vault_state)
    || !s.mint.equals(a.secondary_token_mint) || !shares.mintAuthority?.equals(a.vault_state) || shares.decimals !== 6) {
    throw new Error('configuration');
  }
  const card = cardInfo && cardInfo.owner.equals(programId) ? decodeUserCard(cardInfo.data) : null;
  if ((cardInfo && !card) || (card && (!owner || !card.owner.equals(owner) || !card.vault.equals(a.vault_state)))) {
    throw new Error('configuration');
  }
  const balances = { primary: [] as TokenBalance[], secondary: [] as TokenBalance[], shares: [] as TokenBalance[] };
  if (owner) {
    const owned = await connection.getTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, {
      commitment: 'confirmed', minContextSlot: result.context.slot,
    });
    for (const { pubkey, account } of owned.value) {
      const token = unpackAccount(pubkey, account, TOKEN_PROGRAM_ID);
      const group = token.mint.equals(a.token_mint) ? 'primary' : token.mint.equals(a.secondary_token_mint)
        ? 'secondary' : token.mint.equals(a.share_mint) ? 'shares' : null;
      if (group && token.isInitialized && token.owner.equals(owner)) {
        balances[group].push({ address: pubkey, amount: token.amount, frozen: token.isFrozen });
      }
    }
  }
  return {
    state, owner, card, lamports: BigInt(wallet?.lamports ?? 0), balances,
    vault: { primary: p.amount, secondary: s.amount, shares: shares.supply },
  };
}

export type VaultSnapshot = Awaited<ReturnType<typeof readVault>>;
export const sumBalance = (balances: TokenBalance[]) => balances.reduce((sum, token) => sum + token.amount, 0n);
export const isAdmin = (snapshot: VaultSnapshot, owner: PublicKey) => snapshot.state.admin.equals(owner);

const toRaw = (value: { toString(): string }) => BigInt(value.toString());

export function adminBlock(snapshot: VaultSnapshot, owner: PublicKey, action: 'swap' | 'open' | 'close' | 'collect') {
  if (!isAdmin(snapshot, owner)) return 'unauthorized';
  const { state, vault } = snapshot;
  if (vault.shares !== toRaw(state.total_shares)) return 'accountingBlocked';
  if (action === 'close' || action === 'collect') return state.position_active ? null : 'positionMissing';
  if (state.paused) return 'pausedBlocked';
  if (state.position_active) return 'activeBlocked';
  if (vault.primary !== toRaw(state.total_tokens) || vault.secondary !== toRaw(state.secondary_total_tokens)) return 'accountingBlocked';
  if (action === 'open' && (!vault.primary || !vault.secondary || !vault.shares)) return 'twoSided';
  return null;
}

export function operationBlock(snapshot: VaultSnapshot, action: 'deposit' | 'withdraw'): string | null {
  const { state, vault } = snapshot;
  if (state.position_active) return 'activeBlocked';
  if (!canWithdraw(state, vault.secondary)) return 'secondaryBlocked';
  if (action === 'deposit' && !canDeposit(state, vault.secondary)) return 'pausedBlocked';
  if (vault.primary < BigInt(state.total_tokens.toString()) || vault.shares > BigInt(state.total_shares.toString())
    || (vault.shares === 0n && vault.primary !== 0n) || (vault.shares > 0n && vault.primary === 0n)) return 'accountingBlocked';
  if (action === 'withdraw' && (vault.shares === 0n || BigInt(state.total_tokens.toString()) === 0n
    || BigInt(state.total_shares.toString()) === 0n)) return 'empty';
  return null;
}

export function buildUserOperation(
  snapshot: VaultSnapshot, owner: PublicKey, action: 'card' | 'deposit' | 'withdraw', text = '',
): Operation {
  if (!snapshot.owner?.equals(owner)) throw new Error('walletChanged');
  const user = deriveDemoUser(owner);
  const accounts = { ...a, user: owner, user_card: user.userCard };
  const instructions: TransactionInstruction[] = [];
  const details: Operation['details'] = [];
  if (action === 'card') {
    if (snapshot.card) throw new Error('existingCard');
    instructions.push(vaultInstruction('create_user_card', {}, accounts));
  } else {
    const block = operationBlock(snapshot, action);
    if (block) throw new Error(block);
    const raw = parseAmount(text);
    if (!snapshot.card) instructions.push(vaultInstruction('create_user_card', {}, accounts));
    if (action === 'deposit') {
      if (raw < 1_000_000n) throw new Error('minimumDeposit');
      const source = snapshot.balances.primary.find((token) => !token.frozen && token.amount >= raw);
      if (!source) throw new Error('insufficient');
      const destination = snapshot.balances.shares.find((token) => token.address.equals(user.shareAta));
      if (destination?.frozen) throw new Error('frozen');
      if (!destination) instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, user.shareAta, owner, a.share_mint));
      const fee = raw / 100n;
      const net = raw - fee;
      const estimate = snapshot.vault.shares === 0n ? net : net * snapshot.vault.shares / snapshot.vault.primary;
      if (estimate === 0n) throw new Error('dust');
      instructions.push(vaultInstruction('deposit', { amount: new BN(raw.toString()) }, {
        ...accounts, user_token_account: source.address, user_share_account: user.shareAta,
      }));
      details.push(['primaryIn', raw.toString()], ['depositFee', fee.toString()], ['sharesEstimate', estimate.toString()]);
    } else {
      const source = snapshot.balances.shares.find((token) => !token.frozen && token.amount >= raw);
      if (!source) throw new Error('insufficient');
      const destination = snapshot.balances.primary.find((token) => token.address.equals(user.primaryAta));
      if (destination?.frozen) throw new Error('frozen');
      if (!destination) instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, user.primaryAta, owner, a.token_mint));
      const estimate = raw * snapshot.vault.primary / snapshot.vault.shares;
      if (estimate === 0n) throw new Error('dust');
      instructions.push(vaultInstruction('withdraw', { shares_to_burn: new BN(raw.toString()) }, {
        ...accounts, user_token_account: user.primaryAta, user_share_account: source.address,
      }));
      details.push(['sharesIn', raw.toString()], ['primaryEstimate', estimate.toString()]);
    }
  }
  return { action, instructions, details, createdAt: Date.now() };
}
