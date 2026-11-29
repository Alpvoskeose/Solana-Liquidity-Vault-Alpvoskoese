import { BorshAccountsCoder, type Idl } from '@coral-xyz/anchor';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { devnetVault, vaultIdl } from '../config/vault';

const coder = new BorshAccountsCoder(vaultIdl as Idl);

export interface VaultState {
  admin: PublicKey;
  token_mint: PublicKey;
  secondary_token_mint: PublicKey;
  vault_token_account: PublicKey;
  secondary_vault_token_account: PublicKey;
  share_mint: PublicKey;
  raydium_pool: PublicKey;
  fee_wallet: PublicKey;
  position_active: boolean;
  paused: boolean;
  position_nft_mint: PublicKey;
  position_nft_account: PublicKey;
  personal_position: PublicKey;
  position_nonce: { toString(): string };
  position_tick_lower: number;
  position_tick_upper: number;
  position_liquidity: { toString(): string };
  fees_collected_primary: { toString(): string };
  fees_collected_secondary: { toString(): string };
  total_tokens: { toString(): string };
  secondary_total_tokens: { toString(): string };
  total_shares: { toString(): string };
}

export interface UserCard {
  owner: PublicKey;
  vault: PublicKey;
  deposited: { toString(): string };
  shares: { toString(): string };
  withdrawn_tokens: { toString(): string };
  burned_shares: { toString(): string };
}

export function decodeUserCard(data: Buffer): UserCard {
  return coder.decode<UserCard>('UserCard', data);
}

export function decodeVaultState(data: Buffer): VaultState {
  return coder.decode<VaultState>('VaultState', data);
}

export function deriveVaultAccounts(programId: PublicKey, primaryMint: PublicKey) {
  const pda = (seed: string) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed), primaryMint.toBuffer()], programId)[0];
  return {
    vaultState: pda('vault'),
    primaryVault: pda('vault_tokens'),
    secondaryVault: pda('vault_tokens_b'),
    shareMint: pda('share_mint'),
  };
}

export function deriveDemoUser(owner: PublicKey) {
  const at = (mint: string) => getAssociatedTokenAddressSync(new PublicKey(mint), owner);
  const userCard = PublicKey.findProgramAddressSync(
    [Buffer.from('user_card'), new PublicKey(devnetVault.accounts.vaultState).toBuffer(), owner.toBuffer()],
    new PublicKey(devnetVault.programId),
  )[0];
  return {
    userCard,
    primaryAta: at(devnetVault.tokens.primary.mint),
    secondaryAta: at(devnetVault.tokens.secondary.mint),
    shareAta: at(devnetVault.tokens.shares.mint),
  };
}

type VaultMode = Pick<VaultState, 'paused' | 'position_active' | 'secondary_total_tokens'>;

export function canDeposit(state: VaultMode, actualSecondary: bigint): boolean {
  return !state.paused && canWithdraw(state, actualSecondary);
}

export function canWithdraw(state: VaultMode, actualSecondary: bigint): boolean {
  return !state.position_active && BigInt(state.secondary_total_tokens.toString()) === 0n
    && actualSecondary === 0n;
}

// Status derived from live share balances across the owner's SPL accounts.
export function isEcoPatron(shareBalance: bigint): boolean {
  return shareBalance > 0n;
}
