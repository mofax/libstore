// kv.ts — same API, but only normal (function) declarations.
import { openDB, type DBSchema, type IDBPDatabase } from "idb";

interface KVDB<V = unknown> extends DBSchema {
  kv: {
    key: string;
    value: V;
  };
}

export type KV<V = unknown> = {
  get(key: string): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  mset(entries: Iterable<[string, V]>): Promise<void>;
  mget(keys: Iterable<string>): Promise<Array<V | undefined>>;
  del(key: string): Promise<void>;
  has(key: string): Promise<boolean>;
  keys(opts?: { prefix?: string }): Promise<string[]>;
  entries(opts?: { prefix?: string }): Promise<Array<[string, V]>>;
  clear(): Promise<void>;
  incr(key: string, by?: number): Promise<number>;
  close(): void;
};

export async function createKV<V = any>(dbName:string, version: number): Promise<KV<V>> {
  const db: IDBPDatabase<KVDB<V>> = await openDB<KVDB<V>>(dbName, version, {
    upgrade(db) {
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    },
  });

  async function get(key: string): Promise<V | undefined> {
    return db.get("kv", key);
  }

  async function set(key: string, value: V): Promise<void> {
    await db.put("kv", value, key);
  }

  async function del(key: string): Promise<void> {
    await db.delete("kv", key);
  }

  async function has(key: string): Promise<boolean> {
    return (await db.count("kv", IDBKeyRange.only(key))) > 0;
  }

  async function mset(entries: Iterable<[string, V]>): Promise<void> {
    const tx = db.transaction("kv", "readwrite");
    for (const [k, v] of entries) await tx.store.put(v, k);
    await tx.done;
  }

  async function mget(keysIn: Iterable<string>): Promise<Array<V | undefined>> {
    const tx = db.transaction("kv");
    const out: Array<V | undefined> = [];
    for (const k of keysIn) out.push(await tx.store.get(k));
    await tx.done;
    return out;
  }

  async function keys(opts?: { prefix?: string }): Promise<string[]> {
    const out: string[] = [];
    const tx = db.transaction("kv");
    const range = opts?.prefix
      ? IDBKeyRange.bound(opts.prefix, opts.prefix + "\uffff")
      : undefined;
    let cursor = await tx.store.openKeyCursor(range);
    while (cursor) {
      out.push(String(cursor.key));
      cursor = await cursor.continue();
    }
    await tx.done;
    return out;
  }

  async function entries(opts?: { prefix?: string }): Promise<Array<[string, V]>> {
    const out: Array<[string, V]> = [];
    const tx = db.transaction("kv");
    const range = opts?.prefix
      ? IDBKeyRange.bound(opts.prefix, opts.prefix + "\uffff")
      : undefined;
    let cursor = await tx.store.openCursor(range);
    while (cursor) {
      out.push([String(cursor.key), cursor.value as V]);
      cursor = await cursor.continue();
    }
    await tx.done;
    return out;
  }

  async function clear(): Promise<void> {
    await db.clear("kv");
  }

  async function incr(key: string, by: number = 1): Promise<number> {
    const tx = db.transaction("kv", "readwrite");
    const cur = await tx.store.get(key);
    const next = (typeof cur === "number" ? cur : 0) + by;
    await tx.store.put(next as unknown as V, key);
    await tx.done;
    return next;
  }

  function close(): void {
    db.close();
  }

  return { get, set, mset, mget, del, has, keys, entries, clear, incr, close };
}
