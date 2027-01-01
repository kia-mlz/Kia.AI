import { Wordmark } from "./Logo.tsx";

const PALETTE = [
  { name: "سرمه‌ای برند", token: "--kia-navy", hex: "#0C1424", note: "متن، سربرگ تیره، کارت تیره" },
  {
    name: "طلایی نشان",
    token: "--kia-gold",
    hex: "#F8C860",
    note: "نشان، دکمه‌ی تأکیدی، برجسته‌سازی",
  },
  {
    name: "بنفش اقدام",
    token: "--kia-indigo",
    hex: "#6060F8",
    note: "دکمه‌ی اصلی، لینک، حالت فعال",
  },
  {
    name: "آبی اطلاعات",
    token: "--kia-blue",
    hex: "#6090F8",
    note: "پیام کاربر، وضعیت اطلاع‌رسانی",
  },
  { name: "سبز موفقیت", token: "--kia-mint", hex: "#28C890", note: "انجام شد، وضعیت سالم" },
  { name: "سبز تیره", token: "--kia-green", hex: "#108060", note: "نوار پیشرفت، نشان موفقیت" },
  {
    name: "مرجانی هشدار",
    token: "--kia-coral",
    hex: "#F87040",
    note: "هشدار ملایم، برچسب نیاز به توجه",
  },
  { name: "قرمز خطا", token: "--kia-red", hex: "#E02818", note: "خطا، رد شدن، خطر" },
  { name: "پس‌زمینه", token: "--kia-surface", hex: "#FCFBFE", note: "پس‌زمینه‌ی صفحه" },
  { name: "سطح کارت", token: "--kia-card", hex: "#FFFFFF", note: "کارت، کادر ورودی" },
  { name: "خط جداکننده", token: "--kia-line", hex: "#E8E6F0", note: "خط و حاشیه" },
  { name: "متن کم‌رنگ", token: "--kia-muted", hex: "#6B7185", note: "توضیح و زمان" },
];

export function BrandView() {
  return (
    <section className="panel brand">
      <div className="brand-intro">
        <Wordmark />
        <p className="hero-lead">
          هویت بصری Kia.AI از برند بوک KiaDot گرفته شده است: سرمه‌ای عمیق، طلایی گرم، و بنفش اقدام.
          رنگ‌ها از تصویر برند بوک نمونه‌برداری شده‌اند.
        </p>
      </div>

      <h2 className="section-title">پالت رنگ</h2>
      <div className="swatches">
        {PALETTE.map((color) => (
          <div key={color.token} className="swatch">
            <div className="swatch-chip" style={{ background: color.hex }} />
            <div className="swatch-meta">
              <strong>{color.name}</strong>
              <code dir="ltr">{color.hex}</code>
              <span>{color.note}</span>
            </div>
          </div>
        ))}
      </div>

      <h2 className="section-title">نشان و کلمه‌نشان</h2>
      <div className="logo-row">
        <div className="logo-card logo-light">
          <Wordmark />
        </div>
        <div className="logo-card logo-dark">
          <Wordmark />
        </div>
        <div className="logo-card logo-gold">
          <Wordmark />
        </div>
      </div>

      <h2 className="section-title">قلم و اندازه‌ها</h2>
      <div className="card">
        <p className="type-display">عنوان نمایشی — ۳۲ پیکسل</p>
        <p className="type-title">عنوان بخش — ۲۰ پیکسل</p>
        <p className="type-body">
          متن معمولی: دستیار محلی روی رایانه‌ی خودت کار می‌کند و داده را جایی نمی‌فرستد.
        </p>
        <p className="type-muted">متن کم‌رنگ برای توضیح و زمان — ۱۲ پیکسل</p>
      </div>

      <h2 className="section-title">دکمه‌ها و برچسب‌ها</h2>
      <div className="card">
        <div className="row">
          <button type="button" className="btn btn-primary">
            دکمه‌ی اصلی
          </button>
          <button type="button" className="btn btn-accent">
            دکمه‌ی طلایی
          </button>
          <button type="button" className="btn btn-ghost">
            دکمه‌ی فرعی
          </button>
          <button type="button" className="btn btn-primary" disabled>
            غیرفعال
          </button>
        </div>
        <div className="row">
          <span className="badge badge-ok">انجام شد</span>
          <span className="badge badge-warn">نیاز به اجازه</span>
          <span className="badge badge-error">خطا</span>
          <span className="badge badge-info">اطلاع</span>
          <span className="badge badge-gold">برند</span>
        </div>
      </div>

      <h2 className="section-title">کارت‌ها</h2>
      <div className="card-grid">
        <div className="card">
          <h3>کارت روشن</h3>
          <p className="hint">سطح سفید، گوشه‌ی ۱۶ پیکسل، سایه‌ی نرم.</p>
        </div>
        <div className="card card-dark">
          <h3>کارت سرمه‌ای</h3>
          <p className="hint">برای سربرگ، حالت خوش‌آمد و بخش برند.</p>
        </div>
      </div>
    </section>
  );
}
