import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import type { PropsWithChildren } from 'react';
import { devnetVault, localnet } from '../config/vault';

export function WalletProviders({ children }: PropsWithChildren) {
  const endpoint = import.meta.env.VITE_APPCYCLING_CLUSTER === 'devnet'
    ? devnetVault.rpc : localnet.rpc;
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={[]}>{children}</WalletProvider>
    </ConnectionProvider>
  );
}
