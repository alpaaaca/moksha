# Dataframes

A step can return a pandas or Polars DataFrame, a Polars LazyFrame or an
Arrow Table. moksha writes it as Parquet into a data version, and the next
step receives it loaded as the type it asks for:

```python
import pandas as pd
import polars as pl
import moksha as mk

@mk.step(reuse=True)
def orders(day: str) -> pl.DataFrame:
    return pl.read_database(...)

@mk.step(reuse=True)
def totals(orders: pl.LazyFrame) -> pl.DataFrame:      # scans the Parquet
    return orders.group_by("region").agg(pl.col("amount").sum()).collect()

@mk.step
def report(totals: pd.DataFrame) -> str: ...           # converted on load

@mk.pipeline
def daily(ctx, day: str):
    return ctx.step(report, ctx.step(totals, ctx.step(orders, day)))
```

## How it works

- The frame becomes a data version: in the step's `output=` dataset if it
  has one, otherwise in the step's own implicit dataset, `step:<name>`.
- The pipeline gets a **handle** (a `DataVersion`), never the data. Its
  `.result` describes what was written:
  `{"$frame": "polars", "rows": 3, "columns": [...]}`.
- The receiving step's **annotation** decides what it gets:

| Annotation | Gets |
|---|---|
| `pl.DataFrame`, `pl.LazyFrame`, `pd.DataFrame`, `pa.Table` | The data, loaded as that type |
| `mk.DataVersion` | The handle: files with `.files()`, data with `.load(as_=...)` |
| none | The data, as it was written |

- [Reuse](reuse.md) works as for files: the version's content hash covers
  the Parquet bytes, so an identical frame upstream lets downstream steps
  be reused.
- A frame can't be an argument or part of a JSON result: it is returned
  on its own.
- pandas, Polars and pyarrow are imported only when a step uses them; the
  SDK needs none of them.
- It needs a server with a bucket; `moksha dev` has one.

## Other types: `mk.register_codec`

Teach the SDK another type with a **codec**:

```python
mk.register_codec(
    "duckdb",                                   # recorded in results as {"$frame": "duckdb"}
    [duckdb.DuckDBPyRelation],                  # the types it writes and reads
    write=lambda rel, file: rel.write_parquet(str(file)),
    read=lambda file, cls: duckdb.read_parquet(str(file)),
)
```

`write(value, file)` writes the value to a Parquet file; `read(file, cls)`
loads it back (`cls` is the annotated type, or `None`). An optional
`describe(value)` returns extra fields for the result. Codecs all write
Parquet, so each can read what the others wrote.
