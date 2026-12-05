# Quick start

Install moksha, run the example project, and see a backfill reuse what
didn't change. It takes about five minutes.

## Install

Download the archive for your machine from the
[latest release](https://github.com/alpaaaca/moksha/releases/latest)
(macOS and Linux, amd64 and arm64; the web UI is built in) and put
`moksha` on your `PATH`. On an Apple silicon Mac:

```bash
curl -fsSL https://github.com/alpaaaca/moksha/releases/download/{{version}}/moksha_{{versionNo}}_darwin_arm64.tar.gz | tar -xz moksha
sudo mv moksha /usr/local/bin/
moksha version
```

The other archives are `moksha_{{versionNo}}_darwin_amd64`,
`moksha_{{versionNo}}_linux_amd64` and `moksha_{{versionNo}}_linux_arm64`;
`checksums.txt` on the release has each one's SHA-256. On macOS, a binary
downloaded with a browser (not `curl`) is quarantined:
`xattr -d com.apple.quarantine moksha`.

The Python SDK needs Python 3.12 or later and nothing outside the
standard library:

```bash
pip install "git+https://github.com/alpaaaca/moksha@{{version}}#subdirectory=sdk/python"
```

## Run the example

The example project, a daily revenue pipeline (extract → transform →
report), lives in [moksha-demo](https://github.com/alpaaaca/moksha-demo):

```bash
git clone https://github.com/alpaaaca/moksha-demo && cd moksha-demo
python3 -m venv .venv && . .venv/bin/activate
pip install "git+https://github.com/alpaaaca/moksha@{{version}}#subdirectory=sdk/python"
moksha dev        # the server, web UI on http://127.0.0.1:7070/; it deploys the project
```

`moksha dev` reads the project file (`moksha.yaml`, `kind: Project`),
runs its code in place, and deploys it again when you change it. In
another terminal, run three days, then the same three again:

```bash
moksha replay daily --param day=2026-10-01..2026-10-03
moksha replay daily --param day=2026-10-01..2026-10-03   # again: what's unchanged is reused
```

`replay` reports, per step, what ran and what was reused:

```text
3 runs
  extract_orders   3 ran
  daily_revenue    3 reused
  revenue_report   3 reused
3 completed
```

`moksha dev` shows each run as it goes, with what its steps print and log:

```text
▶ Daily revenue day=2026-10-01 started
  day=2026-10-01 › extract_orders │ reading orders.csv
  day=2026-10-01 › extract_orders │ 6 orders for 2026-10-01: 3 apac, 3 eu
  day=2026-10-01 › daily_revenue ↺ reused: same inputs and code, nothing ran
  day=2026-10-01 › revenue_report ↺ reused: same inputs and code, nothing ran
✓ Daily revenue day=2026-10-01 completed in 23ms
```

The demo's README goes on to a kind cluster: `helm install` the chart,
`moksha deploy --push`, and pods that scale from zero for a backfill.

## Next

- [Tutorial](tutorial.md): write your own project, step by step
- [Core concepts](../concepts/architecture.md): what moksha is made of
