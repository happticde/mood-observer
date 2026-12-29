import { check, hash, nonce } from "../exchange.js";
import { verifyEnrollment } from "../identity.js";
import type { createEnrollment } from "../enrollment.js";
import type { createSession } from "../session.js";
import { currentSettings } from "./phone.js";

type Session = ReturnType<typeof createSession>;
type Pair = ReturnType<ReturnType<typeof createEnrollment>["pairing"]>;

function row(value: unknown): string[] {
  check(Array.isArray(value) && value.every(item => typeof item === "string"));
  return value;
}

export async function readScan(session: Session, instance: string, fragment: string) {
  const match = /^#pair=([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(fragment);
  check(!!match);
  const [, code, fingerprint] = match;
  const fields = row(await session.scannedPhone(code, "scan", [fingerprint]));
  check(fields.length === 18 && fields[3] === instance);
  const invitation = { root: fields.slice(0, 15), signature: fields[15], package: fields[16], proof: fields[17] };
  check(await hash(invitation.root) === fingerprint);
  await verifyEnrollment(invitation);
  return { code, invitation, fingerprint, async cancel() {
    check(await session.scannedPhone(code, "leave") === true);
  } };
}

// Poll only the current step. Retain the exact signed attempts on either
// side so a lost response does not create another request or approval.
export async function desktopInvite(session: Session, device: ReturnType<typeof createEnrollment>, account: string) {
  const pair = device.pairing(account);
  const { root, signature, package: sealed, proof } = pair.invitation();
  const code = nonce();
  const send = (kind: Parameters<Session["invitePhone"]>[2], fields?: string[], signature?: string) =>
    session.invitePhone(account, code, kind, fields, signature);
  check(await send("open", [...root, signature, sealed, proof], await pair.signInvitation(code)) === true);
  let offered = false;
  let answer: string[] | undefined;
  async function declined() {
    const { target } = pair.progress();
    if (target) await pair.discardDeclined(target);
    return "declined" as const;
  }
  return {
    link: location.origin + "/#pair=" + code + "." + await hash(root),
    async poll() {
      if (!offered) {
        // A saved offer may have lost its reply. Check for a phone cancellation
        // before retrying the exact offer, even when it is already in the vault.
        const request = row(await send("poll"));
        if (!request.length) return;
        if (request.length === 1 && request[0] === "declined") return declined();
        if (request.length === 1 && request[0] === "scanned") return "scanned" as const;
        if (!pair.progress().offered) await pair.offer(request, await currentSettings(device, account));
      }
      const review = await pair.review();
      if (!offered) {
        check(await send("offer", review.offer) === true);
        offered = true;
      }
      const response = row(await send("answer"));
      if (!response.length) return;
      if (response.length === 1 && response[0] === "declined") return declined();
      answer = response;
      return review;
    },
    async approve(checkedFingerprint: string, passphrase: string) {
      check(!!answer && checkedFingerprint === (await pair.review()).fingerprint);
      if (!pair.progress().confirmed) await pair.confirm(answer, checkedFingerprint);
      await pair.approve(passphrase);
      await pair.configure();
      await pair.refresh();
    },
    async cancel() {
      check(await send("cancel") === true);
      await declined();
    },
  };
}

export function scannedApplicant(session: Session, pair: Pair, code: string, account: string) {
  let submitted = false;
  let responded = false;
  return {
    account,
    async poll() {
      if (!submitted) {
        await pair.scannedRequest(code, "submit");
        submitted = true;
      }
      if (!pair.progress().offered) {
        const offer = row(await session.scannedPhone(code, "compare"));
        if (!offer.length) return;
        // inspectOffer checks the signature under the scanned root and
        // opens the challenge for this phone's exact request.
        await pair.compare(offer);
      }
      if (!responded) {
        const { fingerprint } = await pair.review();
        const answer = await pair.answer(fingerprint);
        check(await session.scannedPhone(code, "respond", answer) === true);
        responded = true;
        return { fingerprint };
      }
      const ready = await session.scannedPhone(code, "ready");
      check(typeof ready === "boolean");
      if (!ready) return;
      await pair.scannedRequest(code, "finish");
      return { ready: true };
    },
  };
}
