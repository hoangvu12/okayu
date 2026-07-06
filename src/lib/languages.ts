/** Curated list of common target languages. `code` is appended to filenames. */
export interface Language {
  code: string;
  name: string;
}

export const LANGUAGES: Language[] = [
  { code: "en", name: "English" },
  { code: "vi", name: "Vietnamese" },
  { code: "zh", name: "Chinese (Simplified)" },
  { code: "zh-TW", name: "Chinese (Traditional)" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "pt", name: "Portuguese" },
  { code: "ru", name: "Russian" },
  { code: "it", name: "Italian" },
  { code: "id", name: "Indonesian" },
  { code: "th", name: "Thai" },
  { code: "ar", name: "Arabic" },
  { code: "hi", name: "Hindi" },
  { code: "tr", name: "Turkish" },
  { code: "pl", name: "Polish" },
  { code: "nl", name: "Dutch" },
  { code: "uk", name: "Ukrainian" },
];

export function langName(code: string): string {
  return LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

// Target languages written in Latin script. For these, a JP anime .ass needs
// its CJK styling fonts swapped for a font that covers Latin/Vietnamese glyphs,
// otherwise diacritics render as tofu. CJK/Cyrillic/etc. targets keep their
// original styling (their own fonts, or a different fix, would be needed).
const LATIN_SCRIPT = new Set([
  "en",
  "vi",
  "es",
  "fr",
  "de",
  "pt",
  "it",
  "id",
  "pl",
  "nl",
  "tr",
]);

export function isLatinScript(code: string): boolean {
  return LATIN_SCRIPT.has(code);
}
