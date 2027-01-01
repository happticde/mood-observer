#!/bin/sh
set -eu

node --version
test "$(node --version)" = v24.24.0
python3 --version
ruby --version

python3 -B tests/ci/test_docs.py
python3 -B -m unittest discover -s tests/home -p 'test_*.py'
python3 -B tests/ci/check_docs.py
python3 -B prototype/lake-design/check.py
ruby -ryaml -e 'YAML.safe_load(File.read(ARGV.fetch(0)))' .github/ISSUE_TEMPLATE/task.yml
# Check committed documentation too, even on a clean, shallow checkout.
empty_tree=$(git hash-object -t tree /dev/null)
git diff --check "$empty_tree" -- '*.md' .github/ISSUE_TEMPLATE/task.yml

node --test tests/postgres/parallel-enrollment.test.mjs tests/postgres/sessions/*.test.mjs tests/release/*.test.mjs \
  tests/prototype/*.test.mjs tests/home/*.test.mjs
for check in tests/devices/check_*.mjs; do
  echo "$check"
  node "$check"
done
for check in tests/devices/check_*.py; do
  echo "$check"
  python3 -B "$check"
done
