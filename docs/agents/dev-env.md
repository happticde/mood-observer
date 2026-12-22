# Development and verification

The current checkout contains specifications and a PostgreSQL experiment.
Reviewing the specifications requires no running services.

Run from the repository root.

| Scope | Command or check |
| --- | --- |
| Branch and changed paths | `git status --short --branch --untracked-files=all` |
| Local changes | `git diff --check` and `git diff --cached --check` must exit successfully. Check new files after staging. |
| Task form | `ruby -ryaml -e 'YAML.safe_load(File.read(ARGV.fetch(0)))' .github/ISSUE_TEMPLATE/task.yml` checks syntax when Ruby is available. |
| Documentation | Verify relative links, heading anchors, unique decision and feature IDs, and feature dependencies. |

## PostgreSQL isolation experiment

With Docker running and a local `postgres:18-alpine` or `postgres:17-alpine`
image, run `sh tests/postgres/check-rls.sh 18` or substitute `17`. The script
starts a disposable cluster without network access, host mounts or downloads.
Expect “Account isolation passed” for both the original and restored databases.
See [ADR-002](../architecture/decisions/002-server-database.md#initial-evidence)
for coverage and limits.

Use the [architecture checks](../architecture/overview.md#evidence-required-before-daily-use)
to plan the first implementation tests. Add verified build and test commands
here as each component becomes runnable.
