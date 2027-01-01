/** Gold geometric mark inspired by the KiaDot brand book. */
export function KiaMark({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label="نشان کیا"
      className="kia-mark"
    >
      <defs>
        <linearGradient id="kia-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd98a" />
          <stop offset="0.55" stopColor="#f8c860" />
          <stop offset="1" stopColor="#e5a83f" />
        </linearGradient>
      </defs>
      <path d="M32 3 L57 17.5 V46.5 L32 61 L7 46.5 V17.5 Z" fill="url(#kia-gold)" />
      <path
        d="M23 17 h8 v12.5 L44 17 h9.5 L38 32.5 54 47 h-9.5 L31 34 v13 h-8 Z"
        fill="currentColor"
        className="kia-mark-cut"
      />
      <circle cx="48" cy="14" r="4" fill="url(#kia-gold)" />
    </svg>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`wordmark ${compact ? "compact" : ""}`}>
      <KiaMark size={compact ? 30 : 44} />
      <div className="wordmark-text">
        <span className="wordmark-name" dir="ltr">
          KiaDot
        </span>
        {!compact && <span className="wordmark-sub">دستیار هوش مصنوعی محلی</span>}
      </div>
    </div>
  );
}
