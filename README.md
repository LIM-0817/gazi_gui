<div align="center">

<img src="build/icon.png" alt="GaziGUI Icon" width="96" height="96" />

# GaziGUI

**Git-style branching & multi-server workspace for CLI Coding Agents and LLMs.**

*Run Codex CLI, Claude Code, and Antigravity CLI across local folders and remote SSH servers—fork side investigations without polluting agent context, resume terminal sessions, and squash-merge conclusions across agents.*

<p>
  <img src="https://img.shields.io/badge/Version-v0.2.6-10B981?style=flat-square" alt="v0.2.6" />
  <img src="https://img.shields.io/badge/Agents-Codex_%7C_Claude_Code_%7C_Antigravity-6366F1?style=flat-square" alt="Coding Agents" />
  <img src="https://img.shields.io/badge/SSH_Spaces-Multi--Server-0EA5E9?style=flat-square" alt="SSH Spaces" />
  <img src="https://img.shields.io/badge/Electron-macOS_(arm64)-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron macOS" />
  <img src="https://img.shields.io/badge/React_Flow-v12-FF0072?style=flat-square" alt="React Flow v12" />
  <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="AGPL-3.0 License" />
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/canvas-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/canvas-light.png" />
  <img src="docs/images/canvas-light.png" alt="GaziGUI 2D Git Swimlane Canvas" width="100%" />
</picture>

</div>

---

## Why GaziGUI?

Terminal coding agents (**Codex CLI**, **Claude Code**, **Antigravity CLI**) and linear chat UIs force every debugging tangent, architecture check, and experiment into a single sequential transcript. Exploring a side hypothesis halfway through a task bloats the context window and derails subsequent edits—and coordinating agents across a laptop and remote GPU/SSH servers means juggling scattered terminal tabs.

**GaziGUI** (*"gazi"* means **branch** in Korean) brings a visual Git workflow directly to your coding agents and LLMs:

| | Standard Terminal / Linear Chat | GaziGUI |
| :--- | :--- | :--- |
| **Coding Agents** | Isolated terminal tabs per machine | **Unified GUI for `codex`, `claude`, and `agy`** across local & SSH |
| **Remote Servers** | Manual `ssh` + separate session tracking | **SSH Spaces** from `~/.ssh/config` with `@ <workspace>` badges & remote **File Explorer** |
| **Multi-Server Collaboration** | Copy-pasting outputs between terminals | **Multi-Agent Squads & Project Folders** — isolated agent zones on one 2D canvas with **Cross-Agent Squash-Merge** |
| **Side Investigations** | Tangents pollute the active agent session | **Fork from any turn or option card** into an isolated child branch (native CLI fork/resume) |
| **Reasoning & Tool Visibility** | Raw stdout logs or hidden internal state | **Collapsible `Thought for X seconds` box**, live **Work Steps with IDE Diffs**, and clickable **Option Cards** |
| **Rich Scientific & Code Output** | Raw LaTeX/Mermaid strings & uncolored patches | **KaTeX + `mhchem` math**, live **Mermaid SVG diagrams**, **VS Code-style `+`/`-` IDE Diffs**, and **50+ line folding** |
| **Past CLI Sessions** | Trapped in terminal history | **`/resume` Session Picker** loads workspace CLI history into a branchable tree |

---

## Architecture: Isolated Branching & Cross-Server Agent Merge

1. **Within an Agent Zone**: GaziGUI constructs the transcript up to each fork point. Native CLI resume/fork requires a matching agent, host, workspace and visible history. Selected snippets, mid-stream snapshots and changed context use filtered replay when a full native fork would include extra history.
2. **Across Bundled Server Agents (`Projects`)**: Each server agent operates in its own vertically partitioned zone on the 2D Canvas. When one agent finishes researching or profiling on Server A, **Squash-Merge** lets you review and edit the material sent to Server B (or `This computer`). For CLI branches it starts with a local extract of up to four recent replies. **Summarize with source agent** explicitly runs a fresh agent with its usual tool permissions. **Merge Only** saves the reviewed text to the destination for its next turn. **Merge & Send to Agent** also starts a follow-up immediately.

```mermaid
flowchart TD
    subgraph ZoneA["Zone 1 · Codex CLI @ This computer (@ frontend)"]
        A1["main · Inspect state bottleneck"]
        A2["branch-2 · Audit React Flow node memoization"]
        A3["main · Apply merged API schema + UI patch"]
        A1 --> A2
        A1 --> A3
    end

    subgraph ZoneB["Zone 2 · Claude Code @ gpu-server (@ backend)"]
        B1["main · Profile streaming RPC payload"]
        B2["branch-2 · Benchmark batch serialization"]
        B1 --> B2
    end

    A2 -. "Squash-Merge" .-> A3
    B2 == "Cross-Agent Squash-Merge (Summary)" ==> A3
```

---

## Coding-Agent Workflow Highlights

### 1. Native CLI Coding Agents (`Codex`, `Claude Code`, `Antigravity`)
- **Zero-Wrapper Execution**: Drives your installed `codex`, `claude`, and `agy` binaries directly in your chosen workspace directory—inheriting your agent configs, MCP servers, `AGENTS.md` / `CLAUDE.md`, and skills.
- **Real Sub-Model & Reasoning Effort Controls**: Switch sub-models and tune reasoning effort (`Auto`, `Low`, `Medium`, `High`, `XHigh`, `Max`) directly from the composer bar.
- **Collapsible Agent Thinking & Live Work Steps with IDE Diffs**: Watch live reasoning (`Thinking · Xs` → collapsible **`Thought for X seconds`** box) and redacted tool execution steps (`Read file`, `Edit file`, `Run command`, `Search web`, MCP tools) across **Codex CLI**, **Claude Code**, **Antigravity CLI**, and `<think>` local/API models—complete with `+N / -M` change badges and expandable **VS Code-style IDE Diffs** on file edits and proposed patch blocks.
- **Rich Technical Output (Images, KaTeX, Mermaid, Code Folding & One-Click Copy)**: Renders local & SSH agent-generated **inline images** (`![alt](path)`) and **underlined clickable image file paths** (opening an interactive zoomable Lightbox popup), inline/display **LaTeX & `mhchem` chemical equations** via KaTeX, frameless **Mermaid SVG diagrams** in `Pretendard` with GaziGUI's soft pastel green & lavender palette, syntax-highlighted code blocks, GitHub `[!NOTE]`/`[!WARNING]` callouts, collapsible **50+ line code/diff blocks** and **long user prompts**, **one-click full Markdown response copy**, and smooth spring-damped scroll suspension.
- **Interactive Option Cards & One-Click Branch Forking**: When an agent asks a multiple-choice or Yes/No question (via CLI question tools or structured Markdown options), GaziGUI renders interactive option cards (and flags the session with a red waiting indicator in the sidebar). Click any choice to reply in place—or click the **branch icon** next to multiple choices to fork and benchmark each option in its own isolated child branch.
- **Automatic `/` Slash-Command Palette**: Typing `/` surfaces agent-specific commands (`/resume`, `/review`, `/plan`, `/init`, `/compact`, `/goal`, `/boost`, etc.), discovered workspace skills, and GaziGUI actions (`/branch`, `/merge`, `/canvas`, `/chat`).
- **Built-In CLI Sign-In Modal**: Detects unauthenticated agents locally or over SSH and guides sign-in via Browser OAuth, Device Code, API Key, or one-click macOS Terminal launch.

### 2. SSH Spaces & Integrated Workspace File Explorer
- **Herdr-Style `SPACES`**: Organize chats under **`This computer`** and remote servers imported directly from `~/.ssh/config`. Every chat displays its **`@ <workspace>`** folder badge on the right.
- **Collapsible Workspace File Explorer**: Click the top-right folder-tree button (separated by a vertical divider to the right of the `Canvas | Chat` switcher) to open or collapse the right-hand **Explorer** panel:
  - Lazy-loads directory trees and file sizes on both **`This computer`** and **remote SSH servers**.
  - Includes instant file filtering, right-click **`Copy path` / `Copy relative path`** on any folder or file, and an **inline read-only code & image preview pane** (with click-to-zoom popup) when clicking any source or image file.
  - Automatically follows whichever server agent lane you select inside a Multi-Server Project.

### 3. Workspace `/resume` & Non-Destructive Deletion
- **Same-Workspace `/resume`**: Type `/resume` in any CLI agent chat to list saved `Codex CLI`, `Claude Code`, or `Antigravity CLI` conversations from that exact server and `@ <workspace>`. Selecting a same-workspace session imports its prior turns and binds the session ID. Sessions from other folders are browse-only. Older GUI bindings without a verifiable history are replayed from the eligible transcript.
- **Safe Local-Only Delete**: Deleting a chat or branch in GaziGUI shows a clear confirmation notice and **only removes the view from GaziGUI's local database**—your underlying CLI session files on disk (`~/.codex`, `~/.claude`, `~/.gemini/antigravity-cli`) remain untouched and resumable anytime.

### 4. `PROJECTS` Folders & Multi-Server `SQUADS`
- Organize any mix of single-agent **Chats** and multi-agent **Squads** inside **`PROJECTS`** folders via drag-and-drop or each Project's `+` popover (**`Add Squad`** / **`Add Chat`**).
- Bundle multiple `(Server + Workspace Folder + Coding Agent)` pairs into a **Squad** (under **`SQUADS`** or inside any Project), and add more agents anytime via the Squad `+` button.
- Opening a Squad displays a partitioned multi-agent 2D Canvas with vertical zone dividers—keeping each agent locked to its own server and repository while enabling one-click **Cross-Agent Squash-Merge** (`Merge Only` or `Merge & Send to Agent`).

---

## Visual Tour

### 2D Git Swimlane Canvas

A top-down Git commit graph where every turn sits on its color-coded branch lane. Hover any node or edge to spotlight its lineage, right-click branch pills to rename, or double-click any question to jump straight into Focus Chat.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/canvas-light.png" alt="2D Canvas — Light Theme" width="100%" />
      <p align="center"><sub><b>Light Theme</b> — 2D Git Swimlane Canvas</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/canvas-dark.png" alt="2D Canvas — Dark Theme" width="100%" />
      <p align="center"><sub><b>Dark Theme</b> — 2D Git Swimlane Canvas</sub></p>
    </td>
  </tr>
</table>

### Focus Chat & Collapsible Branch Graph

Switch between the 2D Canvas and a focused linear chat paired with a collapsible Git Graph sidebar. Counterpart-colored `Branched: branch-1 → branch-2` and `Merged: branch-2 → branch-1` cards let you jump across branches in a single click.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/chat-light.png" alt="Focus Chat & Graph — Light Theme" width="100%" />
      <p align="center"><sub><b>Light Theme</b> — Focus Chat & Branch Graph</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/chat-dark.png" alt="Focus Chat & Graph — Dark Theme" width="100%" />
      <p align="center"><sub><b>Dark Theme</b> — Focus Chat & Branch Graph</sub></p>
    </td>
  </tr>
</table>

### Multi-Server Agent Project Canvas

Bundle coding agents across `This computer` and remote SSH servers (`gpu-cluster`, `prod-api`) onto one partitioned 2D Canvas. Vertical dashed dividers isolate each agent's workspace context, while **Cross-Agent Squash-Merge** bridges distilled conclusions from a remote agent branch directly into your local agent thread.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/project-light.png" alt="Multi-Server Project Canvas — Light Theme" width="100%" />
      <p align="center"><sub><b>Light Theme</b> — Multi-Server Agent Project & Cross-Agent Merge</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/project-dark.png" alt="Multi-Server Project Canvas — Dark Theme" width="100%" />
      <p align="center"><sub><b>Dark Theme</b> — Multi-Server Agent Project & Cross-Agent Merge</sub></p>
    </td>
  </tr>
</table>

### Workspace File Explorer (Local & Remote SSH)

Toggle the right-hand **Explorer** drawer from the top-right toolbar button (separated by a vertical divider next to `Canvas | Chat`) to inspect your active `@ <workspace>` directory structure without leaving GaziGUI. Expand folders on `This computer` or over SSH, filter files, copy file paths, and click any source file to open an inline read-only preview at the bottom of the panel.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/explorer-light.png" alt="Workspace File Explorer — Light Theme" width="100%" />
      <p align="center"><sub><b>Light Theme</b> — Remote SSH Workspace File Explorer & Inline Code Preview</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/explorer-dark.png" alt="Workspace File Explorer — Dark Theme" width="100%" />
      <p align="center"><sub><b>Dark Theme</b> — Remote SSH Workspace File Explorer & Inline Code Preview</sub></p>
    </td>
  </tr>
</table>

### Interactive Agent Option Cards, Branch Forking & Collapsible Thinking

When **Codex CLI**, **Claude Code**, or **Antigravity CLI** asks a design or confirmation question, GaziGUI surfaces a collapsible **`Thought for X seconds`** reasoning block, live tool **Work Steps**, and an interactive **Option Card**. Click any choice to continue on `main`, or click the **branch icon** beside multiple choices (`sqlite-wal`, `redis-pool`) to fork and explore each answer in its own context-isolated branch simultaneously.

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/options-light.png" alt="Interactive Option Cards & Branch Forking — Light Theme" width="100%" />
      <p align="center"><sub><b>Light Theme</b> — Collapsible Thinking, Option Cards & Multi-Option Branch Forking</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/options-dark.png" alt="Interactive Option Cards & Branch Forking — Dark Theme" width="100%" />
      <p align="center"><sub><b>Dark Theme</b> — Collapsible Thinking, Option Cards & Multi-Option Branch Forking</sub></p>
    </td>
  </tr>
</table>

---

## Scope and local data

- Branches in GaziGUI intentionally isolate **conversation context** while operating directly on your chosen workspace folder (without creating separate Git worktrees or filesystem copies). Native CLI sessions reflect files and tool outputs in that workspace.
- Only use trusted workspaces and SSH hosts. A folder picked in the desktop dialog is authorized immediately. Typed or restored folders require confirmation on first access per run. File preview is restricted to that root. The CLI itself uses its own security policy. Stopping an SSH run cannot guarantee termination of detached processes on the server.
- Chats, attachments and imported messages are stored locally in IndexedDB. Muting removes a turn and dependent answers from future GUI context. It does not recall previously transmitted data. Check files for secrets before attaching them.
- Stored credentials use Electron async `safeStorage` when available, bound strictly to the approved provider and normalized full Base URL (protocol, host, port, and path), and verified via read-back decryption before removing legacy `localStorage` entries. Native CLI coding agents use their own installed CLI authentication and configurations.
- Official release artifacts are checked against `SHA256SUMS` and deep bundle code signatures (`codesign --verify --deep --strict`). Local/open-source builds use ad-hoc signing; public distribution outside local testing is recommended with Apple Developer ID signing and notarization.
- GaziGUI handles its navigation and branch commands. Other command support depends on the installed CLI's noninteractive mode. Workspace skill discovery requires an authorized local folder. SSH session import and file previews require Python 3 on the remote host.

## Development checks

Use Node 24 or newer. Run `npm ci`, `npm test`, then `npm run build`. On a desktop, `npm run test:desktop` starts Electron with a temporary profile, blocked outbound HTTP and a mock agent. This checks the renderer, preload, IPC and database initialization without connecting to your accounts.

## Getting Started

1. Download **`GaziGUI-0.2.6-arm64.dmg`** (and verify its digest against **`SHA256SUMS`**) from [GitHub Releases](https://github.com/LIM-0817/gazi_gui/releases/latest) (macOS Apple Silicon).
2. Open the `.dmg` file and drag **GaziGUI** into your **Applications** folder.
3. Launch **GaziGUI** from Applications.
4. Click **`New Chat`** (or `+` next to any Space) to select a workspace folder and start working with **Codex CLI**, **Claude Code**, or **Antigravity CLI**.

---

## Release History (What Changed by Version)

### [`v0.2.6`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.6) — Drag-and-Drop Node-to-Node Merge, Target Node Selection & One-Click Undo Merge *(Latest)*
Expanded Squash Merge across both Single-Chat sessions and Multi-Agent Squads with interactive node-to-node drag-and-drop, specific target node selection, and pre-chat merge reset:
- **Drag-and-Drop Node-to-Node Merge on 2D Canvas**: Click and drag any completed question node onto any other node (or Squad agent header card) in **both Single-Chat sessions and Multi-Agent Squads**. A live magnetic dashed merge curve snaps onto valid destinations and opens the Squash Merge dialog pre-bound to that exact `(Source Node → Target Node)` pair—supporting `child → parent`, `parent → child`, `sibling → sibling`, `grandchild → root`, and cross-agent merges.
- **Target Agent, Branch & Specific Node Selection**: Choose both the **source range** (`Up to Qk` vs `Branch HEAD`) and the exact **destination branch and node** (`HEAD` appends directly; selecting an earlier node `Qk` automatically forks a new branch from `Qk` so subsequent turns on the original branch stay untouched).
- **One-Click `Undo Merge` Before Sending Next Chat**: Reset any accidental merge before sending a follow-up chat via the inline **`Undo`** button on 2D Canvas merge cards, **`Undo merge`** on Focus Chat `Merged:` logs, or right-click **`Undo merge`** across Canvas, Chat, and Branch Graph (cleanly removing any auto-forked mid-branch merge lane as well).
- **Untruncated Context Menus**: Expanded right-click context menus to adaptive widths (`max-w-[368px]`) with dedicated server/host sub-labels (`Merge into Antigravity CLI` · `This computer`) so agent and host names are never clipped.
- **Streamlined Modals & Borderless `New Chat` Button**: Simplified **Settings** to Theme & App Updates, polished **New Chat** (gradient fork icon + bottom-right drop shadow, muted `@<server>` badge, and `Simulator` section), **Add SSH Space** (registered hosts sorted first in `~/.ssh/config` order), **New Squad**, and **New Project**.

### [`v0.2.5`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.5) — Agent Image Rendering, Image Lightbox & Stationary Reading Scroll
Added local & SSH image rendering across Focus Chat and the Workspace File Explorer, plus stationary reading scroll with a floating jump-to-bottom control:
- **Inline Agent Image Rendering (`![alt](path)`)**: Renders plots, figures, and generated images referenced in agent Markdown responses directly inside Focus Chat on both **`This computer`** and **remote SSH servers**—without ever auto-fetching external `http(s)://` URLs (`img-src 'self' data: blob:` CSP remains strictly enforced).
- **Clickable Underlined Image Paths & Interactive Lightbox Popup**: Automatically underlines image file paths mentioned by CLI agents (Markdown links, `file://` URIs, inline code spans like `` `results/plot.png` ``, and bare prose paths like `/tmp/figure.png`). Clicking any underlined path or inline image opens a zoomable **Image Lightbox Popup** (`+/-`, double-click zoom, `⌘+`/`⌘-`, one-click **`Copy path`**, and `Esc`/backdrop dismiss).
- **Workspace File Explorer Image Previews**: Selecting `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`, or `.ico` files in the right-hand **Explorer** renders an inline image preview with click-to-enlarge Lightbox inspection.
- **Stationary Reading Scroll & Floating Jump-to-Bottom (`↓`) Button**: Keeps your scroll position anchored at the top of the new answer while responses stream so you can read from the beginning without being pulled downwards, while surfacing a floating **`↓` Scroll to bottom** button directly above the chat input box whenever content extends below the viewport.
- **Magic-Byte Verified Agent Image Loader**: Safely loads agent-generated images written inside the workspace, sibling project folders, `~`, or temporary directories (`/tmp`, `$TMPDIR`) locally and over SSH by verifying binary image headers (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) while blocking symlinks, `.ssh`/`.aws` credential directories, and system paths.

### [`v0.2.4`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.4) — Multi-Chat Split View, Squad Agent Removal & Large-Branch `/compact` Fixes
Refined Multi-Agent Squad management and `/compact` reliability for long branches:
- **Side-by-Side Multi-Chat Split View**: Right-click any Chat, Squad, Squad sub-agent, or Canvas node and choose **Open in split view**. Splitting two agents or branches in the same Squad shares a unified Branch Graph (`Shared Graph | Chat 1 | Chat 2`), while splitting two independent chats displays each with its own Branch Graph (`Graph 1 | Chat 1 | Graph 2 | Chat 2`).
- **Squad Agent Removal with Merge Preservation**: Right-click any agent in the left sidebar (`SQUADS`) or its top agent header card on the 2D Canvas to **Remove agent** (and right-click empty Squad canvas space for **Add agent**). Any conclusions previously merged into other agents are preserved as standalone summaries (`· removed`) so surviving agents never lose context.
- **Floating Compacted History Panel & Collapsible Summary Toggle**: Clicking a Compact node on the 2D Canvas opens a scrollable floating history panel (with click-to-jump and one-click branch forking) without stretching the Canvas tree. In Focus Chat, completed Compact cards start collapsed with independent **`Summary` / `Hide summary`** and **`Show N turns` / `Hide turns`** toggles.
- **Reliable Large-Branch `/compact` & Zero-Jitter Streaming**: Budgets long transcripts (e.g., 40+ turns) with instructions placed at the top so CLI prompts never truncate, runs CLI summarization in ephemeral mode (`--ephemeral` / `--no-session-persistence`) so no stray sessions appear in `/resume`, embeds the full summary directly into context without bare placeholder entries, and eliminates Focus Chat scroll jitter during streaming.

### [`v0.2.3`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.3) — `/compact` Tree Compression & In-App Update Checker
Added visual `/compact` branch compaction across Canvas, Branch Graph, and Focus Chat, plus a SHA-256 verified in-app update checker:
- **`/compact` Summary Checkpoints & Tree Compression**: Run `/compact` (or `/compact <focus>`) from the chat composer, `/` palette, or branch right-click menu to summarize prior turns and merged conclusions (`merge` turns) into a single **Compact checkpoint node** (`Compacted · N turns · M merges`)—shrinking tall trees on the 2D Canvas, Branch Graph sidebar, and Focus Chat while preserving all original turns on disk for one-click expand/collapse and keeping pre-compact child forks intact.
- **Canvas Long-Branch Tip Banner**: Automatically suggests `/compact` at the top of the 2D Canvas when a branch grows long, with one-click **Compact**, **Don't show again**, and **Close** controls.
- **In-App Update Checker & SHA-256 Verified DMG Installer**: Checks GitHub Releases for newer versions (surfaced in the TopBar and **Settings → App Updates**), downloads the macOS DMG, verifies its `SHA256SUMS` digest before opening, and preserves all local IndexedDB conversations across upgrades.

### [`v0.2.2`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.2) — Collapsible Thinking, Option Cards, IDE Diffs, KaTeX & Mermaid
Added interactive choice cards with one-click branch forking, collapsible agent reasoning blocks, VS Code-style IDE diffs, rich scientific/diagram rendering, and sidebar/canvas ergonomics:
- **Collapsible Agent Thinking (`Thought for X seconds`) & Live Work Steps**: Streams live reasoning deltas (`Thinking · Xs` → collapsible **`Thought for X seconds`** box) and real-time redacted tool execution steps (`Read file`, `Edit file`, `Run command`, `Search code`, `Search web`, MCP tools) across **Codex CLI**, **Claude Code**, **Antigravity CLI**, and `<think>` / reasoning API models.
- **VS Code-Style IDE Diff Viewer**: Renders both proposed Markdown diff/patch blocks (including Codex `*** Begin Patch` and unified git diffs shown alongside Yes/No prompts) and CLI file-edit work steps (`Edit`, `MultiEdit`, `Write`, `edit_file`, `file_change`) with green `+` / red `-` row highlights, dual line-number gutters, intra-line character change highlights, and `+N / -M` change stats.
- **LaTeX / KaTeX (`mhchem`), Mermaid Diagrams, Folding & Full-Response Copy**: Supports `$...$`, `$$...$$`, `\(...\)`, `\[...\]`, bare `\begin{...}`, and `\ce{...}` chemistry equations via KaTeX; renders ` ```mermaid ` blocks as frameless SVG diagrams styled with `Pretendard` and GaziGUI's pastel green & lavender palette; adds code syntax highlighting, GitHub callout alerts, **50+ line code/diff auto-folding**, **long user prompt folding** (`Show more` / `Show less`), **one-click full Markdown response copy**, and spring-damped scroll suspension.
- **Interactive Agent Option Cards & Multi-Option Branch Forking**: Automatically turns CLI question tools (`AskUserQuestion`, `ask_question`, `request_user_input`), structured Markdown choices, and Yes/No confirmation prompts into clickable option cards (with a custom `Other response` input) while deduplicating raw option lists in prose—letting you either reply in place or click the **branch icon** on multiple choices to fork isolated branches for side-by-side comparison.
- **Live Session Status Indicators & Ephemeral CLI Title Summarization**: Active sessions display a spinning indicator while working, a **red dot** when awaiting user selection/confirmation, and an **emerald green dot** upon completion—while distilling concise topic titles for new CLI and API chats without polluting CLI `/resume` history.
- **Projects Folders, Dedicated `SQUADS` Section & Drag-and-Drop Sidebar**: Separated **`PROJECTS`** (folders organizing any mix of Chats and Squads via drag-and-drop or `+` → `Add Squad` / `Add Chat`), **`SQUADS`** (multi-agent sessions with a custom 3-robot-head icon and `+` button to add more server agents anytime), and **`SPACES`** (local & SSH Chats) in a resizable left sidebar with live working/waiting/completed indicators, expandable Squad sub-agents, active Chat view memory, and Canvas `Jump to latest question`.

### [`v0.2.1`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.1) — Security & UI Refinement Patch
Hardened desktop security boundaries, credential handling, and UI polish across the coding-agent workspace:
- **Streamlined Coding-Agent UI**: Simplified **Settings** exclusively around Themes, Local CLI Agents, and Remote SSH Servers; decluttered the **Workspace File Explorer** header; and removed redundant model sub-labels from **Multi-Server Project** zone cards on the 2D Canvas.
- **Electron Sandbox, CSP & Workspace Hardening**: Enforces `sandbox: true` and main-frame IPC origin checks, blocks remote Markdown image auto-loading via `AgentMarkdown` and strict build CSP (`img-src 'self' data: blob:`), jails local and SSH Workspace File Explorer previews to regular non-symlink files inside approved roots, delivers CLI prompts strictly over `stdin`, and redacts sensitive tokens/keys from error logs.
- **Safe Legacy Key Migration & Request Gating**: Migrates any legacy stored credentials to Electron async `safeStorage` with read-back verification before scrubbing `localStorage`, enforces full Base URL binding and HTTPS/loopback-only transport without redirects, and adds 46 automated security and context-isolation regression tests.

### [`v0.2.0`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.0) — Coding-Agent-Native & Multi-Server Workspace
Transformed GaziGUI from a BYOK chat client into a full multi-server visual workspace for CLI coding agents:
- **Native CLI Coding Agent Integration**: Direct execution of **`Codex CLI` (`codex`)**, **`Claude Code` (`claude`)**, and **`Antigravity CLI` (`agy`)** with locked single-agent chats, real sub-model discovery, reasoning **Effort** selector (`Auto` / `Low` / `Medium` / `High` / `XHigh` / `Max`), automatic **`/` slash-command & workspace skill autocomplete**, and an in-app **CLI Sign-In** assistant.
- **SSH `SPACES` (`~/.ssh/config`)**: Added Herdr-style Spaces separating **`This computer`** and remote SSH servers, complete with `@ <workspace>` directory badges and remote folder browsing.
- **Multi-Server `PROJECTS` & Cross-Agent Squash-Merge**: Bundle coding agents from different servers/folders into a single 2D Canvas divided into isolated vertical agent zones, and squash-merge distilled conclusions across servers.
- **Same-Workspace `/resume` & Non-Destructive Delete**: Restore prior `codex`, `claude`, and `agy` sessions belonging to the active server and `@ <workspace>` onto the branching canvas while continuing their native CLI session IDs—with a confirmation notice ensuring GaziGUI deletions never erase underlying CLI conversation files.
- **Collapsible Workspace File Explorer**: Added a top-right toolbar toggle opening a live local & SSH folder/file tree with filtering and inline code preview.

### [`v0.1.0`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.1.0) — Initial Release: Non-Linear Branching LLM Workspace
Foundational macOS desktop release introducing Git-style context isolation for LLM chats:
- **Strict Ancestor-Only Context Isolation** eliminating sibling-branch context pollution.
- **Dual-View Architecture**: Interactive **2D Git Swimlane Canvas** (React Flow v12) + **Focus Chat** with a collapsible **Branch Graph** sidebar and `⌘K` global search.
- **Intra-Chat Squash-Merge Conclusions** with symmetric counterpart-colored `Branched:` and `Merged:` logs.
- **BYOK & Local LLM Support**: Direct streaming for **OpenAI / Compatible** (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**), **Anthropic Claude**, **Google Gemini**, and an offline **Demo Simulator**, with synchronized **Light / Dark / System** themes and file/folder context attachments.

---

## Tech Stack

- **Frontend**: React 18, TypeScript 5.6, Vite 6, Tailwind CSS v4, KaTeX (`mhchem`), Mermaid v13
- **Graph & Layout**: `@xyflow/react` v12, `@dagrejs/dagre`
- **State & Persistence**: Zustand v5, Dexie v4 (IndexedDB)
- **Desktop & Agent Bridge**: Electron 45, Node `child_process` & `node:sqlite`, OpenSSH (`~/.ssh/config`), `electron-builder`
- **Typography**: Embedded `Pretendard` (UI/prose) & `Ubuntu Mono` (branch identifiers)

---

## Project Structure

```text
gazi_gui/
├── build/
│   └── icon.png                       # Custom macOS gradient squircle app icon
├── docs/
│   └── images/                        # Light & Dark showcase screenshots
├── electron/
│   ├── main.cjs                       # Electron main process, sandboxed BrowserWindow & IPC guards
│   ├── preload.cjs                    # Context-isolated desktop bridge
│   ├── desktopPolicy.cjs              # Main-frame IPC origin, external URL & workspace root policy
│   ├── credentials.cjs                # Async safeStorage encryption, schema v2 & read-back verification
│   ├── redact.cjs                     # Sensitive token, header & private-key log redaction
│   ├── cliRunner.cjs                  # Stdin-only local/SSH CLI runner, auth, /resume & jailed explorer
│   ├── sshConfig.cjs                  # ~/.ssh/config host alias parser
│   └── afterSign.cjs                  # Bundle signature inspection & deep ad-hoc verification
└── src/
    ├── components/
    │   ├── AgentMarkdown.tsx          # Safe GFM, KaTeX (mhchem), syntax highlight, callouts & 50+ line folding
    │   ├── IdeDiffView.tsx            # VS Code-style unified & Codex patch +/- diff viewer
    │   ├── MermaidDiagramBlock.tsx    # Frameless Pretendard pastel-green/lavender Mermaid SVG renderer
    │   ├── AgentOptionPicker.tsx      # Interactive single/multi-select option cards & branch forking
    │   ├── CanvasView.tsx             # 2D Git swimlane & multi-agent zone canvas
    │   ├── FocusChatView.tsx          # Focus chat layout + split branch pane
    │   ├── GitBranchTreeSidebar.tsx   # Collapsible commit-style branch graph
    │   ├── ChatComposer.tsx           # Sub-model, effort, '/' commands & file attachments
    │   ├── RootSidebar.tsx            # PROJECTS, SQUADS & SPACES drag-and-drop sidebar
    │   ├── WorkspaceFileExplorer.tsx  # Collapsible local & SSH folder/file tree explorer
    │   ├── NewChatModal.tsx           # Space, workspace folder & coding agent launcher
    │   ├── ProjectModal.tsx           # Project folder create & rename modal
    │   ├── SquadModal.tsx             # Multi-server Squad & Add Agent configurator
    │   ├── AddSpaceModal.tsx          # ~/.ssh/config SSH Space manager
    │   ├── ResumeSessionModal.tsx     # Same-workspace CLI session /resume picker
    │   ├── CLILoginModal.tsx          # Local & remote CLI sign-in assistant
    │   ├── SquashMergeModal.tsx       # Branch & cross-agent squash-merge modal
    │   └── DeleteConfirmModal.tsx     # Non-destructive deletion confirmation modal
    ├── llm/
    │   ├── credentials.ts             # Endpoint binding, safe legacy migration & request approval gate
    │   └── streaming.ts               # Unified streaming (CLI agents, Local LLM, BYOK, Demo)
    ├── store/
    │   ├── useAppStore.ts             # Zustand store, draft settings & navigation history
    │   └── context.ts                 # Strict lineage context builder & merge inputs
    └── utils/
        ├── agentOptions.ts            # CLI/Markdown option & Yes/No parser with prose deduplication
        ├── attachments.ts             # Sensitive file exclusion, private-key scan & size caps
        ├── branchIdentity.ts          # Branch colors, labels & numbering
        ├── elasticScroll.ts           # Spring-damped overscroll suspension for inner scroll containers
        ├── layout.ts                  # Multi-zone top-down Git swimlane auto-layout
        ├── redact.ts                  # Renderer error & diagnostic secret masking
        └── thinking.ts                # Inline <think> extractor & Thought duration formatter
```

---

## License

GaziGUI is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [LICENSE](LICENSE) for full details.
