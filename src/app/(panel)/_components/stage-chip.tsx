import { Envelope, Gift, ListCheck, Pencil } from "@gravity-ui/icons";
import { Chip } from "@heroui/react";
import { STAGE_COLOR, STAGE_LABEL, type Stage } from "@/domain/stage";

const STAGE_ICON: Record<Stage, React.ComponentType<{ className?: string }>> = {
  draft: Pencil,
  collecting: Envelope,
  closed: ListCheck,
  drawn: Gift,
};

export function StageChip({ stage }: { stage: Stage }) {
  const Icon = STAGE_ICON[stage];
  return (
    <Chip color={STAGE_COLOR[stage]} size="sm" variant="soft">
      <Icon className="size-3" />
      <Chip.Label>{STAGE_LABEL[stage]}</Chip.Label>
    </Chip>
  );
}
