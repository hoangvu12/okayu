import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
} from "lucide-react";
import { LANGUAGES, langName } from "../lib/languages";
import { translateSubtitle, buildGlossary } from "../lib/translate-client";
import type { BilingualMode } from "../lib/subtitle/parse";
import { cn } from "../lib/utils";

export const Route = createFileRoute("/")({ component: Home });

interface StatusResponse {
  authType: "api-key" | "antigravity" | "openai-compatible";
  modelId: string;
  baseURL?: string;
  hasApiKey: boolean;
  hasRefreshToken: boolean;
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
  best: "gemini-3.1-pro-low · higher quality, ~10× slower",
};

function Home() {
  const qc = useQueryClient();
  const { data: status } = useQuery<StatusResponse>({
    queryKey: ["status"],
    queryFn: async () => (await fetch("/api/status")).json(),
  });

  const [files, setFiles] = useState<SubFile[]>([]);
  const [sourceLang, setSourceLang] = useState("auto");
  const [targetLang, setTargetLang] = useState("en");
  const [bilingual, setBilingual] = useState<BilingualMode>("none");
  const [quality, setQuality] = useState<Quality>("fast");
  const [glossary, setGlossary] = useState("");
  const [buildingGlossary, setBuildingGlossary] = useState(false);
  const [glossaryError, setGlossaryError] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [dragOver, setDragOver] = useState(false);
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
      });
    }
    setFiles((prev) => [...prev, ...next]);
  }

  function removeFile(id: string) {
    setFiles((prev) => prev.filter((f) => f.id !== id));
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

  async function translateAll() {
    if (running || !configured) return;
    setRunning(true);
    const pending = files.filter((f) => f.status !== "done");
    for (const f of pending) {
      update(f.id, { status: "translating", progress: 0, error: undefined });
      try {
        const result = await translateSubtitle(f.name, f.content, {
          sourceLang,
          targetLang: langName(targetLang),
          bilingual,
          glossary: glossary.trim() || undefined,
          modelId: modelOverride,
          onProgress: (done, total) =>
            update(f.id, { progress: total ? done / total : 1 }),
        });
        update(f.id, {
          status: "done",
          progress: 1,
          output: result.output,
        });
      } catch (e) {
        update(f.id, { status: "error", error: (e as Error).message });
      }
    }
    setRunning(false);
  }

  function download(f: SubFile) {
    if (!f.output) return;
    const dot = f.name.lastIndexOf(".");
    const base = dot === -1 ? f.name : f.name.slice(0, dot);
    const ext = dot === -1 ? "srt" : f.name.slice(dot + 1);
    const outName = `${base}.${targetLang}.${ext}`;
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

  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <header className="mb-8 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Okayu</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Batch subtitle translation · .srt / .vtt / .ass · timeline-safe
          </p>
        </div>
        <button
          onClick={() => setSettingsOpen((v) => !v)}
          className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent"
        >
          <Settings2 className="size-4" />
          {status ? providerLabel(status.authType) : "…"}
        </button>
      </header>

      {(settingsOpen || !configured) && status && (
        <SettingsPanel
          status={status}
          onChanged={() => qc.invalidateQueries({ queryKey: ["status"] })}
        />
      )}

      {/* Controls */}
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="From">
          <select
            value={sourceLang}
            onChange={(e) => setSourceLang(e.target.value)}
            className="select"
          >
            <option value="auto">Auto-detect</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.name}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="To">
          <select
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            className="select"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Layout">
          <select
            value={bilingual}
            onChange={(e) => setBilingual(e.target.value as BilingualMode)}
            className="select"
          >
            <option value="none">Translation only</option>
            <option value="below">Bilingual (orig. on top)</option>
            <option value="above">Bilingual (trans. on top)</option>
          </select>
        </Field>
      </div>

      {/* Quality preset (Antigravity only) */}
      {showQuality && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <span className="text-xs font-medium text-muted-foreground">
            Quality
          </span>
          <div className="inline-flex rounded-lg border border-border p-0.5">
            {(["fast", "best"] as const).map((q) => (
              <button
                key={q}
                onClick={() => setQuality(q)}
                className={cn(
                  "rounded-md px-3 py-1 text-sm capitalize transition-colors",
                  quality === q
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {q}
              </button>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            {QUALITY_HINT[quality]}
          </span>
        </div>
      )}

      {/* Dropzone */}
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
          "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
          dragOver ? "border-primary bg-accent" : "border-border",
        )}
      >
        <Upload className="mb-2 size-6 text-muted-foreground" />
        <p className="text-sm font-medium">Drop subtitle files here</p>
        <p className="text-xs text-muted-foreground">
          or click to browse · .srt .vtt .ass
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

      {/* File list */}
      {files.length > 0 && (
        <div className="mt-4 space-y-2">
          {files.map((f) => (
            <div
              key={f.id}
              className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm">{f.name}</span>
                  <StatusBadge f={f} />
                </div>
                {f.status === "translating" && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${Math.round(f.progress * 100)}%` }}
                    />
                  </div>
                )}
                {f.error && (
                  <p className="mt-1 text-xs text-destructive">{f.error}</p>
                )}
              </div>
              {f.status === "done" ? (
                <button
                  onClick={() => download(f)}
                  className="rounded-md p-1.5 hover:bg-accent"
                  title="Download"
                >
                  <Download className="size-4" />
                </button>
              ) : (
                <button
                  onClick={() => removeFile(f.id)}
                  className="rounded-md p-1.5 hover:bg-accent"
                  title="Remove"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Glossary — optional consistency pass */}
      {files.length > 0 && (
        <div className="mt-4 rounded-xl border border-border bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">
                Consistency glossary{" "}
                <span className="font-normal text-muted-foreground">
                  · optional
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Pin character names &amp; pronouns so they stay consistent across
                the whole file. Review and edit before translating.
              </p>
            </div>
            <button
              onClick={buildGlossaryFromFiles}
              disabled={buildingGlossary || !configured}
              className="inline-flex shrink-0 items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
              title={
                configured ? undefined : "Configure a provider first"
              }
            >
              {buildingGlossary ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-4" />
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
              rows={12}
              className="mt-3 w-full resize-y rounded-lg border border-border bg-transparent p-3 font-mono text-xs leading-relaxed outline-none focus:shadow-[0_0_0_1px_var(--ring)]"
            />
          )}

          {glossary && !buildingGlossary && (
            <p className="mt-2 text-xs text-muted-foreground">
              Sent with every batch. Edit freely — fix a pronoun, or how a
              character is addressed, and it applies everywhere.
            </p>
          )}
        </div>
      )}

      {/* Actions */}
      {files.length > 0 && (
        <div className="mt-5 flex items-center gap-3">
          <button
            onClick={translateAll}
            disabled={running || !configured}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {running && <Loader2 className="size-4 animate-spin" />}
            Translate to {langName(targetLang)}
          </button>
          {doneCount > 0 && (
            <button
              onClick={downloadAll}
              className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm hover:bg-accent"
            >
              <Download className="size-4" />
              Download all ({doneCount})
            </button>
          )}
          {!configured && (
            <span className="text-xs text-muted-foreground">
              Configure a provider first ↑
            </span>
          )}
        </div>
      )}

      <style>{`
        .select {
          width: 100%;
          border-radius: 0.5rem;
          border: 1px solid var(--border);
          background: transparent;
          padding: 0.5rem 0.625rem;
          font-size: 0.875rem;
          outline: none;
        }
        .select:focus { box-shadow: 0 0 0 1px var(--ring); }
        .select option { background: var(--popover); color: var(--popover-foreground); }
      `}</style>
    </div>
  );
}

function providerLabel(t: StatusResponse["authType"]): string {
  if (t === "antigravity") return "Antigravity";
  if (t === "openai-compatible") return "OpenAI-compatible";
  return "Gemini API key";
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function StatusBadge({ f }: { f: SubFile }) {
  if (f.status === "done")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-green-500">
        <CheckCircle2 className="size-3.5" /> Done
      </span>
    );
  if (f.status === "error")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-destructive">
        <AlertCircle className="size-3.5" /> Error
      </span>
    );
  if (f.status === "translating")
    return (
      <span className="text-xs text-muted-foreground">
        {Math.round(f.progress * 100)}%
      </span>
    );
  return null;
}

function SettingsPanel({
  status,
  onChanged,
}: {
  status: StatusResponse;
  onChanged: () => void;
}) {
  async function setModel(modelId: string) {
    await fetch("/api/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId }),
    });
    onChanged();
  }

  return (
    <div className="mb-6 rounded-xl border border-border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">
        Provider: {providerLabel(status.authType)}
      </h2>

      {status.authType === "antigravity" && !status.hasRefreshToken && (
        <p className="text-sm text-muted-foreground">
          Set <code>OKAYU_REFRESH_TOKEN</code> in <code>.env</code> (your
          Antigravity OAuth refresh token), then restart. Free Gemini, no key.
        </p>
      )}

      {status.authType === "antigravity" && status.hasRefreshToken && (
        <div className="space-y-2 text-sm">
          <p className="text-green-500">✓ Refresh token set — free Gemini ready.</p>
          {status.models.length > 0 && (
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">
                Model
              </span>
              <select
                value={status.modelId}
                onChange={(e) => setModel(e.target.value)}
                className="select"
              >
                {status.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {status.authType === "api-key" && (
        <p className="text-sm text-muted-foreground">
          {status.hasApiKey
            ? `✓ Gemini API key set · model ${status.modelId}`
            : "Set OKAYU_GEMINI_API_KEY in .env."}
        </p>
      )}

      {status.authType === "openai-compatible" && (
        <p className="text-sm text-muted-foreground">
          {status.baseURL
            ? `✓ ${status.baseURL} · model ${status.modelId}`
            : "Set OKAYU_OPENAI_BASE_URL (and OKAYU_MODEL_ID) in .env."}
        </p>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        Provider &amp; secrets live in <code>.env</code> on the server. Switch
        provider by setting <code>OKAYU_AUTH_TYPE</code>.
      </p>
    </div>
  );
}
