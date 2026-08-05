import { EditorView, WidgetType } from "@codemirror/view";
import { Annotation } from "../types";

export class SidenoteCardWidget extends WidgetType {
  constructor(
    readonly annotation: Annotation,
    readonly onReply: (id: string, text: string) => void,
    readonly onResolve: (id: string) => void,
    readonly onClear: (id: string) => void,
    readonly onClearAll: (id: string) => void,
    readonly showTimestamps: boolean,
    readonly compact: boolean
  ) {
    super();
  }

  eq(other: SidenoteCardWidget): boolean {
    return (
      this.annotation.id === other.annotation.id &&
      this.annotation.thread.length === other.annotation.thread.length &&
      this.annotation.resolved === other.annotation.resolved
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement("div");
    card.className = "sidenotes-card";
    if (this.annotation.resolved) card.classList.add("is-resolved");
    card.dataset.sidenoteid = this.annotation.id;

    // Thread entries
    const threadEl = card.createDiv({ cls: "sidenotes-thread" });

    const entries = this.compact
      ? this.annotation.thread.slice(0, 1)
      : this.annotation.thread;

    for (const entry of entries) {
      const entryEl = threadEl.createDiv({ cls: "sidenotes-entry" });
      const isReply = entry.text.startsWith("> ");
      if (isReply) entryEl.classList.add("is-reply");

      const textEl = entryEl.createDiv({ cls: "sidenotes-entry-text" });
      textEl.textContent = isReply ? entry.text.slice(2) : entry.text;

      if (this.showTimestamps) {
        const timeEl = entryEl.createDiv({ cls: "sidenotes-entry-time" });
        timeEl.textContent = formatTime(entry.ts);
      }
    }

    if (this.compact && this.annotation.thread.length > 1) {
      const more = threadEl.createDiv({ cls: "sidenotes-more" });
      more.textContent = `+${this.annotation.thread.length - 1} more`;
    }

    // Actions
    const actions = card.createDiv({ cls: "sidenotes-actions" });

    const replyBtn = actions.createEl("button", { cls: "sidenotes-btn sidenotes-btn-reply" });
    replyBtn.textContent = "Reply";
    replyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showReplyInput(card);
    });

    const resolveBtn = actions.createEl("button", { cls: "sidenotes-btn sidenotes-btn-resolve" });
    resolveBtn.textContent = this.annotation.resolved ? "Unresolve" : "Resolve";
    resolveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onResolve(this.annotation.id);
    });

    const clearBtn = actions.createEl("button", { cls: "sidenotes-btn sidenotes-btn-clear" });
    clearBtn.textContent = "Clear";
    clearBtn.title = "Remove annotation, keep highlight";
    clearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onClear(this.annotation.id);
    });

    const clearAllBtn = actions.createEl("button", { cls: "sidenotes-btn sidenotes-btn-clear-all" });
    clearAllBtn.textContent = "Remove";
    clearAllBtn.title = "Remove annotation and highlight";
    clearAllBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onClearAll(this.annotation.id);
    });

    return card;
  }

  private showReplyInput(card: HTMLElement): void {
    const existing = card.querySelector(".sidenotes-reply-input");
    if (existing) return;

    const inputContainer = card.createDiv({ cls: "sidenotes-reply-input" });
    const input = inputContainer.createEl("input", {
      type: "text",
      placeholder: "Reply...",
      cls: "sidenotes-input",
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        this.onReply(this.annotation.id, input.value.trim());
        inputContainer.remove();
      } else if (e.key === "Escape") {
        inputContainer.remove();
      }
    });

    setTimeout(() => input.focus(), 0);
  }

  ignoreEvent(): boolean {
    return true;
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
