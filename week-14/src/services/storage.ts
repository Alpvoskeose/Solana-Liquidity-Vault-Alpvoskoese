import type { OrderDraft, OrderService } from '../types/product';

type StoreName = 'photos' | 'orders';

function access<T>(
  store: StoreName, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('appcycling-local', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('photos');
      open.result.createObjectStore('orders', { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Appcycling storage is open in another version.'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction(store, mode);
        const request = run(transaction.objectStore(store));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error ?? request.error); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

export const localOrders: OrderService = {
  list: () => access<OrderDraft[]>('orders', 'readonly', (store) => store.getAll()),
  async save(order) { await access('orders', 'readwrite', (store) => store.put(order)); },
};

export const photos = {
  get: (id: string): Promise<Blob | undefined> => access('photos', 'readonly', (store) => store.get(id)),
  async save(id: string, photo: Blob) { await access('photos', 'readwrite', (store) => store.put(photo, id)); },
};
