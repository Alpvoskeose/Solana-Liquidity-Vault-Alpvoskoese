import { linkedClient } from '../services/order-link';
import { escrowText } from '../localization/escrow';
import { useEffect, useState, type ReactNode } from 'react';
import type { Locale } from '../localization/messages';
import { localized, listingCopy, makerCopy, productText, type ProductKey } from '../localization/product';
import { conceptImage, garmentImage, matchingMasters, masters, products } from '../services/catalog';
import { conceptTitle, formatKzt, makeBrief } from '../services/design';
import { localOrders, photos } from '../services/storage';
import { garments, type Garment, type OrderDraft } from '../types/product';
import { BriefActions, usePhotoUrl } from '../ui/product';

export function Home({ locale }: { locale: Locale }) {
  const t = (key: ProductKey) => productText(locale, key);
  return <main id="main" tabIndex={-1} className="product-page home-page">
    <section className="editorial-hero">
      <div className="hero-copy">
        <p className="product-kicker">{t('editorial')}</p>
        <h1>{t('headline')}</h1><p className="hero-description">{t('heroBody')}</p>
        <div className="product-actions"><a className="product-primary" href="#/studio">{t('start')}</a>
          <a className="product-text" href="#/explore">{t('browse')}</a></div>
      </div>
      <img src="/editorial/hero.webp" alt={t('jacket')} fetchPriority="high" />
    </section>
    <section className="home-section transform-section">
      <div><p className="product-kicker">{t('demo')}</p><h2>{t('transformation')}</h2><p>{t('transformationBody')}</p></div>
      <div className="before-pair">
        {(['before', 'after'] as const).map((item) => <figure key={item}><img src={`/editorial/${item}.webp`} alt={t('jacket') + ' · ' + t(item)} loading="lazy" />
          <figcaption>{t(item)}</figcaption></figure>)}
      </div>
    </section>
    <section className="home-section steps-section"><h2>{t('steps')}</h2>
      <div className="steps-grid">{([
        ['stepPhoto', 'stepPhotoBody'], ['stepDesign', 'stepDesignBody'], ['stepOrder', 'stepOrderBody'],
      ] as const).map(([title, body], index) => <div key={title}><span>0{index + 1}</span><h3>{t(title)}</h3><p>{t(body)}</p></div>)}</div>
    </section>
    <section className="home-section"><div className="section-title"><h2>{t('ideas')}</h2>
      <a className="product-text" href="#/studio">{t('start')}</a></div>
      <div className="catalog-grid featured-grid">{([
        ['jeans', 'patchwork'], ['jacket', 'streetwear'], ['shirt', 'minimalism'],
      ] as const).map(([item, style]) => <a className="editorial-card" key={item} href={`#/studio?garment=${item}&style=${style}`}>
        <img src={conceptImage(item, style)} alt={t(item) + ' · ' + t(style)} loading="lazy" /><div><small>{t(item)}</small><h3>{t(style)}</h3></div>
      </a>)}</div>
    </section>
    <section className="home-section"><h2>{t('categories')}</h2><div className="category-links">
      {garments.map((item) => <a className="product-secondary" key={item} href={`#/studio?garment=${item}`}>{t(item)}</a>)}
    </div></section>
    <section className="home-section split-callout">
      <img src="/editorial/workshop.webp" alt={t('masters')} loading="lazy" />
      <div><p className="product-kicker">{t('demo')}</p><h2>{t('makersIntro')}</h2><p>{t('exploreBody')}</p>
        <div className="product-actions"><a className="product-primary" href="#/explore">{t('marketplace')}</a>
          <a className="product-text" href="#/explore?tab=masters">{t('masters')}</a></div></div>
    </section>
    <section className="home-section footer-panel">
      <div><h2>{t('why')}</h2><p>{t('whyBody')}</p></div>
      <div><h3>Eco Vault</h3><p>{t('vaultBody')}</p><a className="product-text vault-link" href="#/vault">Eco Vault</a></div>
    </section>
  </main>;
}

export function Explore({ locale, query }: { locale: Locale; query: string }) {
  const t = (key: ProductKey) => productText(locale, key);
  const params = new URLSearchParams(query);
  const tab = params.get('tab') === 'masters' ? 'masters' : 'marketplace';
  const categoryParam = params.get('garment') as Garment | null;
  const category = categoryParam && garments.includes(categoryParam) ? categoryParam : undefined;
  const [search, setSearch] = useState('');
  const matches = (...terms: string[]) => terms.join(' ').toLocaleLowerCase(locale)
    .includes(search.trim().toLocaleLowerCase(locale));
  const goods = products.filter(({ garment }) => (!category || category === garment)
    && matches(t(garment), ...listingCopy[garment].map((item) => localized(item, locale))));
  const ateliers = matchingMasters(category).filter((master) =>
    matches(master.name, localized(makerCopy[master.id], locale), ...master.specialties.map(t)));
  const route = (nextTab: 'masters' | 'marketplace', nextCategory = '') =>
    `#/explore?tab=${nextTab}${nextCategory ? '&garment=' + nextCategory : ''}`;
  return <main id="main" tabIndex={-1} className="product-page">
    <div className="product-heading"><span>{t('demo')}</span><h1>{t('explore')}</h1><p>{t('exploreBody')}</p></div>
    <div className="catalog-toolbar">
      <div className="category-links">{(['marketplace', 'masters'] as const).map((item) =>
        <a className="product-secondary" aria-current={tab === item ? 'page' : undefined} href={route(item, category)} key={item}>{t(item)}</a>)}</div>
      <div className="product-filters"><label>{t('search')}<input type="search" value={search} onChange={({ target }) => setSearch(target.value)} /></label>
        <label>{t('categories')}<select value={category ?? ''} onChange={({ target }) => { window.location.hash = route(tab, target.value); }}>
          <option value="">{t('allCategories')}</option>{garments.map((item) => <option key={item} value={item}>{t(item)}</option>)}
        </select></label></div>
    </div>
    <p className="soft-note">{t('demoCatalog')}</p>
    <div className="catalog-grid">
      {tab === 'marketplace' ? goods.map((item) => <article className="editorial-card" key={item.id}>
        <img alt={t(item.garment)} src={item.image} loading="lazy" />
        <div><small>{t(item.garment)} · {t('demo')}</small><h2>{localized(listingCopy[item.garment][0], locale)}</h2>
          <strong>{formatKzt(item.price, locale)}</strong>
          <details><summary>{t('detailsLabel')}</summary><p>{localized(listingCopy[item.garment][1], locale)}</p></details>
        </div>
      </article>) : ateliers.map((master) => <article className="editorial-card" key={master.id}>
        <img alt={t(master.sample)} src={garmentImage(master.sample)} loading="lazy" />
        <div><small>{t('demo')} · {master.specialties.map(t).join(' · ')}</small><h2>{master.name}</h2>
          <p>{localized(makerCopy[master.id], locale)}</p><strong>{t('from')} {formatKzt(master.price, locale)}</strong>
          <a className="product-text" href={`#/studio?garment=${category ?? master.sample}&master=${master.id}`}>{t('selectMaker')}</a>
        </div>
      </article>)}
    </div>
    {(tab === 'marketplace' ? goods : ateliers).length === 0 && <p role="status">{t('emptyExplore')}</p>}
  </main>;
}

function DraftCard({ draft, locale, expanded, remove }: {
  draft: OrderDraft; locale: Locale; expanded: boolean; remove: (id: string) => Promise<void>;
}) {
  const t = (key: ProductKey) => productText(locale, key);
  const [file, setFile] = useState<File>();
  const [show, setShow] = useState(expanded);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const url = usePhotoUrl(file);
  useEffect(() => {
    setFile(undefined);
    if (!show) return;
    let current = true;
    void photos.get(draft.id).then((saved) => { if (current) setFile(saved); }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [draft.id, show]);
  useEffect(() => { setShow(expanded); }, [expanded]);
  const brief = makeBrief(draft.design, draft.selection, draft.photoName, locale);
  const linked = linkedClient(draft.id);
  return <article className="product-panel draft-card">
    <div className="draft-overview">
      <img loading="lazy" src={(show && url) || garmentImage(draft.design.garment)} alt={t('photo')} />
      <div><span className="product-kicker">{t('draft')}</span><h2>{conceptTitle(draft.design, locale)}</h2>
        <p>{masters.find(({ id }) => id === draft.masterId)?.name} · {formatKzt(draft.estimateKzt, locale)}</p>
        <div className="product-actions">
          <button className="product-secondary" type="button" aria-expanded={show} onClick={() => setShow(!show)}>{t('detailsLabel')}</button>
          {!linked && <>
            <a className="product-text" href={`#/studio?edit=${encodeURIComponent(draft.id)}`}>{t('edit')}</a>
            <button className="product-text" type="button" onClick={() => setConfirm(true)}>{t('remove')}</button>
          </>}
        </div>
      </div>
    </div>
    {linked && <p>{escrowText(locale, 'linked')}</p>}
    {show && <div className="product-brief"><h3>{t('brief')}</h3><pre>{brief}</pre><BriefActions brief={brief} locale={locale} /></div>}
    {confirm && <div className="product-actions"><p>{t('deleteConfirm')}</p>
      <button type="button" className="product-primary" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await remove(draft.id); } catch { setError(true); setBusy(false); }
      }}>{t('remove')}</button>
      <button type="button" className="product-secondary" disabled={busy} onClick={() => setConfirm(false)}>{t('cancel')}</button>
    </div>}
    {error && <p className="product-error" role="alert">{t('storage')}</p>}
  </article>;
}

export function Orders({ locale, query, renderEscrow }: {
  locale: Locale; query: string; renderEscrow: (drafts: readonly OrderDraft[], selected: string | null) => ReactNode;
}) {
  const t = (key: ProductKey) => productText(locale, key);
  const [drafts, setDrafts] = useState<readonly OrderDraft[]>();
  const [error, setError] = useState(false);
  const selected = new URLSearchParams(query).get('id');
  useEffect(() => {
    let current = true;
    void localOrders.list().then((items) => { if (current) setDrafts(items); }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, []);
  return <main id="main" tabIndex={-1} className="product-page">
    <div className="product-heading"><h1>{t('orders')}</h1><p>{t('ordersBody')}</p></div>
    {error ? <p role="alert">{t('storage')}</p> : !drafts ? <p role="status">{t('loading')}</p> : !drafts.length
      ? <section className="product-panel"><h2>{t('emptyOrders')}</h2><a className="product-primary" href="#/studio">{t('start')}</a></section>
      : <div className="order-list">{drafts.map((draft) => <DraftCard key={draft.id} draft={draft} locale={locale}
        expanded={draft.id === selected} remove={async (id) => {
          if (linkedClient(id)) throw new Error('linked');
          await localOrders.remove(id);
          setDrafts((items) => items?.filter((item) => item.id !== id));
        }} />)}</div>}
    {renderEscrow(drafts ?? [], selected)}
  </main>;
}
