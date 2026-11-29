import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statSync } from 'node:fs';
import 'fake-indexeddb/auto';
import { languages, pageFromHash } from '../src/localization/messages';
import { localized, listingCopy, makerCopy, productText } from '../src/localization/product';
import { matchingMasters } from '../src/services/catalog';
import { concepts, demoDesignProvider, estimateDesign, makeBrief, photoError, photoLimit, workRate } from '../src/services/design';
import { localOrders, photos } from '../src/services/storage';
import { accents, customizations, garments, styles, type DesignSelection, type OrderDraft } from '../src/types/product';

const design = concepts.find((item) => item.id === 'jacket-patchwork')!;
const selection: DesignSelection = { accent: 'rust', extras: ['patch', 'hardware'], wishes: 'Keep original lining' };

test('filters 25 demo concepts and keeps styles separate for all garment categories', async () => {
  assert.equal(concepts.length, garments.length * styles.length);
  for (const garment of garments) {
    assert.equal((await demoDesignProvider.list({ garment })).length, 5);
    assert.ok(matchingMasters(garment).length > 0);
    for (const style of styles) {
      const results = await demoDesignProvider.list({ garment, style });
      assert.equal(results.length, 1);
      assert.equal(results[0]?.source, 'demo');
      assert.ok(statSync(new URL(`../public/editorial/concepts/${garment}-${style}.webp`, import.meta.url)).size > 0);
    }
  }
  assert.equal(pageFromHash('#/studio?edit=example'), 'studio');
});

test('live estimate deduplicates work and adds declared prices in KZT', () => {
  const base = estimateDesign(design, { ...selection, extras: [] });
  const changed = estimateDesign(design, selection);
  assert.deepEqual(changed.work, ['color', 'patch', 'hardware']);
  assert.equal(base.price, 17200);
  assert.equal(changed.price - base.price, workRate.hardware);
  assert.equal(changed.complexity, 'medium');
  assert.equal(estimateDesign(design, { ...selection, extras: customizations }).complexity, 'advanced');
});

test('brief includes garment, selected concept, color, work, price and master approval in all languages', () => {
  for (const locale of Object.keys(languages) as Array<keyof typeof languages>) {
    const brief = makeBrief(design, selection, 'my-photo.webp', locale);
    for (const key of ['brief', 'jacket', 'patchwork', 'rust', 'color', 'hardware', 'complexity', 'estimate', 'briefNote'] as const)
      assert.ok(brief.includes(productText(locale, key)));
    assert.ok(brief.includes('my-photo.webp') && brief.includes(selection.wishes));
    for (const key of [...garments, ...styles, ...customizations, ...accents]) assert.ok(productText(locale, key));
    for (const item of Object.values(listingCopy)) assert.ok(item.every((text) => localized(text, locale)));
    for (const text of Object.values(makerCopy)) assert.ok(localized(text, locale));
  }
});

test('photo validation rejects unsupported, empty and oversized files', () => {
  assert.equal(photoError({ type: 'image/webp', size: photoLimit }), null);
  assert.equal(photoError({ type: 'image/svg+xml', size: 35 }), 'photoFormat');
  assert.equal(photoError({ type: 'image/png', size: 0 }), 'photoSize');
  assert.equal(photoError({ type: 'image/jpeg', size: photoLimit + 1 }), 'photoSize');
});

test('IndexedDB round-trips draft and separate photo, keeps ID on edit and deletes both together', async () => {
  const photo = new File(['clothing photo'], 'photo.webp', { type: 'image/webp' });
  const stamp = '2026-11-30T00:00:00Z';
  const draft: OrderDraft = {
    id: 'test-order', design, selection, masterId: 'loop', brief: makeBrief(design, selection, photo.name, 'ru'),
    estimateKzt: 19000, createdAt: stamp, updatedAt: stamp, photoName: photo.name,
  };
  await photos.saveStudio(photo);
  await localOrders.save(draft, photo);
  assert.deepEqual(await localOrders.get(draft.id), draft);
  assert.equal(await (await photos.get(draft.id))?.text(), 'clothing photo');
  const edited = { ...draft, masterId: 'indigo' };
  await localOrders.save(edited, photo);
  assert.deepEqual(await localOrders.list(), [edited]);
  await localOrders.remove(draft.id);
  assert.deepEqual(await localOrders.list(), []);
  assert.equal(await photos.get(draft.id), undefined);
  assert.equal(await (await photos.get())?.text(), 'clothing photo');
  await photos.saveStudio(null);
  assert.equal(await photos.get(), undefined);
});
