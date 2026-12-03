import { describe, expect, it } from 'vitest';
import { asideLayout } from './aside';
import { plainText, PRINT_AREA } from './sheet';

describe('the cheat sheet as plain text (S-229)', () => {
  it('drops Markdown’s marks and keeps the lines', () => {
    const md = '# Cheat sheet: Midterm\n\n## Fourier series\n\n- **Period** $T$: the signal repeats\n- uses `sin` and *cos*, see [notes](https://example.org/n)\n  * nested\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nx = 1\n```\n\n---\n> quoted';
    expect(plainText(md)).toBe('CHEAT SHEET: MIDTERM\n\nFourier series\n\n• Period $T$: the signal repeats\n• uses sin and cos, see notes (https://example.org/n)\n  • nested\n\na    b\n1    2\n\nx = 1\n\nquoted\n');
  });

  it('measures for the smaller of A4 and Letter', () => {
    expect(Math.round(PRINT_AREA.width)).toBe(711);
    expect(Math.round(PRINT_AREA.height)).toBe(971);
  });
});

describe('the notes panel’s width (S-228)', () => {
  it('keeps a column beside the chat while there is room, and lies over the chat past it', () => {
    expect(asideLayout(288, 1440, true)).toEqual({ width: 288, column: 288, over: false, max: 1384 });
    // Wider than the room the chat leaves: the column stops, the panel covers the chat.
    expect(asideLayout(1000, 1440, true)).toMatchObject({ width: 1000, column: 680, over: true });
    // Never narrower than its least, never past the screen.
    expect(asideLayout(100, 1440, false).width).toBe(260);
    expect(asideLayout(5000, 1280, false).width).toBe(1224);
    // A phone: no column, the panel lies over the chat.
    expect(asideLayout(288, 390, false)).toEqual({ width: 288, column: 0, over: true, max: 334 });
  });
});
