"use client";

import { ArrowDown, ArrowUp, Plus, TrashBin } from "@gravity-ui/icons";
import { Button, Input, TextField } from "@heroui/react";
import { MAX_TITLE_LENGTH } from "@/domain/events/rules";
import { IconAction } from "../../_components/icon-action";

export interface OptionRow {
  /** Stable across removals and moves, so a row keeps its own text and focus. */
  id: number;
  value: string;
  /** Only rows the admin just added take focus, not the first one on a phone. */
  autoFocus?: boolean;
}

let nextRowId = 0;

export function newRow(value = "", autoFocus = false): OptionRow {
  nextRowId += 1;
  return { id: nextRowId, value, autoFocus };
}

/**
 * The editable list behind the wizard's Variation and Price Range steps. A filled row rests as plain text on
 * the card, and only a row still waiting for its title looks like a field, so the list reads as a list.
 */
export function OptionRows({
  rows,
  onChange,
  max,
  rowLabel,
  addLabel,
  placeholders,
  ordered = false,
}: {
  rows: OptionRow[];
  onChange: (rows: OptionRow[]) => void;
  max: number;
  rowLabel: string;
  addLabel: string;
  placeholders: string[];
  /** Price Ranges: the list's order is what "lowest" means, so rows can move. */
  ordered?: boolean;
}) {
  const atLimit = rows.length >= max;
  const onlyOne = rows.length === 1;
  const reachedLength = rows.some((row) => row.value.length >= MAX_TITLE_LENGTH);

  function update(id: number, value: string) {
    onChange(rows.map((row) => (row.id === id ? { ...row, value } : row)));
  }

  function move(index: number, by: -1 | 1) {
    const next = [...rows];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onChange(next);
  }

  function add() {
    onChange([...rows, newRow("", true)]);
  }

  return (
    <div className="flex flex-col gap-1">
      <ul className="divide-separator flex flex-col divide-y">
        {rows.map((row, index) => {
          const isLast = index === rows.length - 1;
          return (
            <li className="flex items-center gap-0.5 py-1 first:pt-0" key={row.id}>
              <TextField
                aria-label={`${rowLabel} ${index + 1}`}
                autoFocus={row.autoFocus}
                className="min-w-0 flex-1"
                fullWidth
                onChange={(value) => update(row.id, value)}
                value={row.value}
                variant="secondary"
              >
                <Input
                  className={`max-[399px]:px-2 ${row.value ? "not-focus:bg-transparent not-focus:shadow-none" : ""}`}
                  maxLength={MAX_TITLE_LENGTH}
                  onKeyDown={(event) => {
                    // Enter on a filled last row starts the next one; on an empty one, it moves on.
                    if (event.key === "Enter" && isLast && row.value.trim() && !atLimit) {
                      event.preventDefault();
                      add();
                    }
                  }}
                  placeholder={placeholders[index] ?? ""}
                />
              </TextField>
              {!onlyOne && (
                <>
                  {ordered && (
                    <>
                      <IconAction isDisabled={index === 0} label="Subir" onPress={() => move(index, -1)}>
                        <ArrowUp />
                      </IconAction>
                      <IconAction isDisabled={isLast} label="Descer" onPress={() => move(index, 1)}>
                        <ArrowDown />
                      </IconAction>
                    </>
                  )}
                  <IconAction label="Remover" onPress={() => onChange(rows.filter((other) => other.id !== row.id))}>
                    <TrashBin />
                  </IconAction>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {reachedLength && <p className="text-muted px-3 text-xs">Cada título tem até {MAX_TITLE_LENGTH} caracteres.</p>}
      {atLimit ? (
        <p className="text-muted flex min-h-10 items-center px-3 text-sm tabular-nums">Limite de {max} atingido.</p>
      ) : (
        <Button className="text-muted self-start" onPress={add} variant="ghost">
          <Plus />
          {addLabel}
        </Button>
      )}
    </div>
  );
}
