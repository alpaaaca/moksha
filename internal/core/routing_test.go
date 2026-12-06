package core

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/alper/moksha/internal/history"
	"github.com/alper/moksha/internal/state"
)

// Two projects with different code share the default queue: revenue defines
// run "rev" and step "extract", marketing run "mkt" and step "load".
func newProjectsHarness(t *testing.T) *harness {
	h := newHarness(t)
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "revenue", Pipelines: []string{"rev"}, Steps: map[string]string{"extract": "v1"}}))
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "marketing", Pipelines: []string{"mkt"}, Steps: map[string]string{"load": "v1"}}))
	return h
}

func (h *harness) pollAs(build string, kind TaskKind) (Task, bool) {
	h.t.Helper()
	t, ok, err := h.core.Poll(h.ctx, PollRequest{WorkerID: build + "-1", BuildID: build, Queues: []string{DefaultQueue}, Kinds: []TaskKind{kind}})
	require.NoError(h.t, err)
	return t, ok
}

func TestRunTasksGoToWorkersWhoseBuildDefinesThem(t *testing.T) {
	h := newProjectsHarness(t)
	mkt := h.startRun("mkt")
	rev := h.startRun("rev")

	task, ok := h.pollAs("revenue", TaskRun)
	require.True(t, ok)
	assert.Equal(t, rev, task.RunID, "the older mkt task is skipped, not handed to the wrong code")
	_, ok = h.pollAs("revenue", TaskRun)
	assert.False(t, ok, "mkt stays queued for its own workers")

	task, ok = h.pollAs("marketing", TaskRun)
	require.True(t, ok)
	assert.Equal(t, mkt, task.RunID)
}

func TestStepsGoToWorkersWhoseBuildDefinesThem(t *testing.T) {
	h := newProjectsHarness(t)
	h.startRun("rev")
	task, _ := h.pollAs("revenue", TaskRun)
	require.NoError(t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: task.ID, BuildID: "revenue", Commands: seqs(stepCmd("extract"))}))

	_, ok := h.pollAs("marketing", TaskStep)
	assert.False(t, ok)
	a, ok := h.pollAs("revenue", TaskStep)
	require.True(t, ok)
	assert.Equal(t, "extract", a.Name)
}

func TestPollersWithoutABuildTakeAnything(t *testing.T) {
	h := newProjectsHarness(t)
	id := h.startRun("mkt")
	assert.Equal(t, id, h.poll(TaskRun).RunID)
}

func TestPollingWithAnUnknownBuildFails(t *testing.T) {
	h := newHarness(t)
	_, _, err := h.core.Poll(h.ctx, PollRequest{WorkerID: "w1", BuildID: "nope", Queues: []string{DefaultQueue}})
	assert.ErrorIs(t, err, ErrUnknownBuild)
}

func TestStartRunNeedsABuildThatDefinesIt(t *testing.T) {
	h := newHarness(t)
	_, err := h.core.StartRun(h.ctx, StartRunRequest{Tenant: "t", Name: "nowhere"})
	assert.ErrorIs(t, err, ErrUnknownPipeline)
	assert.ErrorContains(t, err, `no registered build defines run "nowhere"`)
}

func TestBuildRunsAreImmutable(t *testing.T) {
	h := newHarness(t)
	steps := map[string]string{"extract": "v1"}
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "b1", Pipelines: []string{"rev", "rev"}, Steps: steps}))
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "b1", Pipelines: []string{"rev"}, Steps: steps}), "the same build again")
	err := h.core.RegisterBuild(h.ctx, BuildRequest{ID: "b1", Pipelines: []string{"rev", "other"}, Steps: steps})
	assert.ErrorContains(t, err, "already registered with other pipelines")
	assert.ErrorIs(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "b2", Pipelines: []string{""}}), ErrInvalid)
}

func TestABuildRecordedWithoutRunsGetsThem(t *testing.T) {
	h := newHarness(t)
	steps := map[string]string{"extract": "v1"}
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "old", Steps: steps}))
	h.startRun("x")
	task, ok := h.pollAs("old", TaskRun)
	require.True(t, ok, "a build without recorded runs takes any run task")
	require.NoError(t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: task.ID, BuildID: "old", Commands: seqs(stepCmd("extract"))}))

	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "old", Pipelines: []string{"rev"}, Steps: steps}))
	h.startRun("x")
	_, ok = h.pollAs("old", TaskRun)
	assert.False(t, ok, "now it defines rev only")
}

func TestBuildRunsSurviveRestart(t *testing.T) {
	h := newProjectsHarness(t)
	h.restart()
	mkt := h.startRun("mkt")
	h.startRun("rev")
	task, ok := h.pollAs("marketing", TaskRun)
	require.True(t, ok)
	assert.Equal(t, mkt, task.RunID)
	_, ok = h.pollAs("marketing", TaskRun)
	assert.False(t, ok)
}

// Two builds define a step of the same name with different code (two
// projects, or hand-run workers): each run's step goes only to builds that
// run its code, so neither's code runs under the other's fingerprint.
func TestStepsGoOnlyToBuildsWithTheSameCode(t *testing.T) {
	h := newHarness(t)
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "sql", Pipelines: []string{"sql_daily"}, Steps: map[string]string{"revenue": "s1"}}))
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "example", Pipelines: []string{"daily"}, Steps: map[string]string{"revenue": "e1"}}))
	schedule := func(pipeline, build string) string {
		t.Helper()
		id := h.startRun(pipeline)
		task, ok := h.pollAs(build, TaskRun)
		require.True(t, ok)
		require.Equal(t, id, task.RunID)
		require.NoError(t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: task.ID, BuildID: build, Commands: seqs(stepCmd("revenue"))}))
		return id
	}
	sqlRun := schedule("sql_daily", "sql")

	_, ok := h.pollAs("example", TaskStep)
	assert.False(t, ok, "example's revenue is other code")
	ws, err := h.core.Waiting(h.ctx, []string{sqlRun})
	require.NoError(t, err)
	assert.Equal(t, WaitNoBuild, ws[sqlRun].Reason)
	assert.Equal(t, []string{"example"}, ws[sqlRun].Builds)

	exampleRun := schedule("daily", "example")
	h.restart() // the step's code version comes back from its fingerprint inputs

	task, ok := h.pollAs("example", TaskStep)
	require.True(t, ok)
	assert.Equal(t, exampleRun, task.RunID, "it skips sql's older step and takes its own")
	_, ok = h.pollAs("example", TaskStep)
	assert.False(t, ok)

	// Another build with the same code for the step takes it too.
	require.NoError(t, h.core.RegisterBuild(h.ctx, BuildRequest{ID: "sql-copy", Pipelines: []string{"other"}, Steps: map[string]string{"revenue": "s1"}}))
	task, ok = h.pollAs("sql-copy", TaskStep)
	require.True(t, ok)
	assert.Equal(t, sqlRun, task.RunID)
}

// A deploy that changes a step's code: the new version takes the steps the
// old one scheduled, since the old version's workers stop; another
// project's build with a step of the same name does not.
func TestANewVersionTakesTheStepsTheOldOneScheduled(t *testing.T) {
	h := newHarness(t)
	_, err := h.core.Deploy(h.ctx, deployReq("revenue", "b1", "weekly"))
	require.NoError(t, err)
	_, err = h.core.Deploy(h.ctx, deployReq("marketing", "m1", "campaigns"))
	require.NoError(t, err)
	h.startRun("weekly")
	task, ok := h.pollAs("b1", TaskRun)
	require.True(t, ok)
	require.NoError(t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: task.ID, BuildID: "b1", Commands: seqs(stepCmd("load"))}))

	_, err = h.core.Deploy(h.ctx, deployReq("revenue", "b2", "weekly")) // load's code is now "b2"
	require.NoError(t, err)
	_, ok = h.pollAs("m1", TaskStep)
	assert.False(t, ok, "marketing's load is other code")
	task, ok = h.pollAs("b2", TaskStep)
	require.True(t, ok)
	assert.Equal(t, "load", task.Name)
}

// When the new version takes a step the old one fingerprinted, the step
// takes the new code's fingerprint: what it makes is reused as the new
// code's, never the old's. A step that waited on it for the old code runs
// itself.
func TestATakenOverStepGetsTheNewCodesFingerprint(t *testing.T) {
	h := newHarness(t)
	load := Command{Kind: CommandStep, Name: "load", Args: json.RawMessage(`{"day":"2026-10-24"}`), Memo: "fingerprint"}
	schedule := func(build string) string {
		t.Helper()
		id := h.startRun("weekly")
		for { // finished steps queue their runs' replays first: they replay the same
			task, ok := h.pollAs(build, TaskRun)
			require.True(t, ok)
			require.NoError(t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: task.ID, BuildID: build, Commands: seqs(load)}))
			if task.RunID == id {
				return id
			}
		}
	}
	_, err := h.core.Deploy(h.ctx, deployReq("revenue", "b1", "weekly"))
	require.NoError(t, err)
	first := schedule("b1")
	second := schedule("b1") // the same fingerprint: it waits for first's
	old := h.stepAt(first, 1).Fingerprint
	require.NotEmpty(t, old)
	require.Equal(t, state.StepWaiting, h.stepAt(second, 1).Status)

	_, err = h.core.Deploy(h.ctx, deployReq("revenue", "b2", "weekly")) // load's code is now "b2"
	require.NoError(t, err)
	task, ok := h.pollAs("b2", TaskStep)
	require.True(t, ok)
	require.Equal(t, first, task.RunID)
	taken := h.stepAt(first, 1)
	assert.NotEqual(t, old, taken.Fingerprint)
	assert.Contains(t, string(taken.FPInputs), `"code_version":"b2"`)
	assert.Equal(t, "code changed (b1 → b2)", taken.RunReason)

	waited := h.stepAt(second, 1)
	assert.Equal(t, state.StepScheduled, waited.Status, "it waited for b1's code, which no longer runs")
	assert.Contains(t, waited.RunReason, "runs other code since a deploy")
	task2, ok := h.pollAs("b2", TaskStep)
	require.True(t, ok)
	assert.Equal(t, second, task2.RunID)
	assert.Equal(t, taken.Fingerprint, h.stepAt(second, 1).Fingerprint)
	require.NoError(t, h.core.CompleteStep(h.ctx, StepResult{AttemptID: task.ID, Status: state.AttemptSucceeded, Result: json.RawMessage(`1`)}))
	require.NoError(t, h.core.CompleteStep(h.ctx, StepResult{AttemptID: task2.ID, Status: state.AttemptSucceeded, Result: json.RawMessage(`1`)}))

	// A run the new version schedules reuses it: the same code, the same fingerprint.
	third := schedule("b2")
	reused := h.stepAt(third, 1)
	assert.Equal(t, taken.Fingerprint, reused.Fingerprint)
	assert.True(t, reused.Reused)

	evs, err := h.store.RunEvents(h.ctx, first)
	require.NoError(t, err)
	var told []string
	for _, e := range history.Tell(evs, history.Lookup{}) {
		told = append(told, e.Text)
	}
	assert.Contains(t, told, "started on b2-1, with the deployed code (b1 → b2): the version that scheduled it is gone")
}
