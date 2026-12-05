"""A pipeline with SQL steps; test_sql.py runs it on a real worker (needs duckdb)."""

import moksha as mk

ORDERS = mk.Dataset("sqltest.orders", partition="day")
REVENUE = mk.Dataset("sqltest.revenue", partition="day")


@mk.step(reuse=True, output=ORDERS)
def sql_orders(day: str) -> None:
    (mk.output().path / "orders.csv").write_text(f"day,region,amount\n{day},eu,10\n{day},us,20\n{day},eu,5\n")


# Its input is the latest orders of the same day; the result goes to REVENUE.
revenue = mk.sql("tests/sql/revenue.sql", name="sql_revenue", inputs={"orders": ORDERS}, output=REVENUE)
# Its input is passed by the pipeline; the result goes to its implicit dataset.
top_region = mk.sql("tests/sql/top_region.sql", name="sql_top_region", inputs={"revenue": None})


@mk.step
def sql_report(top: mk.DataVersion) -> dict:
    import duckdb

    return {"rows": duckdb.read_parquet(str(top.path("data.parquet"))).fetchall(),
            "files": [p.name for p in top.files()]}


@mk.pipeline
def sql_daily(ctx, day: str, min_revenue: int = 0):
    ctx.step(sql_orders, day=day)
    rev = ctx.step(revenue, day=day)
    top = ctx.step(top_region, revenue=rev, min_revenue=min_revenue)
    return {"report": ctx.step(sql_report, top), "revenue": rev.result, "top": top.result,
            "reused": [rev.reused, top.reused], "datasets": [rev.dataset, top.dataset]}
