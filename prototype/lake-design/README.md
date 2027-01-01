# Lake design reference

On 2027-01-01 UTC the owner chose this [desktop and Android design](https://github.com/happticde/mood-observer/issues/122)
for v0.2.0. Use it alongside the [A2 interactions](../../docs/architecture/implementation-plan-v0.2.0.md#decisions-to-test-before-implementation)
for [UI1–UI6](../../docs/architecture/implementation-plan-v0.2.0.md#lake-design-after-the-fifth-candidate).
The [integrated trial](https://github.com/happticde/mood-observer/issues/67) remains separate.

## Reproduce the example

From the repository root, use Python 3.9 or later and an empty directory.

```sh
preview=$(mktemp -d)
python3 -B prototype/lake-design/check.py --output "$preview"
echo "$preview"
```

Open `desktop.html`, `phone.html` or `setup.html` directly in a browser.
Each follows the system by default. Append `#light` for daylight or open
the corresponding `-dark.html` page for night. Use the sun or moon to
switch, or choose **System** in settings. Both `overview.png` and
`overview-night.png` in the original bundle show the same night view
byte for byte. Use the interactive pages to compare both palettes.

The German examples simulate the day, accounts, setup and sync in one tab.
Use synthetic data only. The preview controls, URL choices and fixed values
belong to this example. The integrated app keeps its real account checks,
encrypted offline storage and [hold gesture by default](../../docs/product/product-decisions.md#a2-feedback-on-ten-indicators).

## Provenance

The original `mood-observer-v0.2.0-design-2027-01-01.zip` has SHA-256
`0addf251299c2e870e5d665eb53a3908c6ea642944412a8b1379df102a8add27`.
The [original generator and templates](source) use the existing
[model](../model.js), [picker](../picker.js) and [lake](../lake.svg).
The [fast suite](../../tests/ci/check-fast.sh) runs
`python3 -B prototype/lake-design/check.py` in a temporary directory.
It compares the six generated files with the original SHA-256 digests in
[the check](check.py). This verifies the reference inputs independently
of the [integrated browser checks](../../docs/agents/dev-env.md#home-test-instance).
