import idl from '../../../week-13/idl/liquidity_vault.json';
import week13 from '../../../week-13/devnet-vault.json';

export const vaultIdl = idl;
export const devnetVault = {
  rpc: week13.rpcUrl,
  genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  programId: week13.programId,
  admin: week13.wallet,
  programData: week13.deployment.programDataAddress,
  tokens: {
    primary: { mint: week13.tokens.primary.mint, decimals: week13.tokens.primary.decimals, symbol: week13.tokens.primary.symbol },
    secondary: { mint: week13.tokens.secondary.mint, decimals: week13.tokens.secondary.decimals, symbol: week13.tokens.secondary.symbol },
    shares: { mint: week13.accounts.shareMint, decimals: 6 },
  },
  accounts: {
    vaultState: week13.accounts.vaultState,
    primaryVault: week13.accounts.vaultTokenAccount,
    secondaryVault: week13.accounts.secondaryVaultTokenAccount,
    fee: week13.accounts.feeWallet,
  },
  raydium: week13.raydium,
} as const;

export const localnet = { rpc: 'http://127.0.0.1:8899', programId: vaultIdl.address } as const;
export const vaultRules = { depositFeeBps: 100, minimumDepositWholeTokens: 1 } as const;

export function isLocalGenesis(genesis: string): boolean {
  // The public clusters also use these genesis prefixes as their CAIP-2 identifiers.
  return !['5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z', devnetVault.genesis]
    .some((prefix) => genesis.startsWith(prefix));
}

export function explorerTransaction(signature: string, cluster: 'devnet' | 'localnet'): string {
  const url = new URL(`https://explorer.solana.com/tx/${encodeURIComponent(signature)}`);
  url.searchParams.set('cluster', cluster === 'devnet' ? 'devnet' : 'custom');
  if (cluster === 'localnet') url.searchParams.set('customUrl', localnet.rpc);
  return url.toString();
}
