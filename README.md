<div align="center">

<img src="build/icon.png" alt="GaziGUI Icon" width="96" height="96" />

# GaziGUI

**Git-style branching & multi-server workspace for CLI Coding Agents and LLMs.**

*Run Codex CLI, Claude Code, and Antigravity CLI across local folders and remote SSH servers—fork side investigations without polluting agent context, resume terminal sessions, and squash-merge conclusions across agents.*

<p>
  <img src="https://img.shields.io/badge/Version-v0.2.0-10B981?style=flat-square" alt="v0.2.0" />
  <img src="https://img.shields.io/badge/Agents-Codex_%7C_Claude_Code_%7C_Antigravity-6366F1?style=flat-square" alt="Coding Agents" />
  <img src="https://img.shields.io/badge/SSH_Spaces-Multi--Server-0EA5E9?style=flat-square" alt="SSH Spaces" />
  <img src="https://img.shields.io/badge/Electron-macOS_(arm64)-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron macOS" />
  <img src="https://img.shields.io/badge/React_Flow-v12-FF0072?style=flat-square" alt="React Flow v12" />
  <img src="https://img.shields.io/badge/Local_LLM_%26_BYOK-Supported-38B865?style=flat-square" alt="Local LLM & BYOK" />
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
| **Multi-Server Collaboration** | Copy-pasting outputs between terminals | **Multi-Agent Projects** — isolated agent zones on one 2D canvas with **Cross-Agent Squash-Merge** |
| **Side Investigations** | Tangents pollute the active agent session | **Fork from any turn** into an isolated child branch (native CLI fork/resume) |
| **Past CLI Sessions** | Trapped in terminal history | **`/resume` Session Picker** loads workspace CLI history into a branchable tree |
| **Local & Cloud LLMs** | Separate apps for CLI agents vs API models | Supports **CLI Agents**, **Ollama / Local LLMs**, and **OpenAI / Anthropic / Gemini** |

---

## Architecture: Isolated Branching & Cross-Server Agent Merge

1. **Within an Agent Zone**: Every branch only receives its exact **ancestor chain up to the fork point** (or native CLI `--fork-session` / `codex exec fork`). Sibling branches never leak into each other.
2. **Across Bundled Server Agents (`Projects`)**: Each server agent operates in its own vertically partitioned zone on the 2D Canvas. When one agent finishes researching or profiling on Server A, **Squash-Merge** distills its findings and injects the summary directly into another agent's session on Server B (or `This computer`).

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
- **Automatic `/` Slash-Command Palette**: Typing `/` surfaces agent-specific commands (`/resume`, `/review`, `/plan`, `/init`, `/compact`, `/goal`, `/boost`, etc.), discovered workspace skills, and GaziGUI actions (`/branch`, `/merge`, `/canvas`, `/chat`).
- **Built-In CLI Sign-In Modal**: Detects unauthenticated agents locally or over SSH and guides sign-in via Browser OAuth, Device Code, API Key, or one-click macOS Terminal launch.

### 2. SSH Spaces & Integrated Workspace File Explorer
- **Herdr-Style `SPACES`**: Organize chats under **`This computer`** and remote servers imported directly from `~/.ssh/config`. Every chat displays its **`@ <workspace>`** folder badge on the right.
- **Collapsible Workspace File Explorer**: Click the top-right folder-tree button (separated by a vertical divider to the right of the `Canvas | Chat` switcher) to open or collapse the right-hand **Explorer** panel:
  - Lazy-loads directory trees and file sizes on both **`This computer`** and **remote SSH servers**.
  - Includes instant file filtering, quick workspace folder switching, one-click full-path copy, and an **inline read-only code preview pane** when clicking any source file.
  - Automatically follows whichever server agent lane you select inside a Multi-Server Project.

### 3. Workspace `/resume` & Non-Destructive Deletion
- **Same-Workspace `/resume`**: Type `/resume` in any CLI agent chat to list saved `Codex CLI`, `Claude Code`, or `Antigravity CLI` conversations from that exact server and `@ <workspace>`. Selecting a session imports its prior turns onto the canvas and attaches its native session ID so your next message resumes seamlessly.
- **Safe Local-Only Delete**: Deleting a chat or branch in GaziGUI shows a clear confirmation notice and **only removes the view from GaziGUI's local database**—your underlying CLI session files on disk (`~/.codex`, `~/.claude`, `~/.gemini/antigravity-cli`) remain untouched and resumable anytime.

### 4. Multi-Server `PROJECTS`
- Group multiple `(Server + Workspace Folder + Coding Agent)` pairs into a reusable **Project**.
- Launching a Project opens a partitioned multi-agent 2D Canvas with vertical zone dividers—keeping each agent locked to its own server and repository while enabling one-click **Cross-Agent Squash-Merge** (`Merge Only` or `Merge & Send to Agent`).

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

---

## Getting Started

1. Download **`GaziGUI-0.2.0-arm64.dmg`** from [GitHub Releases](https://github.com/LIM-0817/gazi_gui/releases/latest) (macOS Apple Silicon).
2. Open the `.dmg` file and drag **GaziGUI** into your **Applications** folder.
3. Launch **GaziGUI** from Applications.
   - *(Since GaziGUI is an open-source app signed with a deep ad-hoc code signature rather than a paid Apple notarization certificate, macOS Gatekeeper may show a prompt on first launch. Open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr /Applications/GaziGUI.app` once in Terminal.)*
4. Click **`New Chat`** (or `+` next to any Space) to select a workspace folder and start working with **Codex CLI**, **Claude Code**, **Antigravity CLI**, a **Local LLM**, or your own API key.

---

## Connecting a Local LLM

Alongside CLI coding agents, GaziGUI connects to any OpenAI-compatible local inference server (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**) with zero API keys required.

### 1. Local Ollama (Same Machine)

```bash
ollama pull qwen3:8b
ollama serve
```

1. Open **Settings** (bottom-left sidebar) → select **OpenAI / Compatible**.
2. Leave **API Key** blank and click **`Use local Ollama`** (`http://localhost:11434/v1`).
3. Click **Done**, then start a chat with **Local LLM** and pick any installed model from the composer toggle.

### 2. Remote GPU Server (via SSH Tunnel)

If Ollama or vLLM runs on a remote Linux GPU box, forward its port over SSH:

```bash
ssh -N -L 11434:localhost:11434 user@your-server-ip
```

Keep the tunnel open and set **Base URL** in GaziGUI to `http://localhost:11434/v1`.

### 3. Supported Local Endpoints

| Server | Default Base URL |
| :--- | :--- |
| **Ollama** | `http://localhost:11434/v1` |
| **LM Studio** | `http://localhost:1234/v1` |
| **vLLM** | `http://localhost:8000/v1` |
| **llama.cpp (`llama-server`)** | `http://localhost:8080/v1` |

> **CORS tip (Ollama):** If models do not appear in the toggle, start Ollama with `OLLAMA_ORIGINS="*" ollama serve` (or add `Environment="OLLAMA_ORIGINS=*"` under `[Service]` in `sudo systemctl edit ollama.service` on Linux and restart Ollama).

---

## Release History (What Changed by Version)

### [`v0.2.0`](https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.0) — Coding-Agent-Native & Multi-Server Workspace *(Latest)*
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

- **Frontend**: React 18, TypeScript 5.6, Vite 6, Tailwind CSS v4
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
│   ├── main.cjs                       # Electron main process, IPC & native menu
│   ├── preload.cjs                    # Context-isolated desktop bridge
│   ├── cliRunner.cjs                  # Local/SSH CLI streaming, auth, /resume & file explorer
│   ├── sshConfig.cjs                  # ~/.ssh/config host alias parser
│   └── afterSign.cjs                  # Deep ad-hoc macOS bundle signing & verification
└── src/
    ├── components/
    │   ├── CanvasView.tsx             # 2D Git swimlane & multi-agent zone canvas
    │   ├── FocusChatView.tsx          # Focus chat layout + split branch pane
    │   ├── GitBranchTreeSidebar.tsx   # Collapsible commit-style branch graph
    │   ├── ChatComposer.tsx           # Sub-model, effort, '/' commands & file attachments
    │   ├── RootSidebar.tsx            # PROJECTS & SPACES navigation sidebar
    │   ├── WorkspaceFileExplorer.tsx  # Collapsible local & SSH folder/file tree explorer
    │   ├── NewChatModal.tsx           # Space, workspace folder & coding agent launcher
    │   ├── ProjectModal.tsx           # Multi-server agent bundle configurator
    │   ├── AddSpaceModal.tsx          # ~/.ssh/config SSH Space manager
    │   ├── ResumeSessionModal.tsx     # Same-workspace CLI session /resume picker
    │   ├── CLILoginModal.tsx          # Local & remote CLI sign-in assistant
    │   ├── SquashMergeModal.tsx       # Branch & cross-agent squash-merge modal
    │   └── DeleteConfirmModal.tsx     # Non-destructive deletion confirmation modal
    ├── llm/
    │   └── streaming.ts               # Unified streaming (CLI agents, Local LLM, BYOK, Demo)
    ├── store/
    │   ├── useAppStore.ts             # Zustand store, session bindings & navigation history
    │   └── context.ts                 # Strict lineage context builder & merge inputs
    └── utils/
        ├── branchIdentity.ts          # Branch colors, labels & numbering
        └── layout.ts                  # Multi-zone top-down Git swimlane auto-layout
```

---

## License

GaziGUI is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [LICENSE](LICENSE) for full details.
