export interface CacheStore {
  get(keys: readonly string[]): Promise<readonly unknown[]>;
  keys(prefix: string): Promise<readonly string[]>;
  write(records: ReadonlyMap<string, unknown>, removed: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

const databaseName = "super-agent.pages";
const storeName = "records";

export const absentStore: CacheStore = {
  get: (keys) => Promise.resolve(keys.map(() => undefined)),
  keys: () => Promise.resolve([]),
  write: () => Promise.resolve(),
  clear: () => Promise.resolve(),
};

function answered<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The request failed"));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("The transaction was aborted"));
  });
}

export function indexedStore(factory: IDBFactory): CacheStore {
  let opened: Promise<IDBDatabase> | undefined;
  const database = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => {
        const found = request.result;
        found.onclose = () => { opened = undefined; };
        found.onversionchange = () => {
          found.close();
          opened = undefined;
        };
        resolve(found);
      };
      request.onerror = () => {
        opened = undefined;
        reject(request.error ?? new Error("The database did not open"));
      };
    });
    return opened;
  };
  const records = async (mode: IDBTransactionMode) => {
    const transaction = (await database()).transaction(storeName, mode);
    return { transaction, store: transaction.objectStore(storeName) };
  };
  return {
    get: async (keys) => {
      const { store } = await records("readonly");
      return Promise.all(keys.map((key) => answered<unknown>(store.get(key))));
    },
    keys: async (prefix) => {
      const { store } = await records("readonly");
      const found = await answered(store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
      return found.filter((key) => typeof key === "string");
    },
    write: async (values, removed) => {
      const { transaction, store } = await records("readwrite");
      for (const [key, value] of values) store.put(value, key);
      for (const key of removed) store.delete(key);
      await finished(transaction);
    },
    clear: async () => {
      const { transaction, store } = await records("readwrite");
      store.clear();
      await finished(transaction);
    },
  };
}

export function browserStore(): CacheStore {
  try {
    return window.indexedDB ? indexedStore(window.indexedDB) : absentStore;
  } catch {
    return absentStore;
  }
}
