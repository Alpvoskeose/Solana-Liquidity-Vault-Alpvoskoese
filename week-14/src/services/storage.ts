import type { OrderDraft, OrderService } from '../types/product';

type StoreName = 'photos' | 'orders';
const studioPhoto = 'studio:photo';
const draftPhoto = (id: string) => `draft:${id}`;

function access<T>(
  stores: StoreName[], mode: IDBTransactionMode, run: (transaction: IDBTransaction) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('appcycling-local', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('photos');
      open.result.createObjectStore('orders', { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('storage'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction(stores, mode);
        let result: () => T;
        try { result = run(transaction); }
        catch (error) { transaction.abort(); throw error; }
        transaction.oncomplete = () => { db.close(); resolve(result()); };
        transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error('storage')); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}

export const localOrders: OrderService = {
  list: () => access(['orders'], 'readonly', (tx) => {
    const request = tx.objectStore('orders').getAll();
    return () => (request.result as OrderDraft[]).filter((draft) => draft.design && draft.selection)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }),
  get: (id) => access(['orders'], 'readonly', (tx) => {
    const request = tx.objectStore('orders').get(id);
    return () => request.result?.design ? request.result as OrderDraft : undefined;
  }),
  save: (order, photo) => access(['orders', 'photos'], 'readwrite', (tx) => {
    tx.objectStore('orders').put(order);
    tx.objectStore('photos').put(photo, draftPhoto(order.id));
    return () => {};
  }),
  remove: (id) => access(['orders', 'photos'], 'readwrite', (tx) => {
    tx.objectStore('orders').delete(id);
    tx.objectStore('photos').delete(draftPhoto(id));
    return () => {};
  }),
};

export const photos = {
  get: (id?: string) => access(['photos'], 'readonly', (tx) => {
    const request = tx.objectStore('photos').get(id ? draftPhoto(id) : studioPhoto);
    return () => request.result as File | undefined;
  }),
  saveStudio: (photo: File | null) => access(['photos'], 'readwrite', (tx) => {
    const store = tx.objectStore('photos');
    if (photo) store.put(photo, studioPhoto);
    else store.delete(studioPhoto);
    return () => {};
  }),
};
