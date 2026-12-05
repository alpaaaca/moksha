# Runs that start runs

A pipeline can run other pipelines. Each is a **run of its own**, with its
own history, its own page in the web UI and its own result.

## ctx.run: run and wait

```python
@mk.pipeline
def month_end(ctx, month: str):
    days = ctx.step(days_of, month)
    for day in days:
        ctx.run(daily, day=day)                # waits for each run's result
    return ctx.step(close_books, month)
```

`ctx.run(pipeline, **inputs)` starts a run of `pipeline` and waits for its
result. If that run fails, is cancelled or can't start, it raises
`mk.RunFailed` (with `name`, `run_id`, `status`, `reason`, `message`).

Ending or cancelling the parent cancels the runs it waits for.

Use a child run rather than a step when the work is itself a pipeline: a
backfill of `daily` over a month, or a scheduled pipeline that runs the
same `daily` you backfill by hand ([Schedules](schedules.md#schedules-are-code)).

## ctx.start_run: start and move on

```python
run_id = ctx.start_run(rebuild_index, table="orders")
```

`ctx.start_run` starts the run and returns its ID at once, without
waiting. The new run carries on whatever this one does. It raises
`mk.RunFailed` only if the run can't start.

## continue_as_new

Every replay reads the whole history of a run, so a pipeline that loops
forever (polling, consuming a cursor) would grow without end.
`ctx.continue_as_new(**inputs)` ends the current run and starts the same
pipeline again with new inputs and a **fresh history**:

```python
@mk.pipeline
def follow_events(ctx, cursor: str = ""):
    for _ in range(100):
        batch = ctx.step(read_events, cursor)
        if batch["events"]:
            ctx.step(apply_events, batch["events"])
        cursor = batch["cursor"]
        ctx.sleep(60)
    ctx.continue_as_new(cursor=cursor)
```

- The current run ends as **continued**; the new one starts at once.
- A run waiting for this one (`ctx.run`, `moksha start --wait`) gets the
  result of the last run in the chain.
- Signals not yet taken don't carry over.

The web UI lists pipelines that call `continue_as_new` under **Loops**,
apart from the pipelines that end.
