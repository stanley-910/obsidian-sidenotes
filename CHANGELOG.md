# Changelog

## Initial Release

### Core Features
- Margin annotations: highlight text with `==text==%%sn:ID%%` anchors and YAML-like footer storage
- Threaded comments with replies (prefixed with `> `)
- Inline editing of titles and replies directly in margin cards
- Collapse/expand cards via chevron button
- Tab mode: cards collapse to thin tabs when viewport is too narrow
- Side panel view for browsing all annotations in a file
- Annotation picker modal (fuzzy search) for attaching selections to existing sidenotes

### Editor Integration
- CodeMirror 6 ViewPlugin for margin card rendering
- Hidden syntax decorations (`==`, `%%sn:ID%%`, footer block)
- Atomic ranges so cursor skips over hidden syntax
- Footer protection filter prevents user edits to the sidenotes footer
- Undo/redo support via targeted CM transactions (not vault.modify)
- Synchronous annotation cache refresh from editor content

### Commands & Context Menu
- "Add sidenote to selection" command
- "Add selection to existing sidenote" command with fuzzy picker
- "Go to sidenote" command (focus card from cursor position)
- "Clear annotation (keep highlight)" / "Remove highlight and annotation" commands
- "Toggle margin notes visibility" / "Toggle sidenotes panel" commands
- Right-click context menu: "Create sidenote" and "Add to existing sidenote"

### Interactions
- Hover over card highlights related text in editor
- Hover over highlighted text focuses the related card
- Cmd+click on card jumps cursor to highlighted text in editor
- Cmd+click on highlighted text scrolls to card and opens reply input
- Double-click on card (non-interactive area) opens reply input
- Middle-click on highlighted text or card removes annotation
- Middle-click on title removes entire annotation with all replies
- Middle-click on individual reply deletes that entry
- Reply icon button in card header for adding replies
- Delete (X) button on replies, visible on hover
- Right-click card context menu: resolve/unresolve, clear annotation, remove all

### Visual Polish
- Card text uses `color-mix()` for subtle default, brightens on hover
- Timestamp display with relative formatting (today = time, older = date)
- Reply dividers darkened for light mode visibility
- Button opacity tuned for visibility (`--text-normal` at 0.55)
- Transition suppression during card rebuilds and collapse to prevent flicker
- `is-editor-focused` class suppresses hover effects while typing
- `mousemove`-based hover detection (not `mouseenter`) prevents flicker on DOM rebuild
- Focus returns to editor after editing, deleting, or dismissing reply input
- Inline edits auto-save on blur
- Resolved cards dimmed, resolved tabs get muted border
- Pulse animation for card navigation
