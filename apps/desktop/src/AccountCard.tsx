import { useCallback, useEffect, useState } from "react";
import {
  type AccountState,
  type ApiKeyRecord,
  createApiKey,
  type DeviceSession,
  getAccount,
  getAccountSessions,
  getApiKeys,
  loginAccount,
  logoutAccount,
  requestPasswordReset,
  requestVerifyEmail,
  revokeAccountSession,
  revokeApiKey,
} from "./api.ts";

interface AccountCardProps {
  apiDown: boolean;
}

function shortDate(value: string): string {
  return value.length >= 10 ? value.slice(0, 10) : value;
}

export function AccountCard({ apiDown }: AccountCardProps) {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [keyLabel, setKeyLabel] = useState("");
  const [newKey, setNewKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadSessions = useCallback(async () => {
    try {
      const data = await getAccountSessions();
      setSessions(data.sessions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "فهرست دستگاه‌ها خوانده نشد.");
    }
  }, []);

  const loadKeys = useCallback(async () => {
    try {
      const data = await getApiKeys();
      setKeys(data.keys);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "فهرست کلیدها خوانده نشد.");
    }
  }, []);

  const loadAccount = useCallback(async () => {
    try {
      const state = await getAccount();
      setAccount(state);
      if (state.signedIn) {
        await Promise.all([loadSessions(), loadKeys()]);
      } else {
        setSessions([]);
        setKeys([]);
        setNewKey("");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "وضعیت حساب خوانده نشد.");
    }
  }, [loadKeys, loadSessions]);

  useEffect(() => {
    if (apiDown) return;
    void loadAccount();
  }, [apiDown, loadAccount]);

  async function signIn() {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await loginAccount({ email, password });
      setPassword("");
      await loadAccount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ورود انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function forgotPassword() {
    if (busy || email.trim().length === 0) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setNotice("اگر این ایمیل حسابی داشته باشد، لینک بازیابی رمز فرستاده شد.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "درخواست بازیابی رمز انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function sendVerification() {
    if (busy || !user) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await requestVerifyEmail(user.email);
      setNotice("لینک تأیید ایمیل فرستاده شد. صندوق ایمیل را ببین.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارسال لینک تأیید انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await logoutAccount();
      await loadAccount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "خروج انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await revokeAccountSession(id);
      await loadAccount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "پایان دادن به نشست انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function addKey() {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const created = await createApiKey(keyLabel.trim());
      setNewKey(created.key);
      setKeyLabel("");
      await loadKeys();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ساخت کلید انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function removeKey(id: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await revokeApiKey(id);
      await loadKeys();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "لغو کلید انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  const user = account?.user ?? null;

  return (
    <div className="card">
      <h2>حساب ابری Kia.AI</h2>
      {account === null && <p className="hint">در حال خواندن وضعیت حساب…</p>}

      {account && !account.cloud.configured && (
        <p className="hint">
          حالت ابری فعال نیست. برای ورود، سرور محلی را با <code dir="ltr">KIA_CLOUD_API_URL</code>{" "}
          اجرا کن.
        </p>
      )}

      {account?.cloud.configured && !account.signedIn && (
        <>
          {account.staticKey && (
            <p className="hint">
              کلید API از <code dir="ltr">KIA_CLOUD_API_KEY</code> فعال است و به‌جای حساب استفاده
              می‌شود.
            </p>
          )}
          <label className="field field-block">
            <span>ایمیل</span>
            <input
              type="email"
              dir="ltr"
              value={email}
              autoComplete="username"
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label className="field field-block">
            <span>رمز عبور</span>
            <input
              type="password"
              dir="ltr"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void signIn();
                }
              }}
            />
          </label>
          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void signIn()}
              disabled={busy || email.trim().length === 0 || password.length === 0}
            >
              {busy ? "در حال ورود…" : "ورود"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void forgotPassword()}
              disabled={busy || email.trim().length === 0}
            >
              رمز عبور را فراموش کردی؟
            </button>
          </div>
          <p className="hint">
            نشست فقط در حافظه سرور محلی می‌ماند و با بستن آن پاک می‌شود. رمز عبور روی این رایانه ذخیره
            نمی‌شود.
          </p>
        </>
      )}

      {account?.signedIn && user && (
        <>
          <dl className="kv">
            <dt>ایمیل</dt>
            <dd dir="ltr">{user.email}</dd>
            <dt>سازمان</dt>
            <dd dir="ltr">{user.tenantId}</dd>
            <dt>وضعیت ایمیل</dt>
            <dd>
              <span className={`badge ${user.emailVerified ? "badge-ok" : "badge-warn"}`}>
                {user.emailVerified ? "تأییدشده" : "تأییدنشده"}
              </span>
              {!user.emailVerified && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void sendVerification()}
                  disabled={busy}
                >
                  ارسال لینک تأیید ایمیل
                </button>
              )}
            </dd>
            <dt>سرور ابری</dt>
            <dd dir="ltr">{account.cloud.url ?? "—"}</dd>
          </dl>

          <h3>دستگاه‌های واردشده</h3>
          {sessions.length === 0 && <p className="hint">نشست فعالی ثبت نشده است.</p>}
          <ul className="session-list">
            {sessions.map((item) => (
              <li key={item.id} className="session-row">
                <span className="session-meta">
                  <strong dir="auto">{item.deviceName || "دستگاه بی‌نام"}</strong>
                  {item.current && <span className="badge badge-ok">این دستگاه</span>}
                  <span className="hint" dir="ltr">
                    {shortDate(item.createdAt)}
                    {item.lastUsedAt ? ` · آخرین استفاده ${shortDate(item.lastUsedAt)}` : ""}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void revoke(item.id)}
                  disabled={busy}
                >
                  پایان دادن
                </button>
              </li>
            ))}
          </ul>

          <h3>کلیدهای API</h3>
          <p className="hint">
            کلید API برای اسکریپت‌ها و خط فرمان است. کلید فقط یک بار نشان داده می‌شود و روی دیسک ذخیره
            نمی‌شود.
          </p>
          {keys.length === 0 && <p className="hint">هنوز کلیدی ساخته نشده است.</p>}
          <ul className="session-list">
            {keys.map((item) => (
              <li key={item.id} className="session-row">
                <span className="session-meta">
                  <strong dir="auto">{item.label || "API key"}</strong>
                  <span className={`badge ${item.revokedAt ? "badge-error" : "badge-ok"}`}>
                    {item.revokedAt ? "لغوشده" : "فعال"}
                  </span>
                  <span className="hint" dir="ltr">
                    {shortDate(item.createdAt)}
                    {item.lastUsedAt ? ` · آخرین استفاده ${shortDate(item.lastUsedAt)}` : ""}
                  </span>
                </span>
                {!item.revokedAt && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void removeKey(item.id)}
                    disabled={busy}
                  >
                    لغو کلید
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="row">
            <label className="field">
              <span>نام کلید</span>
              <input
                type="text"
                value={keyLabel}
                placeholder="مثلاً laptop-cli"
                onChange={(event) => setKeyLabel(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addKey();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void addKey()}
              disabled={busy}
            >
              ساخت کلید
            </button>
          </div>
          {newKey.length > 0 && (
            <div className="key-reveal">
              <p className="hint">
                این کلید فقط همین یک بار نشان داده می‌شود. آن را در جای امن نگه دار.
              </p>
              <code className="key-value" dir="ltr">
                {newKey}
              </code>
              <div className="row">
                <button type="button" className="btn btn-ghost" onClick={() => setNewKey("")}>
                  پنهان کردن
                </button>
              </div>
            </div>
          )}

          <div className="row">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void signOut()}
              disabled={busy}
            >
              خروج از حساب
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void loadAccount()}
              disabled={busy}
            >
              به‌روزرسانی
            </button>
          </div>
        </>
      )}

      {notice.length > 0 && <p className="hint">{notice}</p>}
      {error.length > 0 && <p className="hint hint-error">{error}</p>}
    </div>
  );
}
