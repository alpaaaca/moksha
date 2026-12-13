import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";

import { datasetState, partitionStates, summary } from "./catalog";
import { DatasetSchema, DataVersionSchema, PartitionSchema, StaleDataVersionSchema } from "./gen/moksha/v1/catalog_pb";

const dv = (id: string, partition: string, state: string, at: number, reason = "") =>
  create(DataVersionSchema, { id, dataset: "d", partition, state, reason, runId: `run-${id}`, createdAt: timestampFromMs(at), committedAt: timestampFromMs(at) });
const part = (v: ReturnType<typeof dv>) => create(PartitionSchema, { partition: v.partition, latest: v, dataVersions: 1 });

test("an invalid version counts only when newer than the partition's latest, and not a failed promote", () => {
  const a = dv("a", "p1", "committed", 2000);
  const got = partitionStates(
    [part(a)],
    [dv("old", "p1", "invalid", 1000, "bad"), dv("pf", "p1", "invalid", 3000, "promote_failed"), dv("gone", "p2", "invalid", 5000, "bad input")],
    [],
  );
  expect(got.map((p) => [p.partition, p.health, p.reasons])).toEqual([
    ["p2", "invalid", ["bad input"]],
    ["p1", "fresh", []],
  ]);
  expect(got[0].latest).toBeUndefined();
  expect(got[0].run?.id).toBe("run-gone");
});

test("stale partitions say why; invalid wins over stale; the worst partition decides", () => {
  const a = dv("a", "p1", "committed", 1000);
  const b = dv("b", "p2", "committed", 1000);
  const stale = [create(StaleDataVersionSchema, { dataVersion: a, reasons: ["code changed"] }), create(StaleDataVersionSchema, { dataVersion: b, reasons: ["input"] })];
  const parts = partitionStates([part(a), part(b)], [dv("x", "p2", "invalid", 4000, "oops")], stale);
  expect(parts.map((p) => p.health)).toEqual(["invalid", "stale"]);
  const s = datasetState(create(DatasetSchema, { name: "d" }), parts);
  expect(s.health).toBe("invalid");
  expect(summary(s)).toBe("1 invalid, 1 stale of 2 partitions");
  expect(datasetState(create(DatasetSchema, { name: "e" }), []).health).toBe("empty");
});

test("an unpartitioned dataset says its one partition's reason", () => {
  const a = dv("a", "", "committed", 1000);
  const s = datasetState(create(DatasetSchema, { name: "d" }), partitionStates([part(a)], [], [create(StaleDataVersionSchema, { dataVersion: a, reasons: ["input newer"] })]));
  expect(summary(s)).toBe("input newer");
  expect(summary(datasetState(create(DatasetSchema, { name: "d" }), partitionStates([part(a)], [], [])))).toBe("up to date");
});
