# 0013. Map changes are proposals: drafted by the learner's model, previewed, applied in one step

- Date: 2026-11-27
- Status: Accepted

## Context
Growing the map has to be effortless (A16, A17): a learner says "I'm taking a
course on X", "add sales" or "split biology out of natural sciences", or drops a
syllabus, and the map changes. A model's output is never exactly right, so the
learner must see the change before it happens, trim it, and take it back. New
learners have no map at all; the generic seed was written for one person and
should not become everyone's map. The owner's existing map must stay as it is.

## Decision
- **One contract.** A model writes a `MapChange` in plain names (new domains,
  clusters and topics with prerequisites; additions to existing topics; moves;
  renames; links). `resolveMapChange` in `core/src/mapchange.ts` turns it into a
  `MapPlan` against the current map: ids, colours for new domains, references
  by id, name or slug, starting guesses capped at Working, a line that would
  close a loop dropped, duplicates and empty groups left out, each with a
  readable note. Pure and unit-tested.
- **Proposals, not edits.** A plan is stored as a proposal (`map_proposals`);
  one is open at a time. The app draws it as ghosts on the Atlas (accent,
  dashed, like a plan) next to a card listing every part; a click leaves a
  part out (a domain takes its clusters along, a cluster its topics). The
  learner can redraft it in words. Apply runs `Editor.run` once, so one Undo
  takes all of it back, and Undo reopens the preview.
- **Anyone can propose.** The composer (words, dictation, files) drafts with
  the learner's model; the tutor proposes through the `propose_map_change`
  tool on the shared contract (0008); a nearly known cluster asks for "what
  comes next". All three end in the same preview.
- **The model sees an outline.** Domains and clusters always; topic titles
  only for the clusters that share words with the request or documents.
  Edits use the light model, a first map the strong one. One repair round if
  the answer does not parse.
- **Sources** (0010, point 1) turn files into text on the server: PDF
  (`unpdf`), Word (`mammoth`), Markdown, text. They never write.
- **Own maps.** A database is marked once (`meta.map_origin`): an existing
  database or demo data follows the seed; a new private folder without priors
  starts empty and opens "Build my map". The seed stays a reference: a
  generated topic whose title matches a seed topic gets its written levels.
  Clusters and domains the learner moves or renames are marked `edited`, so a
  seed update keeps the change.
- **Guesses stay guesses.** Every generated level is `estimated` (0009) until a
  session or a rating checks it; a document never overrides a checked level.

## Alternatives considered
- Letting the model call edit tools directly: no preview, many small Undos,
  and a half-applied change when it errs midway.
- Generating whole level definitions for every topic: slow and costly; drafts
  are filled in by the tutor the first time a topic is taught.
- Starting every new learner on the generic seed: someone else's map, mostly
  wrong guesses.

## Consequences
- New ways to change the map (a link, a course site) only need a source or a
  prompt; preview, trimming, Undo and "where to start" come for free.
- A proposal drafted before the map changed is refused on apply ("draft it
  again") rather than half-applied.
- Removing topics is not part of the contract yet.
