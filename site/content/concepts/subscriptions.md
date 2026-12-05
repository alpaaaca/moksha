# Subscriptions

A pipeline with a **subscription** is started when new data versions are
saved to the datasets it subscribes to: data-driven, rather than on a
clock.

```python
@mk.pipeline(subscribe=mk.Subscription("raw.orders", debounce=60, max_batch=100))
def on_new_orders(ctx, versions: list[mk.DataVersion]):
    for v in versions:
        ctx.step(load_into_warehouse, v)
```

A subscribed pipeline takes a `versions` input: the list of new data
versions, as handles to pass to steps.

## Batching

New versions are collected into **batches**, and one run starts per
batch. A run starts:

- once no new version came for `debounce` seconds (default 0: at once);
- or once `max_batch` versions wait (default 100);
- or once the first has waited `max_wait` (default ten debounces).

So `debounce=60` turns a burst of 500 partitions written by a backfill
into five runs of 100, not 500 runs of one.

## `mk.Subscription`

```python
mk.Subscription(datasets, debounce=0, max_wait=None, max_batch=100)
```

| Field | Meaning |
|---|---|
| `datasets` | A dataset name, a `mk.Dataset`, or a list of them |
| `debounce` | Seconds (or a `timedelta`) of quiet before a batch starts |
| `max_wait` | Longest a version waits in a batch; default `10 × debounce` |
| `max_batch` | Most versions in one batch |

`subscribe="raw.orders"` (or a list of names) is a subscription with the
defaults.

## Notes

- What a pipeline's **own** runs write doesn't start it, so a pipeline
  can subscribe to a dataset it also writes without looping.
- A version waiting in a batch is kept from expiring.
- `moksha schedules` lists subscriptions too, with how many new versions
  wait.
- Like a schedule, a subscription is code: it comes and goes with deploys.
