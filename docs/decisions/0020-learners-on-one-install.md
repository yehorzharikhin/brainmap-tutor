# 0020. Several learners on one install

- Date: 2026-11-28
- Status: Accepted (extends 0002 and 0018)

## Context
In the first user test a friend learned on the owner's install, and his
answers and "I know graphics programming" went into the owner's profile and
map. Brain must make it obvious who is learning and keep each person's data
apart, without accounts or a server.

## Decision
- **A learner is a folder.** The main learner's data stays the private
  directory itself (nothing moves for existing installs); every other
  learner, the guest and the developer sandbox live in
  `<private>/learners/<id>/` with the same layout. `learners.json` names the
  current one. AI keys stay at the private root and are shared.
- **Switching restarts the server in-process** on the other folder (the
  launcher passes `onSwitch`; files are touched only after the old server
  closed), and the app reloads. One writer per database still holds.
- **Guest mode** is a learner that can be wiped in one step; **the top bar
  says "Learning as …"** whenever it is not the main learner.
- **Developer mode** (`node brain.mjs --dev`) adds a per-turn token meter and
  a sandbox copy of the current data; it is off unless started that way.
- Only the main learner's folder is pushed as the private repository;
  updates back up and check every learner and roll them all back together.

## Consequences
- No accounts, passwords or per-learner settings for the AI; anyone at the
  computer can switch. That fits a family computer, not a shared server.
- The terminal tutor (MCP) follows whoever is current, through the server.
