export interface NameSources {
  nameOverride: string | null;
  fullName: string | null;
  panelName: string | null;
  phone: string;
}

/**
 * The name another person may receive on a Result: a correction or the person's own answer. A panel name
 * is the admin's private label, maybe a nickname, so it never counts.
 */
export function nameForResult(person: Pick<NameSources, "nameOverride" | "fullName">): string | null {
  return person.nameOverride ?? person.fullName;
}

/** A correction beats the person's own answer, which beats the name typed when adding them. */
export function knownName(person: Omit<NameSources, "phone">): string | null {
  return nameForResult(person) ?? person.panelName;
}

export function displayName(person: NameSources): string {
  return knownName(person) ?? formatPhone(person.phone);
}

/** 5548999990001 → +55 48 99999-0001. Anything else stays as it is. */
export function formatPhone(phone: string): string {
  const match = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  return match ? `+55 ${match[1]} ${match[2]}-${match[3]}` : `+${phone}`;
}
