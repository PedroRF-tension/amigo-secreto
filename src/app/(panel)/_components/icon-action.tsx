"use client";

import { Button, Tooltip } from "@heroui/react";

/**
 * A row's quiet action: an icon, no box, muted until it's the thing being pressed. `label` is its full
 * accessible name, such as "Remover Amigo Secreto"; the tooltip can stay shorter, because the row gives the rest.
 */
export function IconAction({
  label,
  tooltip = label,
  onPress,
  isDisabled,
  children,
}: {
  label: string;
  tooltip?: string;
  onPress: () => void;
  isDisabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <Button aria-label={label} className="text-muted" isDisabled={isDisabled} isIconOnly onPress={onPress} variant="ghost">
        {children}
      </Button>
      <Tooltip.Content>{tooltip}</Tooltip.Content>
    </Tooltip>
  );
}
