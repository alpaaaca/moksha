import { create } from "@bufbuild/protobuf";

import { StepSchema } from "../gen/moksha/v1/run_pb";
import { PlannedStepSchema } from "../gen/moksha/v1/worker_pb";
import { layout, track, withRuns } from "./Dag";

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

test("planned steps draw with a run's: ran ones as they ran, the rest plain", () => {
  const planned = [
    create(PlannedStepSchema, { name: "a", dataset: "x.a" }),
    create(PlannedStepSchema, { name: "b", dataset: "x.b", after: ["a"] }),
    create(PlannedStepSchema, { name: "c", after: ["a", "b", "gone"] }),
  ];
  // The run ran b twice (a fan-out) and a step the plan doesn't know.
  const ran = [
    create(StepSchema, { seq: 7, name: "b", status: "completed", reused: true, after: [9] }),
    create(StepSchema, { seq: 4, name: "b", status: "failed" }),
    create(StepSchema, { seq: 8, name: "extra", status: "running", after: [4] }),
  ];
  const got = withRuns(planned, ran);
  expect(got.map((s) => [s.seq, s.name, s.status, s.after])).toEqual([
    [-1, "a", "", []],
    [4, "b", "failed", [-1]],
    [7, "b", "completed", [9, -1]],
    [-3, "c", "", [-1, 4, 7]],
    [8, "extra", "running", [4]],
  ]);
  expect(got[0].dataset).toBe("x.a");
  const { nodes } = layout(got);
  expect(nodes.map((n) => [n.name, n.col, n.steps.length])).toEqual([["a", 0, 1], ["b", 1, 2], ["c", 2, 1], ["extra", 2, 1]]);
});

test("columns don't depend on the order steps come in, and a loop in a plan is cut", () => {
  const { nodes } = layout([step(-2, "late", [5]), step(5, "early"), step(-3, "x", [-4]), step(-4, "y", [-3])]);
  expect(nodes.map((n) => [n.name, n.col])).toEqual([["late", 1], ["early", 0], ["x", 1], ["y", 0]]);
});

test("a line runs straight along a row, and bends with rounded corners between rows", () => {
  expect(track(10, 30, 270, 30, 230)).toBe("M10,30 H270");
  expect(track(10, 30, 270, 126, 230)).toBe("M10,30 H220 Q230,30 230,40 V116 Q230,126 240,126 H270");
  expect(track(10, 126, 270, 30, 230)).toBe("M10,126 H220 Q230,126 230,116 V40 Q230,30 240,30 H270");
});
