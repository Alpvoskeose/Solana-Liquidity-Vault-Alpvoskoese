import { useWallet } from '@solana/wallet-adapter-react';
import { useEffect, useState } from 'react';
import type { Locale } from '../localization/messages';
import { vaultText } from '../localization/vault';

export function WalletControls({ locale }: { locale: Locale }) {
  const { wallets, wallet, select, connect, connecting, disconnect, publicKey } = useWallet();
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const t = (key: string) => vaultText(locale, key);
  const supported = wallets.filter(({ adapter, readyState }) =>
    ['Phantom', 'Solflare'].includes(adapter.name) && ['Installed', 'Loadable'].includes(readyState));
  useEffect(() => {
    if (!chosen || wallet?.adapter.name !== chosen || connecting) return;
    setChosen(null);
    void connect().catch(() => setError(true));
  }, [chosen, wallet, connecting, connect]);

  return <div className="wallet-controls">
    {publicKey ? <>
      <span className="wallet-address"><span>{t('address')}</span><code>{publicKey.toBase58()}</code></span>
      <button type="button" className="secondary" onClick={() => {
        setError(false);
        void disconnect().catch(() => setError(true));
      }}>{t('disconnect')}</button>
    </> : <>
      {supported.map(({ adapter }) => <button type="button" className="primary" disabled={connecting || !!chosen}
        key={adapter.name} onClick={() => { setError(false); setChosen(adapter.name); select(adapter.name); }}>
        {t('connect')} {adapter.name}
      </button>)}
      {!supported.length && <p>{t('walletMissing')}</p>}
    </>}
    {error && <p role="alert">{t('connectError')}</p>}
  </div>;
}
