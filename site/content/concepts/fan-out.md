# Fan-out: step_async and gather

`ctx.step` waits for each step before the next. To run several at once,
start them with `ctx.step_async` and wait for all of them with
`ctx.gather`:

```python
@mk.pipeline
def regions(ctx, day: str):
    handles = [ctx.step_async(load_region, region, day) for region in ["eu", "us", "apac"]]
    results = ctx.gather(handles)          # in the same order as the handles
    return ctx.step(combine, results, day)
```

- `ctx.step_async(f, *args)` starts a step without waiting and returns a
  **handle**.
- `ctx.gather(handles)` waits until every one has finished and returns
  their results (or data versions), in order. If any failed, it raises the
  first `mk.StepFailed` among them.

The steps run in parallel on as many workers (and worker slots) as are
free. A list of data versions passed to `combine` arrives as a list of
data versions, each one an input ([Steps](steps.md#arguments-and-results)).

## Limiting parallelism

A fan-out over thousands of items shouldn't start thousands of steps at
once. Two limits:

```python
ctx.gather([ctx.step_async(score, c) for c in customers], max_parallel=20)
```

`gather(..., max_parallel=N)` runs at most N of those steps at once; the
server starts the rest as earlier ones finish. It applies to the steps
started in the same replay as the gather, as above.

```python
@mk.pipeline(max_parallel=50)
def backfill(ctx, ...): ...
```

`@mk.pipeline(max_parallel=N)` caps all of one run's steps, queued or
running, at N.

## Dynamic fan-out

Because a pipeline is code, the fan-out can depend on data:

```python
@mk.pipeline
def by_file(ctx, prefix: str):
    names = ctx.step(list_files, prefix)                 # a step does the I/O
    parsed = ctx.gather([ctx.step_async(parse, n) for n in names], max_parallel=10)
    return ctx.step(merge, parsed)
```

The list comes from a step, so it is recorded: every replay sees the same
`names`, in the same order.
