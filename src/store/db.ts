/** Everything the browser remembers besides settings. */
const NAME = 'aurora-webedit'
export type Store = 'kv' | 'music' | 'recent' | 'autosaves'

let opening: Promise<IDBDatabase> | undefined
const open = () =>
    (opening ??= new Promise((resolve, reject) => {
        const r = indexedDB.open(NAME, 1)
        r.onupgradeneeded = () => {
            for (const s of ['kv', 'music', 'recent', 'autosaves']) r.result.createObjectStore(s)
        }
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    }))

const run = async <T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => {
    const db = await open()
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode)
        const r = fn(tx.objectStore(store))
        tx.oncomplete = () => resolve(r.result)
        tx.onerror = tx.onabort = () => reject(tx.error ?? r.error)
    })
}
export const db = {
    get: <T>(s: Store, key: string) => run<T | undefined>(s, 'readonly', (o) => o.get(key)),
    set: (s: Store, key: string, value: unknown) => run(s, 'readwrite', (o) => o.put(value, key)),
    del: (s: Store, key: string) => run(s, 'readwrite', (o) => o.delete(key)),
    keys: async (s: Store) => (await run(s, 'readonly', (o) => o.getAllKeys())) as string[],
    all: <T>(s: Store) => run<T[]>(s, 'readonly', (o) => o.getAll()),
}
