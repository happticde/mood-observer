import assert from "node:assert/strict";
import test from "node:test";
import { release } from "../../.github/release.mjs";

const source = "2c81fa10dd214add5de2c42efd2cb065063b67b2";
const main = "a".repeat(40);
const repo = "happticde/mood-observer";
const tag = "v0.1.0";
const ref = "refs/tags/" + tag;
const url = "https://github.com/" + repo + "/releases/tag/" + tag;
const target = { type: "commit", sha: source };
const published = { tag_name: tag, html_url: url, draft: false, prerelease: false, published_at: "2026-12-28T00:00:00Z" };

// Keep the remote state across calls to model retries after a lost response.
function fixture() {
  const state = {
    env: {
      GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main", GITHUB_SHA: main,
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR_ID: "1915785",
      GITHUB_ACTOR: "jfk1987", GITHUB_TRIGGERING_ACTOR: "jfk1987",
    },
    report: {
      html_url: "https://github.com/" + repo + "/issues/2#issuecomment-8123107379",
      user: { id: 1915785 }, updated_at: "2026-12-27T14:53:08Z", body: "Accepted " + source,
    },
    writes: [], releases: [],
  };
  async function request(path, data) {
    if (path === "issues/comments/8123107379") return state.report;
    if (path === "git/matching-refs/tags/" + tag) {
      const refs = [{ ref: ref + "-rc1", object: { type: "commit", sha: main } }];
      if (state.tag) refs.push({ ref, object: state.tag });
      return refs;
    }
    if (path === "git/tags/" + main) return { object: state.peeled };
    if (path === "releases?per_page=100&page=1") return state.releases.slice(0, 100);
    if (path === "releases?per_page=100&page=2") return state.releases.slice(100);
    if (path === "releases/tags/" + tag) return state.readback ?? state.releases[0];
    if (data) state.writes.push({ path, data });
    if (path === "git/refs") {
      assert.deepEqual(data, { ref, sha: source });
      assert.equal(state.tag, undefined);
      state.tag = state.createdTag ?? target;
    } else if (path === "releases") {
      assert.deepEqual(state.tag.type === "tag" ? state.peeled : state.tag, target);
      assert.equal(data.tag_name, tag);
      assert.equal(data.target_commitish, source);
      assert.equal(data.draft, false);
      assert.equal(data.prerelease, false);
      state.releases.push(published);
      if (state.moved) state.tag = { type: "commit", sha: main };
    } else assert.fail("Unexpected request " + path);
    if (state.lost === path) throw Error("Lost response");
  }
  state.run = (mode = "publish") => release(state.env, mode, request);
  return state;
}

test("preview distinguishes the later workflow revision and the accepted source without writing", async () => {
  const remote = fixture();
  const summary = await remote.run("preview");
  assert.ok(summary.includes(main) && summary.includes(source) && summary.includes(tag));
  assert.deepEqual(remote.writes, []);
});

test("publish the accepted commit once and verify an unchanged rerun", async () => {
  const remote = fixture();
  assert.ok((await remote.run()).includes(url));
  assert.ok((await remote.run()).includes(url));
  assert.deepEqual(remote.writes.map(w => w.path), ["git/refs", "releases"]);
});

test("reject other repositories, automatic triggers, other refs and unapproved dispatch or rerun actors", async () => {
  for (const change of [{ GITHUB_REPOSITORY: "other/repo" }, { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/topic" }, { GITHUB_ACTOR_ID: "7" }, { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_ACTOR: undefined, GITHUB_TRIGGERING_ACTOR: undefined }]) {
    const remote = fixture();
    Object.assign(remote.env, change);
    await assert.rejects(remote.run());
    assert.deepEqual(remote.writes, []);
  }
});

test("require the reviewed acceptance report and stop on read errors", async () => {
  for (const change of [{ user: { id: 7 } }, { updated_at: "changed" }, { body: main }, { html_url: url }]) {
    const remote = fixture();
    Object.assign(remote.report, change);
    await assert.rejects(remote.run());
    assert.deepEqual(remote.writes, []);
  }
  const remote = fixture();
  await assert.rejects(release(remote.env, "publish", async (path, data) => {
    assert.equal(data, undefined);
    throw Error("Forbidden");
  }), /Forbidden/);
});

test("tag-only retries resolve annotated tags and never replace a different target", async () => {
  const remote = fixture();
  remote.tag = { type: "commit", sha: main };
  await assert.rejects(remote.run());
  remote.tag = { type: "tag", sha: main };
  remote.peeled = { type: "commit", sha: main };
  await assert.rejects(remote.run());
  assert.deepEqual(remote.writes, []);
  remote.peeled = target;
  assert.ok((await remote.run("preview")).includes("Reuse"));
  assert.deepEqual(remote.writes, []);
  assert.ok((await remote.run()).includes(url));
  assert.deepEqual(remote.writes.map(w => w.path), ["releases"]);
});

test("a draft on the second page prevents any tag or release write", async () => {
  const remote = fixture();
  remote.releases = Array.from({ length: 100 }, (_, i) => ({ tag_name: "other-" + i }));
  remote.releases.push({ ...published, draft: true });
  await assert.rejects(remote.run(), /drafts/);
  assert.deepEqual(remote.writes, []);
});

test("leave conflicting drafts, prereleases and releases without the accepted tag untouched", async () => {
  for (const change of [{ draft: true }, { prerelease: true }, { published_at: null }, { html_url: "other" }, null]) {
    const remote = fixture();
    if (change) remote.tag = target;
    remote.releases.push({ ...published, ...change });
    await assert.rejects(remote.run());
    assert.deepEqual(remote.writes, []);
  }
});

test("retry interrupted writes without moving a tag or duplicating a publication", async () => {
  for (const lost of ["git/refs", "releases"]) {
    const remote = fixture();
    remote.lost = lost;
    await assert.rejects(remote.run(), /Lost response/);
    assert.ok((await remote.run()).includes(url));
    assert.deepEqual(remote.writes.map(w => w.path), ["git/refs", "releases"]);
  }
});

test("read back the tag before publication and both objects afterwards", async () => {
  const remote = fixture();
  remote.createdTag = { type: "commit", sha: main };
  await assert.rejects(remote.run());
  assert.deepEqual(remote.writes.map(w => w.path), ["git/refs"]);
  for (const change of [{ moved: true }, { readback: { ...published, tag_name: "other" } }]) {
    const changed = Object.assign(fixture(), change);
    await assert.rejects(changed.run());
  }
});
