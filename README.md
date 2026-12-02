# CodeScope

CodeScope is a read-only AI companion for understanding unfamiliar code in VS Code. It combines plain-language explanations, source-grounded call tracing, guided onboarding, and interactive goal-driven walkthroughs in one sidebar.

## Features

- **Explain at the right granularity:** current line, selection, function/method, class/interface, or whole file.
- **Choose the depth:** Quick for a concise orientation; Deep for control flow, inputs and outputs, side effects, invariants, and pitfalls.
- **English and 简体中文:** switch generated explanations, follow-ups, flow narratives, guides, walkthroughs, and inline line notes between English and Simplified Chinese. Walkthrough goals can be written in either language.
- **Follow the evidence:** related definitions and references, clickable citations, and an inspectable “Context used” list.
- **Trace call flow:** explore callers or callees through VS Code call-hierarchy providers, with source links and an AI narrative.
- **Walk through any flow:** ask a natural-language goal, follow one verified source stop at a time, inspect what to notice, and take suggested or custom detours without losing the main path.
- **Onboard with a guide:** generate a project brief, architecture summary, key concepts, and an ordered reading path.
- **Keep your place:** reading history, pinned explanations, focused follow-ups, cached answers, and persisted guide/walkthrough progress.
- **Regenerate anything:** retry transient failures, regenerate explanations with new scope/depth, rebuild flows with a new direction, refresh guides, or rerun a walkthrough with the same goal.
- **Read inline line notes:** enable the shared Line notes switch in any mode to see concise explanations after significant code lines. Blank lines, delimiters, routine imports, and boilerplate can be skipped; hover a note for its full text.
- **Stay in the editor:** Activity Bar view, editor context menu, Command Palette commands, and optional CodeLens actions.

## Requirements

- VS Code 1.134 or newer.
- A language model available through VS Code’s Language Model API, **or** the [Pi coding agent](https://github.com/badlogic/pi-mono) CLI with an authenticated provider. CodeScope handles the no-model state without blocking its source-navigation features.
- Language extensions for symbol-aware explanations and call tracing in your project’s languages. Selection and line explanations remain available when symbol providers are limited.

## Install the local build

```bash
npm install
npm run vsix
code --install-extension codescope-0.5.1.vsix
```

Then reload VS Code. The extension is not published to the Marketplace by this repository.

## Use CodeScope

1. Open a trusted workspace and a source file.
2. Select code or place the cursor on a line, then right-click and choose **CodeScope → Explain Selection or Current Line**. You can also click an **Explain** CodeLens or run the command from the Command Palette.
3. In **Explain**, adjust the granularity and Quick/Deep depth, inspect citations, ask a follow-up, or pin the answer. Choose **Regenerate** to produce fresh notes with the currently selected scope and depth; this bypasses the explanation cache.
4. In **Flow**, place the cursor inside a function and trace its callers or callees. Select any step to open and highlight its source. Change callers/callees as needed, then choose **Regenerate flow** to rebuild.
5. In **Walkthrough**, ask a goal such as **“How does request scheduling work?”** or **“请求调度器是如何工作的？”**. Select a stop to read its explanation, open its verified source range, and check the suggested details. Use **Previous / Next stop** or the path map to navigate.
6. On any walkthrough stop, choose a suggested detour or ask your own question. A branch becomes its own walkthrough; **Back to the previous path** restores the parent at its saved position. **Regenerate** reruns the current main walkthrough or detour with the same goal and origin. **Finish walkthrough** records the end of the path locally.
7. In **Guide**, choose **Create my reading guide**. Open each recommended source and mark stops complete as you read. Progress is restored with the workspace.
8. Use the model control in the sidebar header to search both VS Code models and Pi’s configured catalog. If no VS Code model is available, CodeScope can fall back to the first Pi catalog model.
9. Click **EN / 中** in the header, or run **CodeScope: Toggle English / 简体中文**, to choose the language for newly generated content. Cached explanations are stored separately by language.
10. Enable **Line notes** beneath the tabs to annotate significant lines in the visible editor. Notes appear at line ends without changing source text; hover for the full explanation. Scrolling and source navigation annotate new aligned batches, reusing cached notes without redundant repaints. Use the adjacent refresh action or **CodeScope: Regenerate Inline Line Explanations** for fresh notes, and disable the switch to hide all annotations.

You can also run **CodeScope: Start an Interactive Code Walkthrough** from the Command Palette. If a model request fails, use **Retry** in the error banner to repeat the failed action without duplicating a follow-up or detour. The footer’s trash action clears explanation history, cached answers, guide progress, saved walkthroughs, and cached line notes after confirmation.

### Pi backend

CodeScope runs `pi --list-models` to populate its model picker and invokes the selected model through Pi’s existing authentication. It never reads Pi’s credential files. Pi requests use `--no-session --no-tools --no-extensions --no-mcp --no-skills --no-context-files`: no tool execution, saved chat session, project instruction files, or Pi extensions are involved. Prompts still go to the selected external model provider, subject to that provider’s terms and quota. The `pi` executable must be available on VS Code’s PATH.

## Privacy and behavior

- CodeScope never edits source files and has no extension-owned server.
- Model access starts only after an explicit explanation, trace, follow-up, guide, walkthrough, or line-note action. When Line notes is enabled, editor navigation and scrolling also send bounded visible code for annotation. Hover, cursor movement, startup, and CodeLens do not send model requests while Line notes is disabled.
- Prompts contain the selected code and bounded related context, not an unrestricted repository upload. The “Context used” section lists supplied sources.
- A walkthrough makes two model calls: one turns the goal and a bounded file-path index into search terms; the next turns selected source excerpts into steps. Discovery reads at most 160 candidate files locally and selects at most 16 source files for the second call. File paths and source are sent to the selected provider subject to its terms and quota.
- Common secret files, VCS metadata, dependencies, build output, binary files, and large files are excluded. Add patterns with `codescope.excludedGlobs`.
- CodeScope is disabled in untrusted workspaces.
- Reading state is stored in VS Code workspace state, not in files added to your repository.
- AI output can be wrong. Use the source links to verify behavior and treat inferred architecture or design intent as a starting point.

## Settings

- `codescope.language`: `auto`, `english`, or `chinese`; controls newly generated content, including walkthroughs. `auto` follows the VS Code display language.
- `codescope.showCodeLens`: show Explain/Trace actions above symbols.
- `codescope.lineNotes.enabled`: show significant-line explanations in the active editor; default off. Navigation and scrolling generate notes while enabled.
- `codescope.lineNotes.maxLines`: bound each visible line-note batch; default 80, range 10–160.
- `codescope.model`: preferred VS Code model ID or Pi ID such as `pi:ark/deepseek-v4-1-flash-261017`; empty selects an available model.
- `codescope.maxReferences`: bound references and flow relationships per symbol.
- `codescope.maxContextFiles`: bound related files included in a prompt.
- `codescope.flowDepth`: caller/callee traversal depth.
- `codescope.excludedGlobs`: additional privacy exclusions.

## Development

```bash
npm run compile      # Development bundles and source maps
npm run watch        # Rebuild both extension and webview
npm run typecheck
npm run lint
npm run build        # Production bundles
npm run vsix         # Package the extension
```

Press **F5** with the included **Run CodeScope** launch configuration to open an Extension Development Host.

## Current boundaries

CodeScope uses language-aware context rather than a permanent repository-wide semantic index. Call-flow completeness depends on the installed language provider. Walkthrough discovery is bounded and heuristic rather than exhaustive whole-repository Q&A: filename/content matching works without symbol providers, while installed providers improve symbol selection and source ranges. Missing links are reported instead of being treated as verified. Line notes cover visible batches rather than an entire file at once, and the model may intentionally leave insignificant lines unannotated. Interactive diagrams, Git-history explanations, and team sharing are not part of this release.
