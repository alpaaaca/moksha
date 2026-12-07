# dbt projects

A dbt project runs in moksha as **a step per model**: each model is
[reused](reuse.md) when neither its SQL nor what it reads changed, so a
change to one model builds that model and what depends on it, nothing
else. Models run on DuckDB in the worker, like [SQL steps](sql.md), and
each one's output is a data version with lineage back through every
model to the data your Python steps brought in.

```python
import moksha as mk
from shop.datasets import orders       # mk.Dataset("raw.orders"), written by a Python step

shop = mk.dbt.project("dbt/", sources={"raw.orders": orders})

@mk.pipeline(schedule="0 3 * * *")
def nightly(ctx, interval):
    ctx.step(extract_orders)
    ctx.run(shop.build, select="tag:daily")
```

The worker needs DuckDB (`pip install duckdb`); compiling the project
needs dbt with the DuckDB adapter (`pip install dbt-duckdb`), see
[Compiling](#compiling).

## What it makes

`mk.dbt.project` reads the compiled project and defines, for a project
named `shop`:

| | Name | What |
|---|---|---|
| A step per model and seed | `shop.revenue` | Its result is a data version of the dataset `shop.revenue`, as Parquet |
| A step per model's tests | `shop.revenue:tests` | Runs after the model; a failed test fails the build |
| A pipeline | `shop` | `shop.build`: runs the selected models in dbt's order |

`name=` changes the prefix. The web UI's page for the pipeline shows
these steps as a graph before it has ever run (as for
[every pipeline](pipelines.md#the-graph-before-it-runs)), and after, how
the latest run left each one; in the graph, dbt's steps carry dbt's
logo. Ephemeral models are inlined by dbt into
those that read them. Views, tables, incremental and external models are
all the same here: a data version.

## Sources

A dbt source is a moksha dataset: `sources=` maps each source the models
read (`"source_name.table"`) to one. The build reads its latest data
version. Every source the models read must be mapped: a model can read
only what moksha knows, which is what makes reusing it safe. Mapped
datasets are unpartitioned for now.

## Building

`shop.build` is a pipeline. Run it on its own (`moksha start shop`), or
from yours with `ctx.run`:

```python
ctx.run(shop.build)                                 # every model and seed
ctx.run(shop.build, select="tag:daily")
ctx.run(shop.build, select="+revenue", exclude="regions")
```

`select` and `exclude` take dbt's syntax, in part: model and seed names,
`tag:x`, `path:models/marts`, `+name` (and what it reads), `name+` (and
what reads it); a space means "or" and a comma "and".

The build runs each layer of the graph at once, then the tests of what it
built, before the next layer: a failed test stops everything that depends
on the model. A model it doesn't build is read from its dataset's latest
data version: what the last build made, or on a
[branch](branches.md), the branch's, else main's. It returns each model's
data version and which were reused:

```
{"versions": {"stg_orders": "01JF…", "revenue": "01JF…"}, "reused": ["stg_orders"], "tested": ["stg_orders", "revenue"]}
```

## Reuse

Model steps are reused by default (`reuse=True`). A model's code version
is its compiled SQL, the names it reads and the DuckDB version, so
changing a model's SQL, or a macro it uses, runs that model again ("code
changed"), and those reading it run because an input changed. A seed's
code version is its file. Tests are reused like models: the same tests on
the same data versions pass the same way.

Incremental models build in full here (`is_incremental()` is false), so
they are reused like the rest.

## Tests

dbt's data tests (generic and singular) run as one step per model, after
it: each test's query counts failing rows. A test with `severity: warn`
logs a warning and passes; any other failure fails the step, and the
build with it. A singular test belongs to the last model it reads. Tests
on sources and unit tests don't run.

## Compiling

moksha runs what dbt compiled, from `target/manifest.json`. With
`compile="auto"` (the default), loading the definition runs `dbt compile`
when the manifest is older than the project's files, so after you edit
a model, the next worker start compiles it: `moksha dev` deploys again
when a file of the dbt project changes (not what dbt writes there).
dbt uses the project's `profiles.yml`, else `~/.dbt`; `target=` and
`profiles_dir=` choose. With dbt not installed where the workers run (an
image with only DuckDB), ship the compiled `target/manifest.json` with
the code: run `dbt compile` when the image is built.

## Settings

`mk.dbt.project` takes `reuse=`, `timeout=`, `retry=` and `queue=`, which
apply to every step as for [`mk.step`](../reference/python-api.md#mkstep),
and `max_parallel=` (how many steps of a layer run at once).

## Testing

Each step can be called directly with data versions, and returns a
DuckDB relation:

```python
rev = shop.steps["revenue"](inputs={"stg_orders": some_orders, "regions": some_regions})
assert rev.fetchall() == [("eu", "Europe", 15)]
shop.tests["revenue"](inputs={...})      # raises on a failed test
```

## Not yet

Python models, snapshots, hooks (ignored), `vars` at run time, warehouse
adapters (Snowflake, BigQuery, Postgres: they come with references to
tables) and partitioned sources.
