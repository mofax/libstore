import { type Type } from "arktype";

export type Order = "asc" | "desc";


export const indexes = {
    index: (keyPath: string | string[]) => ({ kind: "index", keyPath }),
    unique: (keyPath: string | string[]) => ({ kind: "unique", keyPath, unique: true }),
} as const;

export function model<T extends Type>(m: {
    name: string;
    pk: keyof T["infer"] | (keyof T["infer"])[];
    columns: T;
    indexes?: Array<ReturnType<typeof indexes[keyof typeof indexes]>>;
    fks?: Record<string, [localKey: keyof T["infer"], target: `${string}.${string}`]>;
}) {
    return {
        name: m.name,
        pk: m.pk,
        columns: m.columns,
        indexes: m.indexes ?? [],
        fks: m.fks ?? {},
    };
}

export type ModelDef = ReturnType<typeof model>;

export function collection<T extends Record<string, any>>(schema: T) {
    return schema;
}

type ConnectOptions = {
    validateWrites?: boolean;
};

type FilterOps<T = any> =
    | {
          // field filters
          [K in keyof T]?: {
              $eq?: T[K];
              $ne?: T[K];
              $gt?: T[K];
              $gte?: T[K];
              $lt?: T[K];
              $lte?: T[K];
              $in?: T[K][];
              $contains?: any; // substring for string; element for array
              $startsWith?: string;
              $exists?: boolean;
          };
      }
    | {
          // logical
          $and?: FilterOps<T>[];
          $or?: FilterOps<T>[];
          $not?: FilterOps<T>;
      };

type SortSpec<T = any> = Partial<Record<keyof T & string, Order>>;

type PageSpec = { size: number; offset: number };

type QuerySpec<T = any> = {
    filter?: FilterOps<T>;
    sort?: SortSpec<T>;
    page?: PageSpec;
    select?: string[];
};

type GetOptions = { select?: string[] };

type QueryResult<Row = any> = {
    rows: Row[];
    total: number;
};

const isArray = Array.isArray;
const isObj = (v: any) => v != null && typeof v === "object";

const tryArktypeAssert = (validator: any, value: any) => {
    // Works with arktype v1/v2-ish surfaces:
    if (validator?.assert) {
        validator.assert(value);
        return;
    }
    const res = validator?.(value);
    const problems = res?.problems ?? res?.issues ?? undefined;
    if (problems && problems.length) {
        throw new Error(`Validation failed: ${JSON.stringify(problems)}`);
    }
};

const idxName = (store: string, keyPath: string | string[], unique: boolean) =>
    `idx_${store}_${(isArray(keyPath) ? keyPath.join("_") : keyPath).replace(/\./g, "_")}${
        unique ? "_u" : ""
    }`;



/** ---------- IDB open/upgrade ---------- */

const openDB = <S extends Record<string, any>>(dbName: string, version: number, schema: S): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName, version);
        req.onerror = () => reject(req.error);
        req.onupgradeneeded = () => {
            const db = req.result;
            for (const [storeName, def] of Object.entries(schema)) {
                const exists = db.objectStoreNames.contains(storeName);
                const os = exists
                    ? req.transaction!.objectStore(storeName)
                    : db.createObjectStore(storeName, { keyPath: def.pk as any });

                // Create requested indexes
                for (const spec of def.indexes ?? []) {
                    const name = idxName(storeName, spec.keyPath, !!spec.unique);
                    if (!os.indexNames.contains(name)) {
                        os.createIndex(name, spec.keyPath as any, { unique: !!spec.unique });
                    }
                }

                // Ensure FK local keys have indexes (non-unique)
                for (const [, [localKey]] of Object.entries(def.fks ?? {})) {
                    const name = idxName(storeName, localKey, false);
                    if (!os.indexNames.contains(name)) {
                        os.createIndex(name, localKey, { unique: false });
                    }
                }
            }
        };
        req.onsuccess = () => resolve(req.result);
    });

/** ---------- Filter, sort, project ---------- */

const cmp = (a: any, b: any) => (a > b ? 1 : a < b ? -1 : 0);

const buildComparator = (sort?: SortSpec<any>) => {
    const entries = Object.entries(sort ?? {}) as [string, Order][];
    if (!entries.length) return null;
    return (a: any, b: any) => {
        for (const [k, dir] of entries) {
            const c = cmp(a?.[k], b?.[k]);
            if (c !== 0) return dir === "asc" ? c : -c;
        }
        return 0;
    };
};

const matchField = (value: any, ops: any): boolean => {
    for (const [op, arg] of Object.entries(ops)) {
        if (op === "$eq" && !(value === arg)) return false;
        if (op === "$ne" && !(value !== arg)) return false;
        if (op === "$gt" && !(value > arg)) return false;
        if (op === "$gte" && !(value >= arg)) return false;
        if (op === "$lt" && !(value < arg)) return false;
        if (op === "$lte" && !(value <= arg)) return false;
        if (op === "$in" && !isArray(arg)) return false;
        if (op === "$in" && !(arg as any[]).some((v) => v === value)) return false;
        if (op === "$startsWith") {
            if (typeof value !== "string" || typeof arg !== "string") return false;
            if (!value.startsWith(arg)) return false;
        }
        if (op === "$contains") {
            if (typeof value === "string") {
                if (typeof arg !== "string" || !value.includes(arg)) return false;
            } else if (isArray(value)) {
                if (!value.includes(arg)) return false;
            } else {
                return false;
            }
        }
        if (op === "$exists") {
            const ex = value !== undefined && value !== null;
            if (!!arg !== ex) return false;
        }
    }
    return true;
};

const matches = (row: any, filter?: FilterOps<any>): boolean => {
    if (!filter) return true;
    if ("$and" in filter) {
        const list = (filter as any).$and as FilterOps<any>[];
        return list.every((f) => matches(row, f));
    }
    if ("$or" in filter) {
        const list = (filter as any).$or as FilterOps<any>[];
        return list.some((f) => matches(row, f));
    }
    if ("$not" in filter) {
        return !matches(row, (filter as any).$not);
    }
    // field-level
    for (const [k, ops] of Object.entries(filter as any)) {
        if (!matchField((row as any)[k], ops)) return false;
    }
    return true;
};

const projectPlain = (row: any, select?: string[]) => {
    if (!select || !select.length) return row;
    const out: any = {};
    for (const k of select) {
        if (k in row) out[k] = row[k];
    }
    return out;
};

/** ---------- FK resolution (selecting virtuals) ---------- */

type FKLookup = {
    alias: string;
    localKey: string;
    targetStore: string;
    targetPk: string;
};

const getFKs = (schema: Schema, store: string): FKLookup[] => {
    const def = schema[store];
    return Object.entries(def.fks ?? {}).map(([alias, [localKey, target]]) => {
        const [targetStore, targetPk] = target.split(".");
        return { alias, localKey, targetStore, targetPk };
    });
};

const projectWithFKs = async (
    db: IDBDatabase,
    schema: Schema,
    store: string,
    row: any,
    select?: string[]
) => {
    if (!select || !select.length) return row;
    const plain = projectPlain(row, select);
    const needed = new Set(
        getFKs(schema, store)
            .filter((f) => select.includes(f.alias))
            .map((f) => JSON.stringify(f))
    );
    if (!needed.size) return plain;

    await Promise.all(
        Array.from(needed).map(async (json) => {
            const f: FKLookup = JSON.parse(json);
            const refKey = row[f.localKey];
            if (refKey === undefined || refKey === null) {
                plain[f.alias] = null;
                return;
            }
            const tx = db.transaction(f.targetStore, "readonly");
            const os = tx.objectStore(f.targetStore);
            const rec = await new Promise<any>((res, rej) => {
                const r = os.get(refKey);
                r.onsuccess = () => res(r.result ?? null);
                r.onerror = () => rej(r.error);
            });
            plain[f.alias] = rec;
        })
    );

    return plain;
};

/** ---------- Core DB API ---------- */

export const connect = async (
    dbName: string,
    schema: Schema,
    version: number,
    opts: ConnectOptions = {}
) => {
    const db = await openDB(dbName, version, schema);

    const inferStore = (value: any): string | null => {
        const candidates = Object.values(schema).filter((def) => {
            const cols = new Set(
                Object.keys(def.columns?.domain ?? def.columns?.scope ?? def.columns ?? {})
            );
            const keys = Object.keys(value);
            // Must contain pk, and no extraneous fields not present in model columns.
            const hasPk = isArray(def.pk)
                ? (def.pk as string[]).every((k) => k in value)
                : (def.pk as string) in value;
            const noExtras = keys.every((k) => cols.has(k));
            return hasPk && noExtras;
        });
        return candidates.length === 1 ? candidates[0].name : null;
    };

    const enforceFKs = async (tx: IDBTransaction, store: string, value: any) => {
        const fks = getFKs(schema, store);
        for (const fk of fks) {
            const refKey = value[fk.localKey];
            if (refKey === undefined || refKey === null) continue; // allow nulls
            const os = tx.db.transaction(fk.targetStore, "readonly").objectStore(fk.targetStore);
            const exists = await new Promise<boolean>((res, rej) => {
                const r = os.get(refKey);
                r.onsuccess = () => res(!!r.result);
                r.onerror = () => rej(r.error);
            });
            if (!exists) {
                throw new Error(
                    `FK violation on '${store}.${fk.localKey}' -> '${fk.targetStore}.${fk.targetPk}': ${refKey} not found`
                );
            }
        }
    };

    const validate = (store: string, value: any) => {
        if (!opts.validateWrites) return;
        const def = schema[store];
        tryArktypeAssert(def.columns, value);
    };

    const api = {
        /** get one by primary key */
        async get(store: string, key: IDBValidKey, options?: GetOptions) {
            const tx = db.transaction(store, "readonly");
            const os = tx.objectStore(store);
            const row = await new Promise<any>((res, rej) => {
                const r = os.get(key);
                r.onsuccess = () => res(r.result ?? null);
                r.onerror = () => rej(r.error);
            });
            if (!row) return null;
            return projectWithFKs(db, schema, store, row, options?.select);
        },

        /** put one; accepts (store, value) or (value) with store inference */
        async put(arg1: string | any, arg2?: any) {
            const store = typeof arg1 === "string" ? arg1 : inferStore(arg1);
            const value = typeof arg1 === "string" ? arg2 : arg1;
            if (!store)
                throw new Error("Ambiguous store inference; pass explicit store name to put().");
            validate(store, value);
            const tx = db.transaction(store, "readwrite");
            if (opts.validateWrites) await enforceFKs(tx, store, value);
            await new Promise<void>((res, rej) => {
                const r = tx.objectStore(store).put(value);
                r.onsuccess = () => res();
                r.onerror = () => rej(r.error);
            });
            await new Promise((res, rej) => {
                tx.oncomplete = () => res(null);
                tx.onerror = () => rej(tx.error);
                tx.onabort = () => rej(tx.error);
            });
            return value;
        },

        /** put many into a single store */
        async putMany(store: string, values: any[]) {
            const tx = db.transaction(store, "readwrite");
            const os = tx.objectStore(store);
            for (const v of values) {
                validate(store, v);
                if (opts.validateWrites) await enforceFKs(tx, store, v);
                await new Promise<void>((res, rej) => {
                    const r = os.put(v);
                    r.onsuccess = () => res();
                    r.onerror = () => rej(r.error);
                });
            }
            await new Promise((res, rej) => {
                tx.oncomplete = () => res(null);
                tx.onerror = () => rej(tx.error);
                tx.onabort = () => rej(tx.error);
            });
            return values.length;
        },

        /** delete by key */
        async delete(store: string, key: IDBValidKey) {
            const tx = db.transaction(store, "readwrite");
            await new Promise<void>((res, rej) => {
                const r = tx.objectStore(store).delete(key);
                r.onsuccess = () => res();
                r.onerror = () => rej(r.error);
            });
            await new Promise((res, rej) => {
                tx.oncomplete = () => res(null);
                tx.onerror = () => rej(tx.error);
                tx.onabort = () => rej(tx.error);
            });
        },

        /** query with filter/sort/pagination/projection (joins allowed in select via FK alias names) */
        async query<T = any>(store: string, spec: QuerySpec<T>): Promise<QueryResult<any>> {
            const tx = db.transaction(store, "readonly");
            const os = tx.objectStore(store);

            // Full scan for generality; IDB index-acceleration is possible but omitted for simplicity.
            const all = await new Promise<any[]>((res, rej) => {
                const r = os.getAll();
                r.onsuccess = () => res(r.result ?? []);
                r.onerror = () => rej(r.error);
            });

            // Filter
            let rows = spec.filter ? all.filter((row) => matches(row, spec.filter)) : all;

            // Sort
            const comparator = buildComparator(spec.sort);
            if (comparator) rows = rows.slice().sort(comparator);

            const total = rows.length;

            // Page
            const size = spec.page?.size ?? rows.length;
            const offset = spec.page?.offset ?? 0;
            rows = rows.slice(offset, offset + size);

            // Projection (with FK virtuals)
            rows = await Promise.all(
                rows.map((r) => projectWithFKs(db, schema, store, r, spec.select))
            );

            return { rows, total };
        },
    };

    return api;
};
