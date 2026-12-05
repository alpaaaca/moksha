package core

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/alper/moksha/internal/blob"
	"github.com/alper/moksha/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// branchRun starts a run "x" on branch and answers its first replay with
// cmds, run by build.
func (h *harness) branchRun(branch, build string, cmds ...Command) string {
	h.t.Helper()
	res, err := h.core.StartRun(h.ctx, StartRunRequest{Tenant: "t", Name: "x", Branch: branch})
	require.NoError(h.t, err)
	t := h.poll(TaskRun)
	require.Equal(h.t, res.RunID, t.RunID)
	require.NoError(h.t, h.core.CompleteRunTask(h.ctx, RunTaskResult{TaskID: t.ID, BuildID: build, Commands: seqs(cmds...)}))
	return res.RunID
}

// latestOn is the dataset's latest data version as branch sees it, "" for none.
func (h *harness) latestOn(dataset, branch string) string {
	h.t.Helper()
	p, err := h.store.LatestDataVersion(h.ctx, "t", dataset, "", branch)
	if errors.Is(err, state.ErrNotFound) {
		return ""
	}
	require.NoError(h.t, err)
	return p.ID
}

// built runs a branch's extract step to the end and returns its one data version.
func (h *harness) built(b blob.Bucket, branch, build string) state.DataVersion {
	h.t.Helper()
	id := h.branchRun(branch, build, memoExtract())
	a := h.poll(TaskStep)
	assert.Equal(h.t, branch, a.Branch, "the step knows its branch")
	h.succeedWithOutput(b, a)
	h.waitStep(id, state.StepCompleted)
	h.cancelAll(TaskRun)
	ps := h.dataVersions(id)
	require.Len(h.t, ps, 1)
	return ps[0]
}

func TestValidBranch(t *testing.T) {
	for _, ok := range []string{"", "pr-123", "feature/fx-rates", "v1.2_rc", "7"} {
		assert.NoError(t, ValidBranch(ok), ok)
	}
	for _, bad := range []string{"main", "-x", "/x", ".x", "a b", "a:b", string(make([]byte, 101))} {
		assert.Error(t, ValidBranch(bad), bad)
	}
	h := newHarness(t)
	_, err := h.core.StartRun(h.ctx, StartRunRequest{Tenant: "t", Name: "x", Branch: "main"})
	assert.ErrorIs(t, err, ErrInvalid)
	assert.ErrorContains(t, err, "main is the branch with no name")
}

func TestABranchSeesMainUntilItBuildsItsOwn(t *testing.T) {
	h, b := newFlightHarness(t)
	h.build("b2", map[string]string{"extract": "v2"})

	onMain := h.built(b, "", "b1")
	assert.Empty(t, onMain.Branch)
	assert.Equal(t, onMain.ID, h.latestOn("raw", "pr-1"), "a branch sees main's")

	// The branch's run reads main's through latest_version.
	h.branchRun("pr-1", "b1", latest("raw", ""))
	got := answers(t, h.poll(TaskRun).EventLog)[1].DataVersion
	require.NotNil(t, got)
	assert.Equal(t, onMain.ID, got.ID)
	h.cancelAll(TaskRun)

	// New code on the branch builds the branch's own; main doesn't see it.
	onBranch := h.built(b, "pr-1", "b2")
	assert.Equal(t, "pr-1", onBranch.Branch)
	assert.Equal(t, onBranch.ID, h.latestOn("raw", "pr-1"))
	assert.Equal(t, onMain.ID, h.latestOn("raw", ""))
	assert.Equal(t, onMain.ID, h.latestOn("raw", "pr-2"), "nor do other branches")
	pr1 := "pr-1"
	branchRuns, err := h.store.ListRuns(h.ctx, state.RunFilter{Branch: &pr1})
	require.NoError(t, err)
	assert.Len(t, branchRuns, 2)
	for _, r := range branchRuns {
		assert.Equal(t, "pr-1", r.Branch)
	}
}

func TestMainReusingABranchsDataVersionMakesItMains(t *testing.T) {
	h, b := newFlightHarness(t)
	h.build("b2", map[string]string{"extract": "v2"})
	onMain := h.built(b, "", "b1")
	onBranch := h.built(b, "pr-1", "b2")

	// The branch merged: main runs the same code on the same inputs.
	id := h.branchRun("", "b2", memoExtract())
	got := h.waitStep(id, state.StepCompleted)
	assert.Equal(t, 0, got.Attempts, "reused, not run")
	assert.Equal(t, onBranch.ID, h.latestOn("raw", ""), "main's latest now")
	assert.NotEqual(t, onMain.ID, h.latestOn("raw", ""))
	assert.Empty(t, h.dataVersions(id), "nothing new was built")
	h.cancelAll(TaskRun)

	// A branch reusing main's makes it the branch's latest again.
	id = h.branchRun("pr-1", "b1", memoExtract())
	h.waitStep(id, state.StepCompleted)
	assert.Equal(t, onMain.ID, h.latestOn("raw", "pr-1"))
}

func TestChildrenAndContinuationsStayOnTheBranch(t *testing.T) {
	h := newHarness(t)
	res, err := h.core.StartRun(h.ctx, StartRunRequest{Tenant: "t", Name: "y", Branch: "pr-1"})
	require.NoError(t, err)
	h.replayRun(res.RunID, seqs(startChildCmd("x", `{"cursor":0}`, true)), nil)
	started, _ := h.childEvents(res.RunID)
	child := started[1].Run
	assert.Equal(t, "pr-1", h.run(child).Branch)

	cont := &RunOutcome{Status: state.RunContinued, Params: map[string]any{"cursor": 1}}
	h.replayRun(child, nil, cont)
	next := h.run(h.run(child).ContinuedAs)
	assert.Equal(t, "pr-1", next.Branch)

	evs, err := h.store.RunEvents(h.ctx, next.ID)
	require.NoError(t, err)
	var p runStartedPayload
	require.NoError(t, json.Unmarshal(evs[0].Payload, &p))
	assert.Equal(t, "pr-1", p.Branch, "the worker reads it from RunStarted")
}

func TestSubscriptionsStartRunsOnTheDataVersionsBranch(t *testing.T) {
	h, b := newSubscriptionHarness(t)
	h.subscribe(SubscriptionSpec{Pipeline: "y", Datasets: []string{"raw.orders"}, Debounce: time.Minute})

	onMain := h.commitDataVersion(b, "raw.orders")
	id, err := h.core.StartRun(h.ctx, StartRunRequest{Tenant: "t", Name: "x", Branch: "pr-1"})
	require.NoError(t, err)
	h.replayRun(id.RunID, seqs(output("extract", "raw.orders", "")), nil)
	a := h.poll(TaskStep)
	require.NoError(t, h.core.CompleteStep(h.ctx, StepResult{AttemptID: a.ID, Status: state.AttemptSucceeded,
		Output: writeOutput(t, b, a, map[string]string{"a.csv": "branch"})}))
	h.waitStep(id.RunID, state.StepCompleted)
	h.cancelAll(TaskRun)
	onBranch := h.dataVersions(id.RunID)[0].ID

	h.advance(time.Minute)
	got := h.started()
	require.Len(t, got, 2, "a batch per branch")
	byBranch := map[string][]string{}
	for _, s := range got {
		byBranch[h.run(s.RunID).Branch] = s.DataVersions
	}
	assert.Equal(t, map[string][]string{"": {onMain}, "pr-1": {onBranch}}, byBranch)
}
