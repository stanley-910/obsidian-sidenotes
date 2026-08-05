import { Editor, MarkdownFileInfo, Notice } from "obsidian";
import { EditorView } from "@codemirror/view";
import { sidenotesFocusCard } from "./editor/highlight-detector";
import type SidenotesPlugin from "./main";

export function registerCommands(plugin: SidenotesPlugin): void {
  plugin.addCommand({
    id: "annotate",
    name: "Add sidenote to selection",
    editorCallback: (editor: Editor) => {
      const selection = editor.getSelection();
      if (!selection) {
        new Notice("Select text to annotate");
        return;
      }

      const from = editor.posToOffset(editor.getCursor("from"));
      const to = editor.posToOffset(editor.getCursor("to"));

      // Create annotation with empty text — inline editing in the margin card
      const newId = plugin.handleAddAnnotation(from, to, "");
      if (newId) {
        // Collapse selection to exit Visual mode (Vim) / clear selection
        editor.setCursor(editor.getCursor("to"));
        // Signal the margin plugin to open edit mode for this annotation
        plugin.pendingEditId = newId;
        plugin.refreshPanel();
      }
    },
  });

  plugin.addCommand({
    id: "toggle-margin",
    name: "Toggle margin notes visibility",
    callback: () => {
      plugin.settings.marginVisible = !plugin.settings.marginVisible;
      plugin.saveSettings();
    },
  });

  plugin.addCommand({
    id: "toggle-panel",
    name: "Toggle sidenotes panel",
    callback: () => {
      plugin.togglePanel();
    },
  });

  plugin.addCommand({
    id: "add-to-existing",
    name: "Add selection to existing sidenote",
    editorCallback: (editor: Editor) => {
      const selection = editor.getSelection();
      if (!selection) {
        new Notice("Select text first");
        return;
      }
      if (plugin.getAnnotations().size === 0) {
        new Notice("No sidenotes in this file");
        return;
      }
      (plugin as any).openAnnotationPicker(editor);
    },
  });

  plugin.addCommand({
    id: "focus-sidenote",
    name: "Go to sidenote",
    editorCallback: (editor: Editor) => {
      const id = getAnnotationIdAtCursor(editor);
      if (!id) {
        new Notice("No sidenote at cursor");
        return;
      }
      const cm = (editor as any).cm as EditorView | undefined;
      if (cm) {
        cm.dispatch({ effects: sidenotesFocusCard.of(id) });
      }
    },
  });

  plugin.addCommand({
    id: "clear-annotation",
    name: "Clear annotation (keep highlight)",
    editorCallback: async (editor: Editor, ctx: MarkdownFileInfo) => {
      if (!ctx.file) return;
      const id = getAnnotationIdAtCursor(editor);
      if (!id) {
        new Notice("No sidenote at cursor");
        return;
      }
      await plugin.store.clearAnnotation(ctx.file, id);
      plugin.refreshEditorExtensions();
      plugin.refreshPanel();
    },
  });

  plugin.addCommand({
    id: "clear-all",
    name: "Remove highlight and annotation",
    editorCallback: async (editor: Editor, ctx: MarkdownFileInfo) => {
      if (!ctx.file) return;
      const id = getAnnotationIdAtCursor(editor);
      if (!id) {
        new Notice("No sidenote at cursor");
        return;
      }
      await plugin.store.clearAll(ctx.file, id);
      plugin.refreshEditorExtensions();
      plugin.refreshPanel();
    },
  });
}

function getAnnotationIdAtCursor(editor: Editor): string | null {
  const cursor = editor.getCursor();
  const line = editor.getLine(cursor.line);

  // Look for %%sn:ID%% pattern on the current line
  const regex = /%%sn:(\w+)%%/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    return match[1];
  }

  // Also check if cursor is inside a ==highlight== that has an anchor
  const fullRegex = /==((?:(?!==).)+)==%%sn:(\w+)%%/g;
  while ((match = fullRegex.exec(line)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (cursor.ch >= start && cursor.ch <= end) {
      return match[2];
    }
  }

  return null;
}

