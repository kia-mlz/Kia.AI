import { useCallback, useEffect, useState } from "react";
import {
  type AccountState,
  type DeviceSession,
  getAccount,
  getAccountSessions,
  loginAccount,
  logoutAccount,
  revokeAccountSession,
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
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadSessions = useCallback(async () => {
    try {
      const data = await getAccountSessions();
      setSessions(data.sessions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "فهرست دستگاه‌ها خوانده نشد.");
    }
  }, []);

  const loadAccount = useCallback(async () => {
    try {
      const state = await getAccount();
      setAccount(state);
      if (state.signedIn) await loadSessions();
      else setSessions([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "وضعیت حساب خوانده نشد.");
    }
  }, [loadSessions]);

  useEffect(() => {
    if (apiDown) return;
    void loadAccount();
  }, [apiDown, loadAccount]);

  async function signIn() {
    if (busy) return;
    setError("");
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

  async function signOut() {
    if (busy) return;
    setError("");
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

      {error.length > 0 && <p className="hint hint-error">{error}</p>}
    </div>
  );
}
