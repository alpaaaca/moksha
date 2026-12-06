# Command line

`moksha <command> [flags]`. Every command that talks to a server takes
`--server` (default `http://127.0.0.1:7070`); every command takes
`--log-level` and `--log-format text|json`. `moksha <command> --help`
says more.

| Command | What it does |
|---|---|
| [`dev`](#moksha-dev) | Run a server and your project's workers on this machine |
| [`server`](#moksha-server) | Run the server as a service |
| [`start`](#moksha-start) | Start one run |
| [`replay`](#moksha-replay) | Run a pipeline for a range of inputs; report what was reused |
| [`signal`](#moksha-signal) | Send a signal to a run |
| [`schedules`](#moksha-schedules) | List schedules and subscriptions |
| [`datasets`](#moksha-datasets) | List the catalog's datasets |
| [`versions`](#moksha-versions) | List a dataset's partitions or versions |
| [`data`](#moksha-data) | Show one data version and its lineage |
| [`data invalidate`](#moksha-data-invalidate) | Mark bad data, and everything built from it, invalid |
| [`stale`](#moksha-stale) | List out-of-date partitions and the runs that fix them |
| [`gc`](#moksha-gc) | Expire versions retention no longer keeps |
| [`deploy`](#moksha-deploy) | Hand a project to a server |
| [`projects`](#moksha-projects) | List deployed projects and their pools |
| [`delete`](#moksha-delete) | Stop a project on a server |
| `version` | Print moksha's version |

## moksha dev

Run the whole server in this process, with the web UI and API on
`--listen`. In a project's directory it deploys the project to itself,
runs its workers with the code in place, and deploys again when a Python
or SQL file, `pyproject.toml`, the project file or a file of a
[dbt project](../concepts/dbt.md) changes. It prints each run as
it goes, with what its steps print and log.

| Flag | Meaning |
|---|---|
| `--config` | Config file (default `$MOKSHA_CONFIG`, else `./moksha.yaml`) |
| `--data-dir` | Where its state, histories and data go (default `.moksha`) |
| `--listen` | API address (default `127.0.0.1:7070`) |
| `--no-workers` | Start no workers, deploy nothing |
| `--python` | Interpreter for the workers (default `python3`) |
| `--events` | Print the engine's events instead of runs, for debugging moksha |

## moksha server

The server of `moksha dev` for a service manager or a container: logs
only, no run output. It runs the workers of the projects deployed to it,
scaled from the work waiting. `GET /healthz` answers 200 while it runs.
SIGTERM stops the workers (running steps finish), then the server.
Flags: `--config`, `--data-dir`, `--listen`, `--no-workers`.

The API has no authentication yet: keep `--listen` on a loopback address,
or reachable only by people and workers you trust.

## moksha start

```bash
moksha start daily --param day=2026-10-24 --wait
```

Start one run and print its ID.

| Flag | Meaning |
|---|---|
| `--param name=value` | An input (repeatable). JSON if it parses, else a string |
| `--wait` | Wait for the run to end (following `continue_as_new`), print what each step did, exit non-zero unless it completed |
| `--reuse auto\|none` | `none`: every step runs, whatever `reuse=` says |
| `--queue` | Queue its pipeline code runs from |
| `--branch` | The [branch](../concepts/branches.md) to run on (`pr-123`); default main |

## moksha replay

```bash
moksha replay daily --param day=2026-03-01..2026-03-31
```

One run per set of inputs; waits for all and reports per step how many
ran and were reused, and why. `a..b` is an inclusive range of dates or
integers; several ranges multiply. Flags: those of `start`, plus
`--dry-run` (start nothing; say what would run again).
[Backfills and reruns](../guides/backfills.md)

## moksha signal

```bash
moksha signal 01JF8Z... approve --data '{"by": "ana"}'
```

Send a signal to a run; `ctx.wait_signal(name)` gets `--data` (JSON). A
signal the run isn't waiting for yet is kept.

## moksha schedules

List scheduled pipelines (cron, timezone, interval, catch-up, next run),
then subscribed ones (datasets, batching, versions waiting).

## moksha datasets

List the catalog's datasets: partitioning, how many partitions have a
version, the newest. `--branch`: as that [branch](../concepts/branches.md)
sees them, its own versions, else main's.

## moksha versions

```bash
moksha versions mart.revenue
moksha versions mart.revenue --partition 2026-10-01
moksha versions raw.orders --state invalid
```

A dataset's partitions with their latest version, or with `--partition`,
`--state` (`committed`, `pending`, `invalid`, `expired`) or `--all`, the
versions themselves, newest first (`--limit`, default 50). `--branch`:
partitions' latest as that [branch](../concepts/branches.md) sees them
(FROM says when it is main's); with the other flags, only the versions
the branch built.

## moksha data

```bash
moksha data 01JF8Z...
```

One data version: its dataset and partition, the step and run that wrote
it, its files, and its lineage both ways.

## moksha data invalidate

```bash
moksha data invalidate 01JF8Z... --reason "orders export was truncated"
```

Mark a version and everything built from it invalid: never reused or read
again. Shows what it will mark and asks first (`--yes` skips the
question, `--dry-run` only shows), then prints the runs to start again.
`--reason` is required.

## moksha stale

```bash
moksha stale [dataset]
```

Partitions whose latest version is out of date (an input has newer
content, or the writing step has new code), and the runs to start again.

## moksha gc

Expire now the versions retention no longer keeps (the server also does
it hourly). `--dry-run` shows what would expire.

## moksha deploy

```bash
moksha deploy --dry-run
moksha deploy --push --server http://moksha.internal:7070
```

Run in a project's directory. Builds the project (its image from
`build.dockerfile`, or the code in place), shows what changes against
what the server runs (steps whose code version changed, new and removed
steps and pipelines), then deploys: the new version's workers start, the
old ones finish what they run.

| Flag | Meaning |
|---|---|
| `--dry-run` | Only show what would change |
| `--push` | Push the image to its registry and deploy it by digest (always, to a server elsewhere) |
| `--local` | Run the code in place, not in an image |
| `--file` | The project file (default `moksha.yaml` or `moksha.project.yaml`) |
| `--runtime docker\|podman` | Default: the one on `PATH` |

## moksha projects

List the projects deployed to a server, with their pools. `--deleted`
includes deleted ones.

## moksha delete

```bash
moksha delete revenue
```

Stop a project: its workers finish and stop, its pipelines take no new
runs. Histories and data stay; deploying again brings it back. Refuses
while it has open runs, unless `--cancel-runs`.
