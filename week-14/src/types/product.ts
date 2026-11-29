export const garments = ['jeans', 'jacket', 'tee', 'shirt', 'hoodie'] as const;
export const styles = ['streetwear', 'minimalism', 'vintage', 'patchwork', 'experimental'] as const;
export const customizations = ['color', 'patch', 'embroidery', 'hardware', 'details'] as const;
export const accents = ['olive', 'sand', 'ink', 'rust'] as const;
export type Garment = typeof garments[number];
export type Style = typeof styles[number];
export type Customization = typeof customizations[number];
export type Accent = typeof accents[number];

export interface DesignRequest {
  garment: Garment;
  style?: Style;
  photo?: Blob;
}

export interface DesignConcept {
  id: string;
  garment: Garment;
  style: Style;
  source: 'demo' | 'generated';
  work: readonly Customization[];
}

export interface DesignProvider {
  list(request: DesignRequest): Promise<readonly DesignConcept[]>;
}

export interface DesignSelection {
  accent: Accent;
  extras: readonly Customization[];
  wishes: string;
}

export interface OrderDraft {
  id: string;
  design: DesignConcept;
  selection: DesignSelection;
  masterId: string;
  brief: string;
  estimateKzt: number;
  createdAt: string;
  updatedAt: string;
  photoName: string;
}

export interface OrderService {
  list(): Promise<readonly OrderDraft[]>;
  get(id: string): Promise<OrderDraft | undefined>;
  save(order: OrderDraft, photo: Blob): Promise<void>;
  remove(id: string): Promise<void>;
}
