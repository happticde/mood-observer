import assert from "node:assert/strict";

// A full reader's summary carries every approval day known at send time.
export async function initialHistory(peer, approve, sendHistory, delayed) {
  if (delayed) await sendHistory(peer);
  const grant = await approve();
  if (!delayed) await sendHistory(peer);
  await sendHistory(grant.id);
  return grant;
}

export async function supplementalCase(fixture, run) {
  // Capture the validated ID before registration can commit and lose its reply.
  let account;
  const enroll = (writer, username) => fixture.enroll(writer, username, id => {
    assert.ok(!account && id !== fixture.foreign);
    account = id;
  });
  try {
    await run({ ...fixture, enroll });
    fixture.scan();
  } finally {
    if (account) fixture.sql(`DELETE FROM mood.local_accounts WHERE account_id = '${account}'`);
  }
  await fixture.checkOther();
}
