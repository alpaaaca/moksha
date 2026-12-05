# Pipeline context: `ctx`

`ctx` (a `mk.Ctx`) is the first argument of every pipeline. Every call
that takes time or touches the world goes through it, and is recorded in
the run's history: on a replay, a call that already has a result returns
it at once.

| Method | Returns |
|---|---|
| [`step`](#ctxstep) | A step's result, or its data version |
| [`step_async`](#ctxstep_async) | A handle, to pass to `gather` |
| [`gather`](#ctxgather) | The results of several steps, in order |
| [`sleep`](#ctxsleep) | Nothing, after the time passed |
| [`wait_signal`](#ctxwait_signal) | A signal's payload |
| [`run`](#ctxrun) | Another pipeline's run's result |
| [`start_run`](#ctxstart_run) | Another pipeline's run's ID |
| [`continue_as_new`](#ctxcontinue_as_new) | Never returns |
| [`latest_version`](#ctxlatest_version) | A dataset partition's newest `DataVersion`, or `None` |
| [`version`](#ctxversion) | Which version of a code change this run takes |
| [`now`](#ctxnow), [`random`](#ctxrandom), [`rng`](#ctxrng), [`state`](#ctxstate) | Time, randomness and state that are the same on every replay |
| [`run_id`](#ctxrun_id) | This run's ID |
| [`branch`](#ctxbranch) | The run's branch, `None` on main |

## `ctx.step`

```python
ctx.step(f, *args, **kwargs) -> Any
```

Run a step with these arguments and wait for it. Returns what it
returned, or a `DataVersion` for a step with an output or one that
returned a dataframe. Raises `mk.StepFailed` if it failed after its
retries. `f` is the step function or its name.
[Steps](../concepts/steps.md)

## `ctx.step_async`

```python
ctx.step_async(f, *args, **kwargs) -> Handle
```

Start a step without waiting. Collect it with `gather`.
[Fan-out](../concepts/fan-out.md)

## `ctx.gather`

```python
ctx.gather(handles, max_parallel=None) -> list
```

Wait for every handle; results in the same order. Raises the first
`mk.StepFailed` among them. With `max_parallel=N`, at most N of these
steps run at once.

## `ctx.sleep`

```python
ctx.sleep(duration)            # seconds or a timedelta
```

A durable sleep, held by the server: no worker waits, and it survives
restarts and deploys. [Sleeps and signals](../concepts/signals.md)

## `ctx.wait_signal`

```python
ctx.wait_signal(name, timeout=None) -> Any
```

Wait for a signal named `name` and return its payload. A signal sent
before the run waits is kept for it; each signal answers one wait. Raises
`mk.SignalTimeout` if `timeout` (seconds or a `timedelta`) passes first.
Send one with `moksha signal <run-id> <name> --data '{...}'`.
[Sleeps and signals](../concepts/signals.md#signals)

## `ctx.run`

```python
ctx.run(pipeline, **inputs) -> Any
```

Run another pipeline with these inputs and wait for its result. Raises
`mk.RunFailed` if it fails, is cancelled or can't start. Ending or
cancelling this run cancels it. [Runs that start runs](../concepts/child-runs.md)

## `ctx.start_run`

```python
ctx.start_run(pipeline, **inputs) -> str
```

Start a run of another pipeline without waiting; returns its ID. It goes
on whatever this run does. Raises `mk.RunFailed` only if it can't start.

## `ctx.continue_as_new`

```python
ctx.continue_as_new(**inputs)   # never returns
```

End this run and start the same pipeline again with these inputs and a
fresh history, for pipelines that loop. A run waiting for this one gets
the result of the last run in the chain. Signals not yet taken don't carry
over. [continue_as_new](../concepts/child-runs.md#continue_as_new)

## `ctx.latest_version`

```python
ctx.latest_version(dataset, partition=None) -> DataVersion | None
```

The newest saved version of a dataset partition, or `None`. `dataset` is
a `mk.Dataset` or a name. The answer is recorded, so every replay gets the
same one. Its `meta` holds what the writing step put in `mk.output().meta`.
[Datasets](../concepts/datasets.md#reading-the-latest-version)

## `ctx.version`

```python
ctx.version(name, max, min=1) -> int
```

Which version of a code change this run takes. A run that started before
the marker existed gets `min`; one that reaches it fresh gets `max`. The
choice is recorded. [Changing pipeline code](../concepts/versioning.md)

## `ctx.now`

```python
ctx.now() -> datetime
```

The time of the newest result this replay has used (the run's start
before any). The same on every replay. Use it instead of
`datetime.now()`.

## `ctx.random`

```python
ctx.random() -> float
```

A random float in `[0, 1)`; the same sequence on every replay of this run.

## `ctx.rng`

A `random.Random` seeded by the run's ID, for `choice`, `shuffle` and the
rest: the same on every replay.

## `ctx.state`

A dict for what the run computed so far. It is rebuilt by every replay,
from nothing: it holds no more than the code puts in it.

## `ctx.run_id`

This run's ID, as the CLI and web UI show it.

## `ctx.branch`

The [branch](../concepts/branches.md) the run is on (`"pr-123"`), or
`None` on main. Recorded with the run: the same on every replay. Steps
ask with [`mk.branch()`](python-api.md#mkbranch).
