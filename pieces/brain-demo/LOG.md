# LOG

- 2026-12-02: built from the beat-cut template in sketchbook; Brain palette and fonts; marks placed from gridded screens.
- Design lead review (before the final render): 6 must-fix + 2 nice, all applied (install line in its box and matching the README; marks off neighbouring text; mark weight divided by the push so every mark is ~4.5 px on screen; Build and Next pushed to z 2 so the typed text and the picks read; one mark on Steps; no empty caption sheet or page smudges). Its "font fallback" finding was stale frames from before the TTF fonts.
- Review 1: arc 2/6 (the payoff not the loudest, no decay), 3 text overlaps, 5 dead stretches. Fixed: tutor act quieter, a four-beat payoff chord with a sub, a quiet decaying tail; a slow 7% drift in on every held screen; letter spacing for Caveat (glyphs collided in "Tell").
- Review 2 (final): cuts on grid PASS; arc 5/6 (FAIL kept: the tutor act cannot have the highest cut rate in an evenly paced tour); loudest 100 ms at 60.5 s in the payoff, 2 s silence before it; -15.3 LUFS, true peak -1.0; text: one flag, "e" x "l" in "Tell" (glyph boxes of a slanted hand touching inside one word; checked at full size, reads clean); dead beats: only the end card's 4.8 s hold.

| shot | beat | verdict |
|---|---|---|
| 1 | every new chat starts from zero | PASS |
| 2 | tell it what you know and study | PASS |
| 3 | it draws your map | PASS |
| 4 | and what you are ready for next | PASS |
| 5 | pick a topic, what Mastered means | PASS |
| 6 | it asks before it explains | PASS |
| 7 | then it shows you (drag) | PASS |
| 8 | step by step | PASS |
| 9 | and where it fits | PASS |
| 10 | one map, one question at a time | PASS |
| 11 | get it | PASS (end hold) |

Render: `FONTCONFIG_FILE=.tmp/fonts/fonts.conf` (Caveat, Hanken Grotesk, IBM Plex Mono Medium as TTFs from the app's @fontsource packages), `export.mjs --workers 2 --share`; README copy 1280x720 CRF 26 (`docs/images/demo.mp4`, 6.5 MB), poster at 62.5 s.
