/**
 * Display formatting only. Amounts arrive as exact decimal strings and are passed to
 * Intl.NumberFormat AS STRINGS (exact decimal formatting), never converted to JS numbers.
 */
type DecimalLike = string;

const moneyFormatters = new Map<string, Intl.NumberFormat>();

export function formatMoney(value: DecimalLike | null, currency: string, opts: { compact?: boolean } = {}): string {
  if (value === null) return "—";
  const key = `${currency}:${opts.compact ? "c" : "f"}`;
  let f = moneyFormatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      notation: opts.compact ? "compact" : "standard",
      maximumFractionDigits: opts.compact ? 1 : 2,
      minimumFractionDigits: opts.compact ? 0 : 2,
    });
    moneyFormatters.set(key, f);
  }
  return f.format(value as Intl.StringNumericLiteral);
}

const integer = new Intl.NumberFormat("en-US");
export function formatCount(value: number | null): string {
  return value === null ? "—" : integer.format(value);
}

export function formatPercent(value: string | null): string {
  return value === null ? "—" : `${value}%`;
}

/** Signed change label, e.g. "+12.50%" / "−3.10 pts". */
export function formatChange(value: string | null, unit: "%" | "pts" = "%"): string {
  if (value === null) return "—";
  const n = value.startsWith("-") ? value.slice(1) : value;
  const sign = value.startsWith("-") ? "−" : value === "0.00" ? "" : "+";
  return unit === "%" ? `${sign}${n}%` : `${sign}${n} pts`;
}

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
/** Formats a store-local calendar date ("YYYY-MM-DD") without shifting it through a timezone. */
export function formatLocalDate(date: string): string {
  return dateFmt.format(new Date(`${date}T00:00:00Z`));
}

/** Formats an instant in the store's timezone. */
export function formatInstant(value: Date | string | null, timezone: string): string {
  if (value === null) return "Never";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
    timeZoneName: "short",
  }).format(new Date(value));
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
