/**
 * --- Goal ---
type User = { id: string; name: string; email: string };

const db = await openDB("app-kv", 1);

1) Prefix scan: all users
const users = await scanStore<User, string>(db, "kv", { prefix: "users/" });

2) Bounded range: keys from users/1000 .. users/1999 (inclusive)
const page = await scanStore<User, string>(db, "kv", {
  lower: "users/1000",
  upper: "users/1999",
  limit: 100,
});

3) Index scan (returns [indexKey, value])
const byEmail = await scanStore<User, string>(db, "users", {
  index: "byEmail",
  prefix: "a@", // emails starting with 'a@'
});
*/

import { type IDBPDatabase } from "idb";

export type RangeOpts<K = IDBValidKey> = {
    // Use ONE of: prefix OR (lower/upper)
    prefix?: string;
    lower?: K;
    upper?: K;
    lowerOpen?: boolean;
    upperOpen?: boolean;

    direction?: IDBCursorDirection; // "next" | "prev" | "nextunique" | "prevunique"
    limit?: number; // max rows to return
    offset?: number; // rows to skip from the start
    index?: string; // optional index name; if set, keys are index keys (primary key is cursor.primaryKey)
};

export function makeRange<K = IDBValidKey>(opts: RangeOpts<K>): IDBKeyRange | undefined {
    if (opts.prefix != null) {
        return IDBKeyRange.bound(
            opts.prefix as unknown as IDBValidKey,
            (opts.prefix + "\uffff") as unknown as IDBValidKey
        );
    }
    const hasLower = typeof opts.lower !== "undefined";
    const hasUpper = typeof opts.upper !== "undefined";
    if (hasLower && hasUpper) {
        return IDBKeyRange.bound(
            opts.lower as unknown as IDBValidKey,
            opts.upper as unknown as IDBValidKey,
            !!opts.lowerOpen,
            !!opts.upperOpen
        );
    }
    if (hasLower)
        return IDBKeyRange.lowerBound(opts.lower as unknown as IDBValidKey, !!opts.lowerOpen);
    if (hasUpper)
        return IDBKeyRange.upperBound(opts.upper as unknown as IDBValidKey, !!opts.upperOpen);
    return undefined;
}

/**
 * Scan entries [key, value] from an object store (or index) using a cursor.
 * If opts.index is provided, the returned key is the INDEX key (primary key is available on cursor.primaryKey).
 */
export async function scanStore<V = unknown, K = IDBValidKey>(
    db: IDBPDatabase,
    storeName: string,
    opts: RangeOpts<K> = {}
): Promise<Array<[K, V]>> {
    const getCursor = () => {
        if (opts.index) {
            const idx = store.index(opts.index);
            return idx.openCursor(range, direction);
        } else {
            return store.openCursor(range, direction);
        }
    };

    const tx = db.transaction(storeName);
    const store = tx.objectStore(storeName);
    const range = makeRange<K>(opts);
    const direction = opts.direction ?? "next";
    const limit = opts.limit ?? Number.POSITIVE_INFINITY;
    const offset = opts.offset ?? 0;

    let cursor = await getCursor();

    if (cursor && offset > 0) {
        cursor = await cursor.advance(offset);
    }

    const out: Array<[K, V]> = [];
    while (cursor && out.length < limit) {
        out.push([cursor.key as K, cursor.value as V]);
        cursor = await cursor.continue();
    }

    await tx.done;
    return out;
}
