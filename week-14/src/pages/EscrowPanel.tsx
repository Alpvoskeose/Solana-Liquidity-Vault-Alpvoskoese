import { useCallback, useEffect, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { displayAmount } from '../blockchain/amounts';
import {
  availableActions, buildFundOrder, buildSettlement, escrowOutcomeObserved, escrowProgram, findOrders, orderAddress, orderPhase,
  parseSol, readEscrowClock, readOrder, termsKey, type EscrowOrder, type FundingTerms,
} from '../blockchain/escrow';
import type { PendingTransaction } from '../blockchain/transaction';
import type { Operation } from '../blockchain/vault-client';
import { explorerTransaction } from '../config/vault';
import demo from '../../escrow/demo-addresses.json';
import { type Locale } from '../localization/messages';
import { escrowText, isEscrowKey, type EscrowKey } from '../localization/escrow';
import { productText } from '../localization/product';
import { vaultText } from '../localization/vault';
import { conceptTitle, formatKzt, makeBrief } from '../services/design';
import { masters } from '../services/catalog';
import { linkClient, linkedClient } from '../services/order-link';
import type { OrderDraft } from '../types/product';
import { WalletControls } from '../wallet/WalletControls';
import { verifyCluster, walletCluster } from '../wallet/WalletProviders';
import { useVaultTransaction } from '../wallet/useVaultTransaction';

type Plan = { operation: Operation; order: EscrowOrder; draft?: OrderDraft; rent?: bigint };
const arbiter = new PublicKey(demo.arbiter);

function recordUrl(address: PublicKey) {
  return explorerTransaction(address.toBase58(), walletCluster).replace('/tx/', '/address/');
}

export function EscrowPanel({ locale, drafts, selected }: {
  locale: Locale; drafts: readonly OrderDraft[]; selected: string | null;
}) {
  const t = (key: EscrowKey) => escrowText(locale, key);
  const common = (key: string) => isEscrowKey(key) ? t(key) : vaultText(locale, key);
  const formatTime = (seconds: number) => new Intl.DateTimeFormat(locale, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(seconds * 1000)) + ' UTC';
  const sol = (amount: bigint) => displayAmount(amount, 9) + ' SOL';
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? '';
  const current = useRef(wallet);
  current.current = wallet;
  const [orders, setOrders] = useState<EscrowOrder[]>([]);
  const [now, setNow] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Plan>();
  const [choice, setChoice] = useState('');
  const [amount, setAmount] = useState('0.001');
  const [days, setDays] = useState('3');
  const [arbitrationDays, setArbitrationDays] = useState('2');
  const direct = drafts.find((draft) => draft.id === (choice || selected));
  const inFlight = useRef<{ wallet: string; minSlot: number; token: symbol; done: Promise<void> } | undefined>(undefined);

  const refresh = useCallback((minSlot?: number): Promise<void> => {
    if (!publicKey) return Promise.resolve();
    const active = inFlight.current?.wallet === wallet ? inFlight.current : undefined;
    if (active && active.minSlot >= (minSlot ?? 0)) return active.done;
    setLoading(true);
    const token = Symbol();
    const done = (async () => {
      await active?.done.catch(() => {});
      if (current.current !== wallet) return;
      await verifyCluster(connection);
      const program = await connection.getAccountInfo(escrowProgram, 'finalized');
      if (!program?.executable) throw new Error('escrowConfig');
      const clock = await readEscrowClock(connection);
      const accounts = await findOrders(connection, publicKey, minSlot);
      if (current.current === wallet && inFlight.current?.token === token) {
        setOrders(accounts); setNow(clock); setLoadError('');
      }
    })().catch((err) => {
      if (current.current === wallet && inFlight.current?.token === token) {
        setLoadError(err instanceof Error ? err.message : 'rpcError');
      }
      throw err;
    }).finally(() => {
      if (inFlight.current?.token !== token) return;
      inFlight.current = undefined;
      if (current.current === wallet) setLoading(false);
    });
    inFlight.current = { wallet, minSlot: minSlot ?? 0, token, done };
    return done;
  }, [connection, publicKey, wallet]);

  const reconcile = useCallback(async (pending: PendingTransaction) => {
    if (!pending.target || !pending.expectedTerms) return false;
    return escrowOutcomeObserved(await readOrder(connection, new PublicKey(pending.target)), pending);
  }, [connection]);
  const transaction = useVaultTransaction(refresh, escrowProgram, reconcile);

  useEffect(() => {
    setOrders([]); setPlan(undefined); setNow(0); setLoadError(''); setError(''); setLoading(false);
    if (!wallet) return;
    void refresh().catch(() => {});
    const timer = setInterval(() => { void refresh().catch(() => {}); }, 20_000);
    return () => clearInterval(timer);
  }, [wallet, refresh]);

  useEffect(() => { setChoice(''); setPlan(undefined); }, [selected]);

  const blocked = busy || transaction.locked || transaction.busy || !!plan || !!loadError || !now;
  const bound = direct ? linkedClient(direct.id) : null;
  const already = publicKey && direct ? orders.some((order) => order.id === direct.id && order.client.equals(publicKey)) : false;

  function draftFor(order: EscrowOrder) {
    return drafts.find((draft) => draft.id === order.id && (
      linkedClient(draft.id) === order.client.toBase58() ||
      (!linkedClient(draft.id) && publicKey?.equals(order.client))
    ));
  }

  async function quoteFund() {
    if (!direct || !publicKey || blocked) return;
    setBusy(true); setError('');
    try {
      await verifyCluster(connection);
      if (bound && bound !== wallet) throw new Error('escrowWallet');
      const makerAddress = demo.makers[direct.masterId as keyof typeof demo.makers];
      if (!makerAddress) throw new Error('escrowConfig');
      const maker = new PublicKey(makerAddress);
      const clock = await readEscrowClock(connection);
      const address = orderAddress(publicKey, direct.id);
      if (await readOrder(connection, address)) throw new Error('escrowSettled');
      if (!/^\d{1,2}$/.test(days) || !/^\d{1,2}$/.test(arbitrationDays)) throw new Error('escrowSchedule');
      let raw: bigint;
      try { raw = parseSol(amount); } catch { throw new Error('escrowAmount'); }
      const terms: FundingTerms = {
        id: direct.id, client: publicKey, maker, arbiter, amount: raw,
        deadline: clock + Number(days) * 86400, arbitrationSeconds: Number(arbitrationDays) * 86400,
      };
      const operation = buildFundOrder(terms, clock);
      const deposit = BigInt(await connection.getMinimumBalanceForRentExemption(154, 'confirmed'));
      if (current.current !== wallet) return;
      setPlan({
        operation, draft: direct, rent: deposit,
        order: { ...terms, address, createdAt: clock, arbitrationEnd: terms.deadline + terms.arbitrationSeconds, status: 'funded' },
      });
    } catch (err) { if (current.current === wallet) setError(err instanceof Error ? err.message : 'rpcError'); }
    finally { setBusy(false); }
  }

  async function quoteSettlement(address: PublicKey, action: 'releaseOrder' | 'refundOrder') {
    if (!publicKey || blocked) return;
    setBusy(true); setError('');
    try {
      const clock = await readEscrowClock(connection);
      const order = await readOrder(connection, address);
      if (!order) throw new Error('escrowConfig');
      const operation = buildSettlement(order, publicKey, clock, action);
      if (current.current === wallet) setPlan({ operation, order, draft: draftFor(order) });
    } catch (err) { if (current.current === wallet) setError(err instanceof Error ? err.message : 'rpcError'); }
    finally { setBusy(false); }
  }

  function confirm() {
    if (!plan || !publicKey || transaction.locked || transaction.busy) return;
    const { operation, order, draft } = plan;
    setPlan(undefined);
    void transaction.submit(operation, async () => {
      const live = await readOrder(connection, order.address);
      const clock = await readEscrowClock(connection);
      if (operation.action === 'fundOrder') {
        if (live) throw new Error('escrowSettled');
        if (order.deadline <= clock) throw new Error('escrowSchedule');
        if (draft && linkedClient(draft.id) && linkedClient(draft.id) !== wallet) throw new Error('escrowWallet');
      } else {
        if (!live || termsKey(live) !== termsKey(order)) throw new Error('escrowConfig');
        if (operation.action !== 'releaseOrder' && operation.action !== 'refundOrder') throw new Error('escrowConfig');
        buildSettlement(live, publicKey, clock, operation.action);
      }
    }, operation.action === 'fundOrder' && draft ? () => linkClient(draft.id, wallet) : undefined);
  }

  function terms(order: EscrowOrder) {
    return <dl className="vault-data escrow-terms">
      <div><dt>{t('testAmount')}</dt><dd>{sol(order.amount)}</dd></div>
      <div><dt>{t('client')}</dt><dd><code>{order.client.toBase58()}</code></dd></div>
      <div><dt>{t('maker')}</dt><dd><code>{order.maker.toBase58()}</code></dd></div>
      <div><dt>{t('arbiter')}</dt><dd><code>{order.arbiter.toBase58()}</code></dd></div>
      <div><dt>{t('deadline')}</dt><dd>{formatTime(order.deadline)}</dd></div>
      <div><dt>{t('arbitrationEnd')}</dt><dd>{formatTime(order.arbitrationEnd)}</dd></div>
    </dl>;
  }

  return <section className="product-panel escrow-panel">
    <div className="section-title"><h2>{t('escrow')}</h2><span className="network">{walletCluster === 'devnet' ? 'Devnet' : 'Localnet'}</span></div>
    <p>{t('escrowNote')}</p>
    <WalletControls locale={locale} />
    {!publicKey && <p>{common('walletRequired')}</p>}
    {publicKey && <>
      <div className="product-actions"><button className="product-secondary" type="button" disabled={loading || busy || transaction.busy}
        onClick={() => { void refresh().catch(() => {}); }}>{common('refresh')}</button></div>
      {!now && !loadError && <p role="status">{common('loading')}</p>}
      {loadError && <p role="alert">{common(loadError)}</p>}
      {drafts.length > 0 && <form className="escrow-form" onSubmit={(event) => { event.preventDefault(); void quoteFund(); }}>
        <label>{t('chooseDraft')}<select value={direct?.id ?? ''} onChange={(event) => setChoice(event.target.value)}>
          <option value="">{t('chooseDraft')}</option>
          {drafts.map((item) => <option value={item.id} key={item.id}>{conceptTitle(item.design, locale)}</option>)}
        </select></label>
        {direct && <p>{masters.find((item) => item.id === direct.masterId)?.name} · {t('workEstimate')} {formatKzt(direct.estimateKzt, locale)}</p>}
        <div className="product-filters">
          <label>{t('testAmount')}<input inputMode="decimal" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
          <label>{t('deadlineDays')}<input type="number" required min="1" max="30" value={days} onChange={(event) => setDays(event.target.value)} /></label>
          <label>{t('arbitrationDays')}<input type="number" required min="1" max="7" value={arbitrationDays} onChange={(event) => setArbitrationDays(event.target.value)} /></label>
        </div>
        <button type="submit" className="product-primary" disabled={blocked || !direct || already || (!!bound && bound !== wallet)}>{t('fundOrder')}</button>
        {already && <p>{t('escrowSettled')}</p>}
        {bound && bound !== wallet && <p>{t('escrowWallet')} <code>{bound}</code></p>}
      </form>}
      {error && <p role="alert">{common(error)}</p>}
      {plan && <section className="product-panel escrow-preview" aria-label={common('review')}>
        <h3>{common('review')} · {common(plan.operation.action)}</h3>
        {plan.draft && <p>{conceptTitle(plan.draft.design, locale)} · {t('workEstimate')} {formatKzt(plan.draft.estimateKzt, locale)}</p>}
        {plan.draft && <details><summary>{productText(locale, 'brief')}</summary><pre>{
          makeBrief(plan.draft.design, plan.draft.selection, plan.draft.photoName, locale)
        }</pre></details>}
        {terms(plan.order)}
        <p>{t('destination')}: <code>{(plan.operation.action === 'fundOrder' ? plan.order.address
          : plan.operation.action === 'releaseOrder' ? plan.order.maker : plan.order.client).toBase58()}</code></p>
        {plan.rent !== undefined && <p>{t('storageRent')}: {sol(plan.rent)}. {t('rentNote')}</p>}
        <p>{t('escrowRules')}</p>
        <div className="product-actions">
          <button type="button" className="product-primary" onClick={confirm}>{common('sign')}</button>
          <button type="button" className="product-secondary" onClick={() => setPlan(undefined)}>{common('cancel')}</button>
        </div>
      </section>}
      {transaction.entry && <section className="product-panel escrow-preview" role="status">
        <p>{common(transaction.entry.phase)}</p>
        {transaction.entry.signature && <a className="product-text" href={explorerTransaction(transaction.entry.signature, walletCluster)}
          target="_blank" rel="noreferrer">{common('explorer')}</a>}
        {transaction.locked && <button className="product-secondary" type="button" disabled={transaction.busy}
          onClick={() => { void transaction.check(); }}>{common('check')}</button>}
      </section>}
      <h3>{t('ordersOnChain')}</h3>
      {!!now && orders.length === 0 && <p>{t('none')}</p>}
      {orders.map((order) => {
        const draft = draftFor(order);
        const actions = availableActions(order, publicKey, now);
        return <article className="product-panel escrow-record" key={order.address.toBase58()}>
          <h3>{draft ? conceptTitle(draft.design, locale) : order.id}</h3>
          {draft && <p>{masters.find((item) => item.id === draft.masterId)?.name}</p>}
          {(!draft || !draft.brief) && <p>{t('noMetadata')}</p>}
          <p>{t(orderPhase(order, now))} · {sol(order.amount)}</p>
          <details><summary>{common('review')}</summary>{terms(order)}<p>{t('escrowRules')}</p></details>
          <a className="product-text" href={recordUrl(order.address)} target="_blank" rel="noreferrer">{t('record')}</a>
          <div className="product-actions">
            {actions.map((action) => <button className="product-primary" key={action} type="button" disabled={blocked}
              onClick={() => { void quoteSettlement(order.address, action); }}>{t(action)}</button>)}
            {!actions.length && order.status === 'funded' && <p>{t('noActions')}</p>}
          </div>
        </article>;
      })}
    </>}
  </section>;
}
