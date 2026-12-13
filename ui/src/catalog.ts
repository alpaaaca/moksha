import { useApi } from "./api";
import { create } from "@bufbuild/protobuf";

import { RunRefSchema, type Dataset, type DataVersion, type Partition, type RunRef, type StaleDataVersion } from "./gen/moksha/v1/catalog_pb";
import { ms } from "./format";
import { usePoll } from "./hooks";

// A dataset's state, as the Data pages show it, worst first: a partition
// whose newest data version was invalidated (its latest is older, or gone),
// one whose latest is out of date, all up to date, or nothing built yet.
export const HEALTHS = ["invalid", "stale", "fresh", "empty"] as const;
export type Health = (typeof HEALTHS)[number];

export type PartitionState = {
  partition: string;
  // The latest committed data version, if one is left.
  latest?: DataVersion;
  versions: number;
  health: Health;
  // Why it is invalid or stale, in words.
  reasons: string[];
  // The run that would bring it up to date: the one that built what is
  // stale or invalid.
  run?: RunRef;
  invalid?: DataVersion;
};

export type DatasetState = {
  dataset: Dataset;
  health: Health;
  partitions: PartitionState[];
  // When its newest latest data version was committed (ms), if any.
  changed?: number;
};

// partitionStates works out each partition's state from what the catalog
// answers: its partitions with their latest, its invalid data versions, and
// what is stale. An invalid data version counts only when it is newer than
// the partition's latest: an older one was already rebuilt. One whose
// promote failed was never data, so it doesn't count.
export function partitionStates(parts: Partition[], invalid: DataVersion[], stale: StaleDataVersion[]): PartitionState[] {
  const byKey = new Map<string, PartitionState>();
  for (const p of parts) byKey.set(p.partition, { partition: p.partition, latest: p.latest, versions: p.dataVersions, health: "fresh", reasons: [] });
  for (const v of invalid) {
    if (v.state !== "invalid" || v.reason === "promote_failed") continue;
    const at = ms(v.createdAt) ?? 0;
    const s = byKey.get(v.partition) ?? { partition: v.partition, versions: 0, health: "fresh", reasons: [] };
    byKey.set(v.partition, s);
    if (s.latest && (ms(s.latest.createdAt) ?? 0) >= at) continue;
    if (s.invalid && (ms(s.invalid.createdAt) ?? 0) >= at) continue;
    s.invalid = v;
  }
  for (const s of byKey.values()) {
    if (s.invalid) {
      s.health = "invalid";
      s.reasons = [s.invalid.reason || "invalidated"];
      s.run = create(RunRefSchema, { id: s.invalid.runId });
    }
  }
  for (const st of stale) {
    const v = st.dataVersion;
    if (!v) continue;
    const s = byKey.get(v.partition);
    if (!s || s.health === "invalid") continue;
    s.health = "stale";
    s.reasons = st.reasons;
    s.run = st.run;
  }
  return [...byKey.values()].sort((a, b) => rank(a.health) - rank(b.health) || a.partition.localeCompare(b.partition));
}

// datasetState sums a dataset's partitions up: its worst one decides.
export function datasetState(dataset: Dataset, partitions: PartitionState[]): DatasetState {
  const health = partitions.length === 0 ? "empty" : partitions.reduce<Health>((h, p) => (rank(p.health) < rank(h) ? p.health : h), "fresh");
  const times = partitions.map((p) => ms(p.latest?.committedAt)).filter((t): t is number => t !== undefined);
  return { dataset, health, partitions, changed: times.length ? Math.max(...times) : undefined };
}

export function rank(h: Health): number {
  return HEALTHS.indexOf(h);
}

// partitionLabel is what to call a partition: unpartitioned datasets have one, "".
export function partitionLabel(p: string): string {
  return p === "" ? "whole dataset" : p;
}

// summary says in a few words how many partitions are in which state.
export function summary(s: DatasetState): string {
  if (s.health === "empty") return "nothing built yet";
  const n = (h: Health) => s.partitions.filter((p) => p.health === h).length;
  const parts = s.partitions.length;
  if (parts === 1 && s.partitions[0].partition === "") return s.partitions[0].reasons[0] ?? "up to date";
  const bad = [n("invalid") && `${n("invalid")} invalid`, n("stale") && `${n("stale")} stale`].filter(Boolean);
  return bad.length ? `${bad.join(", ")} of ${parts} partitions` : `${parts} partition${parts === 1 ? "" : "s"}, all up to date`;
}

// tally is how many of a partitioned dataset's partitions are in its state,
// "1/3"; nothing when it isn't partitioned, is fresh or has nothing yet.
export function tally(s: DatasetState): string {
  const parts = s.partitions.length;
  if ((s.health !== "invalid" && s.health !== "stale") || (parts === 1 && s.partitions[0].partition === "")) return "";
  return `${s.partitions.filter((p) => p.health === s.health).length}/${parts}`;
}

const LIMIT = 1000;

// useDatasetState loads one dataset's partitions and their state.
export function useDatasetState(dataset: Dataset | string, every: number) {
  const api = useApi();
  const name = typeof dataset === "string" ? dataset : dataset.name;
  return usePoll(
    async () => {
      const [parts, invalid, stale] = await Promise.all([
        api.catalog.listPartitions({ dataset: name, limit: LIMIT }),
        api.catalog.listDataVersions({ dataset: name, states: ["invalid"], limit: LIMIT }),
        api.catalog.listStale({ dataset: name }),
      ]);
      return partitionStates(parts.partitions, invalid.dataVersions, stale.stale);
    },
    [name],
    every,
  );
}

// useCatalog loads every dataset with its state, worst first.
export function useCatalog(every: number) {
  const api = useApi();
  return usePoll(
    async () => {
      const [{ datasets }, { stale }] = await Promise.all([api.catalog.listDatasets({}), api.catalog.listStale({})]);
      const states = await Promise.all(
        datasets.map(async (d) => {
          const [parts, invalid] = await Promise.all([
            api.catalog.listPartitions({ dataset: d.name, limit: LIMIT }),
            api.catalog.listDataVersions({ dataset: d.name, states: ["invalid"], limit: LIMIT }),
          ]);
          const mine = stale.filter((s) => s.dataVersion?.dataset === d.name);
          return datasetState(d, partitionStates(parts.partitions, invalid.dataVersions, mine));
        }),
      );
      return states.sort((a, b) => rank(a.health) - rank(b.health) || a.dataset.name.localeCompare(b.dataset.name));
    },
    [],
    every,
  );
}
