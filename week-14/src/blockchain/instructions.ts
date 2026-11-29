import { BorshInstructionCoder, type Idl } from '@coral-xyz/anchor';
import { PublicKey, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { devnetVault as config, vaultIdl } from '../config/vault';

const coder = new BorshInstructionCoder(vaultIdl as Idl);
export const programId = new PublicKey(vaultIdl.address);
export const addresses = {
  vault_state: new PublicKey(config.accounts.vaultState),
  vault_token_account: new PublicKey(config.accounts.primaryVault),
  secondary_vault_token_account: new PublicKey(config.accounts.secondaryVault),
  share_mint: new PublicKey(config.tokens.shares.mint),
  token_mint: new PublicKey(config.tokens.primary.mint),
  secondary_token_mint: new PublicKey(config.tokens.secondary.mint),
  fee_wallet: new PublicKey(config.accounts.fee),
  pool_state: new PublicKey(config.raydium.pool),
  amm_config: new PublicKey(config.raydium.ammConfig),
  pool_vault_0: new PublicKey(config.raydium.poolVault0),
  pool_vault_1: new PublicKey(config.raydium.poolVault1),
  observation_state: new PublicKey(config.raydium.observationState),
};

export function vaultInstruction(
  name: string, args: Record<string, unknown>, accounts: Record<string, PublicKey>,
  remaining: AccountMeta[] = [],
): TransactionInstruction {
  const ix = vaultIdl.instructions.find((item) => item.name === name);
  if (!ix) throw new Error('instruction');
  const keys = ix.accounts.map((account) => {
    const fixed = 'address' in account && account.address ? new PublicKey(account.address) : null;
    const provided = accounts[account.name];
    if (fixed && provided && !fixed.equals(provided)) throw new Error('configuration');
    const pubkey = fixed ?? provided;
    if (!pubkey) throw new Error('configuration');
    return { pubkey, isSigner: 'signer' in account && account.signer === true,
      isWritable: 'writable' in account && account.writable === true };
  });
  return new TransactionInstruction({ programId, data: coder.encode(name, args), keys: [...keys, ...remaining] });
}
