"""mk.defaults: settings for a package's steps, which a step's own win over."""

import datetime as dt
import importlib
import sys
import textwrap

import pytest

import moksha as mk
from moksha import _model, testing, worker


def _package(tmp_path, monkeypatch, name: str, files: dict[str, str]):
    """Writes a package and imports every module in it."""
    root = tmp_path / name
    for rel, src in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(textwrap.dedent(src))
    monkeypatch.syspath_prepend(str(tmp_path))
    mods = []
    for rel in sorted(files):
        mod = ".".join([name, *rel.removesuffix(".py").split("/")]).removesuffix(".__init__")
        mods.append(importlib.import_module(mod))
    return mods


@pytest.fixture(autouse=True)
def _clean():
    before = (dict(_model.STEPS), dict(_model.DEFAULTS), set(sys.modules), dict(_model.PIPELINES))
    yield
    _model.STEPS.clear(), _model.STEPS.update(before[0])
    _model.DEFAULTS.clear(), _model.DEFAULTS.update(before[1])
    _model.PIPELINES.clear(), _model.PIPELINES.update(before[3])
    for m in set(sys.modules) - before[2]:
        del sys.modules[m]


def test_a_package_defaults_its_steps_and_a_step_overrides(tmp_path, monkeypatch):
    _package(tmp_path, monkeypatch, "dshop", {
        "__init__.py": """
            import moksha as mk
            from . import steps   # imported before defaults: they still apply
            mk.defaults(timeout="10m", retry=3, queue="compute")
        """,
        "steps.py": """
            import moksha as mk

            @mk.step
            def dshop_plain(): ...

            @mk.step(timeout=30, retry=mk.Retry(limit=6, backoff="exponential"))
            def dshop_own(): ...
        """,
    })
    plain, own = _model.STEPS["dshop_plain"], _model.STEPS["dshop_own"]
    assert (plain.timeout, plain.retry, plain.queue) == (600.0, mk.Retry(limit=3), "compute")
    assert (own.timeout, own.retry, own.queue) == (30.0, mk.Retry(limit=6, backoff="exponential"), "compute")


def test_a_module_defaults_win_over_its_package_key_by_key(tmp_path, monkeypatch):
    _package(tmp_path, monkeypatch, "dnest", {
        "__init__.py": """
            import moksha as mk
            mk.defaults(timeout="1h", retry=2)
        """,
        "fx.py": """
            import moksha as mk
            mk.defaults(retry=6)

            @mk.step
            def dnest_rates(): ...
        """,
        "other.py": """
            import moksha as mk

            @mk.step
            def dnest_other(): ...
        """,
    })
    assert (_model.STEPS["dnest_rates"].timeout, _model.STEPS["dnest_rates"].retry) == (3600.0, mk.Retry(limit=6))
    assert (_model.STEPS["dnest_other"].timeout, _model.STEPS["dnest_other"].retry) == (3600.0, mk.Retry(limit=2))


def test_steps_outside_the_package_are_not_touched(tmp_path, monkeypatch):
    _package(tmp_path, monkeypatch, "dalone", {"__init__.py": "import moksha as mk\nmk.defaults(timeout=5)\n"})

    @mk.step(name="defaults_outside")
    def outside(): ...

    d = _model.STEPS["defaults_outside"]
    assert (d.timeout, d.retry, d.queue) == (None, None, None)


def test_changing_defaults_is_a_new_build(tmp_path, monkeypatch):
    _package(tmp_path, monkeypatch, "dbuild", {"__init__.py": "import moksha as mk\n\n@mk.step\ndef dbuild_b(): ...\n"})
    before = worker.build_id()
    _model.DEFAULTS["dbuild"] = {"timeout": 60.0}
    assert worker.build_id() != before


def test_durations_and_retries_in_every_form():
    @mk.step(name="defaults_forms", timeout=dt.timedelta(minutes=1, seconds=30), retry=0)
    def f(): ...

    d = _model.STEPS["defaults_forms"]
    assert d.timeout == 90.0
    assert d.retry == mk.Retry(limit=0), "retry=0 overrides a package's retries: none"
    assert _model._seconds("t", "1h30m") == 5400.0
    assert _model._seconds("t", "1.5s") == 1.5


@pytest.mark.parametrize("kw, msg", [
    ({"timeout": "soon"}, "positive duration"),
    ({"timeout": 0}, "positive duration"),
    ({"retry": "3"}, "retry must be"),
    ({"queue": " "}, "queue must be a name"),
])
def test_bad_settings_say_what_is_wrong(kw, msg):
    with pytest.raises(ValueError, match=msg):
        mk.step(**kw)


def test_defaults_twice_or_inside_a_function_is_an_error(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="calls it twice"):
        _package(tmp_path, monkeypatch, "dtwice", {"__init__.py": """
            import moksha as mk
            mk.defaults(timeout=5)
            mk.defaults(retry=1)
        """})
    with pytest.raises(ValueError, match="top level"):
        mk.defaults(timeout=5)


def test_a_declared_dataset_is_a_key_in_testing_versions():
    shop_daily = mk.Dataset("mart.defaults_daily", partition="day")

    @mk.pipeline(name="defaults_latest")
    def latest(ctx):
        v = ctx.latest_version(shop_daily, partition="2026-10-01")
        return v.id if v else None

    r = testing.run(latest, versions={shop_daily: mk.DataVersion(id="dv1")})
    assert r.result == "dv1"
