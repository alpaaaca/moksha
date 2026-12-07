# Pipelines and runs

A **pipeline** is a Python function, decorated with `@mk.pipeline`, that
decides which steps run, in what order, with which inputs. A **run** is
one execution of a pipeline for some inputs.

```python
import moksha as mk

@mk.pipeline(title="Daily revenue", group="shop")
def daily(ctx, day: str):
    orders = ctx.step(extract, day)
    report = ctx.step(check_quality, orders)
    if report["failed"]:
        raise ValueError(f"{day}: {report['failed']} rows failed the checks")
    return ctx.step(publish, orders, day).id
```

## The function

A pipeline function takes `ctx` first, then its **inputs** as keyword
arguments. Inputs are JSON values (`date` and `datetime` round-trip);
`moksha start daily --param day=2026-10-24` passes `day="2026-10-24"`.

What it returns is the run's **result**, also JSON. What it raises fails
the run, with the exception as the reason.

It is ordinary Python: `if`, `for`, `try`/`except`, helpers, classes. The
order in which it calls `ctx` is the shape of the run. There is no DAG to
declare.

## The graph before it runs

The web UI draws a pipeline's steps before it has ever run, read from its
code: the SDK reads the function (it runs nothing) for the steps it calls
and the pipelines it runs (`ctx.run`), and draws an arrow wherever a
step's result reaches another's arguments (through variables, lists,
`gather`, helpers you pass `ctx` to), or a step reads a dataset another
writes (a SQL step's inputs, `ctx.latest_version`). A step that reads no
step's data comes after the call before it that the code waits for
(`ctx.step`, `ctx.run`, `gather`). A loop or an `if` shows its steps once. A run's page shows the same graph, the steps that
ran with their status and the rest plain: still to come, or not in this
run. It is a picture, not what a run does: a step the code chooses as it
runs (`ctx.step(steps[name])`) isn't in it until a run calls it.

## ctx

`ctx` is how a pipeline does anything that takes time or touches the
world. Each call is recorded in the run's history:

| Call | What it does |
|---|---|
| `ctx.step(f, *args)` | Run a step and wait for its result ([Steps](steps.md)) |
| `ctx.step_async(f, *args)`, `ctx.gather(handles)` | Run steps in parallel ([Fan-out](fan-out.md)) |
| `ctx.sleep(seconds)` | Wait, durably ([Sleeps and signals](signals.md)) |
| `ctx.wait_signal(name)` | Wait for a signal from outside ([Sleeps and signals](signals.md)) |
| `ctx.run(other, **inputs)`, `ctx.start_run(...)` | Run another pipeline ([Runs that start runs](child-runs.md)) |
| `ctx.continue_as_new(**inputs)` | End this run and start it again, fresh ([Runs that start runs](child-runs.md#continue_as_new)) |
| `ctx.latest_version(dataset, partition)` | The newest saved version of a dataset ([Datasets](datasets.md#reading-the-latest-version)) |
| `ctx.version(name, max=)` | Change pipeline code safely while runs are open ([Changing pipeline code](versioning.md)) |
| `ctx.now()`, `ctx.random()`, `ctx.state` | Time, randomness and scratch state that are the same on every replay ([Determinism](determinism.md)) |

The full list is in the [`ctx` reference](../reference/ctx.md).

## Runs

A run is started by `moksha start`, `moksha replay`, the web UI's "Start
a run", a [schedule](schedules.md), a [subscription](subscriptions.md),
or another run. It moves through these states:

| State | Meaning |
|---|---|
| running | The pipeline is going; its steps run on workers |
| waiting | Running, but blocked on a sleep or a signal: no worker is busy with it |
| stuck | Running, but its code no longer agrees with what it already did. A deploy of fixed code resumes it ([Determinism](determinism.md#stuck-runs)) |
| completed | The function returned; the run's result is what it returned |
| failed | The function raised, often a `StepFailed` it didn't catch |
| cancelled | Stopped from outside |
| continued | Ended by `ctx.continue_as_new`; a new run carries on |

A run whose work no worker takes says why, in the web UI and on the
command line: no worker serves its queue, the connected workers' code
doesn't define the pipeline or step, or they are all busy.

## Options

```python
@mk.pipeline(
    name="daily",                 # default: the function's name
    title="Daily revenue",        # what the web UI calls it; default: the docstring's first line
    group="shop",                 # where the web UI lists it, with others of the group
    queue="default",              # the queue its run tasks go to
    max_parallel=10,              # at most 10 of one run's steps queued or running at once
    schedule=mk.Schedule(...),    # start it on a schedule
    subscribe=mk.Subscription(...),  # start it when new data lands
)
```

`title` and `group` are only for people: changing them changes nothing
about how runs run or what is reused. The rest of the docstring after its
first line describes the pipeline in the web UI.

See [`mk.pipeline`](../reference/python-api.md#mkpipeline) for every
option.
