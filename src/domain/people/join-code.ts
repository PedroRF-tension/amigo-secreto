import { randomInt } from "node:crypto";

/** No I, L, O, 0 or 1, which people misread when a code is shown or typed. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const JOIN_CODE_LENGTH = 6;

export function generateJoinCode(): string {
  return Array.from({ length: JOIN_CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

const CODE_IN_TEXT = new RegExp(`#\\s*([A-Za-z0-9]{${JOIN_CODE_LENGTH}})(?![A-Za-z0-9])`, "u");

/** The code in a message someone sent to join, after its `#`. Null for any other message. */
export function parseJoinCode(text: string): string | null {
  const code = CODE_IN_TEXT.exec(text.normalize("NFKC"))?.[1]?.toUpperCase();
  return code && [...code].every((char) => ALPHABET.includes(char)) ? code : null;
}

/** What the Join link's button prefills in WhatsApp. The code is what matters; the rest is for the person. */
export function joinMessageText(eventName: string, code: string): string {
  return `Quero participar do amigo secreto ${eventName} #${code}`;
}

/** Opens a chat with our number and the join message typed in, waiting for the person to send it. */
export function whatsappJoinUrl(displayNumber: string, eventName: string, code: string): string {
  return `https://wa.me/${displayNumber}?text=${encodeURIComponent(joinMessageText(eventName, code))}`;
}
