import { describe, expect, it } from 'vitest';
import { accountColor, accountInitial, formatFull, formatWhen } from './format';

const utc = { locale: 'en-GB', timeZone: 'UTC' };
const NOW = Date.UTC(2026, 11, 1, 15, 30); // 1 Dec 2026, 15:30 UTC

describe('formatWhen', () => {
  it('shows only the time for today', () => {
    expect(formatWhen(Date.UTC(2026, 11, 1, 9, 5), NOW, utc)).toBe('09:05');
  });

  it('shows day, month and time for earlier this year', () => {
    expect(formatWhen(Date.UTC(2026, 10, 28, 14, 32), NOW, utc)).toBe('28 Nov, 14:32');
  });

  it('shows the year instead of the time for older mail', () => {
    expect(formatWhen(Date.UTC(2025, 2, 3, 8, 0), NOW, utc)).toBe('3 Mar 2025');
  });

  it('decides what "today" is in the given time zone', () => {
    // 23:30 UTC on 30 Nov is already 1 Dec in Tokyo, where "now" is 2 Dec 00:30.
    const lateEvening = Date.UTC(2026, 10, 30, 23, 30);
    expect(formatWhen(lateEvening, NOW, utc)).toBe('30 Nov, 23:30');
    expect(formatWhen(lateEvening, NOW, { locale: 'en-GB', timeZone: 'Asia/Tokyo' })).toBe('1 Dec, 08:30');
    expect(formatWhen(NOW - 60_000, NOW, { locale: 'en-GB', timeZone: 'Asia/Tokyo' })).toBe('00:29');
  });

  it('follows the locale', () => {
    expect(formatWhen(Date.UTC(2026, 10, 28, 14, 32), NOW, { locale: 'en-US', timeZone: 'UTC' })).toMatch(
      /^Nov 28, 0?2:32\sPM$/,
    );
  });
});

describe('formatFull', () => {
  it('spells out the whole date and time', () => {
    expect(formatFull(Date.UTC(2026, 10, 28, 14, 32), utc)).toMatch(/^Saturday,? 28 November 2026 at 14:32$/);
  });
});

describe('account helpers', () => {
  it('gives each account a stable colour', () => {
    expect(accountColor('ada@example.com')).toBe(accountColor('ada@example.com'));
    expect(accountColor('ada@example.com')).toMatch(/^#[0-9a-f]{6}$/);
    const colours = new Set(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com'].map(accountColor));
    expect(colours.size).toBeGreaterThan(1);
  });

  it('uses the first letter of the address as the avatar', () => {
    expect(accountInitial('ada@example.com')).toBe('A');
    expect(accountInitial('  ')).toBe('?');
  });
});
