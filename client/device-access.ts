import { dispatch } from "./conflicts.js";
import { encode, hash, same } from "./exchange.js";
import { sign } from "./identity.js";
import type { createSession } from "./session.js";

type Device = { id: string; full: boolean; blocked: boolean; revoked?: boolean };
type Authority = { actor: string; root: string[]; unlock: () => Promise<CryptoKey> };
export type AccessChange = "block" | "unblock";

const id = (value: unknown) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

// Service status is for display and access control only. It never grants history access.
export function deviceList(accountId: string, value: unknown) {
  const { scope, entries } = (value ?? {}) as { scope: string[]; entries: Device[] };
  if (!Array.isArray(scope) || scope.length !== 5 || !scope.every(field => typeof field === "string") ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(scope[0]) || scope[1] !== accountId ||
      !id(scope[2]) || !id(scope[3]) || !/^[0-9a-f]{64}$/.test(scope[4]) ||
      !Array.isArray(entries) || !entries.length || new Set(entries.map(entry => entry?.id)).size !== entries.length ||
      !entries.every(entry => id(entry?.id) && typeof entry.full === "boolean" && typeof entry.blocked === "boolean" &&
        (entry.revoked === undefined || typeof entry.revoked === "boolean")))
    throw Error("Invalid device list");
  return { scope, entries };
}

export async function changeAccess(session: ReturnType<typeof createSession>, accountId: string,
    action: AccessChange, target: string, current: () => void, authority?: Authority) {
  if (!id(target) || (action !== "block" && action !== "unblock") || (!authority && action !== "block"))
    throw Error("Invalid access change");
  const actor = authority?.actor ?? "account";
  if (authority && actor !== "recovery" && (actor === target) !== (action === "block"))
    throw Error("Block on the target device or approve a return from another device");

  // Avoid signing for a different history or sending a foreign target to this service.
  const { scope, entries } = await session.devices(accountId);
  if (!entries.some(entry => entry.id === target && !entry.revoked && entry.blocked === (action === "unblock")) ||
      (authority && !same(scope, [...authority.root.slice(3, 7), await hash(authority.root)])))
    throw Error("Wrong device or enrollment");
  const fields = ["mood-observer", "1", action, ...scope, target, actor];
  current();
  const challenge = await session.challenge(accountId, action === "unblock" ? target : undefined);
  current();
  const proof = authority ? await sign(await authority.unlock(), encode([...fields, challenge])) : "";
  current();
  const send = async () => {
    current();
    return session.changeAccess(accountId, fields, challenge, proof);
  };
  const result = action === "block" ? await send() : await dispatch(session.origin, accountId, send, false);
  current();
  if (!same(scope, result.scope) || result.entries.find(entry => entry.id === target)?.blocked !== (action === "block"))
    throw Error("Unconfirmed access change");
  return result;
}
