import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import type { PropsWithChildren } from 'react';
import type { Connection, ConnectionConfig } from '@solana/web3.js';
import { devnetVault, isLocalGenesis, localnet } from '../config/vault';

export const walletCluster = import.meta.env?.VITE_APPCYCLING_CLUSTER === 'localnet' ? 'localnet' : 'devnet';
const endpoint = walletCluster === 'localnet' ? localnet.rpc : devnetVault.rpc;
let nextRequest = 0;
const config: ConnectionConfig = {
  commitment: 'confirmed',
  fetchMiddleware(info, init, fetch) {
    const now = Date.now();
    const at = Math.max(now, nextRequest);
    nextRequest = at + (walletCluster === 'devnet' ? 800 : 0);
    setTimeout(() => fetch(info, init), at - now);
  },
};
const adapters: [] = [];
const verified = new WeakMap<Connection, Promise<void>>();

export function verifyCluster(connection: Connection) {
  let check = verified.get(connection);
  if (!check) {
    check = (async () => {
      if (connection.rpcEndpoint !== endpoint) throw new Error('wrongNetwork');
      const genesis = await connection.getGenesisHash();
      if (walletCluster === 'devnet' ? genesis !== devnetVault.genesis : !isLocalGenesis(genesis)) {
        throw new Error('wrongNetwork');
      }
    })();
    const promise = check;
    verified.set(connection, promise);
    void promise.catch(() => verified.delete(connection));
  }
  return check;
}

export function WalletProviders({ children }: PropsWithChildren) {
  return (
    <ConnectionProvider endpoint={endpoint} config={config}>
      <WalletProvider wallets={adapters} onError={() => { /* UI handles connect and sign errors. */ }}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
