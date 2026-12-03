# 0015. Speaking, attaching and shaping input in every place it is typed

- Date: 2026-11-27
- Status: Accepted (extends 0011 and 0013)

## Context
Learners tell Brain things by typing, speaking and sharing material. Browser
dictation exists only in some browsers (not Firefox), Learn took only typed
text, a map draft could only be applied or redrafted as a whole, and topics
that came up while learning had no way onto the map.

## Decision
- **Dictation everywhere.** Where the browser has speech recognition, it is
  used as before. Elsewhere, and when the built-in one fails, Brain records
  the audio, turns it into 16 kHz mono and has it written down: by the
  connected provider when it offers speech to text (an optional
  `Provider.transcribe`; the OpenAI-compatible one has it), otherwise by a
  small multilingual Whisper model (`whisper-base`, 8-bit, about 80 MB) run in
  a browser worker with transformers.js. The model is fetched once from the
  Hugging Face hub and cached by the browser; its runtime (onnxruntime-web) is
  bundled and served by Brain, never loaded from a CDN. The audio never leaves
  the computer on that path. Node-only parts of transformers.js are removed
  through pnpm overrides to keep the install small.
- **Attachments in Learn.** Documents go through the sources registry (0013)
  and travel as text in the message, so the history and summaries keep them.
  Images are shrunk to 1600 px, sent with that turn in each provider's own
  format (Claude Code through `--input-format stream-json`) and kept as files
  next to the database; later turns carry only a line naming them.
- **Refine before Apply.** A proposal keeps the rounds of feedback that led to
  it, and the learner can mark proposed topics Know it (Working, rated by
  them), New to me (New) or Remove. Marks win over the model's guesses, carry
  over a redraft and are told to the model.
- **Topics from chat.** The tutor names topics a reply needed that the map may
  lack in a fenced `offmap` block; the server keeps only names that match no
  topic; the app offers "Add to map", which drafts them linked to the topic
  being learned. Nothing is drafted or applied without a click.

## Consequences
- The first local dictation needs a network connection and about 80 MB;
  afterwards it works offline. The first use says so.
- Images are not yet in the state export (A21 covers files later); the
  messages that name them are.
- A provider without vision fails on an image turn with its own error.
- The `offmap` block is a prompt convention, so a model may skip it; the
  server's check keeps on-map names out either way.
