import { model, indexes, connect, collection } from "./lib";
import { type } from "arktype";

const users = model({
    name: 'users',
    pk: "id",
    columns: type({ id: "bigint", name: "string", email: "string", age: "number?", address: "string?" }),
    indexes: [indexes.unique("email")],
});

const posts = model({
    name: 'posts',
    pk: "id",
    columns: type({ id: "bigint", title: "string", content: "string", authorId: "bigint" }),
    fks: { author: ["authorId", "users.id"] },
    indexes: [indexes.index("authorId")],
});

const comments = model({
    name: 'comments',
    pk: "id",
    columns: type({ id: "bigint", content: "string", authorId: "bigint", postId: "bigint" }),
    fks: { author: ["authorId", "users.id"], post: ["postId", "posts.id"] },
    indexes: [indexes.index(["authorId", "postId"])],
});

const lc = collection({
    users,
    posts,
    comments,
});
