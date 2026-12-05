# Branches

A branch is a name that runs and data versions carry: `pr-123`,
`feature/fx-rates`. Main is the branch with no name, and a run is on main
unless you start it on a branch. A branch builds its own data versions
without touching main's, and reuses everything main already built.

```bash
moksha replay daily --branch pr-123 --param day=2026-11-01..2026-11-30
```
```
30 runs started on pr-123
  extract_orders   30 reused
  daily_revenue    30 ran (its code changed (v1 → v2))
```

## What a branch sees

- **Its own data versions, then main's.** A dataset's latest data version
  on a branch is the branch's, or main's where the branch has none. So
  [`ctx.latest_version`](../reference/ctx.md#ctxlatest_version) and the
  dataset inputs of [SQL steps](sql.md) read the branch's data where
  there is some, and main's otherwise.
- **Main never sees a branch's**, until main reuses it (below). Other
  branches don't either.
- **Child runs and continuations** stay on their parent's branch.

## Reuse across branches

The branch is not part of a step's fingerprint: the same code on the same
inputs gives the same data version, whichever branch built it. So:

- A run on a branch [reuses](reuse.md) what main built for every step its
  code didn't change.
- When main runs the branch's code (the pull request is merged and
  deployed), its steps reuse what the branch built, and those data
  versions are main's latest from then on. **Merging data is reusing
  it**: nothing is copied or promoted.

The usual rule holds: a data version is reused only while it is committed
and readable.

## In a step

A step that writes somewhere moksha doesn't hold (an API, a warehouse
table) would write there from a branch too. Steps and pipelines can ask
which branch they are on and decide:

```python
@mk.step
def publish(report: dict):
    if mk.branch():                       # None on main
        return f"skipped on {mk.branch()}"
    send_to_slack(report)

@mk.pipeline
def daily(ctx, day: str):
    schema = f"dev_{ctx.branch}" if ctx.branch else "analytics"
    ...
```

`ctx.branch` is recorded with the run, so it is the same on every replay.

## Triggers

- **Schedules** start runs on main only: every open branch running the
  daily jobs is rarely what you want. Run a branch with `moksha replay
  --branch`.
- **Subscriptions** start runs on the branch of the data versions that
  started them, so a branch run that builds `raw.orders` starts the
  branch's downstream runs as it would on main. New versions on main and
  on a branch are batched apart.

## Looking at a branch

```bash
moksha datasets --branch pr-123            # latest versions as pr-123 sees them
moksha versions mart.revenue --branch pr-123
moksha versions mart.revenue --branch pr-123 --all   # the versions pr-123 built
```

`moksha versions` shows where each partition's latest version comes from
when it is main's, and a run's or version's branch is in the API
(`Run.branch`, `DataVersion.branch`).

## Retention

Each branch keeps its own latest versions under a dataset's `keep=`, as
main does; a version a branch reused counts as that branch's from when it
reused it. Deleting a branch's data comes with branch deployments.

## What's next

Branch names are letters, digits and `. _ / -`, starting with a letter or
digit, up to 100 characters; `main` itself is refused (leave the branch
out instead). Today a branch's runs use the code deployed for the
project; deploying a branch's own code (`moksha deploy --branch`) and
comparing a branch with main (`moksha diff`) come next.
