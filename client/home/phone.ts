import type { createEnrollment } from "../enrollment.js";
import type { createSession } from "../session.js";
import { nonce } from "../exchange.js";
import { preferences, snapshot } from "../indicators.js";

// Retain the original quick action until a personal list exists.
export const settings = {
  zone: "Europe/Berlin", calendar: "zone-1", indicators: ["Short break"],
  scoring: [], recommendations: [], settings: [],
};

type Session = ReturnType<typeof createSession>;
type Device = ReturnType<typeof createEnrollment>;

export async function currentSettings(device: Device, account: string) {
  const { settings: changes } = await device.localBreaks(account);
  const { recording, prompt } = preferences(changes);
  function indicators(firstDay: string) {
    const items = snapshot(changes, firstDay);
    return items.length ? items : settings.indicators;
  }
  return { ...settings, indicators,
    settings: [recording, prompt].filter(item => item.operation).map(item => JSON.stringify(item)) };
}

export type Comparison = {
  step: "invite" | "request" | "compare" | "approve" | "configure" | "ready";
  code?: string;
  applicant?: boolean;
  fingerprint?: string;
  target?: string;
  firstDay?: string;
  zone?: string;
  exposure?: string;
  expired?: boolean;
};

export async function invitation(session: Session, account: string, instance: string, code: string) {
  const fields = await session.comparison(account, "first-full", code);
  if (fields.length !== 18 || fields[3] !== instance) throw Error("Wrong instance");
  return { root: fields.slice(0, 15), signature: fields[15], package: fields[16], proof: fields[17] };
}

// The short code routes public messages only. The controller checks their
// signatures, recipient and independent comparison before granting access.
export function phonePairing(session: Session, device: Device, account: string) {
  const pair = device.pairing(account);
  const exchange = (kind: Parameters<Session["comparison"]>[1], key: string, fields?: string[]) =>
    session.comparison(account, kind, key, fields);

  async function resume(code?: string): Promise<Comparison> {
    const { applicant, target, expires, offered, confirmed, response, active } = pair.progress();
    if (active) return { step: "ready" };
    const expired = Date.now() >= expires;
    if (applicant && !offered) {
      if (code) await exchange("pair-request", code, await pair.submit());
      return { step: "request", target, expired };
    }
    if (!applicant && (!offered || await pair.retireExpiredOffer())) {
      const { root, signature, package: sealed, proof } = pair.invitation();
      const code = nonce(4);
      await exchange("first-full", code, [...root, signature, sealed, proof]);
      return { step: "invite", code };
    }
    const review = await pair.review();
    if (!applicant && !confirmed) await exchange("pair-offer", review.target, review.offer);
    // The QR deadline can precede the signed request's expiry. A verified
    // approval already covers this answer, even after a lost activation reply.
    if (response) {
      if (expired || await pair.hasApproval()) return { step: "configure", applicant, expired };
      await exchange("pair-answer", review.target, response);
    }
    return {
      step: confirmed ? (applicant ? "configure" : "approve") : "compare", applicant,
      target: review.target, firstDay: review.firstDay, zone: review.zone,
      exposure: review.exposure, fingerprint: review.fingerprint,
      expired,
    };
  }

  return {
    resume,
    async offer(code: string) {
      const progress = pair.progress();
      if (!progress.offered || progress.expires <= Date.now()) {
        const request = await exchange("pair-request", code);
        await pair.offer(request, await currentSettings(device, account));
      }
      return resume();
    },
    async compare() {
      const { target } = pair.progress();
      if (!target) throw Error("Missing request");
      await pair.compare(await exchange("pair-offer", target));
      return resume();
    },
    async confirm(group: string) {
      const { fingerprint, target } = await pair.review();
      const { applicant } = pair.progress();
      // Require a group read on the other screen as well as an explicit
      // confirmation of all eight groups. Never fetch the display value.
      if (applicant) {
        await pair.answer(group + fingerprint.slice(8));
      } else {
        const answer = await exchange("pair-answer", target);
        await pair.confirm(answer, fingerprint.slice(0, -8) + group);
      }
      return resume();
    },
    async approve(secret: string) {
      await pair.approve(secret);
      await pair.configure();
      await pair.refresh();
    },
    async configure() {
      const verified = await pair.refresh();
      if (verified.access !== "limited") throw Error("Unexpected access");
    },
    async transfer() {
      const { target, applicant, active } = pair.progress();
      if (!target || !active) throw Error("Pairing incomplete");
      if (applicant) await device.receiveHistory(account);
      else {
        await device.syncBreaks(account, false);
        await device.sendHistory(account, target);
      }
    },
  };
}
