"use client";

import { Stepper } from "@heroui-pro/react";
import { STAGE_SHORT_LABEL, STAGES, stageIndex, type Stage } from "@/domain/stage";

/** Where the Event is in its lifecycle. The last stage shows as complete, not in progress. */
export function StageHeader({ stage }: { stage: Stage }) {
  const current = stage === "drawn" ? STAGES.length : stageIndex(stage);
  return (
    <Stepper aria-label="Etapa do evento" currentStep={current} size="sm">
      {STAGES.map((s) => (
        <Stepper.Step key={s}>
          <Stepper.Indicator />
          <Stepper.Content>
            <Stepper.Title className="text-xs sm:text-sm">{STAGE_SHORT_LABEL[s]}</Stepper.Title>
          </Stepper.Content>
          <Stepper.Separator />
        </Stepper.Step>
      ))}
    </Stepper>
  );
}
