import { getJimakuApiKey } from "./credentials.server";

/**
 * Server-side jimaku.cc client. The API key lives on the server (`.env` locally,
 * a bound secret on Workers) and is attached here — it NEVER reaches the browser.
 * The UI talks only to our own /api/jimaku/* routes, which proxy to jimaku.
 *
 * jimaku.cc is the community source for Japanese anime subtitles — a natural
 * companion to Okayu, which translates them. See https://jimaku.cc/api/docs.
 */

const API_BASE = "https://jimaku.cc/api";
// Downloads are public URLs under this origin; we still proxy them (to dodge
// cross-origin fetch from the browser) and validate the host to avoid SSRF.
const DOWNLOAD_ORIGIN = "https://jimaku.cc";

/** A single anime/media entry in the jimaku catalogue. */
export interface JimakuEntry {
  id: number;
  name: string;
  englishName?: string;
  japaneseName?: string;
  anilistId?: number;
  flags: {
    anime: boolean;
    movie: boolean;
    adult: boolean;
    unverified: boolean;
  };
  notes?: string;
}

/** One downloadable subtitle file attached to an entry. */
export interface JimakuFile {
  url: string;
  name: string;
  size: number;
  lastModified: string;
}

// Raw shapes from the API (snake_case); we map to the camelCase shapes above.
interface RawEntry {
  id: number;
  name: string;
  english_name?: string;
  japanese_name?: string;
  anilist_id?: number;
  notes?: string;
  flags?: Partial<JimakuEntry["flags"]>;
}
interface RawFile {
  url: string;
  name: string;
  size: number;
  last_modified: string;
}

async function jimakuGet(path: string): Promise<unknown> {
  const key = await getJimakuApiKey();
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: key },
  });
  if (!res.ok) {
    // jimaku returns { error, code } on failures; surface the message if present.
    const body = (await res.json().catch(() => null)) as
      | { error?: string }
      | null;
    throw new Error(body?.error || `jimaku request failed (${res.status})`);
  }
  return res.json();
}

function mapEntry(e: RawEntry): JimakuEntry {
  return {
    id: e.id,
    name: e.name,
    englishName: e.english_name,
    japaneseName: e.japanese_name,
    anilistId: e.anilist_id,
    notes: e.notes,
    flags: {
      anime: Boolean(e.flags?.anime),
      movie: Boolean(e.flags?.movie),
      adult: Boolean(e.flags?.adult),
      unverified: Boolean(e.flags?.unverified),
    },
  };
}

/** Search the catalogue by free-text name (English, romaji, or Japanese). */
export async function searchEntries(query: string): Promise<JimakuEntry[]> {
  const data = (await jimakuGet(
    `/entries/search?query=${encodeURIComponent(query)}`,
  )) as RawEntry[];
  return Array.isArray(data) ? data.map(mapEntry) : [];
}

/** List the subtitle files attached to an entry. */
export async function listFiles(entryId: number): Promise<JimakuFile[]> {
  const data = (await jimakuGet(`/entries/${entryId}/files`)) as RawFile[];
  return Array.isArray(data)
    ? data.map((f) => ({
        url: f.url,
        name: f.name,
        size: f.size,
        lastModified: f.last_modified,
      }))
    : [];
}

/**
 * Fetch the text of a subtitle file by its jimaku download URL. Validates the
 * URL points at jimaku's own download origin before fetching (SSRF guard), so
 * this proxy can't be pointed at arbitrary hosts.
 */
export async function downloadFile(url: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid download URL.");
  }
  if (parsed.origin !== DOWNLOAD_ORIGIN || !parsed.pathname.includes("/download/")) {
    throw new Error("Refusing to fetch a non-jimaku URL.");
  }
  const res = await fetch(parsed.toString());
  if (!res.ok) {
    throw new Error(`Download failed (${res.status})`);
  }
  return res.text();
}
