# CodexForge Brain Runtime

## Current State

The Brain runtime foundation exists under:

```text
src/lib/codexforge/brain/runtime
```

It uses canonical graph types from:

```text
src/lib/codexforge/brain/graph/types.ts
```

## Runtime Responsibilities

- Append and list runtime events.
- Reduce graph state from runtime signals.
- Assemble compact runtime context.
- Rank memory by useful deterministic signals.
- Create episodes.
- Synthesize candidate concepts.
- Extract execution lineage.
- Score semantic relationship candidates.
- Support deterministic Brain memory ingestion.

## Related Brain Surfaces

### Decisions and outcomes

Open **Project memory** on `/brain` or `/local-project-decision-log` to see the local workspace's decisions and the evidence for what happened afterward.

On `/brain`, **Decision map** shows one memory and its linked outcomes. Use **Explore a memory** to change the selection or search for a topic. Searching for an outcome brings its decision and sibling outcomes into view. Entries without a recorded link stand alone. **List** shows the same evidence with its sources.

For a current decision, the map counts distinct reports of success and failure. One chat message can report both. Recapturing or editing that message does not increase its count for the same result. The new-chat briefing includes the counts and the latest report on each side. Jarvis groups a recalled decision with its supporting and contrary reports so **Add to draft** can carry both into the conversation. Earlier versions keep their own results.

Describe a task in a new chat to receive relevant lessons from earlier project work. In Jarvis, **Lessons from similar work** appears beside the matching message, including when a greeting came first. The card cites the saved reports and identifies outcomes from earlier decisions. **Add to draft** is still available when you want to send evidence in a provider request.

In Codex, the project's **UserPromptSubmit** hook matches the submitted task against saved project memory before the model responds. It can show a reminder even while the website and background worker are off. It skips unrelated prompts and remembers which evidence it has already shown in each chat. Enable the hook by choosing **Trust** for `codexforge-brain-prompt.cjs` in **Settings → Hooks**. The project startup briefing also asks Codex to recall relevant outcomes from the records already in its context. [Codex hook review](https://learn.chatgpt.com/docs/hooks)

An explicit comparison includes both decisions and their outcomes even if a previous turn already received one of them. Earlier parser results carry the decision version that produced them. For an ordinary question whose hook times out, the startup briefing directs Codex to retrieve the active question's reminder when tools are allowed. This result is labeled **Submitted chat Brain lookup**.

When another Codex chat opens a chat in this checkout, Desktop can deliver its opening request as a delegation. If the opening has no hook reminder and the request permits tools, the startup briefing directs the new chat to look up its own opening task. The result is labeled **Delegated chat Brain lookup**. To test first-message hook delivery with tools disabled, submit the question as an ordinary first user message and compare the separate hook reminder with the startup notes.

Chat capture skips Markdown table rows, where examples and test fixtures can look like actual project outcomes. Recognizable rows already in the archive are also excluded from recall.

- Saved operator messages in Jarvis. For example, “We decided to use SQLite,” followed by “That worked,” records a decision and a reported outcome. A later “The SQLite migration failed” keeps the contrary evidence visible. Explicit labels such as “Decision:” and “What worked:” are also recognized.
- Website Creator's recorded approvals, validated artifact revisions, and failed operations. Each outcome describes the particular operation and links to its project.
- New local Codex chats in this project and the previously linked development chat. The Brain recognizes clear directions and decisions in user messages and reported outcomes in user messages and final replies. Entries identify the speaker. The page refreshes the feed every 15 seconds while visible.
- Dated, explicitly labeled entries in the repository's [development memory](docs/development/project-memory.md) can capture decisions made outside the connected software.

A dated note can document a verified repair with one `Worked:` description of the applied fix and a line in the form `Verified repair: <original failure ID> | <execution ID> | <passing check label>`. The Brain links the original failure to the fix and the later command only when that execution recorded the named check as passing. The Brain Recall smoke runs both the decision-ranking and writer-lock reminder suites and records their labels for this purpose.

A clear change of decision in a project Codex or Jarvis chat can replace an earlier choice automatically. For example, after “We decided to use amber labels for dispatch,” the instruction “Use cobalt labels instead of amber labels for dispatch” updates that decision even from a different project chat. An immediate follow-up can also refer to the decision just discussed. The Brain keeps each version’s source and outcomes, and publishes the current choice in the new-chat briefing. If several earlier decisions fit, the Brain labels the change **Earlier decision unclear** and keeps those choices in effect.

On the Brain page, follow **Replaces** or **Replaced by** to inspect the history. To change a decision manually, select it, choose **Supersede decision**, enter the replacement, and choose **Save replacement**. The Brain saves both automatic and manual revisions under `.codexforge/brain/decision-supersessions/`. If the briefing refresh fails after a manual save, **Retry project briefing** publishes the saved change.

Typing a related topic in Jarvis shows matching evidence locally. **Add to draft** includes the selected text and its source in the editable message. Submitting the draft and approving a provider run are separate actions. The Brain derives Jarvis evidence from saved conversations. Deleting a Jarvis conversation removes its derived entries on the next read. Decisions preserved in an automatic or manual revision remain in the version history. Reviewed graph promotion continues through `/memory`.

The Windows background worker captures project chats while the web server is off. Its first activation records a start time in `.codexforge/brain/project-capture.json`. From that point it automatically picks up user chats with persisted local history started in this checkout or its ordinary subdirectories. Other checkouts, nested projects, and internal agent sessions are outside the capture scope. On restart the worker checks eligible history still available in Codex. The existing binding in `.codexforge/brain/development-chat.json` continues to capture the linked development chat, even if it predates activation. The web server also reads the linked chat when running.

The Brain saves each recognized Codex decision or outcome in `.codexforge/brain/retained-chats/`, with its source, timestamp and any link to its decision. Repeated reads reuse existing entries, and a correction can add another version. Saved entries survive a chat rollback or deletion. Removing the single-chat binding leaves the archive and project-wide capture in place.

A new Codex chat in this checkout receives `.codexforge-brain-context.md` in its starting context. The worker refreshes this local briefing from retained Codex entries, saved Jarvis and Creator records, project notes, and Brain reviews. Saving a replacement on the Brain page also refreshes the briefing before confirming success. Within a 12 KiB limit, the briefing prioritizes the latest replacement and groups current decisions with recent successes and failures. It omits superseded decision text and labels any included outcomes from earlier versions **Earlier version only**. The full decision history remains available on the Brain page. An open chat keeps its existing starting context.

The briefing stays outside Git. The checkout’s `.codex/config.toml` registers it as a project document fallback. Codex gives an existing `AGENTS.override.md` or `AGENTS.md` at the same directory precedence. Only this project is configured to use this file.

#### Windows background capture

From this checkout, run `.\scripts\manage-codexforge-brain-worker.ps1 -Action Status` to see the Windows task state, worker process and last confirmed save. `Install` starts the worker immediately and registers it for sign-in under the current user's account. `Restart` reloads updated worker code. `Remove` stops the worker and removes its scheduled task. Saved entries stay in the checkout.

When status shows `DeletionGuard = True`, the worker has read-only handles for the active histories it observed at the last check. A handle lets the worker read final completed messages even if the chat is deleted before Windows delivers a change notification. Only extracted entries go into the workspace archive.

The checkout also provides a Codex `SessionEnd` hook for a final save when an open chat closes or is deleted. Review the checkout's hook in **Codex Settings → Hooks** and choose **Trust** to enable it. Codex gives this hook up to three seconds. The running Windows worker operates independently of hook approval. If every capture process is stopped before a message is created and deleted, it cannot be recovered from the Brain archive. [Codex hook lifecycle and trust](https://learn.chatgpt.com/docs/hooks)

### Graph and runtime

- `/brain` command center.
- Real 3D Brain graph with WebGL/Three/Fiber/Drei.
- 2D Brain graph fallback.
- Memory clusters.
- Runtime health.
- Topology and semantic heatmap.
- Replay and lineage.
- Recommendations and focus drilldown.
- Brain memory recall and chat recall handoff.

#### Current page coverage

| Area | Available today |
| --- | --- |
| Graph and evidence | **Project memory** opens the workspace’s saved decisions and outcomes as a 3D graph with a 2D fallback. Connections show recorded outcome links and which decision supersedes an earlier version. **Reviewed graph** reads the graph saved in this browser. The decision map, list, and Jarvis **Add to draft** also use the project memory feed. |
| Analysis | Clusters, topology, heatmap, and recommendations derive from the selected graph. Focus and drilldown let you inspect individual records and connections. |
| History | Replay orders saved records by date. Lineage shows the direction and endpoints of recorded relationships. A reported outcome retains its source and date. |
| Health and availability | Runtime health shows the observed memory feed, linked-chat status, latest dated record and graph integrity. Views without source records report that state. |

## Safety Notes

The Brain runtime informs planning and memory. The graph visual layer does not mutate graph state, and the runtime is not an autonomous executor. File mutation remains behind explicit policy and approval boundaries.

## Validation

```powershell
npm run build
powershell -ExecutionPolicy Bypass -File .\scripts\smoke-codexforge-brain-runtime.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\smoke-codexforge-brain-memory-ingestion.ps1
node scripts/smoke-codexforge-brain-project-learning.cjs
node scripts/smoke-codexforge-brain-decision-change.cjs
powershell -ExecutionPolicy Bypass -File .\scripts\smoke-codexforge-brain-recall.ps1
node scripts/smoke-codexforge-codex-chat-memory.cjs
node scripts/smoke-codexforge-retained-chat-memory.cjs
node scripts/smoke-codexforge-background-chat-capture.cjs
node scripts/smoke-codexforge-project-chat-capture.cjs
node scripts/smoke-codexforge-offline-brain-worker.cjs
node scripts/smoke-codexforge-brain-immediate-delete.cjs
node scripts/smoke-codexforge-brain-session-end.cjs
git diff --check
```
