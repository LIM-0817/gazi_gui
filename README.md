<div align="center">

<img src="build/icon.png" alt="GaziGUI Icon" width="96" height="96" />

# GaziGUI

**Git-style non-linear branching & context-isolated workspace for LLMs.**

*Fork any turn into an isolated branch, explore side questions without polluting your main thread, and squash-merge only the final conclusion back.*

<p>
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Electron-macOS-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/React_Flow-v12-FF0072?style=flat-square" alt="React Flow v12" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
  <img src="https://img.shields.io/badge/BYOK-OpenAI_%7C_Anthropic_%7C_Gemini-38B865?style=flat-square" alt="BYOK" />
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

Standard LLM chat interfaces force every thought into a single linear timeline. Asking a follow-up question halfway through a long answer appends it to the bottom, tangling unrelated topics and **corrupting the model's context window**.

**GaziGUI** (*"gazi"* means **branch** in Korean) treats AI conversations like a Git repository:

| | Traditional Linear Chat | GaziGUI |
| :--- | :--- | :--- |
| **Side questions** | Appended at the bottom; mixed with the main thread | **Forked from any turn** into a clean child branch |
| **Context window** | Sibling tangents pollute every subsequent answer | **Strict lineage isolation** — only direct ancestors are sent |
| **Bringing insights back** | Copy-paste manually or re-explain everything | **Squash-Merge Conclusion** injects only the distilled takeaway |
| **Navigation** | Endless vertical scrolling | **2D Git Swimlane Canvas** + collapsible **Branch Graph** + `⌘K` Search |
| **Data & Keys** | Hosted cloud lock-in | **100% Local-First** (IndexedDB) + **BYOK** (OpenAI, Anthropic, Gemini) |

---

## How Context Isolation Works

Every branch only receives its own **ancestor chain up to the fork point** — sibling branches are completely invisible to each other. When a side exploration reaches a useful answer, **Squash-Merge** distills that branch into a concise conclusion and appends a merge node back to the parent branch.

```mermaid
flowchart TD
    Q1["main · Q1: LLM serving bottlenecks"]
    Q2["main · Q2: Continuous Batching"]
    KV["kv-cache · Q1: PagedAttention & GQA"]
    SD1["speculative-decoding · Q1: When it wins"]
    SD2["speculative-decoding · Q2: Draft-to-target ratio"]
    M["main · Merge: Speculative Decoding Trade-offs"]
    Q3["main · Q3: Recommended 70B serving stack"]
    QT["quantization · Q1: FP8 vs AWQ INT4"]

    Q1 --> Q2
    Q1 --> KV
    Q1 --> SD1
    SD1 --> SD2
    Q2 --> M
    SD2 -. "Squash-Merge (Conclusion only)" .-> M
    M --> Q3
    Q3 --> QT
```

> **Example:** While working on `kv-cache`, the model sees `main · Q1` → `kv-cache · Q1` and has **zero knowledge** of `Continuous Batching` or `speculative-decoding`.

---

## Visual Tour

### 2D Git Swimlane Canvas

A top-down Git commit graph where every question node sits on its color-coded branch lane. Hover any node or edge to spotlight its lineage, right-click branch labels to rename, or double-click any card to jump directly into Focus Chat.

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

### Focus Chat & Branch Graph

Switch seamlessly between the 2D Canvas and a distraction-free Focus Chat paired with a collapsible Git Graph sidebar. Symmetric counterpart-colored `Branched:` and `Merged:` logs keep parent and child threads effortlessly traceable.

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

---

## Key Features

- **Strict Lineage Context Isolation**: Automatically constructs the exact ancestor message chain up to the branch point before every LLM request—never leaking sibling branches.
- **Squash-Merge Conclusions**: Distill an entire child branch into a single conclusion node on its parent branch, with symmetric `Branched: A -> B` and `Merged: B -> A` logs and collapsible conclusion drawers in both views.
- **Interactive 2D Git Canvas**: Built on React Flow v12 with top-down swimlane auto-layout, branch-hover lineage spotlighting, double-click to open turns, and right-click branch renaming across Canvas, Graph, and Chat.
- **Two-Tier Composer & File Context**: Attach local files or entire folders (`Add file` / `Add folder` or drag-and-drop) directly into a turn, and switch or spawn branches inline from the `[● branch ▾]` pill above the composer.
- **Multi-Provider BYOK**: Connect **OpenAI** (or any OpenAI-compatible endpoint such as Ollama / OpenRouter), **Anthropic Claude**, and **Google Gemini** directly from the browser or desktop app—plus a built-in **Demo Simulator** that works with zero API keys.
- **Native macOS Desktop App & Themes**: Packaged with Electron (`hiddenInset` native titlebar, macOS menu bar, `.app` / `.dmg` builds) with synchronized **Light**, **Dark**, and **System** monochrome themes.
- **100% Local-First**: All workspaces, branches, and turns live in your local IndexedDB (`Dexie`). No telemetry, no account required.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `⌘ K` | Open Global Search across workspaces, branches, and turns |
| `⌘ [` / `⌘ ]` | Navigate Back / Forward through view & branch history |
| `⌘ ,` | Open Settings (API keys, models, theme, system prompt) |
| `Enter` | Send message (`Shift + Enter` for newline) |
| `Double-click` (Canvas) | Open the clicked question directly in Focus Chat |
| `Right-click` (Branch label) | Rename branch inline |

---

## Getting Started

### Prerequisites

- **Node.js 20+** and **npm**

### 1. Clone & Install

```bash
git clone https://github.com/LIM-0817/gazi_gui.git
cd gazi_gui
npm install
```

### 2. Run in Browser (Web Dev Mode)

```bash
npm run dev
```

Open `http://localhost:5173` in your browser.

### 3. Run as Desktop App (Electron)

```bash
# Development mode (connects to Vite dev server)
npm run dev
npm run electron:dev

# Or build & launch production Electron bundle
npm run electron:start
```

### 4. Build macOS `.app` & `.dmg`

```bash
# Build .app directory only
npm run app:dir

# Build distributable macOS .app and .dmg in release/
npm run app:build
```

### 5. Configure Your LLM Provider (BYOK)

Click **Settings** (`⌘,`) in the bottom-left sidebar to enter your API key and choose a model for:

- **OpenAI** (`gpt-4.1-mini`, `gpt-4o`, or any OpenAI-compatible `Base URL`)
- **Anthropic** (`claude-sonnet-4-20250514`, etc.)
- **Google Gemini** (`gemini-2.5-flash`, etc.)
- **Demo Simulator** (no API key required — great for exploring branching & context isolation)

*(Optional)* You can also pre-populate keys via `.env.local` in the project root:

```env
VITE_OPENAI_API_KEY=sk-...
VITE_OPENAI_BASE_URL=https://api.openai.com/v1
VITE_ANTHROPIC_API_KEY=sk-ant-...
VITE_GEMINI_API_KEY=AIza...
```

---

## Tech Stack

- **Frontend**: React 18, TypeScript 5.6, Vite 6, Tailwind CSS v4
- **Graph & Layout**: `@xyflow/react` v12, `@dagrejs/dagre`
- **State & Persistence**: Zustand v5, Dexie v4 (IndexedDB)
- **Markdown & Icons**: `react-markdown`, `remark-gfm`, `lucide-react`
- **Desktop**: Electron 45, `electron-builder`
- **Typography**: Embedded `Pretendard` (UI/prose) & `Ubuntu Mono` (branch identifiers)

---

## Project Structure

```text
gazi_gui/
├── build/
│   └── icon.png                 # Custom macOS squircle app icon
├── docs/
│   └── images/                  # Light & Dark showcase screenshots
├── electron/
│   ├── main.cjs                 # Electron main process, native menu & theme sync
│   └── preload.cjs              # Secure IPC bridge
└── src/
    ├── assets/fonts/            # Embedded Pretendard & Ubuntu Mono fonts
    ├── components/
    │   ├── BranchCanvas.tsx     # 2D Git swimlane canvas (React Flow v12)
    │   ├── BranchGraphSidebar.tsx # Collapsible commit-style branch graph
    │   ├── ChatView.tsx         # Focus chat, branch/merge logs & composer
    │   ├── RootSidebar.tsx      # Workspace list & Settings entry
    │   ├── TopBar.tsx           # Back/Forward, Search, Graph & View toggles
    │   ├── SearchModal.tsx      # ⌘K global search modal
    │   └── SettingsModal.tsx    # BYOK provider & Light/Dark/System settings
    ├── llm/
    │   └── streaming.ts         # Streaming clients (OpenAI, Anthropic, Gemini, Demo)
    ├── store/
    │   ├── useAppStore.ts       # Zustand store & navigation history
    │   └── context.ts           # Strict lineage context builder & merge inputs
    └── utils/
        ├── branchIdentity.ts    # Branch colors, labels & numbering
        └── layout.ts            # Top-down Git swimlane auto-layout
```
