import { CircleCheck } from "@gravity-ui/icons";
import { Button, Card } from "@heroui/react";
import { SectionHeader } from "../../../_components/section-header";

/** One block of the Ajustes tab: its name, an optional line saying why it's locked, and a single surface. */
export function SettingsSection({
  title,
  count,
  note,
  flush = false,
  children,
}: {
  title: string;
  count?: number;
  note?: React.ReactNode;
  /** For lists, whose rows run edge to edge and own their padding. */
  flush?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <SectionHeader count={count} description={note} title={title} />
      <Card className={flush ? "gap-0 p-0" : "gap-4 p-4"}>{children}</Card>
    </section>
  );
}

/** Values that can't change anymore, read rather than shown as fields that seem broken. */
export function ReadOnlyFacts({ facts }: { facts: { label: string; value: string }[] }) {
  return (
    <dl className="divide-separator flex flex-col divide-y">
      {facts.map((fact) => (
        <div className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0" key={fact.label}>
          <dt className="text-muted text-sm">{fact.label}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The save button appears once there's something to save, and says so quietly once it's done. */
export function SaveRow({
  label = "Salvar",
  dirty,
  saved,
  pending,
}: {
  label?: string;
  dirty: boolean;
  saved: boolean;
  pending: boolean;
}) {
  if (dirty || pending) {
    return (
      <Button className="self-start" isPending={pending} type="submit" variant="outline">
        {label}
      </Button>
    );
  }
  if (!saved) return null;
  return (
    <p className="text-muted flex min-h-10 items-center gap-1.5 text-sm" role="status">
      <CircleCheck className="text-success size-4 shrink-0" />
      Salvo.
    </p>
  );
}
