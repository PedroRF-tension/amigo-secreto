export interface Stat {
  label: string;
  value: number;
}

/** Counts that support a headline. Up to four across, even on the smallest phone. */
export function StatGrid({ stats, label }: { stats: Stat[]; label: string }) {
  return (
    <dl aria-label={label} className="grid auto-cols-fr grid-flow-col gap-2">
      {stats.map((stat) => (
        <div className="flex min-w-0 flex-col-reverse gap-0.5" key={stat.label}>
          <dt className="text-muted truncate text-xs">{stat.label}</dt>
          <dd className="text-lg leading-none font-semibold tabular-nums">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}
