"""A dbt project as moksha steps; test_dbt.py runs it on a real worker (needs dbt-duckdb)."""

import moksha as mk

ORDERS = mk.Dataset("dbttest.orders")


@mk.step(reuse=True, output=ORDERS)
def dbt_orders(rows: list) -> None:
    lines = ["order_id,region,amount"] + [f"{i},{r},{a}" for i, r, a in rows]
    (mk.output().path / "orders.csv").write_text("\n".join(lines) + "\n")


shop = mk.dbt.project("tests/dbt/shop", sources={"raw.orders": ORDERS}, name="dbttest")


@mk.pipeline
def dbt_daily(ctx, rows: list, select: str = ""):
    ctx.step(dbt_orders, rows)
    return ctx.run(shop.build, select=select)
