"""A pipeline's steps before it runs, read from its code."""

from __future__ import annotations

import moksha as mk
from moksha import _plan

RAW = mk.Dataset("plantest.raw")


@mk.step(output=RAW)
def p_extract(day: str) -> None: ...


@mk.step
def p_rates(day: str) -> dict: ...


@mk.step
def p_build(orders, rates) -> int: ...


@mk.step
def p_part(i: int) -> int: ...


@mk.step
def p_sum(parts: list) -> int: ...


@mk.step
def p_report(x) -> None: ...


@mk.pipeline(name="p_child")
def p_child(ctx, n: int):
    return n


def names(steps):
    return [(s["name"], s.get("after", [])) for s in steps]


def test_results_flow_into_arguments():
    @mk.pipeline(name="p_daily")
    def daily(ctx, day: str):
        orders = ctx.step(p_extract, day)
        rates = ctx.step(p_rates, day)
        return ctx.step(p_build, orders, rates=rates)

    assert _plan.plan(daily) == [
        {"name": "p_extract", "dataset": "plantest.raw"},
        {"name": "p_rates", "after": ["p_extract"]},  # reads nothing: after the call before it
        {"name": "p_build", "after": ["p_extract", "p_rates"]},
    ]


def test_fan_out_gather_and_loops_show_a_step_once():
    @mk.pipeline(name="p_fan")
    def fan(ctx, n: int):
        parts = ctx.gather([ctx.step_async(p_part, i) for i in range(n)])
        total = None
        for i in range(3):
            total = ctx.step(p_sum, [total, i])  # each reads the one before
        return ctx.step(p_report, {"parts": parts, "total": total})

    assert names(_plan.plan(fan)) == [("p_part", []), ("p_sum", ["p_part"]), ("p_report", ["p_part", "p_sum"])]


def test_helpers_names_datasets_and_other_pipelines():
    def build_both(ctx, day):
        return ctx.step(p_build, ctx.step("p_rates", day), day)  # a step by its name

    @mk.pipeline(name="p_mixed")
    def mixed(ctx, day: str):
        ctx.step(p_extract, day)
        raw = ctx.latest_version(RAW)  # what p_extract wrote, by its dataset
        built = build_both(ctx, day)
        n = ctx.run(p_child, n=built)
        ctx.step(p_report, (raw, n))

    assert _plan.plan(mixed) == [
        {"name": "p_extract", "dataset": "plantest.raw"},
        {"name": "p_rates", "after": ["p_extract"]},
        {"name": "p_build", "after": ["p_rates"]},
        {"name": "p_child", "kind": "run", "after": ["p_build"]},
        {"name": "p_report", "after": ["p_child", "p_extract"]},
    ]


def test_steps_that_read_nothing_follow_the_order_the_code_waits_in():
    @mk.pipeline(name="p_order")
    def order(ctx):
        ctx.step(p_extract, "d")
        a = ctx.step_async(p_part, 1)  # started together, after p_extract
        b = ctx.step_async(p_rates, "d")
        ctx.gather([a, b])
        ctx.run(p_child, n=1)  # after both
        ctx.step(p_report, 1)

    assert names(_plan.plan(order)) == [
        ("p_extract", []), ("p_part", ["p_extract"]), ("p_rates", ["p_extract"]),
        ("p_child", ["p_part", "p_rates"]), ("p_report", ["p_child"])]


def test_what_it_cant_know_it_leaves_out():
    steps = {"a": p_part}

    @mk.pipeline(name="p_dynamic")
    def dynamic(ctx, which: str):
        chosen = steps[which]
        ctx.step(chosen, 1)  # computed as it runs
        return ctx.step(p_report, 1)

    assert names(_plan.plan(dynamic)) == [("p_report", [])]
    assert _plan.plan(len) == [], "no source: nothing, no error"
    assert isinstance(_plan.plan(lambda ctx: ctx.step(p_part, 1)), list), "a lambda: never an error"


def test_sql_steps_read_their_datasets():
    import sql_pipelines

    plan = {s["name"]: s.get("after", []) for s in mk._model.PIPELINES["sql_daily"].planned()}
    assert plan["sql_revenue"] == ["sql_orders"], "its input is the dataset sql_orders writes"
    assert plan["sql_top_region"] == ["sql_revenue"]
    assert sql_pipelines.sql_daily  # the module defines it
