/**
 * The rules the panel may know before a chain changes. Counts only, never pairs, so pages can import this
 * and not the chain itself (docs/adr/0004, 0006).
 */

export const MIN_PEOPLE_IN_CHAIN = 2;

/**
 * How many latecomers need a volunteer: those beyond the number of absent people. Counts only, so asking
 * for a volunteer says nothing about the chain.
 */
export function extraLatecomers(absent: number, joining: number, staying: number): number {
  return staying === 0 ? 0 : Math.max(joining - absent, 0);
}
