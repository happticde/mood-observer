import { argon2id } from "./argon.cjs";
import { receiver, seal } from "./hpke.mjs";
import type { Hpke } from "../revision.js";
import type { Argon2id } from "../vault.js";

// Only the isolated home fixture builds this page. Both providers work offline.
export const argon: Argon2id = input => argon2id({ ...input, outputType: "binary" });
export const hpke: Hpke = { receiver, seal };
