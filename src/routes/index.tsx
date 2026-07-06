import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  Download,
  FileText,
  Loader2,
  Settings2,
  Sparkles,
  Upload,
  X,
  CheckCircle2,
  AlertCircle,
  Search,
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Layers,
  RotateCcw,
  ArrowRight,
  Trash2,
} from "lucide-react";
import { LANGUAGES, langName, isLatinScript } from "../lib/languages";
import { translateSubtitle, buildGlossary } from "../lib/translate-client";
import {
  searchJimaku,
  listJimakuFiles,
  downloadJimakuFile,
  sortByEpisode,
  seasonFromTitle,
  detectTeam,
  groupByEpisode,
  type JimakuEntry,
  type JimakuFile,
} from "../lib/jimaku-client";
import type { BilingualMode } from "../lib/subtitle/parse";
import { cn } from "../lib/utils";

export const Route = createFileRoute("/")({ component: Home });

interface StatusResponse {
  authType: "api-key" | "antigravity" | "openai-compatible";
  modelId: string;
  baseURL?: string;
  hasApiKey: boolean;
  hasRefreshToken: boolean;
  hasJimaku: boolean;
  models: { id: string; name: string }[];
}

type FileStatus = "idle" | "translating" | "done" | "error";

interface SubFile {
  id: string;
  name: string;
  content: string;
  status: FileStatus;
  progress: number; // 0..1
  output?: string;
  /** Language code the current `output` was produced for. */
  outputLang?: string;
  /** Where the file came from, for the queue's meta line. */
  origin: "upload" | "jimaku";
  error?: string;
}

const ACCEPT = ".srt,.vtt,.ass,.ssa";

// Quality presets map to concrete Antigravity model ids. "Best" is markedly
// slower (~10×) but more polished and detail-faithful; "Fast" is the everyday
// default. Comparison lives in the project notes.
type Quality = "fast" | "best";
const QUALITY_MODEL: Record<Quality, string> = {
  fast: "gemini-2.5-flash",
  best: "gemini-3.1-pro-low",
};
const QUALITY_HINT: Record<Quality, string> = {
  fast: "gemini-2.5-flash · fast",
  best: "gemini-3.1-pro-low · ~10× slower, more faithful",
};

function Home() {
  const { data: status } = useQuery<StatusResponse>({
    queryKey: ["status"],
    queryFn: async () => (await fetch("/api/status")).json(),
  });

  const [files, setFiles] = useState<SubFile[]>([]);
  const [sourceLang, setSourceLang] = useState("auto");
  const [targetLang, setTargetLang] = useState("en");
  const [bilingual, setBilingual] = useState<BilingualMode>("none");
  const [assFont, setAssFont] = useState("Arial");
  const [quality, setQuality] = useState<Quality>("fast");
  const [glossary, setGlossary] = useState("");
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [buildingGlossary, setBuildingGlossary] = useState(false);
  const [glossaryError, setGlossaryError] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [batch, setBatch] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [source, setSource] = useState<"upload" | "jimaku">("upload");
  const inputRef = useRef<HTMLInputElement>(null);

  const configured =
    status &&
    ((status.authType === "antigravity" && status.hasRefreshToken) ||
      (status.authType === "api-key" && status.hasApiKey) ||
      (status.authType === "openai-compatible" && Boolean(status.baseURL)));

  // The Fast/Best toggle only maps to concrete model ids on the free
  // Antigravity tier; other providers translate with their configured model.
  const showQuality = status?.authType === "antigravity";
  const modelOverride = showQuality ? QUALITY_MODEL[quality] : undefined;

  // A single lock across batch + per-file re-runs so nothing overlaps.
  const anyTranslating = files.some((f) => f.status === "translating");
  const running = batch || anyTranslating;

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const next: SubFile[] = [];
    for (const f of Array.from(list)) {
      if (!/\.(srt|vtt|ass|ssa)$/i.test(f.name)) continue;
      const content = await f.text();
      next.push({
        id: `${f.name}-${next.length}-${content.length}`,
        name: f.name,
        content,
        status: "idle",
        progress: 0,
        origin: "upload",
      });
    }
    setFiles((prev) => [...prev, ...next]);
  }

  // Add a subtitle that came from somewhere other than a file input (e.g. a
  // jimaku download). Deduped by name+content so re-adding the same file is a
  // no-op. Returns false if it was already present.
  function addRemoteFile(name: string, content: string): boolean {
    let added = false;
    setFiles((prev) => {
      if (prev.some((f) => f.name === name && f.content === content))
        return prev;
      added = true;
      return [
        ...prev,
        {
          id: `${name}-${prev.length}-${content.length}`,
          name,
          content,
          status: "idle" as FileStatus,
          progress: 0,
          origin: "jimaku",
        },
      ];
    });
    return added;
  }

  function removeFile(id: string) {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  }

  function clearQueue() {
    if (running) return;
    setFiles([]);
  }

  function update(id: string, patch: Partial<SubFile>) {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }

  async function buildGlossaryFromFiles() {
    if (buildingGlossary || !configured || files.length === 0) return;
    setBuildingGlossary(true);
    setGlossaryError(undefined);
    try {
      const text = await buildGlossary(
        files.map((f) => ({ name: f.name, content: f.content })),
        sourceLang,
        langName(targetLang),
        modelOverride,
      );
      setGlossary(text);
    } catch (e) {
      setGlossaryError((e as Error).message);
    } finally {
      setBuildingGlossary(false);
    }
  }

  // Translate a single file with the current settings. Records which language
  // the output is in (outputLang) so we can tell later whether it's stale.
  async function translateOne(f: SubFile) {
    const lang = targetLang;
    update(f.id, { status: "translating", progress: 0, error: undefined });
    try {
      // Only remap fonts for ASS/SSA into a Latin-script language; that's the
      // case where the original CJK styling fonts can't draw the translation.
      const isAss = /\.(ass|ssa)$/i.test(f.name);
      const fontFix =
        isAss && isLatinScript(lang) ? assFont.trim() || "Arial" : undefined;
      const result = await translateSubtitle(f.name, f.content, {
        sourceLang,
        targetLang: langName(lang),
        bilingual,
        glossary: glossary.trim() || undefined,
        modelId: modelOverride,
        assFont: fontFix,
        onProgress: (done, total) =>
          update(f.id, { progress: total ? done / total : 1 }),
      });
      update(f.id, {
        status: "done",
        progress: 1,
        output: result.output,
        outputLang: lang,
        error: undefined,
      });
    } catch (e) {
      update(f.id, { status: "error", error: (e as Error).message });
    }
  }

  // Translate everything that isn't already done in the current target
  // language: fresh files, past errors, and results left stale by a language
  // change. Runs sequentially so progress stays legible.
  async function translateAll() {
    if (running || !configured) return;
    const targets = files.filter((f) => isPending(f, targetLang));
    if (targets.length === 0) return;
    setBatch(true);
    for (const f of targets) await translateOne(f);
    setBatch(false);
  }

  async function retranslate(id: string) {
    if (running || !configured) return;
    const f = files.find((x) => x.id === id);
    if (!f) return;
    await translateOne(f);
  }

  function download(f: SubFile) {
    if (!f.output) return;
    const lang = f.outputLang ?? targetLang;
    const dot = f.name.lastIndexOf(".");
    const base = dot === -1 ? f.name : f.name.slice(0, dot);
    const ext = dot === -1 ? "srt" : f.name.slice(dot + 1);
    const outName = `${base}.${lang}.${ext}`;
    const blob = new Blob([f.output], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = outName;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadAll() {
    files.filter((f) => f.status === "done").forEach(download);
  }

  const doneCount = files.filter((f) => f.status === "done").length;
  const pendingCount = files.filter((f) => isPending(f, targetLang)).length;
  const staleCount = files.filter(
    (f) => f.status === "done" && f.outputLang !== targetLang,
  ).length;
  const translatedNow = files.filter((f) => f.status === "translating").length;

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-12 sm:pt-16">
      {/* Header */}
      <header className="mb-10 flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <OnigiriMark />
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Okayu</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Batch subtitle translation, timeline-safe
            </p>
          </div>
        </div>
        <button
          onClick={() => setSettingsOpen((v) => !v)}
          className="inline-flex items-center gap-2 rounded-full border border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-muted-foreground hover:text-foreground"
        >
          <Settings2 className="size-3.5" />
          {status ? providerLabel(status.authType) : "…"}
        </button>
      </header>

      {(settingsOpen || !configured) && status && (
        <SettingsPanel status={status} />
      )}

      {/* Translation setup: the two languages are the headline decision. */}
      <section className="mb-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <SelectField label="From" value={sourceLang} onChange={setSourceLang}>
            <option value="auto">Auto-detect</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.name}>
                {l.name}
              </option>
            ))}
          </SelectField>
          <ArrowRight className="mb-2.5 hidden size-4 shrink-0 text-muted-foreground sm:block" />
          <SelectField label="To" value={targetLang} onChange={setTargetLang}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </SelectField>
        </div>

        {/* Refinements read as secondary. */}
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <label className="flex items-center gap-2 text-xs">
            <span className="font-medium uppercase tracking-wide text-muted-foreground">
              Layout
            </span>
            <div className="relative">
              <select
                value={bilingual}
                onChange={(e) => setBilingual(e.target.value as BilingualMode)}
                className="okayu-select !py-1.5 !pl-3 !pr-8 !text-xs"
              >
                <option value="none">Translation only</option>
                <option value="below">Bilingual · original on top</option>
                <option value="above">Bilingual · translation on top</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            </div>
          </label>

          {showQuality && (
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium uppercase tracking-wide text-muted-foreground">
                Quality
              </span>
              <Segmented
                value={quality}
                onChange={setQuality}
                options={[
                  { value: "fast", label: "Fast" },
                  { value: "best", label: "Best" },
                ]}
              />
              <span className="hidden text-muted-foreground sm:inline">
                {QUALITY_HINT[quality]}
              </span>
            </div>
          )}

          {/* Font remap: JP anime .ass ships CJK styling fonts that can't draw
              Vietnamese/Latin diacritics, so text renders as tofu. Only relevant
              when an .ass/.ssa is queued and the target is Latin-script. */}
          {files.some((f) => /\.(ass|ssa)$/i.test(f.name)) &&
            isLatinScript(targetLang) && (
              <label className="flex items-center gap-2 text-xs">
                <span className="font-medium uppercase tracking-wide text-muted-foreground">
                  .ass font
                </span>
                <input
                  value={assFont}
                  onChange={(e) => setAssFont(e.target.value)}
                  list="okayu-ass-fonts"
                  spellCheck={false}
                  placeholder="Arial"
                  className="okayu-input !w-36 !py-1.5 !pl-3 !pr-2 !text-xs"
                />
                <datalist id="okayu-ass-fonts">
                  {[
                    "Arial",
                    "Noto Sans",
                    "Roboto",
                    "Segoe UI",
                    "Tahoma",
                    "Times New Roman",
                    "DejaVu Sans",
                  ].map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
                <span className="hidden text-muted-foreground sm:inline">
                  swaps CJK fonts so diacritics render
                </span>
              </label>
            )}
        </div>
      </section>

      {/* Source: upload or pull straight from jimaku. */}
      <section className="mb-8">
        {status?.hasJimaku && (
          <div className="mb-4">
            <Segmented
              value={source}
              onChange={setSource}
              size="md"
              options={[
                { value: "upload", label: "Upload", icon: Upload },
                { value: "jimaku", label: "Jimaku", icon: Search },
              ]}
            />
          </div>
        )}

        {source === "upload" ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              addFiles(e.dataTransfer.files);
            }}
            onClick={() => inputRef.current?.click()}
            className={cn(
              "group flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-12 text-center transition-colors",
              dragOver
                ? "border-primary bg-primary/5"
                : "border-border hover:border-muted-foreground hover:bg-card/60",
            )}
          >
            <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-card text-muted-foreground transition-colors group-hover:text-foreground">
              <Upload className="size-5" />
            </div>
            <p className="text-sm font-medium">Drop subtitle files here</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              or click to browse · .srt .vtt .ass .ssa
            </p>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              multiple
              hidden
              onChange={(e) => addFiles(e.target.files)}
            />
          </div>
        ) : (
          <JimakuPanel onAdd={addRemoteFile} />
        )}
      </section>

      {/* Queue: the center of gravity. */}
      {files.length > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              Queue
              <span className="ml-1.5 text-foreground">
                {files.length} file{files.length === 1 ? "" : "s"}
              </span>
            </h2>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              {batch && translatedNow > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                  Translating {doneCount + 1} of {files.length}
                </span>
              )}
              {doneCount > 0 && !batch && (
                <span>
                  {doneCount} done
                  {staleCount > 0 && ` · ${staleCount} outdated`}
                </span>
              )}
              <button
                onClick={clearQueue}
                disabled={running}
                className="inline-flex items-center gap-1 transition-colors hover:text-foreground disabled:opacity-40"
              >
                <Trash2 className="size-3.5" />
                Clear
              </button>
            </div>
          </div>

          <ul className="-mx-2 space-y-0.5">
            {files.map((f) => (
              <QueueItem
                key={f.id}
                f={f}
                targetLang={targetLang}
                running={running}
                onDownload={() => download(f)}
                onRetranslate={() => retranslate(f.id)}
                onRemove={() => removeFile(f.id)}
              />
            ))}
          </ul>
        </section>
      )}

      {/* Consistency glossary: optional, tucked into a disclosure. */}
      {files.length > 0 && (
        <section className="mb-8">
          <button
            onClick={() => setGlossaryOpen((v) => !v)}
            className="flex w-full items-center gap-2 text-left text-sm"
          >
            <ChevronRight
              className={cn(
                "size-4 text-muted-foreground transition-transform",
                glossaryOpen && "rotate-90",
              )}
            />
            <span className="font-medium">Consistency glossary</span>
            <span className="text-xs text-muted-foreground">
              optional{glossary ? " · set" : ""}
            </span>
          </button>

          {glossaryOpen && (
            <div className="mt-3 pl-6">
              <div className="flex items-start justify-between gap-3">
                <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                  Pin character names and pronouns so they stay consistent
                  across every file. Review and edit before translating.
                </p>
                <button
                  onClick={buildGlossaryFromFiles}
                  disabled={buildingGlossary || !configured}
                  className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:border-muted-foreground hover:bg-card disabled:opacity-50"
                  title={configured ? undefined : "Configure a provider first"}
                >
                  {buildingGlossary ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  {glossary ? "Rebuild" : "Build glossary"}
                </button>
              </div>

              {glossaryError && (
                <p className="mt-2 text-xs text-destructive">{glossaryError}</p>
              )}

              {(glossary || buildingGlossary) && (
                <textarea
                  value={glossary}
                  onChange={(e) => setGlossary(e.target.value)}
                  placeholder={
                    buildingGlossary ? "Building style guide…" : undefined
                  }
                  spellCheck={false}
                  rows={10}
                  className="okayu-input mt-3 resize-y p-3 font-mono text-xs leading-relaxed"
                />
              )}

              {glossary && !buildingGlossary && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Sent with every batch. Edit freely; fixes apply everywhere.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Action bar: the primary loop lives here and never dead-ends. */}
      {files.length > 0 && (
        <div className="sticky bottom-0 -mx-5 border-t border-border bg-background/95 px-5 py-4 backdrop-blur-sm">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
            <button
              onClick={translateAll}
              disabled={running || !configured || pendingCount === 0}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-[transform,opacity] hover:opacity-95 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100"
            >
              {batch ? (
                <Loader2 className="size-4 animate-spin" />
              ) : staleCount > 0 && staleCount === pendingCount ? (
                <RotateCcw className="size-4" />
              ) : (
                <Sparkles className="size-4" />
              )}
              {pendingCount === 0
                ? `All translated to ${langName(targetLang)}`
                : `${
                    staleCount > 0 && staleCount === pendingCount
                      ? "Retranslate"
                      : "Translate"
                  } ${pendingCount > 1 ? `${pendingCount} ` : ""}to ${langName(
                    targetLang,
                  )}`}
            </button>

            {doneCount > 0 && (
              <button
                onClick={downloadAll}
                className="inline-flex items-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-medium transition-colors hover:border-muted-foreground hover:bg-card"
              >
                <Download className="size-4" />
                Download all
                <span className="text-muted-foreground">{doneCount}</span>
              </button>
            )}

            {!configured && (
              <span className="text-xs text-muted-foreground">
                Configure a provider first ↑
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// A file is "pending" when it still needs work in the current target language:
// not yet translated, previously errored, or translated to a now-stale language.
function isPending(f: SubFile, targetLang: string): boolean {
  if (f.status === "translating") return false;
  return f.status !== "done" || f.outputLang !== targetLang;
}

function providerLabel(t: StatusResponse["authType"]): string {
  if (t === "antigravity") return "Antigravity";
  if (t === "openai-compatible") return "OpenAI-compatible";
  return "Gemini API key";
}

// Onigiri wordmark: warm rice, a nori band, an umeboshi in the middle. A small
// personal nod to the name, not a mascot.
function OnigiriMark() {
  return (
    <svg
      viewBox="0 0 32 32"
      className="size-9 shrink-0"
      role="img"
      aria-label="Okayu"
    >
      <path
        d="M16 4c1.5 0 2.8.8 3.5 2.1l7.9 15.1c1.5 2.8-.5 6.2-3.7 6.2H8.3c-3.2 0-5.2-3.4-3.7-6.2L12.5 6.1C13.2 4.8 14.5 4 16 4Z"
        className="fill-foreground"
      />
      <rect
        x="10"
        y="20.4"
        width="12"
        height="7.2"
        rx="2.2"
        className="fill-background"
      />
      <circle cx="16" cy="13.2" r="2.4" className="fill-primary" />
    </svg>
  );
}

function SelectField({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="block flex-1">
      <span className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="okayu-select"
        >
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      </div>
    </label>
  );
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
}: {
  value: T;
  onChange: (v: T) => void;
  options: {
    value: T;
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
  }[];
  size?: "sm" | "md";
}) {
  return (
    <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
      {options.map((o) => {
        const active = value === o.value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md font-medium transition-colors",
              size === "md" ? "px-3.5 py-1.5 text-sm" : "px-2.5 py-1 text-xs",
              active
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon && <Icon className="size-3.5" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function QueueItem({
  f,
  targetLang,
  running,
  onDownload,
  onRetranslate,
  onRemove,
}: {
  f: SubFile;
  targetLang: string;
  running: boolean;
  onDownload: () => void;
  onRetranslate: () => void;
  onRemove: () => void;
}) {
  const stale = f.status === "done" && f.outputLang !== targetLang;

  return (
    <li className="group flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-card">
      <StateIcon f={f} />

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={f.name}>
          {f.name}
        </p>

        {f.status === "translating" ? (
          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
              style={{ width: `${Math.max(4, Math.round(f.progress * 100))}%` }}
            />
          </div>
        ) : f.status === "error" ? (
          <p
            className="mt-0.5 truncate text-xs text-destructive"
            title={f.error}
          >
            {f.error}
          </p>
        ) : (
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            {f.status === "done" ? (
              <>
                <span className="text-success">
                  {langName(f.outputLang ?? targetLang)}
                </span>
                {stale && (
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 font-medium text-primary">
                    outdated
                  </span>
                )}
              </>
            ) : (
              <span>{f.origin === "jimaku" ? "from jimaku" : "ready"}</span>
            )}
          </p>
        )}
      </div>

      {/* Actions. Icon-only, subtle until row hover, but always operable. */}
      <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
        {f.status === "done" && (
          <IconButton
            onClick={onDownload}
            title="Download"
            className="hover:text-foreground"
          >
            <Download className="size-4" />
          </IconButton>
        )}
        {(f.status === "done" || f.status === "error") && (
          <IconButton
            onClick={onRetranslate}
            disabled={running}
            title={
              stale ? `Retranslate to ${langName(targetLang)}` : "Retranslate"
            }
            className={cn(
              stale
                ? "text-primary hover:text-primary"
                : "hover:text-foreground",
            )}
          >
            <RotateCcw className="size-4" />
          </IconButton>
        )}
        {f.status !== "translating" && (
          <IconButton
            onClick={onRemove}
            title="Remove"
            className="opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <X className="size-4" />
          </IconButton>
        )}
      </div>
    </li>
  );
}

function StateIcon({ f }: { f: SubFile }) {
  if (f.status === "translating")
    return <Loader2 className="size-4 shrink-0 animate-spin text-primary" />;
  if (f.status === "done")
    return <CheckCircle2 className="size-4 shrink-0 text-success" />;
  if (f.status === "error")
    return <AlertCircle className="size-4 shrink-0 text-destructive" />;
  return <FileText className="size-4 shrink-0 text-muted-foreground" />;
}

function IconButton({
  children,
  onClick,
  disabled,
  title,
  className,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title: string;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        "rounded-lg p-1.5 transition-colors hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent",
        className,
      )}
    >
      {children}
    </button>
  );
}

function SettingsPanel({ status }: { status: StatusResponse }) {
  return (
    <div className="mb-8 rounded-2xl border border-border bg-card p-5">
      <h2 className="mb-3 text-sm font-semibold">
        Provider · {providerLabel(status.authType)}
      </h2>

      {status.authType === "antigravity" && !status.hasRefreshToken && (
        <p className="text-sm text-muted-foreground">
          Set <code>OKAYU_REFRESH_TOKEN</code> in <code>.env</code> (your
          Antigravity OAuth refresh token), then restart. Free Gemini, no key.
        </p>
      )}

      {status.authType === "antigravity" && status.hasRefreshToken && (
        <div className="space-y-1 text-sm">
          <p className="flex items-center gap-1.5 text-success">
            <CheckCircle2 className="size-4" /> Refresh token set, free Gemini
            ready.
          </p>
          <p className="text-xs text-muted-foreground">
            Default model <code>{status.modelId}</code> (set{" "}
            <code>OKAYU_MODEL_ID</code> in <code>.env</code>). Use the Fast/Best
            toggle to switch per translation.
          </p>
        </div>
      )}

      {status.authType === "api-key" && (
        <p className="text-sm text-muted-foreground">
          {status.hasApiKey
            ? `Gemini API key set · model ${status.modelId}`
            : "Set OKAYU_GEMINI_API_KEY in .env."}
        </p>
      )}

      {status.authType === "openai-compatible" && (
        <p className="text-sm text-muted-foreground">
          {status.baseURL
            ? `${status.baseURL} · model ${status.modelId}`
            : "Set OKAYU_OPENAI_BASE_URL (and OKAYU_MODEL_ID) in .env."}
        </p>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        Provider and secrets live in <code>.env</code> on the server. Switch
        provider with <code>OKAYU_AUTH_TYPE</code>.
      </p>
    </div>
  );
}

const SUB_RE = /\.(srt|vtt|ass|ssa)$/i;

function TeamChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Search jimaku.cc and pull subtitle files straight into the queue, no manual
 * download/upload round-trip. Two views: a list of matching titles, then the
 * files for the one you pick. Adding a file fetches its text (server-side proxy)
 * and hands it to the same pipeline uploads use.
 */
function JimakuPanel({
  onAdd,
}: {
  onAdd: (name: string, content: string) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const [entries, setEntries] = useState<JimakuEntry[] | null>(null);

  const [entry, setEntry] = useState<JimakuEntry | null>(null);
  const [files, setFiles] = useState<JimakuFile[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [addedUrls, setAddedUrls] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [team, setTeam] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(
    null,
  );

  async function runSearch(e?: React.FormEvent) {
    e?.preventDefault();
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true);
    setError(undefined);
    setEntry(null);
    setFiles(null);
    try {
      setEntries(await searchJimaku(q));
    } catch (err) {
      setError((err as Error).message);
      setEntries(null);
    } finally {
      setSearching(false);
    }
  }

  async function openEntry(en: JimakuEntry) {
    setEntry(en);
    setFiles(null);
    setLoadingFiles(true);
    setError(undefined);
    setTeam(null);
    setExpanded(new Set());
    try {
      // Files that don't name their own season fall back to the entry's.
      const fallback = seasonFromTitle(en.name);
      setFiles(sortByEpisode(await listJimakuFiles(en.id), fallback));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingFiles(false);
    }
  }

  function toggleGroup(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  async function addFile(file: JimakuFile) {
    if (busyUrl) return;
    setBusyUrl(file.url);
    setError(undefined);
    try {
      const content = await downloadJimakuFile(file.url);
      onAdd(file.name, content);
      setAddedUrls((prev) => new Set(prev).add(file.url));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyUrl(null);
    }
  }

  // Add one subtitle per episode for the selected team, in a few parallel
  // downloads. Picks the first (name-sorted) supported file for each episode so
  // a whole season lands in the queue from one consistent source.
  async function addAllFromTeam(teamName: string, picks: JimakuFile[]) {
    if (bulk) return;
    setError(undefined);
    setBulk({ done: 0, total: picks.length });
    let done = 0;
    const CONCURRENCY = 5;
    let cursor = 0;
    async function worker() {
      while (cursor < picks.length) {
        const file = picks[cursor++];
        try {
          const content = await downloadJimakuFile(file.url);
          onAdd(file.name, content);
          setAddedUrls((prev) => new Set(prev).add(file.url));
        } catch (err) {
          setError(`${teamName}: ${(err as Error).message}`);
        }
        done++;
        setBulk({ done, total: picks.length });
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, picks.length) }, worker),
    );
    setBulk(null);
  }

  // --- Derived view state for the files list -------------------------------
  const fallbackSeason = entry ? seasonFromTitle(entry.name) : 1;
  const allFiles = files ?? [];
  // Teams ranked by how many *addable* (supported) files they have; teams whose
  // files are all archives (.7z/.sup) drop out.
  const teamCounts = new Map<string, number>();
  for (const f of allFiles) {
    if (!SUB_RE.test(f.name)) continue;
    const t = detectTeam(f.name);
    teamCounts.set(t, (teamCounts.get(t) ?? 0) + 1);
  }
  const teams = [...teamCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const shownFiles = team
    ? allFiles.filter((f) => detectTeam(f.name) === team)
    : allFiles;
  const groups = groupByEpisode(shownFiles, fallbackSeason);
  // One supported, not-yet-added file per episode for the selected team.
  const teamPicks: JimakuFile[] = team
    ? groups
        .filter((g) => g.episode != null)
        .map((g) => g.files.find((f) => SUB_RE.test(f.name)))
        .filter((f): f is JimakuFile => Boolean(f) && !addedUrls.has(f!.url))
    : [];

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      {/* Search bar */}
      <form onSubmit={runSearch} className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search anime on jimaku.cc… (e.g. Spy Family, スパイ教室)"
            className="okayu-input py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={searching || !query.trim()}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-95 disabled:opacity-50"
        >
          {searching ? <Loader2 className="size-4 animate-spin" /> : "Search"}
        </button>
      </form>

      {error && <p className="mt-3 text-xs text-destructive">{error}</p>}

      {/* Files view for the selected entry */}
      {entry ? (
        <div className="mt-4">
          <button
            onClick={() => {
              setEntry(null);
              setFiles(null);
            }}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" /> Back to results
          </button>
          <h3 className="mt-2 text-lg font-semibold leading-tight">
            {entry.name}
          </h3>
          {loadingFiles ? (
            <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading files…
            </div>
          ) : allFiles.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No files on this entry.
            </p>
          ) : (
            <>
              {/* Team filter: one episode usually has several releases; pick a
                  team to keep a whole season's style consistent. */}
              {teams.length > 1 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Layers className="size-3.5 text-muted-foreground" />
                  <TeamChip
                    label="All"
                    active={team === null}
                    onClick={() => setTeam(null)}
                  />
                  {teams.map(([name, count]) => (
                    <TeamChip
                      key={name}
                      label={`${name} · ${count}`}
                      active={team === name}
                      onClick={() => setTeam(team === name ? null : name)}
                    />
                  ))}
                </div>
              )}

              {/* Bulk add for the selected team */}
              {team && (
                <button
                  onClick={() => addAllFromTeam(team, teamPicks)}
                  disabled={Boolean(bulk) || teamPicks.length === 0}
                  className="mt-3 inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-95 disabled:opacity-50"
                >
                  {bulk ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Adding {bulk.done}/{bulk.total}…
                    </>
                  ) : teamPicks.length === 0 ? (
                    <>All episodes from {team} added</>
                  ) : (
                    <>
                      <Plus className="size-4" />
                      Add all {teamPicks.length} episode
                      {teamPicks.length === 1 ? "" : "s"} from {team}
                    </>
                  )}
                </button>
              )}

              {/* Episode list. Flat rows with a hairline between them, no
                  per-episode boxes: the season reads as one list, and weight
                  goes to the episode number, not to twelve identical cards. */}
              <div className="warm-scroll mt-4 max-h-[26rem] divide-y divide-border/70 overflow-y-auto">
                {groups.map((g) => {
                  const open = expanded.has(g.key);
                  const label =
                    g.episode == null
                      ? "Other"
                      : g.season > 1
                        ? `S${g.season}`
                        : null;
                  return (
                    <div key={g.key}>
                      <button
                        onClick={() => toggleGroup(g.key)}
                        className="group flex w-full items-center gap-3 py-2.5 text-left"
                      >
                        <ChevronRight
                          className={cn(
                            "size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground",
                            open && "rotate-90",
                          )}
                        />
                        <span className="flex items-baseline gap-1.5">
                          {label && (
                            <span className="text-xs font-medium text-muted-foreground">
                              {label}
                            </span>
                          )}
                          <span className="text-sm font-medium">
                            {g.episode == null
                              ? "Other"
                              : `Episode ${g.episode}`}
                          </span>
                        </span>
                        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                          {g.files.length === 1
                            ? detectTeam(g.files[0].name)
                            : `${g.files.length} subs`}
                        </span>
                      </button>
                      {open && (
                        <div className="mb-1.5 space-y-0.5 pl-7">
                          {g.files.map((file) => {
                            const supported = SUB_RE.test(file.name);
                            const added = addedUrls.has(file.url);
                            return (
                              <div
                                key={file.url}
                                className="flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent"
                              >
                                <div className="min-w-0 flex-1">
                                  <p
                                    className="truncate text-xs"
                                    title={file.name}
                                  >
                                    {file.name}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground">
                                    {detectTeam(file.name)} ·{" "}
                                    {formatSize(file.size)}
                                    {!supported && " · unsupported format"}
                                  </p>
                                </div>
                                <button
                                  onClick={() => addFile(file)}
                                  disabled={
                                    !supported || added || busyUrl === file.url
                                  }
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs transition-colors hover:border-muted-foreground hover:bg-card disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-transparent"
                                >
                                  {busyUrl === file.url ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : added ? (
                                    <>
                                      <CheckCircle2 className="size-3.5 text-success" />{" "}
                                      Added
                                    </>
                                  ) : (
                                    <>
                                      <Plus className="size-3.5" /> Add
                                    </>
                                  )}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : (
        /* Search results */
        entries &&
        (entries.length > 0 ? (
          <div className="warm-scroll mt-4 max-h-80 space-y-1 overflow-y-auto pr-1">
            {entries.map((en) => (
              <button
                key={en.id}
                onClick={() => openEntry(en)}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-accent"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{en.name}</p>
                  {en.englishName && en.englishName !== en.name && (
                    <p className="truncate text-xs text-muted-foreground">
                      {en.englishName}
                    </p>
                  )}
                </div>
                {en.flags.movie && (
                  <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    movie
                  </span>
                )}
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            No titles found. Try a different spelling or the Japanese name.
          </p>
        ))
      )}
    </div>
  );
}
