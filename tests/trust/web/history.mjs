// Synthetic history with separate device, approval and recovery keys.
import { box, decrypt, digest, encrypt, newDevice, random, sign, unbox, verify } from "./crypto.mjs";

export const hash = value => digest(JSON.stringify(value));
export function check(condition, reason) {
  if (!condition) throw Error(reason);
}

export function identity({ id, publicKey, approval, writer, recipient }) {
  return { id, publicKey, approval, writer, recipient };
}

const scope = (root, purpose) => ["mood", "1", purpose, "test", root.account, root.history];
const copyInfo = "mood/1/copy";

async function wrap(root, sender, target, tip, record, key) {
  const fields = [...scope(root, "copy"), tip, await hash(record), target.id, target.recipient];
  const sealed = await box(target.recipient, copyInfo, fields, key);
  const signature = await sign(sender.private.writer, [...fields, await hash(sealed)]);
  return { fields, sealed, signature };
}

export async function write(root, sender, recipients, tip, value) {
  const key = random();
  const header = [...scope(root, "record"), tip, sender.id, random(16)];
  const encrypted = await encrypt(key, header, value);
  const signature = await sign(sender.private.writer, [...header, await hash(encrypted)]);
  const record = { header, encrypted, signature };
  const copies = await Promise.all(recipients.map(target => wrap(root, sender, target, tip, record, key)));
  return { record, copies };
}

async function read(root, target, item, distributor, tip, author = root.first, created = root.generation) {
  const { record, copies } = item;
  const { header, encrypted, signature } = record;
  const expected = [...scope(root, "record"), created, author.id, header.at(-1)];
  check(await hash(expected) === await hash(header), "Wrong history");
  await verify(author.writer, [...expected, await hash(encrypted)], signature);
  const fields = [...scope(root, "copy"), tip, await hash(record), target.id, target.recipient];
  const copy = copies.find(c => c.fields.at(-2) === target.id);
  check(copy && await hash(copy.fields) === await hash(fields), "Missing or mismatched copy");
  await verify(distributor.writer, [...fields, await hash(copy.sealed)], copy.signature);
  const key = await unbox(target.private.recipient, copyInfo, fields, copy.sealed);
  return { key, value: await decrypt(key, expected, encrypted) };
}

export async function allowed(root, record, value, firstDay) {
  if (value.kind === "current-config") return await hash(record) === root.config;
  const { day } = value;
  return value.kind === "break" && typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day && day >= firstDay;
}

// The recipient's boundary is determined by the approving client before any key leaves it.
export async function deliver(root, source, distributor, target, tip, archive, firstDay) {
  check(await hash(archive) === root.archive, "Archive mismatch");
  const items = [];
  for (const item of archive) {
    const { key, value } = await read(root, source, item, root.first, root.generation);
    if (!await allowed(root, item.record, value, firstDay)) continue;
    const copy = await wrap(root, distributor, target, tip, item.record, key);
    items.push({ record: item.record, copies: [copy] });
  }
  return items;
}

export async function view(root, device, items, signer, tip, author, created) {
  const values = [];
  for (const item of items) {
    const { value } = await read(root, device, item, signer, tip, author, created);
    values.push(value);
  }
  return values;
}

// Even if every ciphertext and its authentic associated data are handed to this
// device, its recipient private key must fail to open every excluded copy.
export async function cannotOpen(device, items) {
  let count = 0;
  for (const { copies } of items) {
    for (const { sealed, fields } of copies) {
      try {
        await unbox(device.private.recipient, copyInfo, fields, sealed);
      } catch (error) {
        if (error.name !== "OperationError") throw error;
        count++;
        continue;
      }
      throw Error("Unexpected access to protected copy");
    }
  }
  check(count > 0, "Empty exclusion test");
  return count;
}

export async function createHistory(account) {
  const first = await newDevice();
  const recovery = await newDevice();
  const root = {
    account, history: random(16), generation: random(16), first: identity(first),
    recovery: { id: recovery.id, approval: recovery.approval, recipient: recovery.recipient },
  };
  const archive = [];
  for (const value of [
    { kind: "current-config", zone: "Europe/Berlin" },
    { kind: "break", day: "2026-03-31" },
    { kind: "break", day: "2026-04-01" },
  ]) {
    archive.push(await write(root, first, [first, recovery], root.generation, value));
  }
  root.archive = await hash(archive);
  root.config = await hash(archive[0].record);
  const secret = random();
  const accountCode = random();
  root.codeVerifier = await digest(accountCode);
  const pin = await hash(root);
  const signature = await sign(first.private.approval, [...scope(root, "root"), pin]);
  const encrypted = await encrypt(secret, [...scope(root, "package"), pin], {
    approval: recovery.private.approval, recipient: recovery.private.recipient,
  });
  const bundle = JSON.stringify({ root, signature, encrypted });
  return { first, archive, bundle, document: { secret, accountCode, pin } };
}

export async function inspectRoot(account, bundle, pin) {
  const { root, signature } = JSON.parse(bundle);
  check(root.account === account && await hash(root) === pin, "Wrong root");
  await verify(root.first.approval, [...scope(root, "root"), pin], signature);
  return root;
}

export async function openPackage(account, bundle, document) {
  const root = await inspectRoot(account, bundle, document.pin);
  const { encrypted } = JSON.parse(bundle);
  const keys = await decrypt(document.secret, [...scope(root, "package"), document.pin], encrypted);
  return { root, recovery: { ...root.recovery, private: keys } };
}
