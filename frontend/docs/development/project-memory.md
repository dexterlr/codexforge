# CodexForge project memory

## 2026-11-26 — Use the Brain chat to carry learning forward

Decision: Keep the reasons for CodexForge decisions and the results of trying them in a durable project record.

The project owner designated this chat as the place to remember how CodexForge evolves. Keep a dated record here of decisions and their reasons, corrections, lessons from actual results, and questions that still need an answer.

When a later decision changes an earlier one, link the two entries so the reason for the change stays visible. When a fix works, record how it was verified so the next person facing the same problem can use that evidence.

The [Brain runtime overview](../../CODEXFORGE_PHASE_1_CANONICAL_BRAIN_RUNTIME.md) describes memory inside the software. The [development checkpoint](../codexforge-checkpoint-current.md) records implementation progress.

## 2026-11-26 — Bring decisions and outcomes into the Brain workspace

Decision: Show past decisions, successes, and failures on the existing Brain and Decision Log pages, and bring relevant evidence back into Jarvis when similar work comes up.

Worked: The Brain integration test saved a SQLite decision, linked both a success report and a later failure to it, and recalled all three when asked about SQLite. The same test distinguished a validated Creator artifact from a rejected attempt.

The Brain's Windows background worker saves recognized decisions and reported outcomes from the linked Codex chat while the local server is off. Saved entries remain available after the chat is deleted. This file remains available for decisions made elsewhere. To add one, use a dated heading and a line beginning with `Decision:`, `Worked:`, or `Did not work:`.

## 2026-12-01 — Jarvis cash balance after a purchase

Decision: For the Jarvis purchase fixture, calculate in integer pence. The reserve limits how many items can be bought. It remains part of the closing cash balance.

Worked: A local arithmetic check started with 6300 pence, reserved 1200, and bought four items at 1250 pence with one 75-pence fee. Closing cash was 1225 pence, of which 25 pence was free to spend. A fifth item would breach the reserve.

Did not work: In the eight-task local review, GPT-OSS 120B with medium reasoning returned 25 pence for total remaining cash. That figure excluded the 1200-pence reserve.
