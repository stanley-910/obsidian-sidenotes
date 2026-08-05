import { ItemView, WorkspaceLeaf, TFile, MarkdownView } from "obsidian";
import { Annotation, SidenotesSettings } from "../types";
import { parseAnchors, parseFooter } from "../parser";
import { SidenotesStore } from "../store";

export const SIDENOTES_VIEW_TYPE = "sidenotes-panel";

interface AnchorWithAnnotation {
  id: string;
  highlightText: string;
  annotation: Annotation;
  highlightFrom: number;
}

export class SidenotesView extends ItemView {
  private store: SidenotesStore;
  private settings: SidenotesSettings;
  private currentFile: TFile | null = null;

  constructor(leaf: WorkspaceLeaf, store: SidenotesStore, settings: SidenotesSettings) {
    super(leaf);
    this.store = store;
    this.settings = settings;
  }

  getViewType(): string {
    return SIDENOTES_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Sidenotes";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  updateSettings(settings: SidenotesSettings): void {
    this.settings = settings;
    this.render();
  }

  async setFile(file: TFile | null): Promise<void> {
    this.currentFile = file;
    await this.render();
  }

  async render(): Promise<void> {
    const container = this.contentEl;
    container.empty();
    container.addClass("sidenotes-panel-container");

    if (!this.currentFile) {
      container.createDiv({ cls: "sidenotes-panel-empty", text: "No active file" });
      return;
    }

    const content = await this.app.vault.read(this.currentFile);
    const anchors = parseAnchors(content);
    const { annotations } = parseFooter(content);

    if (anchors.length === 0) {
      container.createDiv({ cls: "sidenotes-panel-empty", text: "No sidenotes in this file" });
      return;
    }

    const header = container.createDiv({ cls: "sidenotes-panel-header" });
    header.createEl("h4", { text: this.currentFile.basename });
    header.createEl("span", {
      cls: "sidenotes-panel-count",
      text: `${anchors.length} annotation${anchors.length === 1 ? "" : "s"}`,
    });

    const list = container.createDiv({ cls: "sidenotes-panel-list" });

    for (const anchor of anchors) {
      const annotation = annotations.get(anchor.id);
      if (!annotation) continue;
      if (this.settings.autoHideResolved && annotation.resolved) continue;

      // Extract highlighted text from content
      const highlightText = content.slice(
        anchor.highlightFrom + 2,
        anchor.highlightTo - 2 - `%%sn:${anchor.id}%%`.length
      );

      const item = list.createDiv({ cls: "sidenotes-panel-item" });
      if (annotation.resolved) item.classList.add("is-resolved");

      // Highlight preview
      const preview = item.createDiv({ cls: "sidenotes-panel-highlight" });
      preview.createEl("mark", { text: highlightText });

      // Thread
      const threadEl = item.createDiv({ cls: "sidenotes-panel-thread" });
      for (const entry of annotation.thread) {
        const entryEl = threadEl.createDiv({ cls: "sidenotes-panel-entry" });
        const isReply = entry.text.startsWith("> ");
        if (isReply) entryEl.classList.add("is-reply");
        entryEl.textContent = isReply ? entry.text.slice(2) : entry.text;

        if (this.settings.showTimestamps) {
          const timeEl = entryEl.createEl("span", { cls: "sidenotes-panel-time" });
          timeEl.textContent = ` ${formatTime(entry.ts)}`;
        }
      }

      // Actions
      const actions = item.createDiv({ cls: "sidenotes-panel-actions" });

      const replyBtn = actions.createEl("button", { cls: "sidenotes-btn", text: "Reply" });
      replyBtn.addEventListener("click", () => this.showReplyInput(item, annotation.id));

      const resolveBtn = actions.createEl("button", {
        cls: "sidenotes-btn",
        text: annotation.resolved ? "Unresolve" : "Resolve",
      });
      resolveBtn.addEventListener("click", async () => {
        if (this.currentFile) {
          await this.store.resolve(this.currentFile, annotation.id);
          this.render();
        }
      });

      const clearBtn = actions.createEl("button", { cls: "sidenotes-btn", text: "Clear" });
      clearBtn.title = "Remove annotation, keep highlight";
      clearBtn.addEventListener("click", async () => {
        if (this.currentFile) {
          await this.store.clearAnnotation(this.currentFile, annotation.id);
          this.render();
        }
      });

      const removeBtn = actions.createEl("button", { cls: "sidenotes-btn", text: "Remove" });
      removeBtn.title = "Remove highlight and annotation";
      removeBtn.addEventListener("click", async () => {
        if (this.currentFile) {
          await this.store.clearAll(this.currentFile, annotation.id);
          this.render();
        }
      });

      // Click to scroll to highlight in editor
      preview.addEventListener("click", () => {
        this.scrollToHighlight(anchor.highlightFrom);
      });
    }
  }

  private showReplyInput(item: HTMLElement, id: string): void {
    const existing = item.querySelector(".sidenotes-reply-input");
    if (existing) return;

    const inputContainer = item.createDiv({ cls: "sidenotes-reply-input" });
    const input = inputContainer.createEl("input", {
      type: "text",
      placeholder: "Reply...",
      cls: "sidenotes-input",
    });

    input.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        if (this.currentFile) {
          await this.store.reply(this.currentFile, id, input.value.trim());
          this.render();
        }
      } else if (e.key === "Escape") {
        inputContainer.remove();
      }
    });

    setTimeout(() => input.focus(), 0);
  }

  private scrollToHighlight(pos: number): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view) {
      view.editor.setCursor(view.editor.offsetToPos(pos));
      view.editor.scrollIntoView(
        { from: view.editor.offsetToPos(pos), to: view.editor.offsetToPos(pos) },
        true
      );
    }
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
