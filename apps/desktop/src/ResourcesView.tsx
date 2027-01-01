import { useCallback, useEffect, useRef, useState } from "react";
import {
  addLearnSource,
  type EngineState,
  getEngine,
  getLearn,
  installEngineRuntime,
  type KnowledgeSourceKind,
  type LearnState,
  pullEngineModel,
  removeEngineModel,
  removeLearnSource,
  saveLearnSettings,
  syncLearn,
} from "./api.ts";

const KIND_LABELS: Record<KnowledgeSourceKind, string> = {
  project: "پوشهٔ پروژه",
  github: "گیت‌هاب",
  web: "صفحهٔ وب",
  note: "یادداشت",
};

const KIND_HINTS: Record<KnowledgeSourceKind, string> = {
  project: "مسیر کامل پوشه، مثلاً /Users/me/project",
  github: "owner/repo یا https://github.com/owner/repo",
  web: "https://example.com/page",
  note: "متن یادداشت را اینجا بنویس",
};

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

function formatTime(iso: string | null): string {
  if (!iso) return "هرگز";
  return iso.slice(0, 16).replace("T", " ");
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function ResourcesView({ onEngineChanged }: { onEngineChanged?: () => void }) {
  const [learn, setLearn] = useState<LearnState | null>(null);
  const [engine, setEngine] = useState<EngineState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const [kind, setKind] = useState<KnowledgeSourceKind>("project");
  const [target, setTarget] = useState("");
  const [adding, setAdding] = useState(false);

  const [auto, setAuto] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState("60");
  const [savingSettings, setSavingSettings] = useState(false);

  const [busyAction, setBusyAction] = useState("");
  const previousJob = useRef<EngineState["job"] | null>(null);
  const settingsTouched = useRef(false);

  const reload = useCallback(async () => {
    try {
      const [nextLearn, nextEngine] = await Promise.all([getLearn(), getEngine()]);
      setLoadError("");
      setLearn(nextLearn);
      if (!settingsTouched.current) {
        setAuto(nextLearn.settings.auto);
        setIntervalMinutes(String(nextLearn.settings.intervalMinutes));
      }
      setEngine(nextEngine);
      const before = previousJob.current;
      if (before?.active && !nextEngine.job.active && nextEngine.job.ok) {
        onEngineChanged?.();
      }
      previousJob.current = nextEngine.job;
    } catch (cause) {
      setLoadError(errorText(cause));
    }
  }, [onEngineChanged]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await reload();
      if (alive) timer = setTimeout(() => void tick(), 1500);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [reload]);

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault();
    const value = target.trim();
    if (value.length === 0 || adding) return;
    setAdding(true);
    setNotice(null);
    try {
      const result = await addLearnSource({ kind, target: value });
      setTarget("");
      setNotice({
        text: result.duplicate
          ? "این منبع از قبل ذخیره شده بود."
          : "منبع اضافه شد. برای یادگیری، همگام‌سازی کن.",
      });
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    } finally {
      setAdding(false);
    }
  }

  async function handleRemoveSource(id: string) {
    if (!window.confirm("این منبع و دانش ذخیره‌شده‌اش حذف شود؟")) return;
    setNotice(null);
    try {
      await removeLearnSource(id);
      setNotice({ text: "منبع حذف شد." });
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    }
  }

  async function handleSync(id?: string) {
    setNotice(null);
    try {
      const result = await syncLearn(id);
      setNotice({
        text: result.started
          ? "همگام‌سازی شروع شد…"
          : result.syncing
            ? "همگام‌سازی دیگری در جریان است."
            : "منبع فعالی برای همگام‌سازی نیست.",
      });
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    }
  }

  async function handleSaveSettings(event: React.FormEvent) {
    event.preventDefault();
    const minutes = Number(intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
      setNotice({ text: "فاصله باید بین ۱ تا ۱۴۴۰ دقیقه باشد.", error: true });
      return;
    }
    setSavingSettings(true);
    setNotice(null);
    try {
      const saved = await saveLearnSettings({
        enabled: auto,
        intervalMinutes: Math.floor(minutes),
      });
      setLearn(saved);
      setIntervalMinutes(String(saved.settings.intervalMinutes));
      settingsTouched.current = false;
      setNotice({ text: "تنظیمات یادگیری ذخیره شد." });
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleInstallRuntime() {
    setBusyAction("runtime");
    setNotice(null);
    try {
      await installEngineRuntime();
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    } finally {
      setBusyAction("");
    }
  }

  async function handlePull(model: string) {
    setBusyAction(model);
    setNotice(null);
    try {
      await pullEngineModel(model);
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    } finally {
      setBusyAction("");
    }
  }

  async function handleRemoveModel(model: string) {
    if (!window.confirm(`مدل ${model} و فایل آن حذف شود؟`)) return;
    setBusyAction(model);
    setNotice(null);
    try {
      await removeEngineModel(model);
      await reload();
    } catch (cause) {
      setNotice({ text: errorText(cause), error: true });
    } finally {
      setBusyAction("");
    }
  }

  const lastSynced =
    learn?.sources
      .map((source) => source.lastSyncedAt)
      .filter((value): value is string => value !== null)
      .sort()
      .at(-1) ?? null;
  const job = engine?.job;
  const percent =
    job && job.totalBytes > 0
      ? Math.max(0, Math.min(100, Math.round((job.completedBytes / job.totalBytes) * 100)))
      : 0;
  const jobLabel =
    job?.kind === "install"
      ? "دانلود موتور llama.cpp"
      : job?.kind === "pull"
        ? `دانلود مدل ${job.target ?? ""}`
        : job?.kind === "remove"
          ? `حذف مدل ${job.target ?? ""}`
          : "";

  return (
    <section className="panel">
      {loadError.length > 0 && <div className="banner banner-error">{loadError}</div>}
      {notice && (
        <div className={`notice ${notice.error ? "notice-error" : ""}`}>{notice.text}</div>
      )}
      <div className="resource-stack">
        <div className="card">
          <h2>منابع یادگیری</h2>
          <p className="hint resource-lead">
            Kia از پوشهٔ پروژه، ریپازیتوری گیت‌هاب، صفحهٔ وب و یادداشت‌ها یاد می‌گیرد و دانش را در
            پاسخ‌های گفتگو به کار می‌برد.
          </p>

          <form className="source-form" onSubmit={(event) => void handleAdd(event)}>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as KnowledgeSourceKind)}
              aria-label="نوع منبع"
            >
              {(Object.keys(KIND_LABELS) as KnowledgeSourceKind[]).map((value) => (
                <option key={value} value={value}>
                  {KIND_LABELS[value]}
                </option>
              ))}
            </select>
            <input
              className="text-input"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder={KIND_HINTS[kind]}
              dir={kind === "note" || kind === "project" ? "auto" : "ltr"}
              disabled={adding}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={adding || target.trim().length === 0}
            >
              افزودن
            </button>
          </form>

          <div className="actions-row">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void handleSync()}
              disabled={!learn || learn.syncing || learn.sources.length === 0}
            >
              همگام‌سازی همه
            </button>
            <span className="hint-inline">
              {learn?.syncing
                ? "در حال همگام‌سازی…"
                : learn?.lastRun
                  ? `آخرین همگام‌سازی: ${learn.lastRun.synced}/${learn.lastRun.sources} منبع، ${learn.lastRun.added} تکهٔ تازه، ${learn.lastRun.embedded} embedding`
                  : lastSynced
                    ? `آخرین همگام‌سازی: ${formatTime(lastSynced)}`
                    : "هنوز همگام‌سازی نشده."}
            </span>
          </div>
          {learn?.lastRun && learn.lastRun.errors.length > 0 && (
            <p className="hint hint-error">خطاها: {learn.lastRun.errors.join(" · ")}</p>
          )}
          {learn?.error && <p className="hint hint-error">{learn.error}</p>}

          <div className="settings-inline">
            <form className="auto-form" onSubmit={(event) => void handleSaveSettings(event)}>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={auto}
                  onChange={(event) => {
                    settingsTouched.current = true;
                    setAuto(event.target.checked);
                  }}
                />
                <span>یادگیری خودکار در پس‌زمینه</span>
              </label>
              <label className="interval-label">
                <span>هر</span>
                <input
                  className="text-input interval-input"
                  type="number"
                  min={1}
                  max={1440}
                  value={intervalMinutes}
                  onChange={(event) => {
                    settingsTouched.current = true;
                    setIntervalMinutes(event.target.value);
                  }}
                  dir="ltr"
                />
                <span>دقیقه</span>
              </label>
              <button type="submit" className="btn btn-ghost" disabled={savingSettings}>
                ذخیره
              </button>
            </form>
            {learn && !learn.embeddingReady && (
              <p className="hint">
                مدل embedding («{learn.settings.embeddingModel}») آماده نیست؛ متن‌ها ذخیره می‌شوند و
                جستجوی کلیدواژه کار می‌کند، اما جستجوی معنایی نه.
              </p>
            )}
          </div>

          <div className="source-list">
            {learn && learn.sources.length === 0 && (
              <p className="empty-note">هنوز منبعی اضافه نشده.</p>
            )}
            {learn?.sources.map((source) => (
              <div key={source.id} className="source-row">
                <div className="source-main">
                  <div className="source-top">
                    <span className="badge badge-info">{KIND_LABELS[source.kind]}</span>
                    <span className="source-target" dir="auto">
                      {source.title || source.target}
                    </span>
                    {!source.enabled && <span className="badge badge-warn">غیرفعال</span>}
                  </div>
                  <div className="source-meta">
                    <span>{source.chunks} تکه</span>
                    <span>آخرین همگام‌سازی: {formatTime(source.lastSyncedAt)}</span>
                  </div>
                  {source.lastError && <div className="hint hint-error">{source.lastError}</div>}
                </div>
                <div className="source-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => void handleSync(source.id)}
                    disabled={learn.syncing}
                  >
                    همگام‌سازی
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small btn-danger"
                    onClick={() => void handleRemoveSource(source.id)}
                  >
                    حذف
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <h2>موتور و مدل‌ها</h2>
          <p className="hint resource-lead">
            Kia مدل‌های باز GGUF را با موتور llama.cpp روی همین رایانه اجرا می‌کند. دانلودها با
            درخواست تو انجام می‌شوند.
          </p>

          {engine && (
            <dl className="kv">
              <dt>موتور</dt>
              <dd>
                {engine.runtime.installed ? (
                  <span className="badge badge-ok">نصب است ({engine.runtime.version})</span>
                ) : (
                  <span className="badge badge-warn">نصب نیست</span>
                )}
              </dd>
              <dt>پوشهٔ مدل‌ها</dt>
              <dd dir="ltr">{engine.modelsDir}</dd>
            </dl>
          )}
          {engine && !engine.runtime.installed && (
            <div className="row">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleInstallRuntime()}
                disabled={busyAction.length > 0 || job?.active === true}
              >
                نصب موتور (حدود ۱۸ مگابایت)
              </button>
            </div>
          )}

          {job?.active && (
            <div className="job-box">
              <div className="job-label">{jobLabel}…</div>
              {job.totalBytes > 0 && (
                <div className="progress">
                  <div className="progress-bar" style={{ width: `${percent}%` }} />
                </div>
              )}
              {job.totalBytes > 0 && (
                <div className="hint" dir="ltr">
                  {formatBytes(job.completedBytes)} / {formatBytes(job.totalBytes)} ({percent}%)
                </div>
              )}
            </div>
          )}
          {job?.done && job.ok === false && job.error && (
            <div className="banner banner-error banner-inline">{job.error}</div>
          )}

          <div className="model-list">
            {engine?.catalog.map((model) => (
              <div key={model.id} className="model-row">
                <div className="model-main">
                  <div className="model-id" dir="ltr">
                    {model.id}
                    {model.supportsEmbedding && <span className="badge badge-gold">embedding</span>}
                    {model.installed && <span className="badge badge-ok">نصب‌شده</span>}
                  </div>
                  <div className="model-meta" dir="ltr">
                    {model.parameterSize} · {model.quantization} · {formatBytes(model.sizeBytes)}
                    {model.contextWindow > 0
                      ? ` · ctx ${Math.round(model.contextWindow / 1024)}K`
                      : ""}
                  </div>
                </div>
                {model.installed ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small btn-danger"
                    onClick={() => void handleRemoveModel(model.id)}
                    disabled={busyAction.length > 0 || job?.active === true}
                  >
                    حذف
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    onClick={() => void handlePull(model.id)}
                    disabled={busyAction.length > 0 || job?.active === true}
                  >
                    نصب ({formatBytes(model.sizeBytes)})
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
