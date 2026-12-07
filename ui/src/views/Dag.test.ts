import { create } from "@bufbuild/protobuf";

import { StepSchema } from "../gen/moksha/v1/run_pb";
import { PlannedStepSchema } from "../gen/moksha/v1/worker_pb";
import { layout } from "./Dag";
import { withRuns } from "./Pipeline";

const step = (seq: number, name: string, after: number[] = []) => create(StepSchema, { seq, name, after });

test("columns follow what each step reads; a fan-out folds into one node", () => {
  // extract ×3 → combine ← lookup; report after combine.
  const { nodes, edges } = layout([
    step(1, "lookup"),
    step(2, "extract"),
    step(3, "extract"),
    step(4, "extract"),
    step(5, "combine", [1, 2, 3, 4]),
    step(6, "report", [5]),
  ]);
  expect(nodes.map((n) => [n.name, n.col, n.row, n.steps.length])).toEqual([
    ["lookup", 0, 0, 1],
    ["extract", 0, 1, 3],
    ["combine", 1, 0, 1],
    ["report", 2, 0, 1],
  ]);
  expect(edges.map(([a, b]) => `${a.name}>${b.name}`)).toEqual(["lookup>combine", "extract>combine", "combine>report"]);
});

test("a step reading only from outside the run starts a column", () => {
  const { nodes, edges } = layout([step(1, "a"), step(2, "b", [9])]);
  expect(nodes.map((n) => n.col)).toEqual([0, 0]);
  expect(edges).toEqual([]);
});

test("planned steps take how the latest run left each; the rest didn't run", () => {
  const planned = [
    create(PlannedStepSchema, { name: "a", dataset: "x.a" }),
    create(PlannedStepSchema, { name: "b", dataset: "x.b", after: ["a"] }),
    create(PlannedStepSchema, { name: "c", after: ["a", "b", "gone"] }),
  ];
  // The run built only b, twice (a retry of the run): the newest counts.
  const ran = [
    create(StepSchema, { seq: 4, name: "b", status: "failed", after: [9] }),
    create(StepSchema, { seq: 7, name: "b", status: "completed", reused: true, after: [9] }),
  ];
  const got = withRuns(planned, ran);
  expect(got.map((s) => [s.seq, s.name, s.status, s.reused, s.after])).toEqual([
    [1, "a", "", false, []],
    [2, "b", "completed", true, [1]],
    [3, "c", "", false, [1, 2]],
  ]);
  expect(got[0].dataset).toBe("x.a");
  const { nodes } = layout(got);
  expect(nodes.map((n) => [n.name, n.col])).toEqual([["a", 0], ["b", 1], ["c", 2]]);
});
