/**
 * Browser-side wrappers for the /api/jimaku/* routes. These never touch the
 * jimaku API key — that lives on the server. They just call our own proxy
 * routes and return typed results for the search UI.
 */

export interface JimakuEntry {
  id: number;
  name: string;
  englishName?: string;
  japaneseName?: string;
  anilistId?: number;
  flags: { anime: boolean; movie: boolean; adult: boolean; unverified: boolean };
  notes?: string;
}

export interface JimakuFile {
  url: string;
  name: string;
  size: number;
  lastModified: string;
}

/**
 * Season number from an entry TITLE (e.g. "SPY×FAMILY Season 2",
 * "Spy Kyoushitsu 2nd season"). Used as the fallback season for files whose own
 * name carries no season token. Defaults to 1.
 */
export function seasonFromTitle(title: string): number {
  let m = title.match(/(\d{1,2})(?:st|nd|rd|th)\s*season/i);
  if (m) return Number(m[1]);
  m = title.match(/season\s*(\d{1,2})/i);
  if (m) return Number(m[1]);
  m = title.match(/(?:^|[\s._-])S(\d{1,2})(?![\dA-Za-z])/);
  if (m) return Number(m[1]);
  return 1;
}

// Season token embedded in a FILENAME (null when none is present), e.g.
// "... S2 - 07", "Season 2", "2nd Season", or a bare "SPY ROOM 2 - 01".
function seasonFromName(base: string): number | null {
  let m = base.match(/(\d{1,2})(?:st|nd|rd|th)\s*season/i);
  if (m) return Number(m[1]);
  m = base.match(/season\s*(\d{1,2})/i);
  if (m) return Number(m[1]);
  m = base.match(/[\s._-]S(\d{1,2})(?=[\s._-])/);
  if (m) return Number(m[1]);
  // "TITLE 2 - 01" — a lone number acting as a season prefix before the ep dash.
  m = base.match(/\s(\d{1,2})\s+-\s+\d/);
  if (m) return Number(m[1]);
  return null;
}

/**
 * Best-effort season + episode from a subtitle filename. jimaku files come from
 * many release groups with different conventions, so we try the reliable
 * patterns in order and stop at the first hit. Deliberately strict so junk like
 * `1080p`, `x264`, `[8bit]`, `AAC 2.0`, or a `(2022)` year never reads as an
 * episode. `fallbackSeason` (usually derived from the entry title) fills in when
 * the filename itself names no season. Returns `episode: null` when nothing
 * matches (e.g. a movie).
 */
export function parseEpisode(
  name: string,
  fallbackSeason = 1,
): { season: number; episode: number | null } {
  const base = name.replace(/\.(srt|vtt|ass|ssa)$/i, "");

  // SxxExx is the most explicit signal — it carries BOTH season and episode, so
  // we treat it as authoritative and return immediately.
  let m = base.match(/S(\d{1,2})E(\d{1,3})/i);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };

  // Otherwise detect the episode, trying patterns most-reliable first:
  let episode: number | null = null;
  if ((m = base.match(/第(\d{1,3})話/))) {
    // Japanese episode counter 第NN話.
    episode = Number(m[1]);
  } else if ((m = base.match(/\bEP?\.?\s*(\d{1,3})\b/i))) {
    // EP12 / Episode 12.
    episode = Number(m[1]);
  } else if ((m = base.match(/\[(\d{1,3})\]/))) {
    // [NN] — a bracket of digits only (so [1080p], [BDRip], [CHS, JPN] miss).
    episode = Number(m[1]);
  } else if ((m = base.match(/\s-\s*(\d{1,3})(?:v\d+)?(?=[\s.)]|$)/i))) {
    // " - NN" — needs a space before the dash, so "HDTV-720p" can't match;
    // tolerates a release version suffix like "- 01v2".
    episode = Number(m[1]);
  }

  // ...and the season from the filename, else the entry-title fallback.
  const season = seasonFromName(base) ?? fallbackSeason;
  return { season, episode };
}

// Order two (season, episode) pairs; nulls (no detectable episode) sort last.
function compareEp(
  a: { season: number; episode: number | null },
  b: { season: number; episode: number | null },
): number {
  if (a.episode == null && b.episode == null) return 0;
  if (a.episode == null) return 1;
  if (b.episode == null) return -1;
  return a.season * 1000 + a.episode - (b.season * 1000 + b.episode);
}

/**
 * Sort files by (season, episode) ascending so a series reads top-to-bottom;
 * ties (different release groups for the same episode) fall back to name so
 * they cluster together. Files with no detectable episode sink to the bottom.
 * `fallbackSeason` seeds the season for files that don't name one themselves.
 */
export function sortByEpisode(
  files: JimakuFile[],
  fallbackSeason = 1,
): JimakuFile[] {
  return [...files]
    .map((f) => ({ f, ep: parseEpisode(f.name, fallbackSeason) }))
    .sort((a, b) => compareEp(a.ep, b.ep) || a.f.name.localeCompare(b.f.name))
    .map((x) => x.f);
}

/**
 * Best-effort release group / source from a filename — the "team" that made the
 * subtitle. One episode usually has several (different fansub groups, or a
 * streaming rip), and picking one team for a whole season keeps the translation
 * style consistent. Tries: a leading `[Group]` tag, a streaming source name, a
 * trailing `-Group` before the extension, then a parenthetical source tag.
 * Falls back to "Other".
 */
export function detectTeam(name: string): string {
  // 1) Leading [Group] — unless the bracket is really a quality/format tag.
  let m = name.match(/^\s*\[([^\]]+)\]/);
  if (m) {
    const g = m[1].trim();
    if (!/^(?:\d|BDRip|Web|1080|720|Ma10p|x26|HEVC|AVC|FLAC)/i.test(g)) return g;
  }
  // 2) Streaming source.
  if (/netflix/i.test(name)) return "Netflix";
  if (/amazon/i.test(name)) return "Amazon";
  if (/disney/i.test(name)) return "Disney+";
  if (/crunchyroll/i.test(name)) return "Crunchyroll";
  // 3) Trailing "-Group" before the extension, e.g. "-SubsPlease.jpn.srt".
  m = name.match(/-([A-Za-z][A-Za-z0-9]+)\.(?:[a-z]{2,5}\.)*(?:srt|ass|ssa|vtt)$/i);
  if (m) return m[1];
  // 4) Parenthetical source tag like (TVQ), (WOWOW).
  m = name.match(/\(([A-Z][A-Z0-9]{1,5})(?:[\s)]|$)/);
  if (m) return m[1];
  return "Other";
}

export interface EpisodeGroup {
  /** Stable key, e.g. "1-5" or "other". */
  key: string;
  season: number;
  episode: number | null;
  files: JimakuFile[];
}

/**
 * Group files into per-episode buckets, ordered by (season, episode); files
 * with no detectable episode collect into a trailing "other" group. Within each
 * bucket, files are ordered by name so a given episode's releases cluster.
 */
export function groupByEpisode(
  files: JimakuFile[],
  fallbackSeason = 1,
): EpisodeGroup[] {
  const map = new Map<string, EpisodeGroup>();
  for (const f of files) {
    const { season, episode } = parseEpisode(f.name, fallbackSeason);
    const key = episode == null ? "other" : `${season}-${episode}`;
    let g = map.get(key);
    if (!g) {
      g = { key, season, episode, files: [] };
      map.set(key, g);
    }
    g.files.push(f);
  }
  const groups = [...map.values()];
  for (const g of groups) g.files.sort((a, b) => a.name.localeCompare(b.name));
  groups.sort((a, b) => compareEp(a, b));
  return groups;
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export async function searchJimaku(
  query: string,
  signal?: AbortSignal,
): Promise<JimakuEntry[]> {
  const data = await getJson<{ entries: JimakuEntry[] }>(
    `/api/jimaku/search?q=${encodeURIComponent(query)}`,
    signal,
  );
  return data.entries;
}

export async function listJimakuFiles(
  entryId: number,
  signal?: AbortSignal,
): Promise<JimakuFile[]> {
  const data = await getJson<{ files: JimakuFile[] }>(
    `/api/jimaku/files?id=${entryId}`,
    signal,
  );
  return data.files;
}

/** Fetch a subtitle file's text through the server-side proxy. */
export async function downloadJimakuFile(
  fileUrl: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(
    `/api/jimaku/download?url=${encodeURIComponent(fileUrl)}`,
    { signal },
  );
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(error || `Download failed (${res.status})`);
  }
  return res.text();
}
