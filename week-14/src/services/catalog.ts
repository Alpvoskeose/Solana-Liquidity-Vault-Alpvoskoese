import { garments, type Garment, type Style } from '../types/product';

export const garmentImage = (garment: Garment) => `/editorial/${garment}.webp`;
export const conceptImage = (garment: Garment, style: Style) => `/editorial/concepts/${garment}-${style}.webp`;
export const products = garments.map((garment, index) => ({
  garment, id: garment, image: garmentImage(garment), price: [18500, 27500, 11500, 16000, 21000][index]!,
}));

export const masters = [
  { id: 'indigo', name: 'Indigo Room', specialties: ['jeans', 'jacket'], price: 9500, sample: 'jeans' },
  { id: 'forma', name: 'Forma Atelier', specialties: ['shirt', 'tee'], price: 7000, sample: 'shirt' },
  { id: 'loop', name: 'Loop Studio', specialties: ['hoodie', 'jacket'], price: 10500, sample: 'hoodie' },
] as const satisfies readonly { id: string; name: string; specialties: readonly Garment[]; price: number; sample: Garment }[];

export function matchingMasters(garment?: Garment) {
  return masters.filter((master) => !garment || (master.specialties as readonly Garment[]).includes(garment));
}
