import { registerHooks } from "node:module";

// Node strips types in place. Resolve the browser's emitted import to its source.
const revision = new URL("../../client/revision.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === revision && specifier === "./identity.js" ? "./identity.ts" : specifier, context);
  },
});
export const { prepareRevision, verifyAttempt, openDevice, openRecovery, proveRevision } =
  await import(revision).finally(() => hooks.deregister());
