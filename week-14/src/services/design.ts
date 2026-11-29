import type { DesignConcept, DesignProvider } from '../types/product';

// Product taxonomy adapted from the original Appcycling catalog and constructor.
const concepts = [
  { id: 'denim-repair', garment: 'denim-jacket', style: 'workwear', source: 'demo', work: ['patch', 'embroidery'] },
  { id: 'blazer-remake', garment: 'blazer', style: 'minimal', source: 'demo', work: ['color'] },
  { id: 'shirt-contrast', garment: 'shirt', style: 'minimal', source: 'demo', work: ['color', 'text'] },
  { id: 'denim-carry', garment: 'denim-bag', style: 'workwear', source: 'demo', work: ['patch'] },
] as const satisfies readonly DesignConcept[];

export const demoDesignProvider: DesignProvider = {
  async list({ garment, style }) {
    return concepts.filter((concept) => concept.garment === garment && (!style || concept.style === style));
  },
};
