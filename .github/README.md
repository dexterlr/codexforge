![CodexForge](assets/codexforge-banner.webp)

# CodexForge

**A local AI workspace that remembers why you made a decision.** Ask Jarvis about a project, follow the evidence behind its answer, or take the conversation into a website draft, a research session or a work task.

[Explore the workspaces](#explore-the-workspaces) · [Run locally](#run-locally) · [Read the architecture](../frontend/docs/architecture/overview.md)

## Inside a Jarvis reply

Ask which file format a project chose. Brain can find the decision and its recorded checks, then answer directly. For a new task, Jarvis can pass a checked method to a local Ollama model. The conversation shows which route produced the reply.

<img src="assets/jarvis-memory.webp" width="660" alt="Jarvis recalls the Atlas catalog’s CSV decision and shows Brain memory as the source, with zero ChatGPT tokens used.">

*The Jarvis interface with fictional project data.*

## Explore the workspaces

| Workspace | What you can do |
| --- | --- |
| [Jarvis Chat](../frontend/src/app/jarvis) | Draft a reply, reopen a conversation and inspect the local model run behind an answer. |
| [Brain](../frontend/src/app/brain) | Look up a project decision, trace it to its source and distinguish a repeated report from a newly executed check. |
| [Project Files](../frontend/src/app/files) | Browse project files, open a preview and return to the same file through its link. |
| [Website Creator](../frontend/src/app/jarvis-websites) | Start a static site from a brief, review the local preview and reopen the saved project. |
| [Trading Research](../frontend/src/app/jarvis-trading) | Review market observations, develop a question in Trader Builder and try it in the paper-trading workspace. |
| [Work Assistant](../frontend/src/app/work-assistant) | Turn work notes into drafts and follow up in the same conversation. |

[**Animation Studio**](https://github.com/dexterlr/codexforge/tree/animation-studio-phase0/frontend/src/app/animation-studio) is a companion application with its own launcher and release cycle. Its scene-planning workflow reopens saved dialogue and identifies the next untreated requirement in a scene.

## What the local tests showed

- **A calculation that caught a model error.** Given £84, an £18 reserve, four items at £15.50 and one £1.25 fee, local GPT-OSS 120B initially gave £2.75 as the closing balance. That was the spendable amount. With the checked method it returned **£20.75**. Brain’s integer calculation reached the same answer with zero model calls.
- **A lesson carried to a new question.** In an isolated test, a simulated ChatGPT consultation suggested how to detect overlapping intervals. Brain checked the rule against 36 endpoint cases. After restart, Brain used the checked rule to answer whether two specified time ranges overlap. It cited the original receipt and used zero model tokens. Removing the receipt disabled the direct answer.
- **An optional outside opinion.** The tested routing flow can ask a connected, opted-in ChatGPT account for a short method when Brain recognizes a relevant difficulty. The automatic request uses a generic task description. Jarvis keeps the original wording, files and history on the PC. With automatic consultation enabled, select **Keep this message local** beside Send to keep one message on the PC. The choice survives a failed send and clears when the message is accepted. A saved consultation receipt lets an interrupted turn recover its reported usage.

## Run locally

The local development environment uses Windows x64, Node.js with npm, and Visual Studio Build Tools with the x64 C++ toolchain. Ollama and a supported installed model are needed for local inference.

```powershell
git clone --depth 1 https://github.com/dexterlr/codexforge.git
cd codexforge/frontend
npm ci
npm run native:build
node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3178
```

Open `http://127.0.0.1:3178/jarvis` on the same PC. Run `npm test` from the frontend directory to check the checkout.

[Workspace map](../frontend/docs/WORKSPACE_MAP.md) · [Local chat lifecycle](../frontend/docs/codexforge-canonical-local-first-jarvis-chat-lifecycle.md) · [Development checkpoints](../README.md)
