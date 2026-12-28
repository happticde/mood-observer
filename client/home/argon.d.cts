import type { Argon2id } from "../vault.js";

export function argon2id(input: Parameters<Argon2id>[0] & { outputType: "binary" }): ReturnType<Argon2id>;
