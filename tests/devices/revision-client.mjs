import { registerHooks } from "node:module";

// Node strips types in place. Resolve the browser's emitted import to its source.
const client = new URL("../../client/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(client) &&
        ["./identity.js", "./revision.js", "./exchange.js", "./revocation.js", "./conflicts.js", "./storage.js",
          "./offline.js", "./envelope.js", "./delivery.js", "./archive.js", "./archive-store.js",
          "./archive-history.js", "./recovery.js"].includes(specifier))
      return next(specifier.replace(".js", ".ts"), context);
    return next(specifier, context);
  },
});
const [revision, delivery, exchange, revocation, recovery, conflicts, envelope, transfer, writer, archive, indicators] = await Promise.all(
  ["revision", "delivery", "exchange", "revocation", "recovery", "conflicts", "envelope", "transfer", "writer", "archive", "indicators"]
  .map(name => import(client + name + ".ts"))).finally(() => hooks.deregister());
export { exchange, revocation, recovery, conflicts, envelope, transfer, delivery, writer, archive, indicators };
export const { prepareRevision, verifyAttempt, openDevice, openRecovery, proveRevision, withPeerRevisionKey,
  recoveryAuthorization, recoverWriter } = revision;
export const { sealConfiguration, openConfiguration, deliverRevision, openDelivery } = delivery;
