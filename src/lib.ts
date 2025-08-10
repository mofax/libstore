import { type Type } from "arktype";
import { createKV } from "./idb_kv";

type IndexKind = "index" | "unique";

export function model<
    T extends Type,
    PK extends keyof T["infer"],
    IDX extends Array<
        | [keyof T["infer"] | (keyof T["infer"])[], IndexKind]
        | [keyof T["infer"] | (keyof T["infer"])[]]
    >,
    FKS extends Record<string, [localKey: keyof T["infer"], target: `${string}.${string}`]>
>(m: { name: string; pk: PK; columns: T; indexes?: IDX; fks?: FKS }) {
    return {
        name: m.name,
        pk: m.pk,
        columns: m.columns,
        indexes: m.indexes ?? [],
        fks: m.fks,
    };
}

export type ModelDef = ReturnType<typeof model>;

export function collection<Name extends string, T extends Record<string, any>>(name: Name, schema: T) {
    return { name, schema };
}

export type CollectionDef = ReturnType<typeof collection>;

export async function openDB<C extends CollectionDef>(collection: C, version: number) {
    const kv = await createKV("libstore", version);

    return {
        put(model: keyof C["schema"]) {
            return {
                async values(values: any) {
                    await kv.set(`${collection.name}:${model}`, values);
                }
            }
        }
    }
};
