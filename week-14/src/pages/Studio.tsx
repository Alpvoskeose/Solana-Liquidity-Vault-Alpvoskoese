import { linkedClient } from '../services/order-link';
import { escrowText } from '../localization/escrow';
import { useEffect, useRef, useState } from 'react';
import type { Locale } from '../localization/messages';
import { productText, type ProductKey } from '../localization/product';
import { conceptImage, garmentImage, matchingMasters } from '../services/catalog';
import { accentTone, conceptTitle, demoDesignProvider, estimateDesign, formatKzt, garmentRate, makeBrief, photoError, workRate } from '../services/design';
import { localOrders, photos } from '../services/storage';
import { accents, customizations, garments, styles, type DesignConcept, type DesignSelection, type Garment, type OrderDraft, type Style } from '../types/product';
import { BriefActions, usePhotoUrl } from '../ui/product';

const defaultSelection: DesignSelection = { accent: 'olive', extras: [], wishes: '' };

export function Studio({ locale, query, active }: { locale: Locale; query: string; active: boolean }) {
  const t = (key: ProductKey) => productText(locale, key);
  const [garment, setGarment] = useState<Garment>('jacket');
  const [style, setStyle] = useState<Style | ''>('');
  const [items, setItems] = useState<readonly DesignConcept[]>([]);
  const [concept, setConcept] = useState<DesignConcept>();
  const [selection, setSelection] = useState(defaultSelection);
  const [master, setMaster] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<OrderDraft>();
  const [error, setError] = useState<ProductKey | 'linked'>();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const change = useRef(0);
  const writing = useRef(false);
  const savedDraft = useRef(false);
  const lastQuery = useRef<string | undefined>(undefined);
  const url = usePhotoUrl(file);

  useEffect(() => {
    let current = true;
    const generation = change.current;
    void photos.get().then((saved) => {
      if (current && generation === change.current && saved) setFile(saved);
    }).catch(() => { if (current) setError('storage'); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    function resetStudio() {
      setEditing(undefined); setConcept(undefined); setSelection(defaultSelection); setMaster('');
      setStyle(''); setGarment('jacket'); setFile(null);
      const generation = ++change.current;
      void photos.get().then((saved) => {
        if (generation === change.current && saved) setFile(saved);
      }).catch(() => { if (generation === change.current) setError('storage'); });
    }
    if (!active) {
      if (savedDraft.current) {
        savedDraft.current = false;
        lastQuery.current = undefined;
        resetStudio();
      }
      return;
    }
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    const params = new URLSearchParams(query);
    const id = params.get('edit');
    if (id) {
      if (linkedClient(id)) { resetStudio(); setError('linked'); return; }
      const generation = ++change.current;
      void Promise.all([localOrders.get(id), photos.get(id)]).then(([draft, saved]) => {
        if (generation !== change.current) return;
        if (!draft || !saved) { setError('notFound'); return; }
        setEditing(draft); setFile(saved); setGarment(draft.design.garment); setStyle(draft.design.style);
        setConcept(draft.design); setSelection(draft.selection); setMaster(draft.masterId); setError(undefined);
      }).catch(() => { if (generation === change.current) setError('storage'); });
      return;
    }
    const nextGarment = params.get('garment') as Garment | null;
    const nextStyle = params.get('style') as Style | null;
    const nextMaster = params.get('master');
    if (!nextMaster && editing) resetStudio();
    if (nextGarment && garments.includes(nextGarment)) setGarment(nextGarment);
    if (nextStyle && styles.includes(nextStyle)) setStyle(nextStyle);
    if (nextMaster) setMaster(nextMaster);
  }, [query, active, editing]);

  useEffect(() => {
    let current = true;
    void demoDesignProvider.list({ garment, style: style || undefined, photo: file ?? undefined }).then((results) => {
      if (!current) return;
      setItems(results);
      setConcept((previous) => results.some(({ id }) => id === previous?.id) ? previous : undefined);
    }).catch(() => { if (current) setError('storage'); });
    return () => { current = false; };
  }, [garment, style, file]);

  async function updatePhoto(next: File | null) {
    if (writing.current) return;
    writing.current = true;
    ++change.current;
    setError(undefined); setBusy(true);
    try {
      if (next) {
        const problem = photoError(next);
        if (problem) { setError(problem); return; }
        try {
          const decoded = await createImageBitmap(next);
          decoded.close();
        } catch { setError('photoDecode'); return; }
      }
      if (!editing) await photos.saveStudio(next);
      setFile(next);
    } catch { setError('storage'); }
    finally { writing.current = false; setBusy(false); }
  }

  const compatible = matchingMasters(garment);
  const masterId = compatible.some(({ id }) => id === master) ? master : '';
  const currentConcept = concept?.garment === garment && (!style || concept.style === style) ? concept : undefined;
  const estimate = currentConcept ? estimateDesign(currentConcept, selection) : undefined;
  const brief = currentConcept ? makeBrief(currentConcept, selection, file?.name ?? t('none'), locale) : '';

  async function save() {
    if (!file || !currentConcept || !estimate || !masterId || writing.current) return;
    if (editing && linkedClient(editing.id)) { setError('linked'); return; }
    writing.current = true;
    setBusy(true); setError(undefined);
    try {
      const timestamp = new Date().toISOString();
      const id = editing?.id ?? crypto.randomUUID();
      await localOrders.save({
        id, design: currentConcept, selection, masterId, brief, estimateKzt: estimate.price,
        createdAt: editing?.createdAt ?? timestamp, updatedAt: timestamp, photoName: file.name,
      }, file);
      savedDraft.current = true;
      window.location.hash = `#/orders?id=${id}`;
    } catch { setError('storage'); }
    finally { writing.current = false; setBusy(false); }
  }

  return <main id={active ? 'main' : undefined} tabIndex={-1} hidden={!active} className="product-page">
    <div className="product-heading"><span>{t('demo')}</span><h1>{t('studioTitle')}</h1><p>{t('demoStudio')}</p></div>
    {error && <p className="product-error" role="alert">{error === 'linked' ? escrowText(locale, error) : t(error)}</p>}
    <div className="studio-grid">
      <section className="product-panel">
        <h2>{t('photo')}</h2>
        <div className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)} onDrop={(e) => {
            e.preventDefault(); setDragging(false);
            const dropped = e.dataTransfer.files[0];
            if (dropped) void updatePhoto(dropped);
          }}>
          {url ? <img src={url} alt={t('photo')} /> : <p>{t('upload')}</p>}
          <label className="product-secondary file-label">
            {t(file ? 'replace' : 'chooseFile')}
            <input type="file" aria-label={t(file ? 'replace' : 'chooseFile')} disabled={busy} accept="image/jpeg,image/png,image/webp"
              onChange={(e) => { const selected = e.currentTarget.files?.[0]; if (selected) void updatePhoto(selected); e.currentTarget.value = ''; }} />
          </label>
          <small>{file?.name ?? t('uploadHint')}</small>
        </div>
        {file && <button type="button" className="product-text" disabled={busy} onClick={() => { void updatePhoto(null); }}>{t('remove')}</button>}
      </section>
      <section className="product-panel">
        <h2>{t('concepts')}</h2>
        <div className="product-filters">
          <label>{t('garment')}<select value={garment} onChange={(e) => setGarment(e.target.value as Garment)}>
            {garments.map((item) => <option key={item} value={item}>{t(item)}</option>)}
          </select></label>
          <label>{t('style')}<select value={style} onChange={(e) => setStyle(e.target.value as Style | '')}>
            <option value="">{t('anyStyle')}</option>{styles.map((item) => <option key={item} value={item}>{t(item)}</option>)}
          </select></label>
        </div>
        <div className="concept-options">
          {items.map((item) => <button type="button" className="product-secondary" key={item.id}
            aria-pressed={currentConcept?.id === item.id} onClick={() => setConcept(item)}>{t(item.style)}</button>)}
        </div>
        <figure className="concept-reference">
          <img src={currentConcept ? conceptImage(currentConcept.garment, currentConcept.style) : garmentImage(garment)}
            alt={currentConcept ? conceptTitle(currentConcept, locale) : t(garment)} />
          <figcaption>{t(currentConcept ? 'staticConcept' : 'reference')}</figcaption>
        </figure>
        {currentConcept && <button className="product-text" type="button" onClick={() => {
          document.getElementById('customize-design')?.focus();
        }}>{t('customize')}</button>}
      </section>
    </div>
    {currentConcept && estimate && <>
      <div className="studio-grid">
        <section className="product-panel" id="customize-design" tabIndex={-1}>
          <h2>{t('customize')}</h2>
          <fieldset className="swatches"><legend>{t('accent')}</legend>
            {accents.map((item) => <label key={item}>
              <input type="radio" name="accent" checked={selection.accent === item}
                onChange={() => setSelection((previous) => ({ ...previous, accent: item }))} />
              <span style={{ backgroundColor: accentTone[item] }} />{t(item)}
            </label>)}
          </fieldset>
          <fieldset className="work-options"><legend>{t('extras')}</legend>
            {customizations.filter((item) => item !== 'color').map((item) => <label key={item}>
              <input type="checkbox" checked={estimate.work.includes(item)} disabled={currentConcept.work.includes(item)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelection((previous) => ({ ...previous, extras: checked ? [...previous.extras, item] : previous.extras.filter((value) => value !== item) }));
                }} />
              {t(item)}
            </label>)}
          </fieldset>
          <label className="product-field">{t('wishes')}<textarea value={selection.wishes} rows={4} maxLength={800}
            onChange={(event) => setSelection((previous) => ({ ...previous, wishes: event.target.value }))} /></label>
        </section>
        <section className="product-panel estimate" aria-live="polite">
          <h2>{t('estimate')}</h2><strong>{formatKzt(estimate.price, locale)}</strong>
          <p>{t('complexity')} · {t(estimate.complexity)}</p>
          <dl><div><dt>{t('baseRate')}</dt><dd>{formatKzt(garmentRate[garment], locale)}</dd></div>
            {estimate.work.map((item) => <div key={item}><dt>{t(item)}</dt><dd>{formatKzt(workRate[item], locale)}</dd></div>)}
          </dl>
        </section>
      </div>
      <section className="product-panel product-brief">
        <h2>{t('brief')}</h2><pre>{brief}</pre><BriefActions brief={brief} locale={locale} />
      </section>
      <section className="product-panel">
        <h2>{t('chooseMaker')}</h2>
        <label className="product-field">{t('maker')}<select value={masterId} onChange={(event) => setMaster(event.target.value)}>
          <option value="">{t('chooseMaker')}</option>
          {compatible.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <p><a className="product-text" href={`#/explore?tab=masters&garment=${garment}`}>{t('seeMakers')}</a></p>
        <button className="product-primary" type="button" disabled={!file || !masterId || busy}
          onClick={() => { void save(); }}>{t(busy ? 'saving' : 'save')}</button>
        {(!file || !masterId) && <small>{t('resumeNeeded')}</small>}
      </section>
    </>}
  </main>;
}
