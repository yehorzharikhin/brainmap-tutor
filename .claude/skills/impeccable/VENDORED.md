# Vendored, cut down and changed

- Source: https://github.com/pbakaus/impeccable, tag `cli-v4.12.1` (commit
  `4192acd317acc338a5e2a931eec6ba483af81698`, 2026-11-30), Apache 2.0
  (`LICENSE`). Copyright Paul Bakaus. Upstream's `NOTICE.md` covers files that
  are not copied here (its iOS and Android references, its browser extension).
- **Copied unchanged** from `.claude/skills/impeccable/` at that tag:
  `reference/critique.md`, `critique-rubric.md`, `audit.md`, `polish.md`,
  `craft-floor.md`, `operate.md`; `scripts/VERSION`,
  `scripts/engine-checksums.txt`. Each was read in full first (ADR 0033).
- **Written for Brain (not upstream's):** `SKILL.md` (Brain's rules, three
  commands, how each runs here) and `scripts/impeccable` (three lines that
  hand every command to `scripts/impeccable.mjs`).
- **Left out on purpose:** every other playbook (design, redesign and
  restyling commands; `init`, `document`, `doctor`, `hooks`; live mode and
  its browser scripts; native platforms), the sub-agent files, the edit hook,
  the font index, the Windows launcher.
- **The engine** (a prebuilt binary, 0.1.33) is not in git: pnpm installs
  `impeccable@4.12.1` into `tools/design/` on first use, and
  `scripts/impeccable.mjs` runs it only when its checksum equals the one in
  `scripts/engine-checksums.txt`.
- **To update:** pick a release at least a day old (pnpm's release-age rule;
  never add an exception for it), read the diff of the six references and of
  upstream's `docs/RUNTIME-ENV.md` and `docs/SECURITY-REVIEW.md` between the
  two tags, copy the references, `VERSION` and the checksums, set the version
  in `tools/design/package.json` and in `SKILL.md`, `pnpm install
  --ignore-workspace` there, then `pnpm check:design`.
