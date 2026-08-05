import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { Menu, setIcon } from "obsidian";
import { detectedAnchorsField, DetectedAnchor, sidenotesRefresh, sidenotesFocusCard } from "./highlight-detector";
import { Annotation, SidenotesSettings } from "../types";

export interface MarginCallbacks {
  getAnnotation: (id: string) => Annotation | undefined;
  onReply: (id: string, text: string) => void;
  onResolve: (id: string) => void;
  onClear: (id: string) => void;
  onClearAll: (id: string) => void;
  onEdit: (id: string, entryIndex: number, newText: string) => void;
  onDeleteEntry: (id: string, entryIndex: number) => void;
  getSettings: () => SidenotesSettings;
  getPendingEditId?: () => string | null;
  clearPendingEditId?: () => void;
}

/** Simple inline markdown: *bold*, _italic_, `code` */
function renderInlineMarkdown(text: string): string {
  let html = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__(.+?)__/g, "<strong>$1</strong>");
  html = html.replace(/\*(.+?)\*/g, "<em>$1</em>");
  html = html.replace(/(?<!\w)_(.+?)_(?!\w)/g, "<em>$1</em>");
  return html;
}

class MarginDecorationPlugin {
  private container: HTMLElement;
  private view: EditorView;
  private callbacks: MarginCallbacks;
  private renderScheduled = false;
  private activeId: string | null = null;
  private isTabMode = false;
  private expandedCardId: string | null = null;
  private outsideClickHandler: ((e: MouseEvent) => void) | null = null;
  private focusStyle: HTMLStyleElement | null = null;
  private pendingFocusId: string | null = null;
  /** Persistent collapsed state — survives re-renders */
  private collapsedIds = new Set<string>();
  private hoveredCardId: string | null = null;
  private alignedToId: string | null = null;
  private unalignTimer: ReturnType<typeof setTimeout> | null = null;
  private alignHoverTimer: ReturnType<typeof setTimeout> | null = null;
  /** When true, alignment is "locked" and only dismissed by clicking outside the card */
  private alignmentLocked = false;
  private alignmentLockHandler: ((e: MouseEvent) => void) | null = null;

  constructor(view: EditorView, callbacks: MarginCallbacks) {
    this.view = view;
    this.callbacks = callbacks;

    this.container = document.createElement("div");
    this.container.className = "sidenotes-margin-container";

    const sizer = view.dom.querySelector(".cm-sizer");
    if (sizer) {
      (sizer as HTMLElement).style.position = "relative";
      sizer.appendChild(this.container);
    }

    this.view.dom.addEventListener("mouseover", this.onEditorMouseOver);
    this.view.dom.addEventListener("mouseout", this.onEditorMouseOut);
    this.view.dom.addEventListener("click", this.onEditorClick);
    this.view.dom.addEventListener("dblclick", this.onEditorDblClick);
    this.view.dom.addEventListener("auxclick", this.onEditorAuxClick);

    // Use mousemove (not mouseenter) so DOM rebuilds don't trigger highlight flicker
    this.container.addEventListener("mousemove", this.onContainerMouseMove);
    this.container.addEventListener("mouseleave", this.onContainerMouseLeave);

    this.scheduleRender();
  }

  update(update: ViewUpdate): void {
    // Track editor focus to suppress card hover effects while typing
    if (update.focusChanged) {
      this.container.classList.toggle("is-editor-focused", update.view.hasFocus);
    }

    // Clear focus state when editor regains focus (unless alignment is locked)
    if (update.focusChanged && update.view.hasFocus && this.activeId && !this.alignmentLocked) {
      this.clearFocus();
    }

    if (update.docChanged || update.viewportChanged) {
      this.scheduleRender();
      return;
    }

    if (update.geometryChanged) {
      this.scheduleReposition();
      return;
    }
    for (const tr of update.transactions) {
      for (const e of tr.effects) {
        // Re-render on cache refresh (tab switch)
        if (e.is(sidenotesRefresh)) {
          this.scheduleRender();
          return;
        }
        // Focus a specific card (from command)
        if (e.is(sidenotesFocusCard)) {
          this.setFocus(e.value);
          this.scrollToCard(e.value);
          return;
        }
      }
    }
  }

  private scheduleRender(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    this.repositionScheduled = false;
    requestAnimationFrame(() => {
      this.renderScheduled = false;
      this.render();
    });
  }

  private repositionScheduled = false;

  private scheduleReposition(): void {
    if (this.repositionScheduled || this.renderScheduled) return;
    this.repositionScheduled = true;
    requestAnimationFrame(() => {
      this.repositionScheduled = false;
      this.reposition();
    });
  }

  /** Lightweight update: move existing cards without rebuilding DOM */
  private reposition(): void {
    const settings = this.callbacks.getSettings();
    if (!settings.marginVisible) return;

    const sizer = this.view.dom.querySelector(".cm-sizer") as HTMLElement;
    if (!sizer) return;
    const sizerRect = sizer.getBoundingClientRect();
    const editorRect = this.view.dom.getBoundingClientRect();

    const firstLine = this.view.dom.querySelector(".cm-line") as HTMLElement;
    if (!firstLine) return;
    const lineRect = firstLine.getBoundingClientRect();
    const rightEdge = lineRect.right - sizerRect.left;

    const availableWidth = editorRect.right - lineRect.right - 24;
    const cardWidth = 200;
    const wasTabMode = this.isTabMode;
    this.isTabMode = availableWidth < cardWidth + 16;

    // If tab mode changed, need a full rebuild
    if (wasTabMode !== this.isTabMode) {
      this.scheduleRender();
      return;
    }

    this.container.classList.toggle("is-tab-mode", this.isTabMode);

    if (this.isTabMode) {
      this.container.style.left = `${editorRect.right - sizerRect.left - 14}px`;
    } else {
      this.container.style.left = `${rightEdge + 24}px`;
    }

    // Reposition cards based on current anchor coordinates
    let anchors: DetectedAnchor[];
    try {
      anchors = this.view.state.field(detectedAnchorsField);
    } catch { return; }

    const cards = Array.from(this.container.children) as HTMLElement[];
    const anchorMap = new Map<string, DetectedAnchor>();
    const seenIds = new Set<string>();
    for (const anchor of anchors) {
      if (seenIds.has(anchor.id)) continue;
      seenIds.add(anchor.id);
      anchorMap.set(anchor.id, anchor);
    }

    // Update ideal positions from current anchor coordinates
    for (const card of cards) {
      const id = card.dataset.sidenoteid;
      if (!id) continue;
      const anchor = anchorMap.get(id);
      if (!anchor) continue;

      let coords: { top: number } | null = null;
      try { coords = this.view.coordsAtPos(anchor.highlightFrom); } catch { continue; }
      if (!coords) continue;

      card.dataset.idealTop = String(coords.top - sizerRect.top);
    }

    // Apply layout — target-based if aligned, normal stacking otherwise
    if (this.alignedToId) {
      this.reflowToTarget(this.alignedToId);
    } else {
      let lastBottom = 0;
      for (const card of cards) {
        const idealTop = parseFloat(card.dataset.idealTop || card.style.top);
        let top = idealTop;
        if (top < lastBottom + 8) top = lastBottom + 8;
        card.style.top = `${top}px`;
        lastBottom = top + card.offsetHeight;
      }
    }
  }

  private render(): void {
    const settings = this.callbacks.getSettings();
    this.container.style.display = settings.marginVisible ? "" : "none";
    if (!settings.marginVisible) return;

    // Don't rebuild while user is actively editing or typing a reply
    if (this.container.querySelector(".sidenotes-inline-edit") ||
        this.container.querySelector(".sidenotes-reply-field")) {
      return;
    }

    this.container.classList.toggle("is-left", settings.marginPosition === "left");
    this.container.classList.toggle("is-right", settings.marginPosition === "right");

    const fontMap = { text: "var(--font-text)", interface: "var(--font-interface)", monospace: "var(--font-monospace)" };
    this.container.style.fontFamily = fontMap[settings.fontFamily] || fontMap.interface;

    let anchors: DetectedAnchor[];
    try {
      anchors = this.view.state.field(detectedAnchorsField);
    } catch (e) {
      return;
    }

    const sizer = this.view.dom.querySelector(".cm-sizer") as HTMLElement;
    if (!sizer) return;
    const sizerRect = sizer.getBoundingClientRect();
    const editorRect = this.view.dom.getBoundingClientRect();

    const firstLine = this.view.dom.querySelector(".cm-line") as HTMLElement;
    if (!firstLine) return;
    const lineRect = firstLine.getBoundingClientRect();
    const rightEdge = lineRect.right - sizerRect.left;

    const availableWidth = editorRect.right - lineRect.right - 24;
    const cardWidth = 200;
    this.isTabMode = availableWidth < cardWidth + 16;

    this.container.classList.toggle("is-tab-mode", this.isTabMode);

    if (this.isTabMode) {
      this.container.style.left = `${editorRect.right - sizerRect.left - 14}px`;
    } else {
      this.container.style.left = `${rightEdge + 24}px`;
    }

    // Pick up any pending edit from the plugin
    const externalPending = this.callbacks.getPendingEditId?.();
    if (externalPending) {
      this.callbacks.clearPendingEditId?.();
      this.pendingFocusId = externalPending;
    }

    type CardEntry = { card: HTMLElement; idealTop: number };
    const entries: CardEntry[] = [];
    const seenIds = new Set<string>();

    for (const anchor of anchors) {
      if (seenIds.has(anchor.id)) continue;
      seenIds.add(anchor.id);

      const annotation = this.callbacks.getAnnotation(anchor.id);
      if (!annotation) continue;
      if (settings.autoHideResolved && annotation.resolved) continue;

      let coords: { top: number } | null = null;
      try {
        coords = this.view.coordsAtPos(anchor.highlightFrom);
      } catch (e) {
        continue;
      }
      if (!coords) continue;

      const idealTop = coords.top - sizerRect.top;
      const card = this.createCard(annotation, settings);
      entries.push({ card, idealTop });
    }

    while (this.container.firstChild) {
      this.container.removeChild(this.container.firstChild);
    }

    if (entries.length === 0) return;

    // Suppress transitions during rebuild to prevent flicker
    const cards: HTMLElement[] = [];
    let lastBottom = 0;
    for (const entry of entries) {
      let top = entry.idealTop;
      if (top < lastBottom + 8) {
        top = lastBottom + 8;
      }
      entry.card.style.top = `${top}px`;
      entry.card.style.transition = "none";
      entry.card.dataset.idealTop = String(entry.idealTop);
      this.container.appendChild(entry.card);
      cards.push(entry.card);
      lastBottom = top + entry.card.offsetHeight;
    }

    // Re-apply alignment if active (cards were just positioned with default stacking)
    if (this.alignedToId) {
      this.reflowToTarget(this.alignedToId);
    }

    if (this.activeId) {
      this.applyFocusState(this.activeId);
    }

    // Clear highlight if editor has focus (e.g. user is typing)
    if (this.view.hasFocus) {
      this.hoveredCardId = null;
      this.clearHighlightOnly();
    }

    // Re-enable transitions after layout settles
    requestAnimationFrame(() => {
      for (const c of cards) {
        c.style.transition = "";
      }
    });

    // Focus the embedded input for a pending edit (retry until focus sticks)
    if (this.pendingFocusId) {
      const pid = this.pendingFocusId;
      this.pendingFocusId = null;
      const card = this.container.querySelector(
        `.sidenotes-card[data-sidenoteid="${pid}"]`
      ) as HTMLElement | null;
      if (card) {
        if (this.isTabMode && card.classList.contains("is-tab")) {
          this.expandTab(pid, card);
        }
        // Lock alignment and focus on the new card
        this.setFocus(pid);
        this.alignToAnchor(pid, true);
        this.lockAlignment(pid);

        const input = card.querySelector(".sidenotes-inline-edit") as HTMLInputElement | null;
        if (input) {
          let attempts = 0;
          const tryFocus = () => {
            input.focus();
            input.select();
            attempts++;
            if (document.activeElement !== input && attempts < 5) {
              setTimeout(tryFocus, 50);
            }
          };
          setTimeout(tryFocus, 50);
        }
      }
    }
  }

  private createCard(annotation: Annotation, settings: SidenotesSettings): HTMLElement {
    const card = document.createElement("div");
    card.className = "sidenotes-card";
    if (annotation.resolved) card.classList.add("is-resolved");
    card.dataset.sidenoteid = annotation.id;

    // Restore persistent collapsed state
    const isCollapsed = this.collapsedIds.has(annotation.id);
    if (isCollapsed) card.classList.add("is-collapsed");

    // Tab mode
    if (this.isTabMode) {
      card.classList.add("is-tab");
      if (this.expandedCardId === annotation.id) {
        card.classList.add("is-tab-expanded");
      }

      card.addEventListener("click", (e) => {
        if (card.classList.contains("is-tab") && !card.classList.contains("is-tab-expanded")) {
          e.stopPropagation();
          this.expandTab(annotation.id, card);
        }
      });
    }

    // Middle-click: remove annotation and highlight
    card.addEventListener("auxclick", (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onClearAll(annotation.id);
      this.view.focus();
    });

    // Right-click context menu
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const menu = new Menu();

      menu.addItem((item) => {
        item.setTitle(annotation.resolved ? "Unresolve" : "Resolve");
        item.setIcon(annotation.resolved ? "rotate-ccw" : "check");
        item.onClick(() => {
          this.callbacks.onResolve(annotation.id);
          this.view.focus();
        });
      });

      menu.addItem((item) => {
        item.setTitle("Clear annotation");
        item.setIcon("eraser");
        item.onClick(() => {
          this.callbacks.onClear(annotation.id);
          this.view.focus();
        });
      });

      menu.addItem((item) => {
        item.setTitle("Remove highlight & annotation");
        item.setIcon("trash-2");
        item.onClick(() => {
          this.callbacks.onClearAll(annotation.id);
          this.view.focus();
        });
      });

      menu.showAtMouseEvent(e);
    });

    // Cmd/Ctrl+click: jump cursor to highlighted text in editor
    card.addEventListener("click", (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();
      this.setFocus(annotation.id);
      this.alignToAnchor(annotation.id, true);
      this.lockAlignment(annotation.id);
      this.jumpToHighlight(annotation.id);
    });

    // Double-click on non-interactive area: open reply
    card.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("input, .sidenotes-entry-text")) return;
      e.preventDefault();
      e.stopPropagation();
      this.openReplyInput(annotation.id, card);
    });

    const threadEl = document.createElement("div");
    threadEl.className = "sidenotes-thread";
    card.appendChild(threadEl);

    const bodyEl = document.createElement("div");
    bodyEl.className = "sidenotes-body";

    const entries = settings.compactMode
      ? annotation.thread.slice(0, 1)
      : annotation.thread;

    const isPendingEdit = this.pendingFocusId === annotation.id;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const entryEl = document.createElement("div");
      entryEl.className = "sidenotes-entry";
      const isReply = entry.text.startsWith("> ");
      if (isReply) entryEl.classList.add("is-reply");

      const textEl = document.createElement("div");
      textEl.className = "sidenotes-entry-text";
      const displayText = isReply ? entry.text.slice(2) : entry.text;

      if (i === 0 && isPendingEdit) {
        // Embed edit input directly during card creation for reliable focus
        const input = document.createElement("textarea");
        input.className = "sidenotes-inline-edit";
        input.rows = 1;
        input.value = "";
        input.placeholder = "Title...";
        textEl.appendChild(input);

        const autoResize = () => {
          input.style.height = "1px";
          input.style.height = `${input.scrollHeight}px`;
          this.reflowCards();
        };

        let finished = false;
        const finish = (save: boolean) => {
          if (finished) return;
          finished = true;
          if (this.alignmentLocked) this.unlockAlignment();
          const newText = input.value.trim();
          // Remove the textarea so the render guard doesn't block future renders
          input.remove();
          if (save && newText) {
            this.callbacks.onEdit(annotation.id, 0, newText);
            textEl.innerHTML = renderInlineMarkdown(newText);
          } else {
            this.callbacks.onClearAll(annotation.id);
            this.view.focus();
          }
        };

        input.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            finish(true);
            this.view.focus();
            if (this.alignedToId) this.scheduleUnalign(800);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
          }
        });

        input.addEventListener("input", autoResize);

        input.addEventListener("blur", () => {
          finish(true);
          setTimeout(() => {
            this.view.focus();
            if (this.alignedToId) this.scheduleUnalign(800);
          }, 0);
        });
      } else if (i === 0 && !displayText.trim()) {
        // Empty title — show grayed-out placeholder
        const placeholder = document.createElement("span");
        placeholder.className = "sidenotes-placeholder";
        placeholder.textContent = "Title...";
        textEl.appendChild(placeholder);
      } else {
        textEl.innerHTML = renderInlineMarkdown(displayText || "\u00A0");
      }

      entryEl.appendChild(textEl);

      const entryIndex = i;

      // Delete button (X) — appears on hover, skip for title (i === 0)
      if (i > 0) {
        const deleteBtn = document.createElement("span");
        deleteBtn.className = "sidenotes-btn-delete";
        deleteBtn.textContent = "×";
        deleteBtn.setAttribute("aria-label", "Delete");
        deleteBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.callbacks.onDeleteEntry(annotation.id, entryIndex);
          this.view.focus();
        });
        entryEl.appendChild(deleteBtn);
      }

      // Middle-click to delete entry (title = remove entire annotation)
      entryEl.addEventListener("auxclick", (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        if (entryIndex === 0) {
          this.callbacks.onClearAll(annotation.id);
        } else {
          this.callbacks.onDeleteEntry(annotation.id, entryIndex);
        }
      });

      // Click to edit (skip for pending-edit entries — they already have an input)
      if (!(i === 0 && isPendingEdit)) {
        textEl.addEventListener("click", (e) => {
          if (e.metaKey || e.ctrlKey) return; // let card-level cmd+click handle reply
          e.stopPropagation();
          this.startEditing(card, textEl, annotation.id, entryIndex);
        });
      }

      if (settings.showTimestamps) {
        const timeEl = document.createElement("div");
        timeEl.className = "sidenotes-entry-time";
        timeEl.textContent = formatTime(entry.ts);
        entryEl.appendChild(timeEl);
      }

      if (i === 0) {
        threadEl.appendChild(entryEl);
      } else {
        bodyEl.appendChild(entryEl);
      }
    }

    if (settings.compactMode && annotation.thread.length > 1) {
      const more = document.createElement("div");
      more.className = "sidenotes-more";
      more.textContent = `+${annotation.thread.length - 1} more`;
      bodyEl.appendChild(more);
    }

    threadEl.appendChild(bodyEl);

    // Collapse chevron — only show when there are replies to expand
    if (annotation.thread.length > 1) {
      const chevron = document.createElement("span");
      chevron.className = "sidenotes-btn sidenotes-btn-collapse";
      chevron.setAttribute("aria-label", isCollapsed ? "Expand" : "Collapse");
      setIcon(chevron, isCollapsed ? "chevron-down" : "chevron-up");
      chevron.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleCollapse(annotation.id, card);
      });
      card.appendChild(chevron);
    }

    // Reply button — bottom-right of the card
    const replyBtn = document.createElement("span");
    replyBtn.className = "sidenotes-btn sidenotes-btn-reply";
    replyBtn.setAttribute("aria-label", "Reply");
    setIcon(replyBtn, "reply");
    replyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openReplyInput(annotation.id, card);
    });
    card.appendChild(replyBtn);

    return card;
  }

  /** Replace a text element with an inline editor */
  private startEditing(card: HTMLElement, textEl: HTMLElement, id: string, entryIndex: number): void {
    if (textEl.querySelector(".sidenotes-inline-edit")) return;

    const annotation = this.callbacks.getAnnotation(id);
    if (!annotation) return;

    const entry = annotation.thread[entryIndex];
    const isReply = entry?.text.startsWith("> ");
    const currentText = entry ? (isReply ? entry.text.slice(2) : entry.text) : "";

    // Capture the rendered height before replacing content
    const renderedHeight = textEl.offsetHeight;

    const input = document.createElement("textarea");
    input.className = "sidenotes-inline-edit";
    input.rows = 1;
    input.value = currentText;
    input.placeholder = entryIndex === 0 ? "Title..." : "Reply...";
    input.style.height = `${Math.max(renderedHeight, 20)}px`;

    textEl.textContent = "";
    textEl.appendChild(input);

    const autoResize = () => {
      // Reset to 1px (not "auto") to get accurate scrollHeight without extra space
      input.style.height = "1px";
      input.style.height = `${input.scrollHeight}px`;
      this.reflowCards();
    };

    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      const newText = input.value.trim();
      input.remove();
      if (save && newText) {
        this.callbacks.onEdit(id, entryIndex, newText);
      } else if (!save && entryIndex === 0 && !currentText) {
        this.callbacks.onClearAll(id);
        this.view.focus();
        return;
      }
      const displayText = save && newText ? newText : currentText;
      if (entryIndex === 0 && !displayText.trim()) {
        textEl.innerHTML = '<span class="sidenotes-placeholder">Title...</span>';
      } else {
        textEl.innerHTML = renderInlineMarkdown(displayText || "\u00A0");
      }
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        finish(true);
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      }
    });

    input.addEventListener("input", autoResize);

    input.addEventListener("blur", () => {
      finish(true);
      setTimeout(() => {
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      }, 0);
    });

    input.focus();
    requestAnimationFrame(() => {
      if (document.activeElement !== input) {
        input.focus();
      }
      input.select();
      this.reflowCards();
    });
  }

  private toggleCollapse(id: string, card: HTMLElement): void {
    // Suppress transitions on all cards during reflow
    const allCards = Array.from(this.container.children) as HTMLElement[];
    for (const c of allCards) c.style.transition = "none";

    const nowCollapsed = card.classList.toggle("is-collapsed");
    if (nowCollapsed) {
      this.collapsedIds.add(id);
    } else {
      this.collapsedIds.delete(id);
    }
    const chevron = card.querySelector(".sidenotes-btn-collapse");
    if (chevron) {
      setIcon(chevron as HTMLElement, nowCollapsed ? "chevron-down" : "chevron-up");
      chevron.setAttribute("aria-label", nowCollapsed ? "Expand" : "Collapse");
    }

    this.reflowCards();

    // Re-enable transitions after layout settles
    requestAnimationFrame(() => {
      for (const c of allCards) c.style.transition = "";
    });
  }

  private reflowCards(): void {
    // If alignment is active, maintain target-based layout
    if (this.alignedToId) {
      this.reflowToTarget(this.alignedToId);
      return;
    }

    const cards = Array.from(this.container.children) as HTMLElement[];
    if (cards.length === 0) return;

    let lastBottom = 0;
    for (const card of cards) {
      const idealTop = parseFloat(card.dataset.idealTop || card.style.top);
      let top = idealTop;
      if (top < lastBottom + 8) {
        top = lastBottom + 8;
      }
      card.style.top = `${top}px`;
      lastBottom = top + card.offsetHeight;
    }
  }

  /** Reflow cards so the target card sits at its ideal (anchor-adjacent) position */
  private reflowToTarget(targetId: string): void {
    const cards = Array.from(this.container.children) as HTMLElement[];
    if (cards.length === 0) return;

    const targetIndex = cards.findIndex(c => c.dataset.sidenoteid === targetId);
    if (targetIndex === -1) {
      // Target was deleted — clear alignment and do normal reflow
      this.alignedToId = null;
      this.alignmentLocked = false;
      if (this.alignmentLockHandler) {
        document.removeEventListener("click", this.alignmentLockHandler, true);
        this.alignmentLockHandler = null;
      }
      this.container.classList.remove("is-aligning");
      this.clearFocus();
      // Normal stacking (inline to avoid recursion through reflowCards)
      let lastBottom = 0;
      for (const card of cards) {
        const idealTop = parseFloat(card.dataset.idealTop || card.style.top);
        let top = idealTop;
        if (top < lastBottom + 8) top = lastBottom + 8;
        card.style.top = `${top}px`;
        lastBottom = top + card.offsetHeight;
      }
      return;
    }

    const targetCard = cards[targetIndex];
    const targetIdealTop = parseFloat(targetCard.dataset.idealTop || "0");

    // Place target at its ideal position (next to anchor text)
    targetCard.style.top = `${targetIdealTop}px`;

    // Stack cards below target
    let lastBottom = targetIdealTop + targetCard.offsetHeight;
    for (let i = targetIndex + 1; i < cards.length; i++) {
      const card = cards[i];
      const idealTop = parseFloat(card.dataset.idealTop || "0");
      const top = Math.max(idealTop, lastBottom + 8);
      card.style.top = `${top}px`;
      lastBottom = top + card.offsetHeight;
    }

    // Stack cards above target (upward)
    let nextTop = targetIdealTop;
    for (let i = targetIndex - 1; i >= 0; i--) {
      const card = cards[i];
      const idealTop = parseFloat(card.dataset.idealTop || "0");
      const maxTop = nextTop - 8 - card.offsetHeight;
      const top = Math.max(0, Math.min(idealTop, maxTop));
      card.style.top = `${top}px`;
      nextTop = Math.max(0, top);
    }
  }

  /** Smoothly align cards so the target card sits next to its anchor text */
  private alignToAnchor(id: string, instant = false): void {
    if (this.unalignTimer) { clearTimeout(this.unalignTimer); this.unalignTimer = null; }
    if (this.alignedToId === id) return;

    // Cancel any pending hover delay
    if (this.alignHoverTimer) { clearTimeout(this.alignHoverTimer); this.alignHoverTimer = null; }

    if (instant) {
      this.doAlign(id);
    } else {
      // Delay alignment to avoid accidental triggers when sweeping mouse across text
      this.alignHoverTimer = setTimeout(() => {
        this.alignHoverTimer = null;
        this.doAlign(id);
      }, 300);
    }
  }

  private doAlign(id: string): void {
    if (this.alignedToId === id) return;
    this.alignedToId = id;
    this.container.classList.add("is-aligning");
    this.reflowToTarget(id);
  }

  /** Schedule unalignment after a delay */
  private scheduleUnalign(delay = 400): void {
    if (this.alignmentLocked) return;
    // Cancel any pending hover-to-align
    if (this.alignHoverTimer) { clearTimeout(this.alignHoverTimer); this.alignHoverTimer = null; }
    if (this.unalignTimer) clearTimeout(this.unalignTimer);
    this.unalignTimer = setTimeout(() => {
      this.unalignTimer = null;
      this.doUnalign();
    }, delay);
  }

  /** Animate cards back to default stacked positions */
  private doUnalign(): void {
    if (!this.alignedToId) return;
    if (this.alignmentLocked) return;
    // Don't unalign while actively editing/replying in the aligned card
    const alignedCard = this.container.querySelector(
      `.sidenotes-card[data-sidenoteid="${this.alignedToId}"]`
    );
    if (alignedCard?.querySelector(".sidenotes-inline-edit, .sidenotes-reply-field")) return;

    this.alignedToId = null;
    // Reflow to normal (still animated via is-aligning class)
    this.reflowCards();
    // Remove animation class after transition completes
    if (this.unalignTimer) clearTimeout(this.unalignTimer);
    this.unalignTimer = setTimeout(() => {
      this.container.classList.remove("is-aligning");
      this.unalignTimer = null;
    }, 300);
  }

  /** Lock alignment so it persists until a click outside the card dismisses it */
  private lockAlignment(id: string): void {
    this.alignmentLocked = true;
    // Clean up any existing lock handler
    if (this.alignmentLockHandler) {
      document.removeEventListener("click", this.alignmentLockHandler, true);
    }
    this.alignmentLockHandler = (e: MouseEvent) => {
      const card = this.container.querySelector(
        `.sidenotes-card[data-sidenoteid="${id}"]`
      );
      if (card && card.contains(e.target as Node)) return;
      this.unlockAlignment();
    };
    // Delay registration so the current click doesn't immediately dismiss
    setTimeout(() => {
      if (this.alignmentLockHandler) {
        document.addEventListener("click", this.alignmentLockHandler, true);
      }
    }, 0);
  }

  private unlockAlignment(): void {
    this.alignmentLocked = false;
    if (this.alignmentLockHandler) {
      document.removeEventListener("click", this.alignmentLockHandler, true);
      this.alignmentLockHandler = null;
    }
    this.clearFocus();
    this.scheduleUnalign(800);
  }

  /** Dynamically insert a reply input at the bottom of a card */
  private openReplyInput(id: string, card: HTMLElement): void {
    // Don't create a second reply row if one already exists
    if (card.querySelector(".sidenotes-reply-row")) return;

    const replyRow = document.createElement("div");
    replyRow.className = "sidenotes-reply-row";

    const replyInput = document.createElement("textarea");
    replyInput.rows = 1;
    replyInput.placeholder = "Reply...";
    replyInput.className = "sidenotes-reply-field";

    const autoResize = () => {
      replyInput.style.height = "1px";
      replyInput.style.height = `${replyInput.scrollHeight}px`;
      this.reflowCards();
    };

    const dismiss = (save: boolean) => {
      const text = replyInput.value.trim();
      replyInput.value = "";
      if (save && text) {
        this.callbacks.onReply(id, text);
      }
      replyRow.remove();
      requestAnimationFrame(() => this.reflowCards());
    };

    replyInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        dismiss(true);
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      } else if (e.key === "Escape") {
        e.preventDefault();
        dismiss(false);
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      } else if (e.key === "Tab" && e.shiftKey) {
        // Shift+Tab: jump to title editor
        e.preventDefault();
        dismiss(false);
        const titleText = card.querySelector(".sidenotes-entry-text") as HTMLElement | null;
        if (titleText) this.startEditing(card, titleText, id, 0);
      }
    });

    replyInput.addEventListener("input", autoResize);

    replyInput.addEventListener("blur", () => {
      dismiss(true);
      setTimeout(() => {
        this.view.focus();
        if (this.alignedToId) this.scheduleUnalign(800);
      }, 0);
    });

    replyRow.appendChild(replyInput);
    card.appendChild(replyRow);
    requestAnimationFrame(() => {
      replyInput.focus();
      this.reflowCards();
    });
  }

  // --- Tab mode expand/collapse ---

  private expandTab(id: string, card: HTMLElement): void {
    this.collapseExpandedTab();
    this.expandedCardId = id;
    card.classList.add("is-tab-expanded");

    this.outsideClickHandler = (e: MouseEvent) => {
      // Query the CURRENT card in DOM — the original reference may be stale
      const currentCard = this.container.querySelector(
        `.sidenotes-card[data-sidenoteid="${id}"]`
      );
      if (!currentCard || !currentCard.contains(e.target as Node)) {
        this.collapseExpandedTab();
      }
    };
    setTimeout(() => {
      document.addEventListener("click", this.outsideClickHandler!, true);
    }, 0);
  }

  private collapseExpandedTab(): void {
    if (this.outsideClickHandler) {
      document.removeEventListener("click", this.outsideClickHandler, true);
      this.outsideClickHandler = null;
    }
    this.expandedCardId = null;
    const expanded = this.container.querySelector(".is-tab-expanded");
    if (expanded) {
      expanded.classList.remove("is-tab-expanded");
    }
  }

  private setFocus(id: string): void {
    if (this.activeId === id) return;
    this.activeId = id;
    this.applyFocusState(id);

    // In tab mode, auto-expand the related tab
    if (this.isTabMode) {
      const card = this.container.querySelector(
        `.sidenotes-card[data-sidenoteid="${id}"]`
      ) as HTMLElement | null;
      if (card && card.classList.contains("is-tab") && !card.classList.contains("is-tab-expanded")) {
        this.expandTab(id, card);
      }
    }
  }

  private clearFocus(): void {
    if (this.activeId === null) return;
    this.activeId = null;
    this.container.classList.remove("has-focus");
    const cards = this.container.querySelectorAll(".sidenotes-card");
    cards.forEach((card) => card.classList.remove("is-active"));

    if (this.focusStyle) {
      this.focusStyle.remove();
      this.focusStyle = null;
    }

    // In tab mode, collapse expanded tab when hover leaves
    if (this.isTabMode) {
      this.collapseExpandedTab();
    }
  }

  private applyFocusState(id: string): void {
    this.container.classList.add("has-focus");

    const cards = this.container.querySelectorAll(".sidenotes-card");
    cards.forEach((card) => {
      card.classList.toggle("is-active", (card as HTMLElement).dataset.sidenoteid === id);
    });

    if (!this.focusStyle) {
      this.focusStyle = document.createElement("style");
      this.view.dom.appendChild(this.focusStyle);
    }
    this.focusStyle.textContent =
      `.sidenotes-highlight[data-sidenoteid="${id}"] { ` +
      `background-color: var(--interactive-accent) !important; ` +
      `color: var(--text-on-accent) !important; ` +
      `border-bottom-color: var(--interactive-accent-hover) !important; }`;
  }

  /** Highlight related text without dimming other cards (for card hover) */
  private applyHighlightOnly(id: string): void {
    if (!this.focusStyle) {
      this.focusStyle = document.createElement("style");
      this.view.dom.appendChild(this.focusStyle);
    }
    this.focusStyle.textContent =
      `.sidenotes-highlight[data-sidenoteid="${id}"] { ` +
      `background-color: var(--interactive-accent) !important; ` +
      `color: var(--text-on-accent) !important; ` +
      `border-bottom-color: var(--interactive-accent-hover) !important; }`;
  }

  private clearHighlightOnly(): void {
    if (this.focusStyle) {
      this.focusStyle.remove();
      this.focusStyle = null;
    }
  }

  /** Scroll to card, expand/uncollapse it, and open reply input */
  private scrollToCard(id: string): void {
    const card = this.container.querySelector(
      `.sidenotes-card[data-sidenoteid="${id}"]`
    ) as HTMLElement | null;
    if (!card) return;

    // Expand tab if in tab mode
    if (this.isTabMode && card.classList.contains("is-tab") && !card.classList.contains("is-tab-expanded")) {
      this.expandTab(id, card);
    }

    // Open the reply input dynamically
    this.openReplyInput(id, card);
  }

  /** Jump the editor cursor to the first anchor matching this annotation */
  private jumpToHighlight(id: string): void {
    let anchors: DetectedAnchor[];
    try {
      anchors = this.view.state.field(detectedAnchorsField);
    } catch { return; }
    const anchor = anchors.find(a => a.id === id);
    if (!anchor) return;
    // anchorFrom is the end of the text (start of closing ==%%sn:...%%)
    // highlightFrom is the start of opening ==
    // Text starts at highlightFrom + 2 (after ==)
    const textStart = anchor.highlightFrom + 2;
    this.view.dispatch({
      selection: { anchor: textStart },
      scrollIntoView: true,
    });
    this.view.focus();
  }

  // --- Event delegation handlers for editor highlights ---

  private onEditorMouseOver = (e: MouseEvent): void => {
    const target = (e.target as HTMLElement).closest?.(".sidenotes-highlight") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset.sidenoteid;
    if (id) {
      this.setFocus(id);
      this.alignToAnchor(id);
    }
  };

  private onEditorMouseOut = (e: MouseEvent): void => {
    const target = (e.target as HTMLElement).closest?.(".sidenotes-highlight") as HTMLElement | null;
    if (!target) return;
    const related = e.relatedTarget as HTMLElement | null;
    if (related && target.contains(related)) return;
    this.clearFocus();
    this.scheduleUnalign();
  };

  private onEditorClick = (e: MouseEvent): void => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const target = (e.target as HTMLElement).closest?.(".sidenotes-highlight") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset.sidenoteid;
    if (!id) return;
    e.preventDefault();
    this.setFocus(id);
    this.alignToAnchor(id, true);
    this.scrollToCard(id);
  };

  private onEditorDblClick = (e: MouseEvent): void => {
    const target = (e.target as HTMLElement).closest?.(".sidenotes-highlight") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset.sidenoteid;
    if (!id) return;
    e.preventDefault();
    this.setFocus(id);
    this.alignToAnchor(id, true);
    this.scrollToCard(id);
  };

  private onEditorAuxClick = (e: MouseEvent): void => {
    if (e.button !== 1) return; // middle-click only
    const target = (e.target as HTMLElement).closest?.(".sidenotes-highlight") as HTMLElement | null;
    if (!target) return;
    const id = target.dataset.sidenoteid;
    if (!id) return;
    e.preventDefault();
    this.callbacks.onClearAll(id);
    this.view.focus();
  };

  private onContainerMouseMove = (e: MouseEvent): void => {
    // User is actively moving mouse over cards — allow hover styles
    this.container.classList.remove("is-editor-focused");

    // Cancel pending unalign if mouse moved from text to the margin
    if (this.unalignTimer && this.alignedToId) {
      clearTimeout(this.unalignTimer);
      this.unalignTimer = null;
    }

    const card = (e.target as HTMLElement).closest?.(".sidenotes-card") as HTMLElement | null;
    const id = card?.dataset.sidenoteid ?? null;
    if (id === this.hoveredCardId) return;
    this.hoveredCardId = id;
    if (id) {
      this.applyHighlightOnly(id);
    } else {
      this.clearHighlightOnly();
    }
  };

  private onContainerMouseLeave = (): void => {
    this.hoveredCardId = null;
    this.clearHighlightOnly();
    this.scheduleUnalign(800);
  };

  destroy(): void {
    this.collapseExpandedTab();
    this.focusStyle?.remove();
    if (this.unalignTimer) { clearTimeout(this.unalignTimer); this.unalignTimer = null; }
    if (this.alignHoverTimer) { clearTimeout(this.alignHoverTimer); this.alignHoverTimer = null; }
    if (this.alignmentLockHandler) { document.removeEventListener("click", this.alignmentLockHandler, true); this.alignmentLockHandler = null; }
    this.view.dom.removeEventListener("mouseover", this.onEditorMouseOver);
    this.view.dom.removeEventListener("mouseout", this.onEditorMouseOut);
    this.view.dom.removeEventListener("click", this.onEditorClick);
    this.view.dom.removeEventListener("dblclick", this.onEditorDblClick);
    this.view.dom.removeEventListener("auxclick", this.onEditorAuxClick);
    this.container.removeEventListener("mousemove", this.onContainerMouseMove);
    this.container.removeEventListener("mouseleave", this.onContainerMouseLeave);
    this.container.remove();
  }
}

export function createMarginPlugin(callbacks: MarginCallbacks) {
  return ViewPlugin.define(
    (view) => new MarginDecorationPlugin(view, callbacks)
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
