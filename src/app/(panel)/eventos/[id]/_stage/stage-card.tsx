import { Card, ProgressBar } from "@heroui/react";
import type { Stage } from "@/domain/stage";
import { StageHeader } from "../_components/stage-header";

/**
 * The first thing on an Event: where it is, how far along, and the one thing to do next. Every stage fills the
 * same frame with its own words, so what changes between stages is the content's weight and not the layout.
 */
export function StageCard({
  stage,
  title,
  description,
  children,
  actions,
}: {
  stage: Stage;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <Card className="gap-5 p-5">
      <StageHeader stage={stage} />
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-[1.375rem] leading-snug font-semibold text-balance tabular-nums">{title}</h2>
        {description && <p className="text-muted text-sm">{description}</p>}
      </div>
      {children}
      {actions && <div className="flex flex-col gap-2">{actions}</div>}
    </Card>
  );
}

/** One measure of how far along the stage is. The headline and counts around it carry the numbers. */
export function StageMeter({ label, value, total }: { label: string; value: number; total: number }) {
  return (
    <ProgressBar aria-label={label} className="gap-0" maxValue={Math.max(total, 1)} size="sm" value={value}>
      <ProgressBar.Track>
        <ProgressBar.Fill />
      </ProgressBar.Track>
    </ProgressBar>
  );
}

/** The decisions a stage rests on, such as the winning Variation, as label and value. */
export function StageFacts({ facts }: { facts: { label: string; value: string }[] }) {
  return (
    <dl className="flex flex-col gap-1.5 text-sm">
      {facts.map((fact) => (
        <div className="flex items-baseline justify-between gap-4" key={fact.label}>
          <dt className="text-muted shrink-0">{fact.label}</dt>
          <dd className="min-w-0 text-right font-medium break-words">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}
