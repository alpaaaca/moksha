# SQL steps

A SQL step is a query in a file, run on [DuckDB](https://duckdb.org) by
the worker. Its result is a data version like any step's, and it is
[reused](reuse.md) when neither the SQL nor its inputs changed.

```sql
-- sql/daily_revenue.sql
select region, sum(amount) as revenue
from {{ input("orders") }}
where day = {{ partition }}
group by all
```

```python
import moksha as mk
from shop.datasets import orders, daily_revenue

revenue = mk.sql(
    "sql/daily_revenue.sql",           # relative to the project root
    inputs={"orders": orders},         # orders: mk.Dataset("raw.orders", partition="day")
    output=daily_revenue,              # mk.Dataset("mart.daily_revenue", partition="day")
)

@mk.pipeline
def daily(ctx, day: str):
    ctx.step(extract_orders, day)
    return ctx.step(revenue, day=day)
```

The worker needs DuckDB (`pip install duckdb`); the SDK itself doesn't.

## The template

| In the SQL | Becomes |
|---|---|
| `{{ input("orders") }}` | The input's files: `read_parquet([...])`, `read_csv([...])` or `read_json([...])`, by their kind |
| `{{ partition }}` | The output's partition value, as a literal (`'2026-10-24'`) |
| `{{ name }}` | The step's argument `name`, as a literal: strings, numbers, booleans, dates and datetimes |

Nothing else: for macros, refs between models and the like, use a
[dbt project](dbt.md), whose models run on DuckDB the same way.
Mistakes in the template are reported with the file and line, all at
once, when the step is defined.

## Inputs

`inputs=` names each input, with where it comes from:

- **A dataset**: the dataset's latest data version, of the same partition
  when the dataset is partitioned (above: the orders of `day`). It is
  looked up when the pipeline calls the step, like
  [`ctx.latest_version`](../reference/ctx.md), so the run's history
  records which version it read.
- **`None`**: the pipeline passes it, as any data version a step returned:

  ```python
  top = mk.sql("sql/top_region.sql", inputs={"revenue": None})
  ...
  ctx.step(top, revenue=ctx.step(revenue, day=day), min_revenue=100)
  ```

A pipeline calls a SQL step by keyword. Its arguments are its inputs, the
partitions it needs and the `{{ names }}` its SQL uses.

## Reuse

SQL steps are reused by default (`reuse=True`). A query can read only
what it is given, so moksha knows all its inputs:

- The worker runs DuckDB **locked down**: it can read only the input
  files and write only the step's own data version. Another file, a URL,
  an extension or a change to those settings fails the step.
- The step's **code version** is its SQL file, the files in `deps=`
  (shared SQL, say) and the DuckDB version. Changing any of them runs it
  again ("code changed"); a new data version of an input does too
  ("an input changed").
- `reuse=False` runs it every time, for a query that calls `random()` or
  `now()`.
- **`python -m moksha.lint`** finds these before anything runs: a table
  that isn't an input (MK009), a file or URL read directly (MK010), and
  `now()` or `random()` in a step that is reused (MK011), with the line in
  the SQL file; and mistakes in the template or `inputs=` (MK008).
  `-- noqa: MK009` on a line of SQL silences it, for a table you know
  never changes.

## The result

The result is written as Parquet (`data.parquet`) into a data version: of
`output=`, or of the step's implicit dataset `step:<name>` without one.
The pipeline gets a handle whose `.result` says what was written:
`{"$frame": "duckdb", "rows": 2, "columns": ["region", "revenue"]}`. The
next step reads it as any [dataframe](dataframes.md): another SQL step,
or a Python step annotated `pl.DataFrame`, `pd.DataFrame`, `pa.Table` or
`duckdb.DuckDBPyRelation`.

## Settings

`mk.sql` takes `name=` (default: the file's name without `.sql`),
`reuse=`, `deps=`, `timeout=`, `retry=` and `queue=`, as
[`mk.step`](../reference/python-api.md#mkstep) does, and
[`mk.defaults`](../reference/python-api.md#mkdefaults) apply to it.

## Testing

Called directly, a SQL step runs its query on data versions you give it
and returns the result, which works like a DuckDB relation:

```python
got = revenue(orders=some_data_version, day="2026-10-24")
assert got.fetchall() == [("eu", 15), ("us", 20)]
```

In [`moksha.testing.run`](../guides/testing.md), script it by name like
any step.
