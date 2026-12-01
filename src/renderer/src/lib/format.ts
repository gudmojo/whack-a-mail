export interface FormatOptions {
  /** BCP 47 locale; defaults to the system locale. */
  locale?: string;
  /** IANA time zone; defaults to the system time zone. */
  timeZone?: string;
}

function dayKey(epochMs: number, timeZone: string | undefined): string {
  // en-CA formats as YYYY-MM-DD, which makes calendar days comparable as strings.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(epochMs);
}

/**
 * Compact date/time for a list row:
 * today → time only, earlier this year → day, month and time, older → day, month and year.
 */
export function formatWhen(receivedAt: number, now: number, options: FormatOptions = {}): string {
  const { locale, timeZone } = options;
  const received = dayKey(receivedAt, timeZone);
  const today = dayKey(now, timeZone);

  if (received === today) {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' }).format(
      receivedAt,
    );
  }
  if (received.slice(0, 4) === today.slice(0, 4)) {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(receivedAt);
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(receivedAt);
}

/** Full date and time, used as the tooltip of a row's date. */
export function formatFull(receivedAt: number, options: FormatOptions = {}): string {
  return new Intl.DateTimeFormat(options.locale, {
    timeZone: options.timeZone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(receivedAt);
}

const ACCOUNT_COLORS = ['#19f0ff', '#ff2bd6', '#b8ff3d', '#ffb347', '#8a5cff', '#3dffb0'] as const;

/** A stable neon colour per account, so it is obvious at a glance which mailbox is on screen. */
export function accountColor(accountId: string): string {
  let hash = 0;
  for (let i = 0; i < accountId.length; i++) {
    hash = (hash * 31 + accountId.charCodeAt(i)) >>> 0;
  }
  return ACCOUNT_COLORS[hash % ACCOUNT_COLORS.length] as string;
}

export function accountInitial(email: string): string {
  return (email.trim()[0] ?? '?').toUpperCase();
}
