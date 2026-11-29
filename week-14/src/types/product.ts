export type Garment = 'denim-jacket' | 'blazer' | 'shirt' | 'denim-bag';
export type Customization = 'color' | 'patch' | 'embroidery' | 'text';

export interface DesignRequest {
  garment: Garment;
  style?: string;
  photoId?: string;
  customizations?: readonly Customization[];
}

export interface DesignConcept {
  id: string;
  garment: Garment;
  style: string;
  source: 'demo' | 'generated';
  work: readonly Customization[];
}

export interface DesignProvider {
  list(request: DesignRequest): Promise<readonly DesignConcept[]>;
}

export interface OrderDraft {
  id: string;
  conceptId: string;
  photoId?: string;
  work: readonly Customization[];
  createdAt: string;
}

export interface OrderService {
  list(): Promise<readonly OrderDraft[]>;
  save(order: OrderDraft): Promise<void>;
}
