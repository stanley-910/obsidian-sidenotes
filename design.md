# Sidenotes — Design Document

## Overview

A minimal, Obsidian-native plugin that enables margin annotations on highlighted text. Annotations appear in the side margin of the editor, aligned with the text they reference. Supports threaded replies, independent lifecycle management (clear annotations without clearing highlights), and toggling between inline margin mode and a dedicated side panel.

---

## Architecture

### Persistence: Fully Inline, AI-Parseable, Markdown-Native

The core design constraint: **all annotation data lives in the markdown file itself**. When an AI (Claude Code, an LLM, any text processor) reads the raw `.md` file, it can parse every sidenote and relate it to the exact highlighted text — no external database needed.

#### Why not the other options?

| Approach | Problem |
|----------|---------|
| `data.json` keyed by file path + line number | Line numbers shift on every edit; annotations invisible to AI on export |
| `data.json` keyed by ID | Annotations are orphaned from the markdown — AI can't see them |
| Index by highlight ordinal | Fragile if un-annotated `==` highlights exist; requires full re-scan |
| Pure inline JSON (`%%{...}%%`) | Bloats markdown, doesn't scale for threads, ugly in source mode |
| Frontmatter YAML | Gets unwieldy with multiple threads; not designed for rich structured data |
| Footnote-style `[^sn-1]` | Conflicts with actual footnotes; threading is awkward in footnote syntax |
| Companion `.sidenotes.md` file | Extra file management; AI needs to correlate two files |

#### Chosen format: Inline anchors + structured footer block

**In the markdown body** — anchors mark which highlights have annotations:
```markdown
Some text with ==a highlighted passage==%%sn:1%% and more content.

Here is ==another important point==%%sn:2%% worth discussing.
```

**At the end of the file** — a structured annotation block contains all threads:
```markdown
%%
sidenotes:
  sn:1:
    - "This phrasing is unclear — consider rewriting for directness"
    - "> Agreed. Will tighten in next pass."
  sn:2:
    - "Needs a citation. Check Smith 2019."
%%
```

- `==...==` — standard markdown highlight syntax (renders natively everywhere)
- `%%sn:N%%` — Obsidian comment syntax (invisible in live preview and reading mode)
- `%% sidenotes: ... %%` — Obsidian comment block at EOF (invisible in rendered views, **visible in raw markdown**)

The IDs (`sn:1`, `sn:2`, etc.) are **per-file sequential** — simple, human-readable, and trivially parseable. When highlights are deleted, IDs are not reused (monotonically increasing).

#### How an AI reads this

When Claude Code or any LLM opens the raw `.md` file, it sees:

1. `==highlighted text==%%sn:1%%` — knows this text has an annotation keyed as `sn:1`
2. The `%% sidenotes: ... %%` block at the end — a YAML structure mapping IDs to threaded comments
3. Replies are indicated with `>` prefix (blockquote convention) within the thread array

The AI can trivially:
- Find all annotated highlights by scanning for `==...==%%sn:N%%`
- Look up the annotation content in the footer block
- Understand thread order (array position = chronological order)
- Act on questions/instructions in the annotations (e.g., "needs citation" → go find a citation)

#### Why `%%` comments and not HTML comments?

| | `%%` (Obsidian comment) | `<!-- -->` (HTML comment) |
|---|---|---|
| Hidden in Obsidian live preview | Yes | Partially (depends on version) |
| Hidden in reading mode | Yes | Yes |
| Present in raw `.md` file | Yes | Yes |
| Parseable by AI reading raw file | Yes | Yes |
| Obsidian-native | Yes | No (HTML) |
| Survives markdown export | Yes (as raw text) | Yes (as raw text) |

Both work for AI parseability. We use `%%` because it's the Obsidian-native comment syntax — users expect `%%` content to be "plugin metadata" and won't be confused by it in source mode.

#### Why this works

- **AI-parseable**: All data is in the raw markdown file — no external lookups needed
- **Stable anchors**: IDs are attached to their highlights, survive edits and moves
- **Human-readable**: The YAML block is clear even without the plugin
- **Clean in Obsidian**: Both anchors and footer are hidden in live preview / reading mode
- **Threaded replies**: Natural representation as ordered arrays with `>` prefixes
- **Graceful degradation**: Without the plugin, `==highlights==` render normally; `%%` blocks are hidden
- **Single-file portability**: Copy the `.md` anywhere — annotations travel with it

#### What `data.json` is used for (minimal)

`data.json` stores only **plugin settings and a lightweight cache** (for fast vault-wide annotation counts in the file explorer, etc.). It is NOT the source of truth for annotation content — the markdown file is.

#### Full example: what an AI sees in a raw `.md` file

```markdown
---
tags: [essay, draft]
---

# On the Nature of Attention

The modern attention economy ==demands constant context-switching==%%sn:1%%
between tasks, eroding our capacity for ==deep, sustained focus==%%sn:2%%.

This has implications for how we ==design tools for thought==%%sn:3%% —
they must protect attention rather than fragment it.

%%
sidenotes:
  sn:1:
    - "Is this too strong a claim? Find research backing."
    - "> Found: Gloria Mark's 'Attention Span' (2023) supports this."
  sn:2:
    - "Define what 'deep focus' means here — distinguish from flow state."
  sn:3:
    - "This is the thesis. Make sure the rest of the essay supports it."
    - "> Consider moving this to the intro paragraph."
    - "> Agreed — will restructure."
%%
```

An AI reading this file immediately understands:
- Three passages are highlighted and annotated
- `sn:1` has a research question + a resolved reply
- `sn:2` has a definitional note
- `sn:3` has an editorial thread about structure
- The AI can act on any of these (find citations, rewrite, restructure)

---

## Technical Implementation

### Stack

- **Language**: TypeScript
- **Build**: esbuild (standard Obsidian plugin toolchain)
- **CM6 APIs**: `ViewPlugin`, `StateField`, `Decoration.mark`, `Decoration.widget`, `WidgetType`, `EditorView`
- **Obsidian APIs**: `Plugin`, `registerEditorExtension`, `ItemView`, `WorkspaceLeaf`, `addCommand`, `addSettingTab`, `registerEvent`

### Core Modules

```
src/
├── main.ts                  # Plugin lifecycle, command registration
├── types.ts                 # Shared type definitions
├── store.ts                 # Annotation CRUD — reads/writes the %% sidenotes block in markdown
├── parser.ts                # Parses %%sn:N%% anchors and %% sidenotes: ... %% footer from file content
├── editor/
│   ├── highlight-detector.ts   # StateField: finds ==...==%%sn:id%% patterns in editor
│   ├── margin-decoration.ts    # ViewPlugin: renders margin annotations
│   └── widget.ts               # WidgetType: annotation card DOM
├── panel/
│   └── sidenotes-view.ts       # ItemView: side panel alternative
├── commands.ts              # Command definitions (annotate, clear, toggle)
└── settings.ts              # Settings tab
```

### Editor Extension: Margin Annotations

The margin annotation system uses a **custom gutter-like approach** (inspired by `obsidian-criticmarkup`):

1. **`highlight-detector.ts`** — A `StateField` that:
   - Parses the document for `==...==%%sn:ID%%` patterns
   - Emits a `DecorationSet` with `Decoration.mark` on the highlight range (for styling)
   - Tracks annotation positions (line, offset) for the margin renderer

2. **`margin-decoration.ts`** — A `ViewPlugin` that:
   - Reads detected annotations from the StateField
   - For each annotation in the viewport, creates a positioned `Decoration.widget`
   - Widgets are rendered in a container absolutely positioned to the right of the editor content
   - Aligns vertically with the corresponding highlight's top offset
   - Handles viewport scrolling and resize

3. **`widget.ts`** — A `WidgetType` subclass that:
   - Renders a compact annotation card (comment text, timestamp, reply button)
   - On click: expands to show full thread + reply input
   - Emits events back to the store for CRUD operations

#### Positioning strategy

Rather than using CM6's built-in gutter API (which is left-side only and designed for line markers), we use **absolutely positioned elements in a right-margin container**:

```
┌─────────────────────────────────────────────────────┐
│  Editor content area          │  Margin annotations │
│                               │                     │
│  Some text with ==highlight== │  ┌───────────────┐  │
│  continues here...            │  │ "Rephrase this"│  │
│                               │  │ [Reply]        │  │
│                               │  └───────────────┘  │
│                               │                     │
└─────────────────────────────────────────────────────┘
```

The margin container:
- Is appended after CM6's `contentDOM` (same pattern as CriticMarkup)
- Uses `position: absolute; right: 0` within the CM editor wrapper
- Each annotation card's `top` is calculated from the highlight's `EditorView.coordsAtPos()`
- Anti-collision logic prevents overlapping cards (pushes down if too close)

### Side Panel View

An `ItemView` registered as `sidenotes-panel`:
- Shows all annotations for the active file in a scrollable list
- Grouped by highlight (shows snippet of highlighted text + thread)
- Clicking an annotation scrolls the editor to the highlight
- Same CRUD capabilities as the margin cards (reply, resolve, delete)
- Syncs with margin view — changes in either reflect immediately

### Commands

| Command ID | Name | Hotkey (suggested) | Behavior |
|---|---|---|---|
| `sidenotes:annotate` | Add sidenote | `Ctrl/Cmd+Shift+M` | Wraps selection in `==...==%%sn:id%%`, opens annotation input |
| `sidenotes:toggle-margin` | Toggle margin notes | `Ctrl/Cmd+Shift+N` | Show/hide margin annotations |
| `sidenotes:toggle-panel` | Toggle sidenotes panel | — | Open/close the side panel view |
| `sidenotes:clear-annotation` | Clear annotation | — | Removes annotation thread, keeps highlight |
| `sidenotes:clear-all` | Clear highlight and annotation | — | Removes both `==...==%%sn:id%%` and annotation data |
| `sidenotes:export` | Export annotations | — | Renders annotations as markdown to clipboard |

All commands are hotkey-bindable through Obsidian's standard hotkey settings.

### Settings

| Setting | Type | Default | Description |
|---|---|---|---|
| Display mode | Dropdown | `margin` | `margin` (inline) or `panel` (side panel) |
| Margin position | Dropdown | `right` | `left` or `right` margin |
| Show timestamps | Toggle | `true` | Display timestamps on annotations |
| Compact mode | Toggle | `false` | Show only first line + count in margin |
| Auto-hide resolved | Toggle | `false` | Hide resolved annotation threads |

---

## Styling

### Design Principles

- **Cohesive with Obsidian**: Uses CSS custom properties (`--text-muted`, `--background-secondary`, `--interactive-accent`, etc.)
- **Minimal and quiet**: Annotations shouldn't compete with content
- **Responsive**: Adapts to narrow panes, readable line width settings

### CSS Architecture

```css
/* Annotation card in margin */
.sidenotes-card {
  position: absolute;
  width: var(--sidenotes-card-width, 200px);
  padding: var(--size-2-2) var(--size-2-3);
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s);
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
  box-shadow: var(--shadow-s);
  transition: opacity 150ms ease;
}

.sidenotes-card:hover,
.sidenotes-card.is-focused {
  color: var(--text-normal);
  border-color: var(--interactive-accent);
}

/* Highlighted text with annotation */
.sidenotes-highlight {
  background-color: var(--text-highlight-bg);
  border-bottom: 2px solid var(--interactive-accent);
  cursor: pointer;
}

/* Connector line from highlight to card */
.sidenotes-connector {
  position: absolute;
  border-top: 1px dashed var(--background-modifier-border);
  pointer-events: none;
}
```

The plugin uses **scoped CSS classes** (prefixed `sidenotes-`) and inherits all colors/spacing from Obsidian's theme variables, ensuring it looks correct in any theme (light, dark, custom).

---

## Interaction Flows

### Creating an annotation

1. User selects text in the editor
2. Triggers `sidenotes:annotate` (hotkey, command palette, or right-click menu)
3. Plugin wraps selection: `==selected text==%%sn:N%%` (next available ID for this file)
4. Annotation input appears in the margin (or panel)
5. User types comment → Enter to save
6. Store appends entry to the `%% sidenotes: ... %%` block at EOF; decoration updates

### Replying to an annotation

1. User clicks "Reply" on an annotation card
2. Input field appears below existing thread
3. User types reply → Enter to save
4. Store appends `> reply text` to the thread array in the footer block

### Clearing annotation only

1. User triggers `sidenotes:clear-annotation` with cursor inside a highlight
2. Plugin removes `%%sn:id%%` anchor from the markdown body
3. Plugin removes the annotation entry from the `%% sidenotes %%` footer block
4. `==highlight==` remains intact

### Clearing highlight and annotation

1. User triggers `sidenotes:clear-all` with cursor inside a highlight
2. Plugin unwraps `==...==%%sn:id%%` → plain text
3. Plugin removes the annotation entry from the `%% sidenotes %%` footer block

### Toggling visibility

1. User triggers `sidenotes:toggle-margin`
2. Margin container visibility toggles (CSS `display: none`)
3. State persisted in plugin settings so it survives reload

---

## Event Handling

| Event | Handler |
|---|---|
| `file-open` | Parse annotations from new file, refresh margin decorations + panel |
| `editor-change` | Re-scan for annotation anchors, update card positions |
| `resize` | Recalculate margin card positions |

---

## Edge Cases

- **Multiple highlights on same line**: Cards stack vertically with anti-collision offset
- **Very long threads**: Card shows first comment + "N more replies", expand on click
- **Narrow panes**: If pane width < threshold, auto-switch to panel mode (or hide margin)
- **Reading mode**: Use `MarkdownPostProcessor` to render annotations as hover tooltips on highlights
- **Un-annotated highlights**: Standard `==text==` without `%%sn:%%` is left alone completely
- **Orphaned anchors**: If `%%sn:id%%` exists in body but no matching entry in footer block, show "empty" state with option to add annotation
- **Sync conflicts**: Since everything is in the `.md` file, Obsidian's normal file sync handles conflicts
- **Footer block missing**: If a file has anchors but no `%% sidenotes %%` block, create one automatically on first annotation

---

## Use Cases

This plugin is well-suited for:

- **Academic reading**: Annotate source material with thoughts, questions, and cross-references as you read
- **Writing drafts**: Leave editorial comments for yourself ("tighten this paragraph", "needs citation")
- **Self-review workflow**: Highlight and comment on your own writing before publishing
- **Research synthesis**: Mark key passages with interpretive notes visible alongside text
- **Teaching/feedback**: Annotate student work or shared notes with targeted comments
- **Zettelkasten margin notes**: Add fleeting thoughts alongside permanent notes without polluting the main text

---

## Architectural Suggestions Beyond MVP

These are intentionally **out of scope for v1** but worth noting for future direction:

1. **Annotation colors/categories**: Tag annotations with types (question, todo, important) with color coding
2. **Link annotations to other notes**: Wikilink support inside annotation text
3. **Collaborative annotations**: Share annotation layers via sync (each person's annotations in separate namespace)
4. **Search/filter annotations**: Vault-wide annotation search
5. **Annotation count badge**: Show annotation count in file explorer

---

## Dataview Integration (Future — Out of Scope for MVP)

### The Problem

Dataview **does not query `%%` Obsidian comments**. It only indexes:
- YAML frontmatter fields
- Inline fields: `Key:: Value`, `[key:: value]`, `(key:: value)`
- Implicit fields (tags, links, tasks)

Since our annotation content lives inside a `%% sidenotes: ... %%` block, Dataview cannot see it natively.

### Integration Strategy

A two-layer approach exposes sidenotes data to Dataview without changing the core storage format:

#### Layer 1: Frontmatter summary fields (for DQL queries)

The plugin optionally writes summary metadata to frontmatter, giving Dataview basic queryability:

```yaml
---
sidenotes-count: 3
sidenotes-unresolved: 2
sidenotes-tags: [question, todo, citation-needed]
---
```

This enables DQL queries like:
```dataview
TABLE sidenotes-count, sidenotes-unresolved
FROM "notes"
WHERE sidenotes-count > 0
SORT sidenotes-unresolved DESC
```

**Setting**: `Sync to frontmatter` toggle (default off) — when enabled, the plugin updates these fields on every annotation change.

#### Layer 2: DataviewJS API integration (for rich queries)

The plugin exposes a `getSidenotes(file)` function on the global `app` object that DataviewJS can call:

```javascript
// In a DataviewJS block:
const sidenotes = app.plugins.plugins['sidenotes'].api;
const notes = sidenotes.getAnnotations(dv.current().file.path);

dv.table(["Highlight", "Annotation", "Resolved"], 
  notes.map(n => [n.highlight, n.thread[0], n.resolved ? "✓" : "—"])
);
```

This gives full programmatic access to annotation content, threads, and metadata without Dataview needing to parse `%%` blocks itself.

#### Layer 3: Inline field bridge (optional, aggressive)

For users who want annotations directly queryable as inline fields, offer an optional format that places a Dataview-visible inline field alongside the `%%` anchor:

```markdown
==highlighted text==%%sn:1%% [sidenote:: "Needs citation"]
```

**Trade-off**: This makes the annotation text visible in source mode (not hidden by `%%`) but enables direct DQL queries like:
```dataview
LIST sidenote
FROM "notes"
WHERE sidenote
```

This would be a per-note or per-annotation opt-in, not the default format.

### Recommended Implementation Order

1. **v1 (MVP)**: No Dataview integration — focus on core annotation UX
2. **v1.1**: Add `getSidenotes()` plugin API (enables DataviewJS)
3. **v1.2**: Add optional frontmatter sync (enables DQL)
4. **v2+**: Consider inline field bridge for power users

---

## Build & Development

### Setup

```bash
npm init -y
npm install obsidian @codemirror/state @codemirror/view esbuild --save-dev
npm install nanoid
```

### File structure

```
sidenotes/
├── src/
│   ├── main.ts
│   ├── types.ts
│   ├── store.ts
│   ├── parser.ts
│   ├── editor/
│   │   ├── highlight-detector.ts
│   │   ├── margin-decoration.ts
│   │   └── widget.ts
│   ├── panel/
│   │   └── sidenotes-view.ts
│   ├── commands.ts
│   └── settings.ts
├── styles.css
├── manifest.json
├── package.json
├── tsconfig.json
├── esbuild.config.mjs
└── design.md
```

### Testing in vault

Symlink build outputs to the vault's plugin directory:

```bash
ln -s /path/to/sidenotes/main.js ~/.obsidian/plugins/sidenotes/main.js
ln -s /path/to/sidenotes/styles.css ~/.obsidian/plugins/sidenotes/styles.css
ln -s /path/to/sidenotes/manifest.json ~/.obsidian/plugins/sidenotes/manifest.json
```

### Dev workflow

1. `npm run dev` — watches and rebuilds on change
2. Obsidian hot-reloads the plugin (with hot-reload plugin) or manual disable/enable
3. Use Obsidian CLI for DOM inspection and style debugging

---

## MVP Scope Summary

Phase 1 (this build):
- [ ] Parser for `%%sn:N%%` anchors and `%% sidenotes: ... %%` footer block
- [ ] Store module: CRUD operations that read/write annotations in the markdown file
- [ ] `==` highlight detection with `%%sn:N%%` anchors (StateField)
- [ ] Margin annotation cards (right side, ViewPlugin + WidgetType)
- [ ] Create annotation from selection (command + hotkey)
- [ ] Reply to existing annotation
- [ ] Clear annotation (keep highlight)
- [ ] Clear all (remove highlight + annotation)
- [ ] Toggle margin visibility (hotkey-bindable command)
- [ ] Side panel view as alternative display (ItemView)
- [ ] Settings: display mode, margin position
- [ ] Obsidian-native styling (theme-aware, uses CSS custom properties)
