/** Names a block of the page, with an optional count and at most one quiet action at the far end. */
export function SectionHeader({
  title,
  count,
  description,
  action,
  as: Heading = "h2",
}: {
  title: string;
  count?: number;
  description?: React.ReactNode;
  action?: React.ReactNode;
  as?: "h2" | "h3";
}) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3">
      <div className="min-w-0">
        <Heading className="text-sm font-semibold">
          {title}
          {count !== undefined && <span className="text-muted ml-1.5 font-normal tabular-nums">{count}</span>}
        </Heading>
        {description && <p className="text-muted mt-0.5 text-sm">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
