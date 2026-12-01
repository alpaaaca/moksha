# Sleeps and signals

A run can wait: for some time to pass, or for something outside to tell
it to go on. Both waits are **held by the server**, not by a worker: no
process sits blocked while the run waits, and the wait survives restarts
and deploys. A run can wait like this for minutes or for months.

## Sleeps

```python
@mk.pipeline
def poll_export(ctx, job_id: str):
    while ctx.step(export_status, job_id) != "done":
        ctx.sleep(300)                        # seconds, or a timedelta
    return ctx.step(download_export, job_id)
```

`ctx.sleep` records a timer and the replay stops. When the timer fires,
the run is replayed and carries on after the sleep. A pipeline that loops
for a long time should also use [continue_as_new](child-runs.md#continue_as_new)
to keep its history short.

## Signals

A **signal** is a named message sent to a run from outside: a person
approving a release, another system saying a file is ready. The run waits
for it with `ctx.wait_signal`:

```python
from datetime import timedelta

@mk.pipeline
def daily(ctx, day: str):
    report = ctx.step(check_quality, day)
    if report["failed"]:
        try:
            approval = ctx.wait_signal("approve", timeout=timedelta(hours=24))
        except mk.SignalTimeout:
            return "not approved"
        ctx.step(log_approval, approval["by"], day)
    return ctx.step(publish, day)
```

`ctx.wait_signal(name)` returns the signal's **payload** (any JSON). With
`timeout=` (seconds or a `timedelta`) it raises `mk.SignalTimeout` if no
signal comes in time.

Send a signal with the CLI, the web UI, or the Python client:

```bash
moksha signal 01JF8Z... approve --data '{"by": "ana"}'
```

```python
from moksha import Client
Client("http://127.0.0.1:7070").signal_run(run_id, "approve", {"by": "ana"})
```

- A signal sent **before** the run waits for it is kept until it does.
- Each signal answers **one** wait. Waiting for `approve` twice takes two
  signals.
- Signals a run hasn't taken when it [continues as new](child-runs.md#continue_as_new)
  don't carry over.

The web UI lists runs waiting for a signal under **Signals**, with a form
to send one.
