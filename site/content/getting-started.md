# Getting started

moksha runs data pipelines written as plain Python functions. It carries
each run to completion through crashes, deploys and long waits, keeps
every output as an immutable, versioned dataset, and skips the steps whose
code and inputs didn't change. The server is one Go binary: no database
server, no message broker, no scheduler fleet.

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

## Your own project

A project is a Python package and a project file next to its
`pyproject.toml`:

```python
# shop/pipelines.py
import moksha as mk

@mk.step(reuse=True, output=mk.Dataset("raw.orders", partition="day"))
def extract(day: str) -> dict:
    out = mk.output()                      # this attempt's staging directory
    (out.path / "orders.csv").write_text(fetch_orders(day))
    return {"rows": 1}

@mk.step(reuse=True, output=mk.Dataset("mart.revenue", partition="day"))
def revenue(orders: mk.DataVersion, day: str) -> dict: ...

@mk.pipeline
def daily_revenue(ctx, day: str):
    orders = ctx.step(extract, day)        # a DataVersion of raw.orders; reused if nothing changed
    return ctx.step(revenue, orders, day).id
```

```yaml
# moksha.yaml
apiVersion: moksha.dev/v1alpha1
kind: Project
name: shop
pools: [{name: default, min: 1, max: 2}]
```

```toml
# pyproject.toml
[tool.moksha]
modules = ["shop.pipelines"]
```

Then, in that directory:

```bash
moksha dev
moksha start daily_revenue --param day=2026-10-24 --wait
```

[Pipelines and steps](../../sdk/python/README.md) covers what pipeline
code may and may not do, steps and their options, schedules, signals,
dataframes and testing.

## The words

- A **pipeline** is the code that decides which steps run, with which
  inputs. One execution of it, for some inputs, is a **run**.
- A **step** is one unit of real work (a query, an API call, a
  computation), run on a worker and retried by policy.
- What a step writes is a **data version**: a new version of a
  **dataset**, saved and never changed afterwards.
- A step marked `reuse=True` that comes again with the same code, inputs
  and arguments is **reused**: what it produced before stands in, and it
  doesn't run again.
- A **queue** is where workers pull run and step tasks from.

## How it fits together

```text
          moksha server  (one Go binary)
   ┌──────────────────────────────────────────┐
   │  event log + catalog (SQLite)   web UI   │
   │  scheduler, timers, memoization    API   │
   └──────────────┬──────────────────┬────────┘
                  │ work, results    │ data
          ┌───────┴───────┐   ┌──────┴────────────┐
          │ your workers  │   │ bucket            │
          │ (Python SDK)  │   │ (directory or S3) │
          └───────────────┘   └───────────────────┘
```

- The **server** records everything that happens to a run as events, and
  derives the state of runs, steps and the catalog from them. It
  schedules, answers and stores; it never runs your code.
- **Workers** run your pipelines and steps. A pipeline function is
  replayed from its history until it reaches something new, so it can stop
  anywhere and pick up where it left off.
- The **bucket** holds the data versions. Only the server opens it;
  workers on other machines move data through URLs it hands out.

## Where next

- [Configuration](../../docs/config.md): `moksha.yaml`, worker pools, the
  bucket, running the server as a service
- [Deployment](../../docs/deploy.md): binaries, images, compose and the
  Helm chart for Kubernetes
- [Architecture](../../docs/architecture.md): runs, steps, data versions,
  memoization and commits, in depth
- [Roadmap](../../docs/roadmap.md): what is built and what comes next.
  moksha is young: it runs with one leader, Python workers and no
  authentication yet.
