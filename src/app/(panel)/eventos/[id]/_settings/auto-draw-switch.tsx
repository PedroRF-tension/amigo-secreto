"use client";

import { Switch } from "@heroui/react";
import { useId } from "react";

/** The switch at the end of its row, and one line saying what it does or why it can't be touched right now. */
export function AutoDrawSwitch({
  isSelected,
  isDisabled,
  onChange,
  hint,
}: {
  isSelected: boolean;
  isDisabled: boolean;
  onChange: (value: boolean) => void;
  hint: string;
}) {
  const hintId = useId();
  return (
    <div className="flex flex-col">
      <Switch aria-describedby={hintId} className="w-full" isDisabled={isDisabled} isSelected={isSelected} onChange={onChange}>
        <Switch.Content className="min-h-10 w-full justify-between">
          Sorteio automático
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
      </Switch>
      {/* Outside the switch, so a disabled switch's dimming doesn't dim its reason. */}
      <p className="text-muted -mt-1 text-xs" id={hintId}>
        {hint}
      </p>
    </div>
  );
}
