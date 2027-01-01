import { useCallback, useEffect, useRef, useState } from "react";
import { AccountCard } from "./AccountCard.tsx";
import {
  type ChatResponse,
  getMessages,
  getModels,
  getSessions,
  getStatus,
  MODE_LABELS,
  type ModelOption,
  PERMISSION_MODES,
  type PermissionMode,
  type SessionSummary,
  type StatusResponse,
  type StoredMessage,
  saveSettings,
  sendChat,
  type ToolActivity,
} from "./api.ts";
import { BrandView } from "./BrandView.tsx";
import { Wordmark } from "./Logo.tsx";
import { ResourcesView } from "./ResourcesView.tsx";

type View = "chat" | "brand" | "resources" | "settings";

interface DisplayMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools?: ToolActivity[];
  error?: boolean;
}

const SUGGESTIONS = [
  "فایل‌های این پروژه را فهرست کن",
  "این پروژه چه تست‌هایی دارد؟",
  "وضعیت گیت را نشان بده",
];

function toDisplay(message: StoredMessage): DisplayMessage | undefined {
  if (message.role === "tool") return undefined;
  if (message.role === "assistant" && message.content.length === 0) return undefined;
  return {
    id: message.id,
    role: message.role === "user" ? "user" : "assistant",
    content: message.content,
  };
}

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("kia.theme");
    return saved === "dark" ? "dark" : "light";
  });
  const [view, setView] = useState<View>("chat");
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [apiDown, setApiDown] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState("qwen2.5-3b-instruct");
  const [mode, setMode] = useState<PermissionMode>("ask");
  const [savedNote, setSavedNote] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadSessions = useCallback(async () => {
    try {
      const data = await getSessions();
      setSessions(data.sessions);
    } catch {
      // The connection warning is shown from the initial status load.
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("kia.theme", theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await getStatus();
        if (cancelled) return;
        setStatus(info);
        setModel(info.model);
        setMode(info.mode);
        await loadSessions();
        try {
          const list = await getModels();
          if (!cancelled && list.ok) setModels(list.models);
        } catch {
          // Model list is optional.
        }
      } catch {
        if (!cancelled) setApiDown(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSessions]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  async function openSession(id: string) {
    setView("chat");
    setActiveId(id);
    setMessages([]);
    try {
      const data = await getMessages(id);
      setMessages(
        data.messages.flatMap((message) => {
          const item = toDisplay(message);
          return item ? [item] : [];
        }),
      );
    } catch (cause) {
      setMessages([
        {
          id: "load-error",
          role: "assistant",
          content: cause instanceof Error ? cause.message : String(cause),
          error: true,
        },
      ]);
    }
  }

  function newChat() {
    setView("chat");
    setActiveId(null);
    setMessages([]);
    setInput("");
  }

  async function submit(text: string) {
    const trimmed = text.trim();
    if (trimmed.length === 0 || sending || apiDown) return;
    setInput("");
    setMessages((current) => [
      ...current,
      { id: `local-${Date.now()}`, role: "user", content: trimmed },
    ]);
    setSending(true);
    try {
      const response: ChatResponse = await sendChat({
        text: trimmed,
        ...(activeId ? { sessionId: activeId } : {}),
        model,
        mode,
      });
      setActiveId(response.sessionId);
      setMessages((current) => [
        ...current,
        response.ok
          ? {
              id: `answer-${Date.now()}`,
              role: "assistant",
              content: response.text,
              tools: response.tools ?? [],
            }
          : {
              id: `answer-${Date.now()}`,
              role: "assistant",
              content: response.error ?? "درخواست ناموفق بود.",
              tools: response.tools ?? [],
              error: true,
            },
      ]);
      await loadSessions();
    } catch (cause) {
      setMessages((current) => [
        ...current,
        {
          id: `answer-${Date.now()}`,
          role: "assistant",
          content: cause instanceof Error ? cause.message : String(cause),
          error: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  const refreshRuntime = useCallback(async () => {
    try {
      const [info, list] = await Promise.all([getStatus(), getModels()]);
      setStatus(info);
      if (list.ok) setModels(list.models);
    } catch {
      // The status bar reports a lost connection.
    }
  }, []);

  async function persistSettings() {
    try {
      const saved = await saveSettings({ model, mode });
      setModel(saved.model);
      setMode(saved.mode);
      setSavedNote("ذخیره شد.");
      setTimeout(() => setSavedNote(""), 2000);
    } catch (cause) {
      setSavedNote(cause instanceof Error ? cause.message : "ذخیره نشد.");
    }
  }

  const activeTitle = sessions.find((session) => session.id === activeId)?.title ?? "گفتگوی تازه";
  const serverOk = status?.modelServer.ok === true;
  const cloud = status?.backend === "cloud";

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Wordmark compact />
        </div>

        <button type="button" className="btn btn-primary btn-block" onClick={newChat}>
          <span className="btn-plus">+</span>
          گفتگوی تازه
        </button>

        <nav className="nav" aria-label="بخش‌ها">
          <button
            type="button"
            className={`nav-item ${view === "chat" ? "active" : ""}`}
            onClick={() => setView("chat")}
          >
            <span className="nav-icon">◈</span>
            گفتگو
          </button>
          <button
            type="button"
            className={`nav-item ${view === "brand" ? "active" : ""}`}
            onClick={() => setView("brand")}
          >
            <span className="nav-icon">◐</span>
            هویت بصری
          </button>
          <button
            type="button"
            className={`nav-item ${view === "resources" ? "active" : ""}`}
            onClick={() => setView("resources")}
          >
            <span className="nav-icon">▤</span>
            منابع و مدل‌ها
          </button>
          <button
            type="button"
            className={`nav-item ${view === "settings" ? "active" : ""}`}
            onClick={() => setView("settings")}
          >
            <span className="nav-icon">⚙</span>
            تنظیمات
          </button>
        </nav>

        <div className="sessions">
          <div className="section-label">گفتگوهای اخیر</div>
          {sessions.length === 0 && <p className="empty-note">هنوز گفتگویی ذخیره نشده.</p>}
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className={`session-item ${session.id === activeId ? "active" : ""}`}
              onClick={() => void openSession(session.id)}
            >
              <span className="session-title">{session.title}</span>
              <span className="session-time">{session.updatedAt.slice(0, 10)}</span>
            </button>
          ))}
        </div>

        <div className="sidebar-footer">
          <span
            className={`status-dot ${apiDown ? "bad" : serverOk ? "ok" : "warn"}`}
            aria-hidden="true"
          />
          <span>
            {apiDown
              ? "سرور محلی در دسترس نیست"
              : serverOk
                ? cloud
                  ? "سرور ابری آماده است"
                  : "موتور محلی آماده است"
                : cloud
                  ? "سرور ابری در دسترس نیست"
                  : "موتور محلی در دسترس نیست"}
          </span>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-title">
            <h1>
              {view === "chat"
                ? activeTitle
                : view === "brand"
                  ? "هویت بصری KiaDot"
                  : view === "resources"
                    ? "منابع یادگیری و مدل‌ها"
                    : "تنظیمات"}
            </h1>
          </div>
          <div className="topbar-controls">
            <label className="field">
              <span>مدل</span>
              <select value={model} onChange={(event) => setModel(event.target.value)} dir="ltr">
                {!models.some((option) => option.id === model) && (
                  <option value={model}>{model}</option>
                )}
                {models.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>مجوز</span>
              <select
                value={mode}
                onChange={(event) => setMode(event.target.value as PermissionMode)}
              >
                {PERMISSION_MODES.map((value) => (
                  <option key={value} value={value}>
                    {MODE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
              title={theme === "light" ? "تم تیره" : "تم روشن"}
            >
              {theme === "light" ? "☾" : "☀"}
            </button>
          </div>
        </header>

        {apiDown && (
          <div className="banner banner-error">
            سرور محلی پاسخ نمی‌دهد. آن را با <code>bun run --cwd apps/desktop server</code> اجرا کن.
          </div>
        )}

        {view === "chat" && (
          <section className="chat">
            <div className="messages">
              {messages.length === 0 && (
                <div className="hero">
                  <Wordmark />
                  <p className="hero-lead">
                    {cloud
                      ? "دستیار Kia.AI روی سرور ابری. برای گفتگو با حساب Kia.AI وارد شو یا کلید API را در تنظیمات بررسی کن."
                      : "دستیار محلی تو. روی رایانه‌ی خودت کار می‌کند؛ بدون سرویس پولی و بدون ارسال داده به بیرون."}
                  </p>
                  <div className="chips">
                    {SUGGESTIONS.map((text) => (
                      <button
                        key={text}
                        type="button"
                        className="chip"
                        onClick={() => setInput(text)}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((message) => (
                <article
                  key={message.id}
                  className={`bubble ${message.role === "user" ? "bubble-user" : "bubble-assistant"} ${
                    message.error ? "bubble-error" : ""
                  }`}
                >
                  {message.role === "assistant" && !message.error && (
                    <span className="avatar" aria-hidden="true">
                      ✦
                    </span>
                  )}
                  <div className="bubble-body">
                    {message.tools && message.tools.length > 0 && (
                      <div className="tool-list">
                        {message.tools.map((tool) => (
                          <details
                            key={`${message.id}-${tool.id}`}
                            className={`tool-card tool-${tool.status}`}
                          >
                            <summary>
                              <span className="tool-name" dir="ltr">
                                {tool.name}
                              </span>
                              <span className="tool-status">
                                {tool.status === "ok"
                                  ? "انجام شد"
                                  : tool.status === "denied"
                                    ? "رد شد"
                                    : tool.status === "error"
                                      ? "خطا"
                                      : "نیاز به اجازه"}
                              </span>
                            </summary>
                            <pre className="tool-output" dir="ltr">
                              {tool.output}
                            </pre>
                          </details>
                        ))}
                      </div>
                    )}
                    {message.content.length > 0 && (
                      <p className="bubble-text" dir="auto">
                        {message.content}
                      </p>
                    )}
                  </div>
                </article>
              ))}
              {sending && (
                <article className="bubble bubble-assistant">
                  <span className="avatar" aria-hidden="true">
                    ✦
                  </span>
                  <div className="bubble-body">
                    <p className="bubble-text typing">در حال فکر کردن…</p>
                  </div>
                </article>
              )}
              <div ref={bottomRef} />
            </div>

            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void submit(input);
              }}
            >
              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void submit(input);
                  }
                }}
                placeholder="پیامت را بنویس… (Enter برای ارسال، Shift+Enter برای خط تازه)"
                rows={2}
                disabled={sending || apiDown}
              />
              <button
                type="submit"
                className="btn btn-accent btn-send"
                disabled={sending || apiDown || input.trim().length === 0}
              >
                ارسال
              </button>
            </form>
            <div className="composer-hint">
              پوشه‌ی کاری: <code dir="ltr">{status?.workspace ?? "…"}</code>
              {" · "}
              ابزارهای نیازمند اجازه در این نسخه رد می‌شوند.
            </div>
          </section>
        )}

        {view === "settings" && (
          <section className="panel">
            <div className="card-grid">
              <div className="card">
                <h2>وضعیت</h2>
                <dl className="kv">
                  <dt>سرور مدل</dt>
                  <dd>
                    {apiDown
                      ? "در دسترس نیست"
                      : status
                        ? serverOk
                          ? `آماده (${status.modelServer.version ?? "موتور محلی"})`
                          : "در دسترس نیست"
                        : "…"}
                  </dd>
                  <dt>موتور / پوشهٔ مدل‌ها</dt>
                  <dd dir="ltr">{status?.modelServer.url ?? "~/.kia/models"}</dd>
                  <dt>پایگاه داده</dt>
                  <dd dir="ltr">
                    {status ? `${status.database.path} (v${status.database.schemaVersion})` : "…"}
                  </dd>
                  <dt>پوشه‌ی کاری</dt>
                  <dd dir="ltr">{status?.workspace ?? "…"}</dd>
                </dl>
                {status && !serverOk && !apiDown && (
                  <p className="hint">
                    {status.modelServer.error ??
                      "موتور محلی را آماده کن (kia engine install و kia models pull) تا گفتگو کار کند."}
                  </p>
                )}
              </div>
              <div className="card">
                <h2>پیش‌فرض‌ها</h2>
                <label className="field field-block">
                  <span>مدل پیش‌فرض</span>
                  <select
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    dir="ltr"
                  >
                    {!models.some((option) => option.id === model) && (
                      <option value={model}>{model}</option>
                    )}
                    {models.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field field-block">
                  <span>حالت اجازه</span>
                  <select
                    value={mode}
                    onChange={(event) => setMode(event.target.value as PermissionMode)}
                  >
                    {PERMISSION_MODES.map((value) => (
                      <option key={value} value={value}>
                        {MODE_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void persistSettings()}
                    disabled={apiDown}
                  >
                    ذخیره
                  </button>
                  {savedNote.length > 0 && <span className="hint">{savedNote}</span>}
                </div>
              </div>
              <AccountCard apiDown={apiDown} />
            </div>
          </section>
        )}

        {view === "brand" && <BrandView />}

        {view === "resources" && <ResourcesView onEngineChanged={() => void refreshRuntime()} />}
      </main>
    </div>
  );
}
