# Changing pipeline code

An open run replays on whatever code the workers have **now**. If you
deploy a pipeline whose calls differ from what an open run already did,
that run becomes [stuck](determinism.md#stuck-runs). Most changes are
safe; some need a **version marker**.

## What is safe

- Changing a **step's** body: steps aren't replayed. (It changes the
  step's [code version](reuse.md#code-versions), so it won't be reused.)
- Changing what a pipeline does **after** every open run's current
  position, for example adding a step at the end.
- Changing `title`, `group`, a docstring, comments.

What isn't: adding, removing or reordering `ctx` calls **before** where
open runs already are.

## Version markers: `ctx.version`

Put the change behind a marker:

```python
@mk.pipeline
def daily(ctx, day: str):
    orders = ctx.step(extract, day)
    if ctx.version("quality-gate", max=2) >= 2:
        ctx.step(check_quality, orders)          # new runs take the new path
    return ctx.step(publish, orders, day)
```

`ctx.version(name, max, min=1)` returns which version of the change this
run takes:

- a run that started **before** the marker existed (it is past this point
  in its history) gets `min`: the old path, so what it already did still
  replays;
- a run that reaches the marker **fresh** gets `max`.

The choice is recorded in the run's history, so every later replay of it
gets the same.

**Changing it again**: raise `max` (`max=3`) and branch on `>= 3`.

**Cleaning up**: once no open run is on an old version, raise `min` to
the current one and delete the old branch. A run still on an old version
then becomes stuck rather than silently taking the wrong path.

## Check before you deploy

Replay what the server recorded against your new code, before deploying
it:

```bash
python -m moksha.testing --replay-recent 50 --server http://moksha:7070
python -m moksha.testing --replay 01JF8Z...            # one run
python -m moksha.testing --replay-recent 50 --pipeline daily
```

A recorded run the new code contradicts (another call where one was
recorded, a marker decided differently, the clock read) is one the deploy
would make stuck. They are reported, and the command exits 1, so it can
gate a CI pipeline.

`moksha deploy --dry-run` shows the other side: which steps would run
again because their code version changed.
