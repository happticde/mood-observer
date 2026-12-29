// Test-only enrollment. This page and its setup code never enter the offline cache.
import { api } from "/config.js";
import { createSession } from "/session.js";
import { createEnrollment } from "/enrollment.js";
import * as hpke from "/hpke.js";

async function prepare(passphrase, manual = false) {
  const session = createSession(api);
  // A phone can prepare without installing a test certificate. The desktop
  // runner uses an isolated HTTPS enrollment stub. Real registration, grants
  // and retries are checked separately against the PostgreSQL host.
  if (manual) {
    const accountId = crypto.randomUUID();
    session.scope = async () => ({ accountId, instanceId: crypto.randomUUID() });
    session.account = async () => accountId;
    session.activate = async () => {};
  }
  const setup = createEnrollment(session, input => hashwasm.argon2id({ ...input, outputType: "binary" }), hpke);
  try {
    const code = crypto.randomUUID();
    const { document, accountGroup, contentGroup } = await setup.prepare(code);
    const answer = (value, group) => value.slice(8 * group, 8 * group + 8);
    await setup.confirm(answer(document.accountCode, accountGroup), answer(document.contentKey, contentGroup), passphrase);
    if (!manual) {
      const password = crypto.randomUUID();
      await setup.register(code, password, code, passphrase);
      await session.login(code, password);
    }
    await setup.activate(passphrase);
    return document.root[4];
  } finally {
    setup.close();
  }
}

const button = document.querySelector("#prepare"), secret = document.querySelector("#secret");
button.onclick = async () => {
  button.disabled = true;
  const job = prepare(secret.value, true);
  secret.value = "";
  const result = document.querySelector("#result");
  try {
    result.textContent = await job;
  } catch {
    result.textContent = "Could not prepare the test account. Check storage and local password length.";
  }
  button.disabled = false;
};
window.fixture = prepare;
