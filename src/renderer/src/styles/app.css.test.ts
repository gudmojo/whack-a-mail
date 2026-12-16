import { describe, expect, it } from 'vitest';
import css from './app.css?raw';

/** Returns the declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|})\\s*${escaped}\\s*{([^}]*)}`, 'm').exec(css);
  if (!match) throw new Error(`No rule for ${selector}`);
  return match[1] as string;
}

describe('destructive affordance in the stylesheet', () => {
  it('gives the whack target a custom mallet cursor with a keyword fallback', () => {
    expect(rule('.whack-target')).toMatch(
      /cursor:\s*url\(['"]?\.\.\/assets\/whack-cursor\.svg['"]?\)\s+\d+\s+\d+,\s*crosshair/,
    );
  });

  it('keeps the ordinary pointer on the star button', () => {
    expect(rule('.star-button')).not.toMatch(/cursor/);
    expect(rule('button')).toMatch(/cursor:\s*pointer/);
  });

  it('turns the row danger-red on hover and focus', () => {
    const hover = /\.whack-target:hover,\s*\.whack-target:focus-visible\s*{([^}]*)}/.exec(css)?.[1] ?? '';
    expect(hover).toContain('var(--danger)');
  });

  it('turns a tile danger-red on hover and focus, and keeps every tile the same height', () => {
    const hover =
      /\.email-tile:has\(\.whack-target:hover\),\s*\.email-tile:has\(\.whack-target:focus-visible\)\s*{([^}]*)}/.exec(
        css,
      )?.[1] ?? '';
    expect(hover).toContain('var(--danger)');
    // A fixed height: a long subject must not make a tile, and so its whole grid row, taller.
    expect(rule('.email-tile')).toMatch(/[^-]height:\s*\d+px/);
  });

  it('respects reduced-motion preferences', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
