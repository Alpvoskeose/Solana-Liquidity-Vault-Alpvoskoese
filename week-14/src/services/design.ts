import { garments, styles, type Customization, type DesignConcept, type DesignProvider, type DesignSelection } from '../types/product';
import { productText, type ProductKey } from '../localization/product';
import type { Locale } from '../localization/messages';

const styleWork = {
  streetwear: ['hardware'], minimalism: ['details'], vintage: ['embroidery'],
  patchwork: ['patch'], experimental: ['patch', 'details'],
} as const satisfies Record<typeof styles[number], readonly Customization[]>;

export const concepts: readonly DesignConcept[] = garments.flatMap((garment) => styles.map((style) => ({
  id: `${garment}-${style}`, garment, style, source: 'demo', work: styleWork[style],
})));

export const demoDesignProvider: DesignProvider = {
  async list({ garment, style }) {
    return concepts.filter((concept) => concept.garment === garment && (!style || concept.style === style));
  },
};

export const garmentRate = { jeans: 9500, jacket: 13500, tee: 7000, shirt: 8500, hoodie: 10500 };
export const workRate = { color: 1300, patch: 2400, embroidery: 3800, hardware: 1800, details: 3200 };
export const accentTone = { olive: '#556b2f', sand: '#d8bc94', ink: '#26343e', rust: '#a74f38' };
export const photoLimit = 10 * 1024 * 1024;

export function photoError(photo: Pick<File, 'size' | 'type'>) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) return 'photoFormat';
  if (photo.size === 0 || photo.size > photoLimit) return 'photoSize';
  return null;
}

export function estimateDesign(design: DesignConcept, selection: DesignSelection) {
  const work = [...new Set<Customization>(['color', ...design.work, ...selection.extras])];
  const price = garmentRate[design.garment] + work.reduce((cost, item) => cost + workRate[item], 0);
  const complexity = work.length >= 5 ? 'advanced' : work.length >= 3 ? 'medium' : 'basic';
  return { work, price, complexity } as const;
}

export const formatKzt = (price: number, locale: Locale) => new Intl.NumberFormat(
  { ru: 'ru-KZ', en: 'en-KZ', kk: 'kk-KZ' }[locale],
  { style: 'currency', currency: 'KZT', maximumFractionDigits: 0 },
).format(price);

export function conceptTitle(concept: DesignConcept, locale: Locale) {
  return `${productText(locale, concept.garment)} · ${productText(locale, concept.style)}`;
}

export function makeBrief(design: DesignConcept, selection: DesignSelection, photoName: string, locale: Locale) {
  const t = (key: ProductKey) => productText(locale, key);
  const estimate = estimateDesign(design, selection);
  return [
    t('brief'), `${t('photo')}: ${photoName}`, `${t('garment')}: ${t(design.garment)}`,
    `${t('concept')}: ${conceptTitle(design, locale)}`, `${t('style')}: ${t(design.style)}`,
    `${t('accent')}: ${t(selection.accent)} (${accentTone[selection.accent]})`,
    '', t('work'), ...estimate.work.map((item) => `• ${t(item)}`), '',
    `${t('wishes')}: ${selection.wishes.trim() || t('none')}`,
    `${t('complexity')}: ${t(estimate.complexity)}`, `${t('estimate')}: ${formatKzt(estimate.price, locale)}`,
    '', t('briefNote'),
  ].join('\n');
}
