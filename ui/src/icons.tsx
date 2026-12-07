// Icons, 16 units square, drawn as lines in the current color.
const PATHS: Record<string, string> = {
  completed: "M3.5 8.5l3 3 6-7",
  failed: "M4.5 4.5l7 7M11.5 4.5l-7 7",
  cancelled: "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M4.2 11.8l7.6-7.6",
  retrying: "M13 8a5 5 0 1 1-1.6-3.7M13 2.8v3h-3",
  reused: "M3 8a5 5 0 1 0 1.6-3.7M3 2.8v3h3",
  waiting: "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M8 5v3.2l2.2 1.4",
  step: "M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9zM2.5 4.9L8 8l5.5-3.1M8 8v6.2",
  dataset:
    "M2.5 4c0-1.1 2.5-2 5.5-2s5.5.9 5.5 2v8c0 1.1-2.5 2-5.5 2s-5.5-.9-5.5-2zM2.5 4c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2",
  signals: "M3 13.5v-11M3 3h9.5l-2 3 2 3H3",
  loops: "M8 8C6.5 5.8 5.5 5 4.2 5a3 3 0 0 0 0 6C5.5 11 6.5 10.2 8 8s2.5-3 3.8-3a3 3 0 0 1 0 6C10.5 11 9.5 10.2 8 8",
  search: "M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9M10.3 10.3L13.5 13.5",
  pipelines: "M2.5 3.5h4v3h-4zM9.5 9.5h4v3h-4zM6.5 5h2a1.5 1.5 0 0 1 1.5 1.5v3",
  runs: "M2.5 8h2.5l1.5-4 3 8 1.5-4h2.5",
  workers: "M3 3h10v4H3zM3 9h10v4H3zM5.5 5h.01M5.5 11h.01",
  arrow: "M3 8h10M9.5 4.5L13 8l-3.5 3.5",
  chevron: "M6 3.5L10.5 8 6 12.5",
  "chevron-left": "M10 3.5L5.5 8 10 12.5",
  group: "M2 4.5h4l1.2 1.5H14v6.5H2z",
  back: "M13 8H3M6.5 4.5L3 8l3.5 3.5",
  saved: "M8 1.8l5 2v3.6c0 3.1-2.1 5.5-5 6.8-2.9-1.3-5-3.7-5-6.8V3.8zM5.6 8.1l1.7 1.7 3.2-3.4",
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  if (name === "running") {
    return (
      <svg className="spin" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
        <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.step} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Logo: moksha's mark, a ring let go of a dot.
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="logo">
      <defs>
        <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--run)" />
        </linearGradient>
      </defs>
      <path d="M15.5 6.2A7 7 0 1 0 17 10" fill="none" stroke="url(#logo-g)" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="16.6" cy="3.6" r="2" fill="var(--accent)" />
    </svg>
  );
}

// DbtMark: dbt's logo (from Simple Icons, CC0; the mark is dbt Labs'), in
// its orange, on a dbt project's models and tests in the steps graph.
export function DbtMark({ size = 16, title = "dbt" }: { size?: number; title?: string }) {
  return (
    <svg className="dbt-mark" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={title}>
      <path fill="#FF694B" d="M17.9004 9.3763a8.1488 8.1488 0 0 0-3.0421-3.1206l1.7708.8385a10.2874 10.2874 0 0 1 3.74 3.0007l3.234-5.9295a2.8546 2.8546 0 0 0-.0611-2.9604C22.7566.0371 21.2112-.3409 19.9754.3327l-5.8749 3.2101a4.3612 4.3612 0 0 1-4.1761 0L4.1769.408a2.8545 2.8545 0 0 0-2.9592.0632c-1.1673.7853-1.5452 2.33-.8723 3.5655L3.55 9.9106a4.3612 4.3612 0 0 1 0 4.1772l-3.1272 5.743a2.86 2.86 0 0 0 .085 2.9974c.794 1.1438 2.3225 1.5054 3.5448.8385l6.0581-3.3049a10.2877 10.2877 0 0 1-3.0051-3.7454l-.8374-1.7708a8.148 8.148 0 0 0 3.1206 3.0421l10.5832 5.779c1.2213.666 2.7481.3055 3.5426-.8363a2.8699 2.8699 0 0 0 .0796-3.0018L17.9004 9.3763zm3.3801-7.7351c.6022 0 1.0904.4882 1.0904 1.0904s-.4882 1.0904-1.0904 1.0904-1.0904-.4882-1.0904-1.0904.4882-1.0904 1.0904-1.0904zM2.7442 3.822c-.6022 0-1.0904-.4882-1.0904-1.0904s.4882-1.0904 1.0904-1.0904 1.0904.4882 1.0904 1.0904S3.3464 3.822 2.7442 3.822zm0 18.5363c-.6022 0-1.0904-.4882-1.0904-1.0904 0-.6022.4882-1.0904 1.0904-1.0904s1.0904.4882 1.0904 1.0904c0 .6022-.4882 1.0904-1.0904 1.0904zm10.3585-11.4489c-1.2008-.0035-2.177.9672-2.1805 2.1679a2.1738 2.1738 0 0 0 .7052 1.6091c-1.4872-.2091-2.5234-1.5843-2.3142-3.0716.2091-1.4872 1.5843-2.5234 3.0716-2.3142a2.7194 2.7194 0 0 1 2.3142 2.3142 2.1623 2.1623 0 0 0-1.5963-.7054zm8.1778 11.4489c-.6022 0-1.0904-.4882-1.0904-1.0904 0-.6022.4882-1.0904 1.0904-1.0904s1.0904.4882 1.0904 1.0904c0 .6022-.4882 1.0904-1.0904 1.0904z" />
    </svg>
  );
}
