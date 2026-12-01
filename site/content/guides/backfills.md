# Backfills and reruns

A backfill in moksha is just runs of a pipeline for a range of inputs.
Because steps with `reuse=True` are skipped when nothing changed, a
backfill after a fix runs only what the fix touched.

## Run a range: `moksha replay`

```bash
moksha replay daily --param day=2026-01-01..2026-03-31
```

`replay` starts one run per set of inputs, waits for all of them, and
reports per step how many ran, how many were reused, and why:

```text
90 runs
  extract   90 ran
  totals    88 reused, 2 ran (an input changed)
  report    88 reused, 2 ran (an input changed)
90 completed
```

- `a..b` is a range of dates (by day) or integers, inclusive.
- Several ranged `--param`s multiply:
  `--param day=2026-01-01..2026-01-31 --param region=1..3` is 93 runs.
- Plain `--param` values are JSON if they parse, else strings.
- It exits non-zero unless every run completed. Ctrl-C stops waiting; the
  runs keep going.

## See first: `--dry-run`

```bash
moksha replay daily --param day=2026-01-01..2026-03-31 --dry-run
```

Starts nothing. For each set of inputs, it says what the latest earlier
run did and which of its steps would be reused or run again (no
`reuse=`, code changed since). The server runs no code, so a step a new
run would call for the first time can't be known in advance.

## Recompute anyway: `--reuse=none`

When a source changed in a way moksha can't see (a vendor fixed last
month's file in place), run every step:

```bash
moksha replay daily --param day=2026-01-01..2026-01-31 --reuse=none
```

Later runs can reuse what it makes.

## After bad data: invalidate

When a data version turns out to be wrong:

```bash
moksha data invalidate 01JF8Z... --reason "orders export was truncated"
```

It marks that version **and everything built from it** invalid, after
showing what it will mark and asking (`--yes` skips the question,
`--dry-run` only shows). Invalid versions are never reused or read. It
then prints the runs to start again; only the invalid steps run in them.

## After a code change: `moksha stale`

```bash
moksha stale                  # every dataset
moksha stale mart.revenue
```

Lists the partitions whose latest version is out of date, and why: an
input has a newer version with other content, or the step that wrote it
has new code. Then it prints the runs that bring them up to date.

## Big backfills

- Cap how many steps run at once with `@mk.pipeline(max_parallel=N)`, or
  give heavy steps their own [queue](../concepts/projects.md#pools-and-queues)
  and pool.
- Pools scale from the work waiting: a pool with `min: 0, max: 20` starts
  workers for the backfill and stops them when it's done.
- A month-end pipeline can run the daily one for each day with
  [`ctx.run`](../concepts/child-runs.md).
