import { and, eq } from "drizzle-orm";
import { schema } from "@/db";
import { lockEvent, safeTransaction } from "./events/lock";
import { cleanText } from "./events/rules";
import { nameForResult } from "./people/display-name";

const { events, people, priceRanges, variations } = schema;

type Failure<Code extends string> = { ok: false; code: Code };

export type PersonOverrideResult = { ok: true } | Failure<"not_found" | "wrong_stage" | "name_required">;
export type WinnerOverrideResult = { ok: true } | Failure<"not_found" | "wrong_stage">;

export type WinnerKind = "variation" | "priceRange";

/** Presets are allowed while collecting, since an auto-draw honors them. The draw freezes everything. */
function canOverride(stage: (typeof schema.eventStage.enumValues)[number]): boolean {
  return stage === "collecting" || stage === "closed";
}

/**
 * Beats the person's Answer, whose votes stay stored: the Tally filters them, so undoing restores them.
 * Including someone with no name fit for a Result needs a typed one, since whoever draws them receives it.
 */
export async function setPersonOverride(
  eventId: string,
  personId: string,
  override: "include" | "exclude" | null,
  { name }: { name?: string } = {},
): Promise<PersonOverrideResult> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, code: "not_found" };
    if (!canOverride(event.stage)) return { ok: false, code: "wrong_stage" };

    const [person] = await tx
      .select()
      .from(people)
      .where(and(eq(people.id, personId), eq(people.eventId, eventId)));
    if (!person) return { ok: false, code: "not_found" };

    const typedName = cleanText(name ?? "") || null;
    const missingName = override === "include" && nameForResult(person) === null;
    if (missingName && !typedName) return { ok: false, code: "name_required" };

    await tx
      .update(people)
      .set({ override, ...(missingName ? { nameOverride: typedName } : {}) })
      .where(eq(people.id, personId));
    return { ok: true };
  });
}

/** The admin's pick of a winner, stored apart from the Tally so it survives a reopen. Null clears it. */
export async function setWinnerOverride(
  eventId: string,
  kind: WinnerKind,
  optionId: string | null,
): Promise<WinnerOverrideResult> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, code: "not_found" };
    if (!canOverride(event.stage)) return { ok: false, code: "wrong_stage" };

    if (optionId !== null) {
      const options = kind === "variation" ? variations : priceRanges;
      const [option] = await tx
        .select({ id: options.id })
        .from(options)
        .where(and(eq(options.id, optionId), eq(options.eventId, eventId)));
      if (!option) return { ok: false, code: "not_found" };
    }

    await tx
      .update(events)
      .set({
        ...(kind === "variation" ? { variationOverrideId: optionId } : { priceRangeOverrideId: optionId }),
        updatedAt: new Date(),
      })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}
