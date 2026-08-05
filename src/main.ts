import { Plugin, WorkspaceLeaf, TFile, MarkdownView, Menu, Editor, SuggestModal, FuzzySuggestModal } from "obsidian";
import { ChangeSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Extension } from "@codemirror/state";
import { SidenotesSettings, DEFAULT_SETTINGS, Annotation } from "./types";
import { SidenotesStore } from "./store";
import { parseFooter, parseAnchors, serializeFooter, nextId } from "./parser";
import { detectedAnchorsField, highlightDecorations, sidenotesAtomicRanges, sidenotesInternal, footerProtectionFilter, sidenotesRefresh } from "./editor/highlight-detector";
import { createMarginPlugin, MarginCallbacks } from "./editor/margin-decoration";
import { SidenotesView, SIDENOTES_VIEW_TYPE } from "./panel/sidenotes-view";
import { SidenotesSettingTab } from "./settings";
import { registerCommands } from "./commands";

export default class SidenotesPlugin extends Plugin {
  settings: SidenotesSettings = DEFAULT_SETTINGS;
  store!: SidenotesStore;
  private editorExtensions: Extension[] = [];
  private annotationCache: Map<string, Annotation> = new Map();
  private panelView: SidenotesView | null = null;
  pendingEditId: string | null = null;
  private suppressCacheRefresh = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.store = new SidenotesStore(this.app);

    // Populate annotation cache BEFORE registering editor extensions
    // so the ViewPlugin's first render has data
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile) {
      await this.refreshAnnotationCache(activeFile);
    }

    // Register editor extensions
    this.buildEditorExtensions();
    this.registerEditorExtension(this.editorExtensions);

    // Register side panel view
    this.registerView(SIDENOTES_VIEW_TYPE, (leaf) => {
      this.panelView = new SidenotesView(leaf, this.store, this.settings);
      return this.panelView;
    });

    // Register commands
    registerCommands(this);

    // Register settings tab
    this.addSettingTab(new SidenotesSettingTab(this.app, this));

    // Editor context menu
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
        const selection = editor.getSelection();
        if (!selection) return;

        menu.addItem((item) => {
          item.setTitle("Create sidenote");
          item.setIcon("message-square-plus");
          item.onClick(() => {
            const from = editor.posToOffset(editor.getCursor("from"));
            const to = editor.posToOffset(editor.getCursor("to"));
            const newId = this.handleAddAnnotation(from, to, "");
            if (newId) {
              this.pendingEditId = newId;
              this.refreshPanel();
            }
          });
        });

        if (this.annotationCache.size > 0) {
          menu.addItem((item) => {
            item.setTitle("Add to existing sidenote");
            item.setIcon("message-square-share");
            item.onClick(() => {
              this.openAnnotationPicker(editor);
            });
          });
        }
      })
    );

    // Listen for active file changes
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        this.onFileOpen(file);
      })
    );

    // Listen for editor changes to refresh annotation cache synchronously
    this.registerEvent(
      this.app.workspace.on("editor-change", (editor, info) => {
        // Skip if we just did a synchronous cache update via applyViaEditor
        if (this.suppressCacheRefresh) {
          this.suppressCacheRefresh = false;
          return;
        }
        if (info instanceof MarkdownView && info.file) {
          // Read directly from the editor (already up to date) instead of
          // async vault read, so undo/redo updates the cache immediately.
          const content = editor.getValue();
          const { annotations } = parseFooter(content);
          this.annotationCache = annotations;
          // Nudge the margin plugin to re-render with the fresh cache
          const cm = (editor as any).cm as EditorView | undefined;
          cm?.dispatch({ effects: sidenotesRefresh.of(null) });
        }
      })
    );

    // Update panel if it was already open
    if (this.panelView && activeFile) {
      this.panelView.setFile(activeFile);
    }

  }

  onunload(): void {
    this.panelView = null;
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refreshEditorExtensions();
  }

  private buildEditorExtensions(): void {
    const callbacks: MarginCallbacks = {
      getAnnotation: (id: string) => this.annotationCache.get(id),
      onReply: (id, text) => this.handleReply(id, text),
      onResolve: (id) => this.handleResolve(id),
      onClear: (id) => this.handleClear(id),
      onClearAll: (id) => this.handleClearAll(id),
      onEdit: (id, entryIndex, newText) => this.handleEdit(id, entryIndex, newText),
      onDeleteEntry: (id, entryIndex) => this.handleDeleteEntry(id, entryIndex),
      getSettings: () => this.settings,
      getPendingEditId: () => this.pendingEditId,
      clearPendingEditId: () => { this.pendingEditId = null; },
    };

    this.editorExtensions.length = 0;
    this.editorExtensions.push(
      detectedAnchorsField,
      highlightDecorations,
      sidenotesAtomicRanges,
      footerProtectionFilter,
      createMarginPlugin(callbacks)
    );
  }

  refreshEditorExtensions(): void {
    this.buildEditorExtensions();
    this.app.workspace.updateOptions();

    // Nudge active editor to trigger ViewPlugin update after layout settles
    setTimeout(() => {
      const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (mdView) {
        const cm = (mdView.editor as any).cm as EditorView | undefined;
        cm?.dispatch();
      }
    }, 0);
  }

  async refreshPanel(): Promise<void> {
    if (this.panelView) {
      this.panelView.updateSettings(this.settings);
    }
  }

  async togglePanel(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType(SIDENOTES_VIEW_TYPE);
    if (leaves.length > 0) {
      leaves.forEach((leaf) => leaf.detach());
      this.panelView = null;
    } else {
      const leaf = this.app.workspace.getRightLeaf(false);
      if (leaf) {
        await leaf.setViewState({ type: SIDENOTES_VIEW_TYPE, active: true });
        this.app.workspace.revealLeaf(leaf);
        // Set the current file on the newly created panel
        const activeFile = this.app.workspace.getActiveFile();
        if (this.panelView && activeFile) {
          await this.panelView.setFile(activeFile);
        }
      }
    }
  }

  private async onFileOpen(file: TFile | null): Promise<void> {
    if (file) {
      await this.refreshAnnotationCache(file);
    }
    // Nudge the active editor to re-render margin cards with the fresh cache.
    // Without this, switching tabs shows stale cards from the previous file.
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (mdView) {
      const cm = (mdView.editor as any).cm as EditorView | undefined;
      cm?.dispatch({ effects: sidenotesRefresh.of(null) });
    }
    if (this.panelView) {
      this.panelView.setFile(file);
    }
  }

  private async refreshAnnotationCache(file: TFile): Promise<void> {
    const content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);
    this.annotationCache = annotations;
  }

  /** Apply a content transform via targeted CodeMirror changes for proper undo support */
  private applyViaEditor(transform: (content: string) => string): boolean {
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView) return false;
    const cmEditor = (mdView.editor as any).cm as EditorView;
    if (!cmEditor) return false;

    const oldStr = cmEditor.state.doc.toString();
    const newStr = transform(oldStr);
    if (newStr === oldStr) return false;

    // Find all changed regions between old and new content
    const changes: ChangeSpec[] = [];
    let oi = 0, ni = 0;
    while (oi < oldStr.length || ni < newStr.length) {
      // Skip matching characters
      if (oi < oldStr.length && ni < newStr.length && oldStr[oi] === newStr[ni]) {
        oi++; ni++;
        continue;
      }
      // Found a difference — find the extent
      const startOi = oi;
      const startNi = ni;
      // Find where they re-synchronize by looking for a matching suffix
      let bestOi = oldStr.length, bestNi = newStr.length;
      outer: for (let look = 0; look <= 100; look++) {
        for (let oj = startOi; oj <= Math.min(startOi + look, oldStr.length); oj++) {
          const nj = startNi + (look - (oj - startOi));
          if (nj < startNi || nj > newStr.length) continue;
          // Check if we have a match of at least 8 chars (or end of string)
          let matchLen = 0;
          while (oj + matchLen < oldStr.length && nj + matchLen < newStr.length &&
                 oldStr[oj + matchLen] === newStr[nj + matchLen]) {
            matchLen++;
            if (matchLen >= 8) { bestOi = oj; bestNi = nj; break outer; }
          }
          if (oj + matchLen === oldStr.length && nj + matchLen === newStr.length && matchLen >= 1) {
            bestOi = oj; bestNi = nj; break outer;
          }
        }
      }
      changes.push({ from: startOi, to: bestOi, insert: newStr.slice(startNi, bestNi) });
      oi = bestOi; ni = bestNi;
    }

    if (changes.length === 0) return false;

    // Suppress the async editor-change cache refresh — we update synchronously below
    this.suppressCacheRefresh = true;
    cmEditor.dispatch({ changes, annotations: sidenotesInternal.of(true) });

    // Synchronously update the annotation cache from the new content
    // so the ViewPlugin's next render (via requestAnimationFrame) reads fresh data
    const { annotations: freshAnnotations } = parseFooter(newStr);
    this.annotationCache = freshAnnotations;

    return true;
  }

  private replaceFooter(content: string, annotations: Map<string, Annotation>): string {
    const footerRegex = /\n*%%\nsidenotes:\n[\s\S]*?%%/g;
    content = content.replace(footerRegex, "");
    if (annotations.size > 0) {
      const footer = serializeFooter(annotations);
      content = content.trimEnd() + "\n\n" + footer + "\n";
    }
    return content;
  }

  /** Attach a selection to an existing annotation by adding its marker */
  handleAttachToAnnotation(from: number, to: number, id: string): boolean {
    return this.applyViaEditor((content) => {
      const selectedText = content.slice(from, to);
      const replacement = `==${selectedText}==%%sn:${id}%%`;
      content = content.slice(0, from) + replacement + content.slice(to);
      return content;
    });
  }

  /** Get the current annotation cache (for modals/pickers) */
  getAnnotations(): Map<string, Annotation> {
    return this.annotationCache;
  }

  /** Add a new annotation via CodeMirror dispatch (no vault.modify) */
  handleAddAnnotation(from: number, to: number, text: string): string | null {
    let newId: string | null = null;
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const id = nextId(annotations, content);
      const selectedText = content.slice(from, to);
      const replacement = `==${selectedText}==%%sn:${id}%%`;
      content = content.slice(0, from) + replacement + content.slice(to);
      annotations.set(id, {
        id,
        thread: [{ text: text || "", ts: Date.now() }],
        resolved: false,
      });
      content = this.replaceFooter(content, annotations);
      newId = id;
      return content;
    });
    return newId;
  }

  private async handleEdit(id: string, entryIndex: number, newText: string): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const annotation = annotations.get(id);
      if (!annotation || entryIndex >= annotation.thread.length) return content;
      const isReply = annotation.thread[entryIndex].text.startsWith("> ");
      annotation.thread[entryIndex].text = isReply ? `> ${newText}` : newText;
      return this.replaceFooter(content, annotations);
    });
    this.refreshPanel();
  }

  private async handleDeleteEntry(id: string, entryIndex: number): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const annotation = annotations.get(id);
      if (!annotation || entryIndex >= annotation.thread.length) return content;
      annotation.thread.splice(entryIndex, 1);
      if (annotation.thread.length === 0) {
        // No entries left — remove the entire annotation and highlight
        const regex = new RegExp(`==((?:(?!==).)+)==%%sn:${id}%%`);
        const match = regex.exec(content);
        if (match) {
          content = content.slice(0, match.index) + match[1] + content.slice(match.index + match[0].length);
        }
        annotations.delete(id);
      }
      return this.replaceFooter(content, annotations);
    });
    this.refreshPanel();
  }

  private async handleReply(id: string, text: string): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const annotation = annotations.get(id);
      if (!annotation) return content;
      annotation.thread.push({ text: `> ${text}`, ts: Date.now() });
      return this.replaceFooter(content, annotations);
    });
    // editor-change event will refresh cache; just update panel
    this.refreshPanel();
  }

  private async handleResolve(id: string): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const annotation = annotations.get(id);
      if (!annotation) return content;
      annotation.resolved = !annotation.resolved;
      return this.replaceFooter(content, annotations);
    });
    this.refreshPanel();
  }

  private async handleClear(id: string): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      content = content.replace(`%%sn:${id}%%`, "");
      annotations.delete(id);
      return this.replaceFooter(content, annotations);
    });
    this.refreshPanel();
  }

  private async handleClearAll(id: string): Promise<void> {
    this.applyViaEditor((content) => {
      const { annotations } = parseFooter(content);
      const regex = new RegExp(`==((?:(?!==).)+)==%%sn:${id}%%`);
      const match = regex.exec(content);
      if (match) {
        content = content.slice(0, match.index) + match[1] + content.slice(match.index + match[0].length);
      }
      annotations.delete(id);
      return this.replaceFooter(content, annotations);
    });
    this.refreshPanel();
  }

  private openAnnotationPicker(editor: Editor): void {
    const from = editor.posToOffset(editor.getCursor("from"));
    const to = editor.posToOffset(editor.getCursor("to"));

    const items: { id: string; title: string }[] = [];
    this.annotationCache.forEach((annotation, id) => {
      const title = annotation.thread.length > 0
        ? annotation.thread[0].text.replace(/^>\s*/, "") || `Sidenote ${id}`
        : `Sidenote ${id}`;
      items.push({ id, title });
    });

    new AnnotationPickerModal(this.app, items, (chosen) => {
      this.handleAttachToAnnotation(from, to, chosen.id);
    }).open();
  }
}

class AnnotationPickerModal extends FuzzySuggestModal<{ id: string; title: string }> {
  private items: { id: string; title: string }[];
  private onChoose: (item: { id: string; title: string }) => void;

  constructor(app: import("obsidian").App, items: { id: string; title: string }[], onChoose: (item: { id: string; title: string }) => void) {
    super(app);
    this.items = items;
    this.onChoose = onChoose;
    this.setPlaceholder("Search sidenotes...");
  }

  getItems(): { id: string; title: string }[] {
    return this.items;
  }

  getItemText(item: { id: string; title: string }): string {
    return item.title;
  }

  onChooseItem(item: { id: string; title: string }): void {
    this.onChoose(item);
  }
}
