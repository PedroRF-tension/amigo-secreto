export interface NormalizedPhone {
  /** What we send to: E.164 digits, keeping the 9th digit as it was typed. */
  phone: string;
  /** 55 + area code + last 8 digits, so a number with and without the 9th digit is one person. */
  phoneKey: string;
}

const AREA_CODES = new Set(
  (
    "11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 " +
    "51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 " +
    "93 94 95 96 97 98 99"
  ).split(" "),
);

/** Without the country code: area code, then 8 digits, or 9 starting with the mobile 9. */
function brazilian(national: string): NormalizedPhone | null {
  const match = /^(\d{2})(9\d{8}|[2-9]\d{7})$/.exec(national);
  if (!match || !AREA_CODES.has(match[1])) return null;
  return { phone: `55${national}`, phoneKey: `55${match[1]}${national.slice(-8)}` };
}

function foreign(digits: string): NormalizedPhone | null {
  return /^[1-9]\d{7,14}$/.test(digits) ? { phone: digits, phoneKey: digits } : null;
}

/** Reads a number in any common format, assuming +55 unless it starts with + or 00. */
export function normalizePhone(raw: string): NormalizedPhone | null {
  const text = raw.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
  const digits = text.replace(/\D/g, "");

  const international = text.startsWith("+") ? digits : digits.startsWith("00") ? digits.slice(2) : null;
  if (international !== null) {
    return international.startsWith("55")
      ? brazilian(international.slice(2).replace(/^0/, ""))
      : foreign(international);
  }

  if (digits.startsWith("0")) {
    const rest = digits.slice(1);
    // 0 + carrier code + area code + number: the long-distance dialing people still save contacts with.
    return brazilian(rest.length >= 12 ? rest.slice(2) : rest);
  }

  // Length tells the country code apart from area code 55: with the country code there are 12 or 13 digits.
  return brazilian(/^55\d{10,11}$/.test(digits) ? digits.slice(2) : digits);
}
