import { normalizePhone, type NormalizedPhone } from "./phone";

export interface PastedPerson extends NormalizedPhone {
  name: string | null;
  /** As it was pasted, so the admin can recognize it if it's reported back. */
  line: string;
}

export interface ReportedLine {
  line: string;
  reason: string;
}

export interface ParsedPaste {
  people: PastedPerson[];
  invalid: ReportedLine[];
  duplicates: ReportedLine[];
}

export const MAX_PERSON_NAME_LENGTH = 80;

export const INVALID_NUMBER = "Número inválido";
export const NO_NUMBER = "Sem número";
export const ALREADY_LISTED = "Número repetido";

const PHONE_RUN = /[+(]?\d[\d\s().\-/]{6,}\d/gu;
const EDGE_PUNCTUATION = /^[\s\-–—:~.()<>"'[\]]+|[\s\-–—:~.()<>"'[\]]+$/gu;

function cleanLine(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/(?:https?:\/\/)?wa\.me\/|\btel:/giu, "")
    .trim();
}

function cleanName(raw: string): string {
  return raw.replace(/\s+/gu, " ").replace(EDGE_PUNCTUATION, "");
}

/** A run of digits may hold one number or several separated only by spaces. */
function readNumbers(run: string): NormalizedPhone[] | null {
  const whole = normalizePhone(run);
  if (whole) return [whole];

  const found: NormalizedPhone[] = [];
  let pending = "";
  for (const token of run.split(/\s+/u)) {
    pending = `${pending} ${token}`;
    const phone = normalizePhone(pending);
    if (phone) {
      found.push(phone);
      pending = "";
    }
  }
  return found.length > 0 && pending === "" ? found : null;
}

/** Cuts a line into numbers and the text around them, in the order they were written. */
function splitPieces(line: string): { text: string; isNumber: boolean }[] {
  return line.split(/[,;\t|]/u).flatMap((segment) => {
    const pieces: { text: string; isNumber: boolean }[] = [];
    let cursor = 0;
    for (const match of segment.matchAll(PHONE_RUN)) {
      pieces.push({ text: cleanName(segment.slice(cursor, match.index)), isNumber: false });
      pieces.push({ text: match[0].trim(), isNumber: true });
      cursor = match.index + match[0].length;
    }
    pieces.push({ text: cleanName(segment.slice(cursor)), isNumber: false });
    return pieces.filter((piece) => piece.text !== "");
  });
}

function joinNames(first: string | null, second: string): string {
  return first ? `${first} ${second}` : second;
}

function parseLine(line: string): { people: PastedPerson[]; invalid: ReportedLine[] } {
  const pieces = splitPieces(line);
  const namesFollowNumbers = pieces[0]?.isNumber ?? false;
  const people: PastedPerson[] = [];
  const problems: ReportedLine[] = [];
  let pendingName: string | null = null;

  for (const piece of pieces) {
    if (piece.isNumber) {
      const numbers = readNumbers(piece.text);
      if (!numbers) {
        problems.push({ line: piece.text, reason: INVALID_NUMBER });
        continue;
      }
      numbers.forEach((number, index) =>
        people.push({ ...number, name: index === 0 ? pendingName : null, line }),
      );
      pendingName = null;
    } else if (/\d/u.test(piece.text) && !/\p{L}/u.test(piece.text)) {
      problems.push({ line: piece.text, reason: INVALID_NUMBER });
    } else if (namesFollowNumbers && people.length > 0) {
      const last = people[people.length - 1];
      last.name = joinNames(last.name, piece.text);
    } else {
      pendingName = joinNames(pendingName, piece.text);
    }
  }
  if (pendingName) problems.push({ line: pendingName, reason: NO_NUMBER });

  for (const person of people) person.name = person.name?.slice(0, MAX_PERSON_NAME_LENGTH) ?? null;

  // With nothing usable, report the line as written rather than its pieces.
  if (people.length === 0 && problems.length > 0) return { people, invalid: [{ line, reason: problems[0].reason }] };
  return { people, invalid: problems };
}

/** Reads what the admin pasted. Nothing is dropped: every line ends up added or reported. */
export function parsePaste(text: string): ParsedPaste {
  const result: ParsedPaste = { people: [], invalid: [], duplicates: [] };
  const seen = new Set<string>();

  for (const raw of text.split(/\r?\n/u)) {
    const line = cleanLine(raw);
    if (!line) continue;
    const parsed = parseLine(line);
    result.invalid.push(...parsed.invalid);
    for (const person of parsed.people) {
      if (seen.has(person.phoneKey)) {
        result.duplicates.push({ line: person.line, reason: ALREADY_LISTED });
      } else {
        seen.add(person.phoneKey);
        result.people.push(person);
      }
    }
  }
  return result;
}
