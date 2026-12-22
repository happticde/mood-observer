# Development and verification

The current checkout contains specifications and planning documents. No
application, development container or database setup is required to review them.

Run from the repository root.

| Scope | Command or check |
| --- | --- |
| Branch and changed paths | `git status --short --branch --untracked-files=all` |
| Local changes | `git diff --check` and `git diff --cached --check` must exit successfully. Check new files after staging. |
| Task form | `ruby -ryaml -e 'YAML.safe_load(File.read(ARGV.fetch(0)))' .github/ISSUE_TEMPLATE/task.yml` checks syntax when Ruby is available. |
| Documentation | Verify relative links, heading anchors, unique decision and feature IDs, and feature dependencies. |

Use the [architecture checks](../architecture/overview.md#evidence-required-before-daily-use)
to plan the first implementation tests. Add verified build and test commands
here as each component becomes runnable.
