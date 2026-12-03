# Brain — Design Direction & Design Sprint

> **For Claude Code.** This document defines how Brain should look and feel, and how to run the design sprint that gets it there. It is the source of truth for every visual decision. It overrides earlier styling choices. It contains no personal data, so it belongs in the public repo at `docs/DESIGN.md`.
>
> **The owner's goal, in his words:** premium, polished, with a thought behind it. Not generic. Not "AI-made".

---

## 0. Owner decisions (locked)

| Decision | Choice |
|---|---|
| Direction | **Star chart + map** (§1) |
| Main mode | **Both equally**: night and paper get the same level of polish from day one |
| Playfulness | **Calm, with rare delight**: animation only for level-ups, unlocks and cause→effect |
| Clusters on the graph | **Soft territories** (organic regions with map-style names, stars inside) |
| Accent | Signal orange (keep) |
| Things the owner liked so far | Paradigm's restraint; Linear's calm lists; Brilliant's tactile feel; the Obsidian-style live physics graph; the *earlier* faint, transparent edges; the idea of regions grouping topics |
| Things the owner disliked | Generic "AI-made" look; italic-serif accents; buttons on every row; harsh domain colors; unclear lenses/legend; labels piling up when zooming |

### 0.1 References the owner loved (most important input)

Saved in `private/design/refs/owner/`. Study them before designing anything.

1. **"Stars & Constellations of the Northern Hemisphere" poster** (`star-chart-poster.png`): **the closest thing to the target for night mode.** Deep muted navy background (not black), stars in soft warm gold/cream of varying size (magnitude = mastery), constellation lines as very thin muted lines, faint teal coordinate circles, letter-spaced caps for names (both a title and small labels), and beautifully set **legend blocks** at the bottom ("Stars" by magnitude, etc.). Neutral, calm, expensive. Everything precise and thin.
2. **Obsidian graph view** (`obsidian-graph.png`): the density and organic clustering are great, **if** refined: edges much more transparent, colors neutral, and a soft high-opacity **glow behind clusters** instead of saturated dots. (The first Brain version was close to this but looked generic, so it needs the craft of #1.)
3. **Contour-line explorable** (`contour-explorable.png`): thin contour lines on near-black, one warm accent (yellow/gold), draggable handles with live numeric readouts (`▲ 0.42 ▼`, `◀ 0.22 ▶`). This is the target for **interactive visuals and controls**: precise, minimal, satisfying to drag.
4. **Excalidraw**: feels *alive*, hand-touched, not purely computer-made.
5. **felt.com**: maps and drawings that are clearly *drawn with care*: visible craft.
6. **pudding.cool** (e.g. their women's sizing, map and Kevin Bacon stories): each visual is **unique and invented for its subject**, not a stock chart.
7. **Micro-interactions on recent.design:**
   - https://recent.design/i/6jgiv46-fold-toolbar-interaction (fold toolbar: a small, physical, satisfying detail)
   - https://recent.design/i/2ta73xt-mechanical-key-switch-anatomy (mechanical key-switch anatomy: how a technical animation can be beautiful and explanatory)
8. Interactive backgrounds that react to the mouse (a live, in-browser physics/particle field you can play with).

## 1. The idea: **an atlas of what I know**

Every strong product has one visual idea that everything follows. Ours:

> **Brain is a precise, beautiful map of a mind, like a star chart in dark mode and a cartographer's map in light mode.**

- **Dark ("Night sky"):** topics are **stars**. Brightness = how well I know it. A star I'm forgetting **dims**. Domains are **constellations / regions of sky**. The frontier is the **edge of the charted sky**. Learning literally lights up the sky.
- **Light ("Survey map"):** the same map printed on paper: ink, hairlines, pencil for what is unexplored, cartographic lettering for regions.
- The metaphor gives every decision an answer: "how do we show forgetting?" → the star dims. "How do we show a level?" → one mark, a hill seen from above: an open point, a solid one, a contour line, solid ground (ADR 0023; whether a level was guessed or checked is not shown). "How do we label regions?" → like a map: spaced caps, placed in the territory, never in a box.

### 1.1 The "paper" feel (owner's favorite quality)

The owner loves the paper-map direction because it **doesn't feel like "a computer thing"**. It feels like a real, physical book or atlas you hold and interact with. The quality bar: **as if a top-tier design studio was paid a lot to make it.** Ways to get that feeling without kitsch:

- **Printed typography:** type set like a well-made book/atlas: real small caps, letter-spaced region names, proper figures, hanging punctuation, careful margins.
- **Ink and pencil:** confirmed knowledge is printed in ink; estimates and plans are drawn in pencil; your notes look like margin annotations.
- **Material honesty, very subtle:** at most an extremely fine paper grain in paper mode (barely visible, never parchment/sepia/coffee stains); hairline rules like engraved lines; no shadows except a sheet lifting slightly when dragged.
- **Physical interaction:** panels slide in like pages or index cards; dragging the map feels like moving a sheet on a desk; level-up spreads like ink soaking into paper (paper mode) or a star igniting (night mode).
- **Cartographic devices:** a scale bar, a compass/legend block, coordinate-style marks at the edges, a title cartouche ("Atlas of what I know · Vol. 1"), milestones as small printed stamps.
- **Atlas structure:** Today = the logbook page; topic = an atlas entry; domains = plates/chapters of the atlas.

Night mode applies the same craft to a star chart: engraved-style constellation lines, star magnitudes, catalog-style labels (see reference #1 in §0.1).

### 1.2 The general principle: **crafted, alive, satisfying**

The paper feel is one case of a wider rule for the whole product. Brain should feel like a mix of **comfort for the eye, artistry, computer precision and delightful interaction**: something a person clearly *made with care*, not something generated.

- **Visible craft:** every visual looks *drawn for its purpose* (felt.com, pudding.cool), with considered line weights, spacing and labels. No stock charts, no default component looks.
- **Alive, not static:** things respond: hover states that feel physical, elements that settle with a little spring, a map that breathes slightly. Life comes from response to the user, not from constant animation.
- **Hand-touched where it helps:** a subtle hand-drawn quality is welcome in sketches, annotations and notes (Excalidraw-style), while data and structure stay precise.
- **Satisfying to touch:** dragging, toggling, setting a level, finishing a session should each feel good, like a well-made physical switch (see the key-switch and fold-toolbar references). Tactile press states, crisp snapping, short springs, optional tiny sounds.
- **Comfortable:** neutral, low-chroma colors that are easy on the eyes for long sessions; strong but soft contrast; no visual noise.
- **Unique signature moments:** a few things nobody else has: the night sky that lights up as you learn, the ink that spreads on a level-up, an interactive background.

### 1.3 Ambient, interactive background

An optional, subtle, **interactive background** (e.g. on Today and empty states): a sparse living field computed in-browser that reacts to the cursor, such as faint star dust that drifts and parts around the mouse in night mode, or fine contour lines that ripple under the cursor in paper mode.
- Very low contrast; never behind dense text; pauses when the tab is hidden; off with `prefers-reduced-motion`; a toggle in Settings.
- Cheap: canvas/WebGL, capped frame budget, no effect on graph performance.
- Prototype 2 variants in the sprint and let the owner choose (or none).

Everything else (Today, the topic page, Settings) is the **instrument panel and logbook** that goes with the chart: quiet, typographic, exact.

## 2. Principles

1. **One idea per screen.** Each screen has one primary thing and one primary action. Everything else is quieter.
2. **Typography does the work.** Hierarchy comes from size, weight and spacing, not from boxes, borders, pills or color.
3. **Calm by default, detail on demand.** Secondary actions, metadata and controls appear on hover/focus/selection, not all at once.
4. **Color means something or it isn't there.** The UI is ink on paper / light on night. Color appears only for: the accent (one "do this now" per screen), domain identity (small marks only), and mastery/fading.
5. **Precision over decoration.** Aligned to a grid, consistent spacing, real numbers in mono, no ornament without meaning.
6. **Motion explains.** Animate only to show cause and effect (a star brightening after a session, a region revealing). Fast, physical, never decorative loops.
7. **Earned delight.** The few delightful moments (level-up, unlock) are special *because* the rest is calm.

## 3. References: what to take from each (and what not)

Capture screenshots of these in Sprint Step 1 (Playwright can open them). Take *specific* things, never copy whole layouts or brand assets.

| Reference | Take | Don't take |
|---|---|---|
| paradigm.xyz | Restraint, typographic confidence, generous whitespace, one strong move repeated | Their brand, their exact layout |
| linear.app | Calm dark UI, dense-but-readable lists, keyboard-first, subtle hover states, quiet secondary text | The SaaS marketing look |
| rauno.me, vercel.com/design | Interaction craft: focus states, micro-interactions, precision | Gimmicks |
| press.stripe.com | Reading typography for long text (notes, objectives) | The print-book chrome |
| Star charts & good cartography (e.g. classic celestial atlases, Swiss topo maps) | Label hierarchy, letter-spaced region names, hairline linework, ink/pencil distinction | Literal antique textures, parchment, fake paper grain |
| mathacademy.com | Knowledge-graph logic, XP as minutes | Its visual design |
| Brilliant | Tactile press feedback in learning moments | Cartoon style, mascots |
| Obsidian graph view | Live physics, drag feel, how the graph breathes | Its default styling |

### 3.1 Reference board (screenshots)

All reference images live in **`private/design/refs/`** (private repo: screenshots of other sites are for internal reference only, never shipped or published).

- **`owner/`**: screenshots the owner drops in himself. Filename = what he likes, e.g. `linear-list-hover-actions.png`, `paradigm-typography.png`. **These override everything else in this doc** when they conflict. Look at every one before designing.
- **`captured/`**: screenshots Claude Code captures in Sprint Step 1 from the references above (specific parts, not whole pages), each with a one-line note in `captured/NOTES.md`: what to take from it.
- **`current/`**: screenshots of Brain's current state, for the audit and before/after.

Embed the most important ones in this doc's sections as `![](../private/design/refs/...)` links only in the private copy; the public `docs/DESIGN.md` stays text-only.

## 4. Anti-slop rules (banned)

These patterns make an interface read as generic or AI-generated. Do not use them anywhere:

- Mixing typefaces for "flair": **no italic serif accents** in UI labels, eyebrows or cluster names.
- The same rounded card for everything; boxes inside boxes; borders around every section.
- Buttons on every row of a list (Start / I know this / Not now ×N). Row actions appear on hover/selection; keyboard shortcuts cover the rest.
- Pills/badges everywhere; tiny keycap badges inside primary buttons.
- Default-looking toggle switches; "label left / control right" settings forms that look like any SaaS.
- Gradients, glassmorphism, glows used as decoration, drop shadows for depth.
- Filler microcopy ("Start with", "Unlock your potential", "On path to…"); emoji in UI.
- Circles-in-circles, dashed rings and dot patterns as decoration on the graph.
- Everything at the same loudness: giant headlines next to many medium elements.
- Overlapping text anywhere (labels over labels, hints over the map).
- Centered-everything layouts; purposeless symmetry.

**Rule of thumb:** if a screen would look the same in any other app, it's wrong.

## 5. Typography

- **One UI family + one mono.** Pick the UI family in Sprint Step 3 by rendering a type specimen with real Brain content in 3 candidates and letting the owner choose. Candidates (free, distinctive, not the overused defaults):
  - **Satoshi** or **General Sans** (Fontshare), **Hanken Grotesk**, **Instrument Sans**. Avoid Inter/Geist as the main face; they read as default.
- **Mono** (numbers, times, levels, shortcuts, data): **JetBrains Mono** or **IBM Plex Mono**. Tabular figures everywhere numbers align.
- **Optional reading face** for long-form note bodies *only* (never UI): one serif like **Newsreader** or **Source Serif 4**, upright. If in doubt, don't use it.
- **Hand face, sketch visuals only** (owner's choice, 5D): **Caveat** (`--font-hand`) sets the names inside a visual drawn with `style: "sketch"` (state names, lane names, labels on shapes). It is the one exception to "one UI family": never in UI chrome, titles, buttons, captions, data values or the active line of a figure, which stay in the UI face or mono. A sketch figure's title stays in the UI face. See ADR 0017.
- **Type scale** (one scale, used everywhere): 12 / 13 / 15 / 18 / 24 / 32 / 48 px (adjust in specimen). Max 2 weights in use per screen (e.g. 400 + 600).
- **Map lettering:** domain names in letter-spaced caps (tracking +12–16%), small; cluster names in small sentence-case, muted; topic labels in the UI face at 12–13 px.
- Line length for reading: 60–72 characters.

## 6. Color

- Both modes are first-class: every screen, component and graph state is designed and reviewed in **both** before it counts as done.
- **Night:** start from the star-chart poster (§0.1 #1): deep muted navy (e.g. around `#0E1A26`→`#0A121B`, test it), warm cream/gold for stars and primary text, faint teal for structure lines. Alternative to compare in the specimen: near-black with a hint of blue (e.g. `#0A0B0E`), ink levels as 4 steps of off-white opacity (100 / 72 / 48 / 24%). No pure black, no pure white. *S-172 (owner, 2026-11-28): the night ground is now a warm umber-grey (`#1d1a17`, surfaces `#23201c` / `#2b2722`), warmer than the navy and still not black.*
- **Paper:** warm off-white (e.g. `#F6F4EF`), ink near-black (`#16161A`) at the same 4 steps. "Pencil" = a warm gray.
- **Palettes (ADR 0026):** chart (Warm dark, Warm light; the default), graphite (Black, White), earth (Lime, Brown); each may carry an animated scene over it.
- **Accent:** signal orange (keep; earth has its own: brown on Lime, lime on Brown). **At most one accent element per screen**, reserved for the primary action, the current session, and level-up/unlock moments.
- **Domain hues:** muted, low-chroma, perceptually even, used only as tiny marks (a 6 px dot, a 2 px underline, star tint at low saturation). Never fill large areas with them. Must stay comfortable to look at (owner said current colors hurt the eyes).
- **Mastery uses light, not hue** (see §7).
- Contrast: body text ≥ 4.5:1; tested in both modes and for color-blindness.

## 7. The graph: visual language

- **Topics = stars / survey points.** Small (4–8 px). Encoding:
  - Not known: a speck in the dark. Untouched topics directly linked to something known are a small open point instead: the unexplored edge, room to grow, never drawn as a gap.
  - L1 / L2 / L3: increasing **brightness** (and a slightly larger core). L3 gets a soft, tight halo (the only glow allowed).
  - **Forgetting:** brightness fades smoothly with retrievability, never alarming colors.
  - **Levels, not evidence (6B-2, ADR 0023):** a point shows its level alone, larger and brighter with each one. Whether a level was guessed, inferred or shown in a session stays in the data; a guess only raises a little less land. Domain names say "N topics · M% known" from a closer zoom.
  - **Frontier (ready next):** a small accent tick or a slow, subtle breathing of the point. Only on the frontier lens or the top few picks, never 186 orange things at once.
- **Clusters = territories**, not circles. Soft, organic hulls with very low-contrast fill (2–4% ink), no outlines, or no hull at all with just the label. Brightness of the region subtly reflects how lit it is.
- **Domains = regions of the sky/map.** Name lettered in spaced caps *in* the territory (like a map), no backplate box; legibility via a subtle text halo matching the background.
- **Edges:** none at rest. Pointing at a topic draws its direct prerequisites (in) and direct unlocks (out), at most five each, as hairlines with a small arrowhead where they arrive; a blocking prerequisite is drawn in the missing colour. Selecting the topic shows all of them plus helpful links and bridges (dashed, in the other topic's hue).
- **Focus:** clicking a domain's or a cluster's name zooms there and veils everything else (a soft-edged cut-out in a background-coloured veil); its name shows next to "Whole map". Esc, "Whole map" or a click outside lets the whole map back.
- **Contours:** never closer than about 7 screen pixels; on steep ground the upper lines give way (minor lines first), the coastline always stays whole.
- **Labels:** strict hierarchy and collision avoidance; zoomed out = domains only; mid = clusters; close = topics. Never overlapping. UI chrome (hints, key) never covers labels: reserve space or fade the map under it.
- **Interaction affordances:** cursor changes (grab / grabbing), hover outline on draggable region labels, a one-time hint "Drag a star to move it · drag a region's name to move the region · double-click to pin" that disappears after use.
- **Legend blocks** styled like the star-chart poster's legend: small, elegant, typeset, showing magnitudes (mastery) and symbols, instead of a generic UI legend box.
- **Interactive visuals and controls** follow the contour-explorable reference (§0.1 #3): thin lines, one warm accent, draggable handles with live mono readouts.
- **Level-up moment:** the star brightens with a short spring, a ripple travels along edges to newly unlocked stars, which fade in from the fog. ≤ 1.2 s. Once.

## 8. Screens

**Today (the logbook page).**
- One clear focal point: *the next session*. Title, why (one line, plain), time estimate in mono, one accent button. "I know this" and "Not now" as quiet text actions.
- Below: a **calm list** (like Linear) of next picks and reviews: title, cluster, level step, time. **No buttons per row**; on hover show `Start ↵`, `Know it K`, `Skip S`.
- Right column: a few **instrument readouts** (today, week, streak, map lit) in mono, no cards, aligned to a baseline grid. Domain progress as thin hairline bars, muted.
- Optional small live "piece of sky" showing where today's topic sits.

**Topic page / panel (the chart entry).**
- Reads like a well-set page: title, one-sentence summary, then the level scale, then objectives, notes, misconceptions, resources.
- **Level scale:** a simple, precise 4-step scale (New · Basics · Solid · Mastered), shown as the level mark with its name and a thin line to the next level; a click opens the four to choose from, keys 0–3 set it. No stairs, no big colored blobs.
- Section labels small and quiet; content does the talking; generous spacing instead of dividers everywhere.
- Primary actions (Learn / Quiz / Review) in a fixed footer: one accent, others text.

**Settings.** A simple document, not a SaaS form. Preferences as an editable list; model choice as a short segmented choice; no fake toggles where a checkbox or plain text action works.

**Session bar.** One quiet line at the top: "In session · Asymptotic notation · 38 min", with the accent dot as the only color.

## 9. Components (build once, use everywhere)

Text actions, primary button (one style, accent), secondary button, list row (with hover actions), level scale, readout (label + mono number), hairline progress bar, region label, star, toast with Undo, command palette, key (legend), theme picker (small printed sheets, each in its own theme's tokens). Each with hover/focus/active/disabled states. Keyboard focus rings visible and designed.

Expose all of them on a **`/design` route (living style guide)** with both modes side by side. Every screen must be built only from these components and tokens.

## 10. The design sprint (process)

Run after the current phase finishes (before more UI is built). The owner isn't a designer: **at each checkpoint show 2–3 concrete options side by side and let him choose**. Don't ask him to describe what he wants in the abstract.

1. **References.** Open the references in §3 with Playwright, capture screenshots of the specific parts listed, save to `private/design/refs/` with a one-line note each on what to take. (No assets copied into the app.)
2. **Audit.** Screenshot every current screen (both modes) and list every violation of §4–§8, as a table: screen, issue, rule, fix.
3. **Type & color specimen** on `/design`: the 3 font candidates and 2 palette variants, set with real Brain content (a Today page excerpt, a topic page excerpt, map labels). ⛳ **Owner picks** font + palette.
4. **Graph visual language:** implement §7 with **soft territories** (decided) and show 2–3 variants of *how* territories and stars are drawn (e.g. faint fill only · fill + map-style contour line · label-only regions with denser star fields), at three zoom levels, both modes. ⛳ **Owner picks.**
5. **Rebuild screens** with the components: Today, topic panel, Settings, session bar, key, toasts.
6. **Before/after** screenshots of every screen, both modes, plus a short screen recording (GIF) of zooming the map and a level-up. ⛳ **Owner reviews.**
7. **Lock it in:** tokens final, `/design` complete, a lint/checklist in `CLAUDE.md`: "New UI must use tokens and components from DESIGN.md; check §4 before every UI commit."

**Definition of done:** a stranger would not guess this was AI-generated; every screen has one focal point; no rule in §4 is violated; the graph looks like a real chart of a mind at every zoom level; the owner says it feels premium.
