import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { displayAmount } from '../blockchain/amounts';
import { isEcoPatron } from '../blockchain/vault';
import {
  adminBlock, buildUserOperation, isAdmin, operationBlock, readVault, sumBalance, type Operation, type VaultAction, type VaultSnapshot,
} from '../blockchain/vault-client';
import { explorerTransaction } from '../config/vault';
import type { Locale } from '../localization/messages';
import { vaultText } from '../localization/vault';
import { verifyCluster, walletCluster } from '../wallet/WalletProviders';
import { WalletControls } from '../wallet/WalletControls';
import { useVaultTransaction } from '../wallet/useVaultTransaction';

const currencyFields = new Set([
  'primaryIn', 'secondaryIn', 'sharesIn', 'sharesEstimate', 'primaryEstimate', 'depositFee', 'minimumPrimary',
  'minimumSecondary', 'maximumPrimary', 'maximumSecondary',
]);

export function DataRows({ items }: { items: Array<[label: string, value: ReactNode]> }) {
  return <dl className="vault-data">{items.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function AdminTab({ allowed, active, label, show }: {
  allowed: boolean; active: boolean; label: string; show: () => void;
}) {
  return allowed ? <button type="button" className="secondary" aria-pressed={active} onClick={show}>{label}</button> : null;
}

function VaultContent({ locale }: { locale: Locale }) {
  const t = (key: string) => vaultText(locale, key);
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const address = publicKey?.toBase58() ?? '';
  const identity = useRef(address);
  identity.current = address;
  const refreshGeneration = useRef(0);
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [formError, setFormError] = useState('');
  const [operation, setOperation] = useState<Operation | null>(null);
  const [quoting, setQuoting] = useState(false);
  const quoteLock = useRef(false);
  const [adminTab, setAdminTab] = useState(false);
  const [action, setAction] = useState<'deposit' | 'withdraw'>('deposit');
  const [amount, setAmount] = useState('');
  const [adminAction, setAdminAction] = useState<'swap' | 'open' | 'close' | 'collect'>('swap');
  const [adminAmount, setAdminAmount] = useState('');
  const [reverse, setReverse] = useState(false);
  const [pool, setPool] = useState<{ price: string; tick: number; fee: string; liquidity: string } | null>(null);
  const [poolError, setPoolError] = useState('');

  const refresh = useCallback(async (slot?: number) => {
    const generation = ++refreshGeneration.current;
    setRefreshing(true);
    try {
      await verifyCluster(connection);
      const data = await readVault(connection, publicKey ?? undefined, slot);
      if (identity.current === address && generation === refreshGeneration.current) {
        setSnapshot(data);
        setLoadError('');
      }
    } catch (error) {
      if (identity.current === address && generation === refreshGeneration.current) {
        setLoadError(error instanceof Error ? error.message : 'rpcError');
      }
      throw error;
    } finally {
      if (identity.current === address && generation === refreshGeneration.current) setRefreshing(false);
    }
  }, [connection, publicKey, address]);
  const transaction = useVaultTransaction(refresh);

  useEffect(() => {
    setSnapshot(null);
    setOperation(null);
    setFormError('');
    setAdminTab(false);
    setAmount('');
    setAdminAmount('');
    void refresh().catch(() => {});
  }, [refresh]);

  const current = snapshot && (snapshot.owner?.toBase58() ?? '') === address ? snapshot : null;
  const allowed = !!(current && publicKey && isAdmin(current, publicKey));
  useEffect(() => {
    if (!adminTab || !allowed) return;
    let cancelled = false;
    setPoolError('');
    void import('../blockchain/clmm').then(({ getPool }) => getPool(connection)).then(({ pool: data, tradeFee }) => {
      if (cancelled) return;
      setPool({
        price: data.rpcData.currentPrice.toString(), tick: data.rpcData.tickCurrent,
        fee: `${displayAmount(BigInt(tradeFee), 4)}%`,
        liquidity: data.rpcData.liquidity.toString(),
      });
    }).catch(() => { if (!cancelled) setPoolError('poolQuote'); });
    return () => { cancelled = true; };
  }, [adminTab, allowed, connection, current]);

  const busy = transaction.busy || transaction.locked || quoting || refreshing;
  const locked = busy || !!operation || Boolean(loadError);
  const userBlock = current ? operationBlock(current, action) : null;
  const state = current?.state;
  const shares = current ? sumBalance(current.balances.shares) : 0n;

  async function quote(nextAction: VaultAction) {
    if (!publicKey || !current || locked || quoteLock.current) return;
    quoteLock.current = true;
    setQuoting(true);
    setFormError('');
    try {
      await verifyCluster(connection);
      const data = await readVault(connection, publicKey);
      const plan = nextAction === 'card' || nextAction === 'deposit' || nextAction === 'withdraw'
        ? buildUserOperation(data, publicKey, nextAction, amount)
        : await (await import('../blockchain/clmm')).buildAdminOperation(connection, data, publicKey, nextAction, adminAmount, reverse);
      if (identity.current === address) {
        setSnapshot(data);
        setOperation(plan);
      }
    } catch (error) {
      if (identity.current === address) setFormError(error instanceof Error ? error.message : 'rpcError');
    } finally {
      quoteLock.current = false;
      setQuoting(false);
    }
  }

  function submit() {
    if (!operation || !publicKey || !current || busy) return;
    const displayed = operation;
    const baseline = current;
    setOperation(null);
    void transaction.submit(displayed, async () => {
      const latest = await readVault(connection, publicKey);
      if (displayed.action === 'card' || displayed.action === 'deposit' || displayed.action === 'withdraw') {
        const updated = buildUserOperation(latest, publicKey, displayed.action, amount);
        const match = (left: Operation, right: Operation) =>
          JSON.stringify(left.details) === JSON.stringify(right.details)
          && left.instructions.length === right.instructions.length
          && left.instructions.every((ix, index) => ix.data.equals(right.instructions[index]!.data)
            && ix.programId.equals(right.instructions[index]!.programId)
            && ix.keys.length === right.instructions[index]!.keys.length
            && ix.keys.every((key, i) => key.pubkey.equals(right.instructions[index]!.keys[i]!.pubkey)));
        if (!match(displayed, updated)) throw new Error('quoteExpired');
      } else {
        if (displayed.action === 'fundOrder' || displayed.action === 'releaseOrder' || displayed.action === 'refundOrder') return;
        const reason = adminBlock(latest, publicKey, displayed.action);
        if (reason) throw new Error(reason);
        if (latest.state.position_nonce.toString() !== baseline.state.position_nonce.toString()
          || latest.state.position_active !== baseline.state.position_active
          || latest.vault.primary !== baseline.vault.primary || latest.vault.secondary !== baseline.vault.secondary) {
          throw new Error('quoteExpired');
        }
      }
    });
  }

  const adminReason = current && publicKey ? adminBlock(current, publicKey, adminAction) : null;

  return <main id="main" tabIndex={-1} className="vault vault-page">
    <div className="vault-heading">
      <div><p className="network">{t('network')} · {walletCluster === 'devnet' ? 'Devnet' : 'Localnet'}</p>
        <h1>Eco Vault</h1><p className="intro">{t('summary')}</p></div>
      <WalletControls locale={locale} />
    </div>
    <div className="vault-tabs">
      <button type="button" className="secondary" aria-pressed={!adminTab || !allowed} onClick={() => setAdminTab(false)}>{t('overview')}</button>
      <AdminTab allowed={allowed} active={adminTab} label={t('admin')} show={() => setAdminTab(true)} />
      <button type="button" className="secondary refresh" disabled={refreshing || transaction.busy}
        onClick={() => { void refresh().catch(() => {}); }}>{t('refresh')}</button>
    </div>
    {refreshing && <p role="status">{t('loading')}</p>}
    {loadError && <p role="alert">{t(loadError)}</p>}
    {current && state && <>
      <div className="vault-grid">
        <section className="vault-card"><h2>{t('vaultBalances')}</h2><DataRows items={[
          ['W11A', displayAmount(current.vault.primary)], ['W11B', displayAmount(current.vault.secondary)],
          [t('supply'), displayAmount(current.vault.shares)],
        ]} /></section>
        <section className="vault-card"><h2>{t('clmm')}</h2><DataRows items={[
          [t('clmm'), t(state.position_active ? 'active' : 'inactive')],
          ...(state.position_active ? [
            [t('range'), `${state.position_tick_lower} … ${state.position_tick_upper}`],
            [t('liquidity'), state.position_liquidity.toString()],
            [t('nft'), <code>{state.position_nft_mint.toBase58()}</code>],
          ] as Array<[string, ReactNode]> : []),
          [t('feesPrimary'), displayAmount(BigInt(state.fees_collected_primary.toString()))],
          [t('feesSecondary'), displayAmount(BigInt(state.fees_collected_secondary.toString()))],
        ]} /></section>
      </div>
      {adminTab && allowed ? <section className="vault-card">
        <h2>{t('admin')}</h2>
        {pool && <DataRows items={[
          [t('pool'), <code>{state.raydium_pool.toBase58()}</code>], [t('poolPrice'), pool.price],
          [t('poolTick'), pool.tick], [t('poolFee'), pool.fee], [t('liquidity'), pool.liquidity],
        ]} />}
        {poolError && <p role="status">{t(poolError)}</p>}
        <form className="vault-form" onSubmit={(event) => { event.preventDefault(); void quote(adminAction); }}>
          <label>{t('admin')} <select value={adminAction} onChange={(event) => {
            setAdminAction(event.target.value as typeof adminAction); setFormError('');
          }}>{(['swap', 'open', 'close', 'collect'] as const).map((name) => <option key={name} value={name}>{t(name)}</option>)}</select></label>
          {adminAction === 'swap' && <label>{t('direction')} <select value={Number(reverse)} onChange={(event) => setReverse(event.target.value === '1')}>
            <option value={0}>W11A → W11B</option><option value={1}>W11B → W11A</option>
          </select></label>}
          {(adminAction === 'swap' || adminAction === 'open') && <label>{t('amountLabel')} <input
            inputMode="decimal" required value={adminAmount} onChange={(event) => setAdminAmount(event.target.value)} /></label>}
          <button className="primary" disabled={locked || !!adminReason} type="submit">{t('review')}</button>
        </form>
        {adminReason && <p>{t(adminReason)}</p>}
        <p>{t('rebalance')}</p>
      </section> : publicKey ? <>
        <div className="vault-grid">
          <section className="vault-card"><h2>{t('walletBalances')}</h2><DataRows items={[
            ['SOL', displayAmount(current.lamports, 9)], ['W11A', displayAmount(sumBalance(current.balances.primary))],
            ['W11B', displayAmount(sumBalance(current.balances.secondary))], [t('shares'), displayAmount(shares)],
          ]} /></section>
          <section className="vault-card"><h2>{t('userPosition')}</h2>
            {current.card ? <DataRows items={[
              [t('lifetimeDeposit'), displayAmount(BigInt(current.card.deposited.toString()))],
              [t('lifetimeWithdraw'), displayAmount(BigInt(current.card.withdrawn_tokens.toString()))],
            ]} /> : <><p>{t('cardMissing')}</p><button type="button" className="secondary" disabled={locked}
                onClick={() => { void quote('card'); }}>{t('card')}</button></>}
            <h3>{t('patronTitle')} · {t(isEcoPatron(shares) ? 'patronYes' : 'patronNo')}</h3>
            <p>{t('patronHint')}</p>
          </section>
        </div>
        <section className="vault-card">
          <h2>{t(action)}</h2>
          <p>{t('rules')}</p>
          <form className="vault-form" onSubmit={(event) => { event.preventDefault(); void quote(action); }}>
            <label>{t('userPosition')} <select value={action} onChange={(event) => {
              setAction(event.target.value as typeof action); setFormError('');
            }}><option value="deposit">{t('deposit')}</option><option value="withdraw">{t('withdraw')}</option></select></label>
            <label>{t('amountLabel')} <input inputMode="decimal" required value={amount}
              onChange={(event) => setAmount(event.target.value)} /></label>
            <button className="primary" type="submit" disabled={locked || !!userBlock}>{t('review')}</button>
          </form>
          {userBlock && <p>{t(userBlock)}</p>}
        </section>
      </> : <p>{t('walletRequired')}</p>}
    </>}
    {quoting && <p role="status">{t('preparing')}</p>}
    {formError && <p role="alert">{t(formError)}</p>}
    {operation && <section className="vault-card vault-review" aria-label={t('review')}>
      <h2>{t('review')} · {t(operation.action)}</h2>
      <DataRows items={operation.details.map(([key, value]) => [t(key), currencyFields.has(key) ? displayAmount(BigInt(value)) : value])} />
      <p>{t('createCost')}</p>
      <div className="wallet-controls">
        <button className="primary" disabled={busy} type="button" onClick={submit}>{t('sign')}</button>
        <button className="secondary" type="button" onClick={() => setOperation(null)}>{t('cancel')}</button>
      </div>
    </section>}
    {transaction.entry && <section className="vault-card vault-status" role="status" aria-live="polite">
      <p>{t(transaction.entry.phase)}</p>
      {transaction.entry.primaryDelta !== undefined && <DataRows items={[
        [t('primaryDelta'), displayAmount(transaction.entry.primaryDelta)],
        [t('secondaryDelta'), displayAmount(transaction.entry.secondaryDelta ?? 0n)],
      ]} />}
      {transaction.entry.fee !== undefined && <p>{t('fee')}: {displayAmount(transaction.entry.fee, 9)}</p>}
      {transaction.entry.signature && <a href={explorerTransaction(transaction.entry.signature, walletCluster)} target="_blank" rel="noreferrer">{t('explorer')}</a>}
      {transaction.locked && <button type="button" className="secondary" disabled={transaction.busy}
        onClick={() => { void transaction.check(); }}>{t('check')}</button>}
    </section>}
  </main>;
}

export default function VaultPage({ locale, active }: { locale: Locale; active: boolean }) {
  return active ? <VaultContent locale={locale} /> : null;
}
