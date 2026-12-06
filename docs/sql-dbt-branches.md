# SQL steps, dbt and branches

> **Status:** design note; steps 1–3 (`mk.sql` on DuckDB, lint for SQL,
> branches in the core and the catalog) and 6 (dbt on DuckDB, see "Built:
> dbt compiles, moksha runs") are built, the rest is not (roadmap: "SQL, dbt and branches"). Builds on reuse by fingerprint ([architecture.md](architecture.md#memoization)),
> the bucket and transfer URLs ([remote-storage.md](remote-storage.md)),
> deployments ([projects.md](projects.md)) and, for warehouses,
> references ([api-simplification.md](api-simplification.md#3-spark-and-warehouses-references-not-copies)).

## The problem

Most data teams write their transforms in SQL, and many of them already
have a dbt project. Today moksha only reuses Python steps, so for those
teams it starts as one more orchestrator around tools they already have.
The things moksha does better than that (reuse by fingerprint, immutable
data versions, lineage) never reach their SQL.

They also have no safe way to try a change on real data. A change to a
model either goes to production or to a hand-made copy of it: a dev
schema, a second bucket, a full rebuild that takes hours. Everything
needed to do better is already in moksha: data versions never change,
and a step whose code and inputs didn't change doesn't need to run again.

Three additions, in this order:

1. **SQL steps** that run on DuckDB in the worker, over data versions in
   the bucket, reused by default.
2. **Branches**: runs and data versions under a name such as `pr-123`.
   A branch reuses everything unchanged from main and builds only what
   the change touches; nothing it builds is main's until main runs the
   same code.
3. **dbt**: a step per model, not one per project, so a dbt project is
   reused model by model and gets branches too.

## Goals

- A SQL transform is a file and one line of Python, reused when neither
  the SQL nor its inputs changed.
- A pull request gets its own branch, which builds only what the change
  touches and says what differs from main, before anything is merged.
- A dbt project runs on moksha with no change to its models, and each
  model is reused, versioned and in the lineage like any step.
- None of it changes the rules: the server runs no user code (DuckDB and
  dbt run in workers), stays pure Go, and never reuses what can't be
  read.

## Non-goals

- A query engine in the server. DuckDB's Go bindings need CGO, and the
  server doesn't run user queries anyway.
- Our own SQL dialect or templating beyond `{{ input(...) }}` and
  `{{ partition }}`. Anything more is what dbt is for.
- Branching data that lives outside moksha (a warehouse schema, an
  Iceberg table) in the first version; see
  [Branches outside the bucket](#branches-outside-the-bucket).

## 1. SQL steps on DuckDB

```python
import moksha as mk
from shop.datasets import ORDERS, REVENUE

daily_revenue = mk.sql(
    "sql/daily_revenue.sql",
    inputs={"orders": ORDERS},
    output=REVENUE,                      # mk.Dataset("mart.revenue", partition="day")
)
```

```sql
-- sql/daily_revenue.sql
select day, region, sum(amount) as revenue
from {{ input("orders") }}
where day = {{ partition }}
group by all
```

A pipeline calls it like any step: `ctx.step(daily_revenue, day=day)`.
The step is defined in Python, so it gets a name, defaults from
`mk.defaults` and a place in the build like every other step.

**In the worker.** The SDK resolves each `{{ input(name) }}` to the files
of the input's data version (local paths; a worker on another machine
downloads them first through the transfer URLs, as for any step. Reading
presigned URLs in place, with range requests, waits for remote-storage
step 3), substitutes `{{ partition }}` as a literal, runs the query in
an in-process DuckDB and writes the result as Parquet into the attempt's
staging prefix: `COPY (<query>) TO '<staging>/part-0.parquet'`. From
there it is an ordinary step output: committed by the server, hashed,
in the catalog and the lineage. `duckdb` is an optional dependency,
imported only by a worker that runs SQL steps; the SDK stays
stdlib-only.

**Inputs.** An input is a dataset (`ORDERS`: the latest data version of
the same partition, or of another one with `ORDERS.at(day=...)`) or a
data version a pipeline already holds (`inputs={"orders": orders_dv}`).
Either way it is an input data version, so its content hash goes into
the fingerprint, exactly as for a Python step that takes a
`DataVersion`.

**Code version.** The SQL file's text, the files in `deps=` (shared
macros) and the DuckDB version. Not the substituted text: input
locations change with every data version, and those are already in the
fingerprint as input keys. So `fingerprintInputs` doesn't change; a SQL
step's code version is computed differently, the same way `version=`
replaces it for a Python step.

**Reused by default.** `mk.sql` defaults to `reuse=True`, as
[architecture.md](architecture.md#which-steps-are-reused) already says: a
query can read only what it is given, so moksha knows all its inputs.
The exceptions are hidden inputs, which lint finds:

- **Lint** (`python -m moksha.lint`, MK008–MK011): it finds the `mk.sql`
  calls in the source and parses their queries with DuckDB
  (`json_serialize_sql`). A table that isn't an `input(...)` or a CTE, a
  function that reads files or URLs (`read_parquet('s3://…')`,
  `read_csv('https://…')`, `FROM 'x.csv'`), or a non-deterministic
  function (`now()`, `random()`) without `reuse=False` is flagged, with
  the file and line in the SQL. Without DuckDB only the template is
  checked.
- **At run time** the worker runs DuckDB with external access off
  (`enable_external_access = false`) except for the input files'
  directories and the attempt's staging directory
  (`allowed_directories`), extensions not loaded, and the configuration
  locked; so a query that slipped past lint fails instead of reading
  something moksha can't see.

**Other engines.** `engine=` (`"duckdb"` by default) leaves room for
warehouses. A warehouse query writes where the warehouse keeps its
tables and returns a reference, so it waits for references
(api-simplification step 4); the SQL step only adds the templating and
the version token. Not in this milestone.

**Looking at data.** The web UI previews a data version with
DuckDB-WASM in the browser, over a transfer URL. That is part of the
catalog in the web UI (M5), and is mentioned here only because it uses
the same Parquet and the same URLs; the server still runs no query.

## 2. Branches

A **branch** is a name that runs and data versions carry. Main is the
branch with no name, and everything today is on main.

```
$ moksha deploy --branch pr-123
revenue@pr-123: new branch from main (build b-1a9e…)
  daily_revenue    code changed (sql-41a → sql-77c)
  revenue_report   unchanged
  extract_orders   unchanged

$ moksha replay daily --branch pr-123 --param day=2026-11-01..2026-11-30
30 runs on pr-123
  extract_orders   30 reused
  daily_revenue    30 ran (its code changed (sql-41a → sql-77c))
  revenue_report   30 ran (an input changed)

$ moksha diff pr-123
mart.revenue     30 partitions differ from main   (rows 1,204,113 → 1,204,113; schema same)
report.revenue   30 partitions differ from main
raw.orders       same as main
```

### What a branch is

- **Runs** start on a branch (`moksha start/replay --branch`,
  `StartRun.branch`), recorded in `RunStarted`. Child runs and
  continuations stay on their parent's branch.
- **Code**: a branch has its own deployment of the project
  (`moksha deploy --branch`), so its own build, pools and workers. Its
  runs go only to its build's workers; main's deployment is untouched.
  `moksha delete --branch pr-123` removes the deployment.
- **Data versions** a branch's steps commit carry the branch.
- **Latest**: a dataset's latest data version of a partition is looked
  up on the branch first, then on main. So a branch sees main's data
  until it builds its own, `ctx.latest_version` and `mk.sql` inputs on a
  branch read the branch's data where there is some, and main never
  sees a branch's data.
- **Triggers**: schedules don't fire on branches (every open pull request
  would run the daily jobs); dataset subscriptions do, for data versions
  committed on the same branch, so a branch run that builds `raw.orders`
  starts the branch's downstream runs as it would on main.

### Reuse across branches comes for free

The branch is **not** in the fingerprint, and `fingerprintInputs`
doesn't change. Equal fingerprints mean equal output, whichever branch
built it, so:

- A branch run reuses everything main already built that its code
  didn't change: in the example above, `extract_orders` for all 30 days.
- After the pull request is merged and main deploys the same code, a
  replay on main reuses what the branch built: same code, same inputs,
  same fingerprints. **Merging data is reusing it**: no promote
  operation, no copying, and the catalog stays a projection of runs. The
  main run records `StepReused` with the branch's data version, which
  from then on is main's latest.

That is also write-audit-publish without a new mechanism: build on a
branch, check there (a run with a quality gate, `moksha diff`, a
person), and main gets the data when it runs the code.

The rule "never reuse what can't be read" still holds: a branch's data
version is reused only while it is committed and readable.

### `moksha diff`

`moksha diff <branch> [dataset…]` (and `CatalogService.DiffBranch`, for
the web UI and CI) compares, per dataset and partition, the branch's
latest data version with main's: the same data version (reused), the
same content hash, different, or only on one side. Schema and row counts
come from the manifests, so the server reads no data. A row-level diff
runs DuckDB, so it runs in a worker: `moksha.diff`, a pipeline the SDK
provides, started on the branch's pool and returning a report as its
result.

In CI the steps are `moksha deploy --branch pr-$N`, `moksha replay
--branch …` over a sample of partitions, `moksha diff`, and a comment
on the pull request with the diff. A guide on the site shows it for
GitHub Actions.

### Retention

A branch's data versions follow their datasets' `keep=` within the
branch: each branch keeps its latest per partition, counting a data
version it reused from another branch as its own from when it reused it
(built: `ExpiryCandidates`). Deleting a branch expires its data versions, except those main
reused (main's latest stays, as always) and those open runs may read.
Expiry is the same `DataVersionExpired` events and `moksha gc` as today.

### Branches outside the bucket

A step that writes to the outside world (an API, a warehouse table, a
file somewhere else) would write there from a branch too. So steps see
the branch (`ctx.branch`, `None` on main) and decide: write to
`dev_<branch>` schemas, skip a send. Lint can't know which steps write
outside, so the deploy of a branch lists the steps without an output
(those whose effects moksha doesn't hold) once, as a reminder.

For references (`mk.table`, later), table formats with branches of
their own fit directly: an Iceberg step on a moksha branch writes to the
Iceberg branch of the same name, and its version token is that branch's
snapshot. Mapping that, and fast-forwarding the Iceberg branch when main
reuses the data version, is part of the Iceberg adapter, not of this
milestone.

## 3. dbt: a step per model

The roadmap's earlier default was one step per dbt project and one data
version per model. That reuses the project only when nothing in it
changed, which in practice is never. A step per model reuses everything
a change doesn't reach.

```python
import moksha as mk

shop = mk.dbt.project("dbt/", target="prod")

@mk.pipeline(schedule="0 3 * * *")
def nightly(ctx, interval):
    ctx.run(shop.build, select="tag:daily", vars={"day": interval.start})
```

`mk.dbt.project` reads dbt's `manifest.json` (from `dbt parse`, run when
the build is made, so it is in the image and in the build ID).
`shop.build` is a pipeline that runs the selected models in the
manifest's order, with `gather` over each layer, and each model is a
step:

- **Code version**: the model's compiled SQL (dbt compiles it when the
  build is made), the macros it uses, the dbt and adapter versions.
- **Inputs**: the data versions of the models it refers to (`ref`), and
  of its sources (`source`) when a source is a moksha dataset
  (`sources:` in the project's `moksha.yaml` maps a dbt source to a
  dataset).
- **Reuse**: `reuse=True` when every input is known. A model that reads
  a source moksha doesn't know runs every time (the reuse hint still
  applies), and so does an incremental model, since what it does
  depends on the table it is about to change.
- **Tests**: a model's dbt tests are a step after it; a failed test
  fails the run, so on a branch it stops before anything downstream
  builds.

Lineage then goes through dbt: from a raw dataset that a Python step
ingested, through every model, to a report. Starting and waiting, signals
and schedules are moksha's; dbt only compiles and runs one model at a
time (`dbt run --select model`, through dbt's Python API, in the worker).

**Where the output goes** depends on the adapter:

- **dbt-duckdb with `external` materialization** writes Parquet files,
  which go into the step's staging prefix: the model's output is a data
  version in the bucket like any other, read by the next model through
  its transfer URLs. This is the first target: it works entirely with
  what moksha has, on a laptop or on Kubernetes, and gets branches with
  nothing more.
- **Warehouse adapters** (Snowflake, BigQuery, Postgres) write tables in
  the warehouse. The data version is a reference with the warehouse's
  version token (a snapshot or a time-travel timestamp), so this waits
  for references (api-simplification step 4), and reuse needs the token
  to still be readable. A model is reused only while its table is still
  that data version, and branches write to a schema per branch
  (`ctx.branch`, through `target`).

## What changes where

| Where | What |
|---|---|
| `sdk/python` | `mk.sql` (DuckDB, optional); `mk.dbt`; `ctx.branch`; `moksha.diff`; lint for SQL hidden inputs |
| `proto/`, `internal/api` | `StartRun.branch`, `Run.branch`; branch on `Deploy`, `ListCode`, catalog reads; `CatalogService.DiffBranch` |
| `internal/state` | `branch` on runs, deployments and data versions; latest per dataset, partition and branch |
| `internal/core` | runs routed to their branch's build; latest looked up on the branch, then main; schedules main only; subscriptions per branch; deleting a branch expires its data versions |
| `internal/runcli`, `internal/deploycli`, `internal/catalogcli`, `cmd/` | `--branch` on `start`, `replay`, `deploy`, `delete`, `datasets`, `versions`; `moksha diff` |
| `ui/` | a branch picker on the catalog and runs; the diff |
| `site/` | concept pages for SQL steps, branches and dbt; a CI guide; the reference |

Not changed: `fingerprintInputs` (so no data version is invalidated), the
commit protocol, single-flight.

## Steps (PR-sized)

1. **`mk.sql` on DuckDB**: templating, inputs from datasets and data
   versions, Parquet into staging, code version from the SQL and
   `deps=`, `reuse=True` by default, external access off.
2. **Lint for SQL**: tables outside `input()`, file and URL readers,
   non-deterministic functions; file and line.
3. **Branches in the core and the catalog**: `branch` on runs and data
   versions; latest on the branch, then main; `--branch` on `start`,
   `replay`, `datasets`, `versions`; schedules on main only,
   subscriptions per branch; `ctx.branch`.
4. **Branch deployments**: `moksha deploy --branch`, runs routed to the
   branch's build, `moksha delete --branch` and expiry of what only the
   branch built.
5. **`moksha diff`**: per dataset and partition from the catalog
   (`DiffBranch`); the row-level diff as `moksha.diff` in a worker; the
   CI guide.
6. **dbt on DuckDB**: `mk.dbt.project`, a step per model, tests as steps,
   sources mapped to datasets; the compiled SQL run on moksha's DuckDB
   (built, see above).
7. **dbt on warehouses**: after references (api-simplification step 4);
   a schema per branch.
8. **Web UI**: branches in the catalog and runs, the diff (with M5's
   catalog pages).

1–2 are useful alone. 3–5 don't need 1, but are most convincing with
it: a SQL change on a branch, reused upstream, diffed against main.

## Built: dbt compiles, moksha runs

Step 6 differs from "Where the output goes" above: the worker doesn't run
`dbt run --select model`. dbt compiles the project (`dbt compile`, when
the definition is loaded and the manifest is older than the project), and
moksha runs each model's compiled SQL itself, on the locked-down DuckDB
of `mk.sql`: an in-memory database named like dbt's, with each input (a
model, seed or mapped source) a view over its data version's files under
the name the compiled SQL uses. Why:

- **Reuse stays safe.** A model can read only its inputs, as a SQL step
  can; dbt's own connection could read any file or URL.
- **Speed.** Starting dbt per model costs seconds; the query is the work.
- **Workers need no dbt** when the compiled manifest ships with the code.

What it gives up: hooks (ignored), custom materializations (every model
is a query whose result is a data version), and introspective macros
that query the warehouse at compile time see an empty database.
Incremental models build in full, which also settles the open question
below for DuckDB: they are reused like the rest. Warehouse adapters
(step 7) will run there, through references.

## Open questions

- **Branch from where.** A branch reads main's latest as it is when the
  branch reads it, so main moving on changes what a branch run gets.
  Pinning a branch to main as of its creation (a catalog cursor, like a
  snapshot) would make branch runs repeatable; is that needed, or is
  "latest of main" what people expect?
- **Branches of branches.** Only main as the parent at first.
- **Incremental dbt models.** Reuse them by taking the table's previous
  data version as an input, or keep them never reused?
- **Who may deploy a branch.** With authentication (next on the roadmap),
  CI tokens that may deploy branches but not main.
- **Naming.** "Branch" is what git and Iceberg call it, which helps; it
  must not be confused with a pipeline's code branching on a
  `ctx.version` marker, which the docs call "the old branch" today.
