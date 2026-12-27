import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Review these together for each release. The workflow can land after acceptance.
const repository = "happticde/mood-observer";
const ownerId = 1915785;
const tag = "v0.1.0";
const source = "2c81fa10dd214add5de2c42efd2cb065063b67b2";
const reportId = 8123107379;
const reportVersion = "2026-12-27T14:53:08Z";
const project = "https://github.com/" + repository;
const evidence = project + "/issues/2#issuecomment-" + reportId;
const url = project + "/releases/tag/" + tag;

async function github(path, data) {
  const response = await fetch("https://api.github.com/repos/" + repository + "/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + process.env.GITHUB_TOKEN,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: JSON.stringify(data),
    redirect: "error",
  });
  if (!response.ok) throw Error("GitHub request failed for " + path + " (HTTP " + response.status + ")");
  return response.json();
}

async function hasAcceptedTag(request) {
  const refs = await request("git/matching-refs/tags/" + tag);
  const match = refs.find(entry => entry.ref === "refs/tags/" + tag);
  if (!match) return false;
  let object = match.object;
  while (object.type === "tag") object = (await request("git/tags/" + object.sha)).object;
  if (object.type !== "commit" || object.sha !== source)
    throw Error("Existing tag does not resolve to the accepted commit. Check the tag with the release owner.");
  return true;
}

function verifyRelease(item) {
  if (item.tag_name !== tag || item.html_url !== url || item.draft !== false ||
      item.prerelease !== false || !item.published_at)
    throw Error("Expected a published stable release for " + tag + ". Check drafts and prereleases.");
}

// The by-tag endpoint alone cannot distinguish an unpublished draft from absence.
async function hasRelease(request) {
  for (let page = 1; ; page++) {
    const releases = await request("releases?per_page=100&page=" + page);
    const item = releases.find(entry => entry.tag_name === tag);
    if (item) {
      verifyRelease(item);
      return true;
    }
    if (releases.length < 100) return false;
  }
}

export async function release(env, mode, request) {
  if (env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" || !["preview", "publish"].includes(mode))
    throw Error("Dispatch the release workflow on main in " + repository);
  if (mode === "publish" && (!env.GITHUB_ACTOR || env.GITHUB_ACTOR_ID !== String(ownerId) ||
      env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_ACTOR))
    throw Error("Only the release owner can publish or rerun publication.");

  const report = await request("issues/comments/" + reportId);
  if (report.html_url !== evidence || report.user.id !== ownerId ||
      report.updated_at !== reportVersion || !report.body.includes(source))
    throw Error("Acceptance evidence changed. Review the report and source before publishing.");

  const tagged = await hasAcceptedTag(request);
  const published = await hasRelease(request);
  if (published && !tagged) throw Error("Published release has no matching tag.");
  const summary = [
    "## Mood Observer " + tag,
    "- [Accepted source](" + project + "/commit/" + source + ") `" + source + "`",
    "- [Acceptance report](" + evidence + ")",
    "- Workflow revision `" + env.GITHUB_SHA + "`",
  ];
  if (mode === "preview" && !published) {
    summary.push(tagged ? "- Preview only. Reuse the verified tag and publish." :
      "- Preview only. Create the tag and publish.");
    return summary.join("\n");
  }

  if (!published) {
    if (!tagged) await request("git/refs", { ref: "refs/tags/" + tag, sha: source });
    // GitHub ignores target_commitish when a tag already exists.
    if (!await hasAcceptedTag(request)) throw Error("Release tag was not created.");
    await request("releases", {
      tag_name: tag, target_commitish: source, name: "Mood Observer " + tag,
      draft: false, prerelease: false,
      body: "Technical foundation for private accounts, encrypted recovery and offline sync. " +
        "Verified locally with synthetic data. Personal use requires further review.\n\n" +
        "[Accepted source](" + project + "/commit/" + source + ") · [Acceptance report](" + evidence + ")",
    });
  }
  verifyRelease(await request("releases/tags/" + tag));
  if (!await hasAcceptedTag(request)) throw Error("Missing tag after publication.");
  summary.push("- [Verified release](" + url + ") and tag `" + tag + "`");
  return summary.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (!env.GITHUB_TOKEN || !env.GITHUB_STEP_SUMMARY || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA))
    throw Error("Expected a GitHub Actions run.");
  execFileSync("git", ["merge-base", "--is-ancestor", source, env.GITHUB_SHA]);
  const summary = await release(env, process.argv[2], github);
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary + "\n");
}
