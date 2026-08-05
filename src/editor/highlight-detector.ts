import { Annotation as CMAnnotation, EditorState, Range, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";

/**
 * Marker value for atomic ranges. RangeSet reads startSide/endSide/point off
 * its values when sorting and comparing, which a bare object literal leaves
 * undefined — so the marker has to extend RangeValue to get the defaults.
 */
class AtomicMarker extends RangeValue {}

/** Effect to set or clear the focused annotation ID for cross-highlighting */
export const setFocusedAnnotation = StateEffect.define<string | null>();

/** Effect to signal the margin plugin that the annotation cache was refreshed (e.g. tab switch) */
export const sidenotesRefresh = StateEffect.define<null>();

/** Effect to tell the margin plugin to focus/scroll to a specific annotation */
export const sidenotesFocusCard = StateEffect.define<string>();

/** Annotation flag marking transactions from the sidenotes plugin itself */
export const sidenotesInternal = CMAnnotation.define<boolean>();

/**
 * Transaction filter that protects the sidenotes footer from user edits.
 * Plugin-initiated transactions (marked with sidenotesInternal) pass through.
 */
export const footerProtectionFilter = EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(sidenotesInternal)) return tr;
  if (!tr.docChanged) return tr;

  const doc = tr.startState.doc.toString();
  const footerMatch = /%%\nsidenotes:\n[\s\S]*?%%/.exec(doc);
  if (!footerMatch) return tr;

  const footerFrom = footerMatch.index;
  const footerTo = footerMatch.index + footerMatch[0].length;

  let touchesFooter = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA < footerTo && toA > footerFrom) {
      touchesFooter = true;
    }
  });

  if (touchesFooter) return [];
  return tr;
});

export interface DetectedAnchor {
  id: string;
  highlightFrom: number;
  highlightTo: number;
  anchorFrom: number;
  anchorTo: number;
}

const anchorHide = Decoration.replace({});

function findAnchors(doc: string): DetectedAnchor[] {
  const results: DetectedAnchor[] = [];
  const regex = /==((?:(?!==).)+)==%%sn:(\w+)%%/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(doc)) !== null) {
    const fullStart = match.index;
    const text = match[1];
    const id = match[2];

    // highlight: after opening == to before closing ==
    const highlightFrom = fullStart + 2;
    const highlightTo = fullStart + 2 + text.length;

    // opening ==
    const openFrom = fullStart;
    const openTo = fullStart + 2;

    // closing == + %%sn:id%%
    const closeFrom = highlightTo;
    const closeTo = fullStart + match[0].length;

    results.push({
      id,
      highlightFrom: openFrom,
      highlightTo: closeTo,
      anchorFrom: closeFrom,
      anchorTo: closeTo,
    });
  }

  return results;
}

export const detectedAnchorsField = StateField.define<DetectedAnchor[]>({
  create(state) {
    return findAnchors(state.doc.toString());
  },
  update(value, tr: Transaction) {
    if (tr.docChanged) {
      return findAnchors(tr.state.doc.toString());
    }
    return value;
  },
});

export const highlightDecorations = StateField.define<DecorationSet>({
  create(state) {
    return buildDecorations(state.doc.toString());
  },
  update(value, tr: Transaction) {
    if (tr.docChanged) {
      return buildDecorations(tr.state.doc.toString());
    }
    return value;
  },
  provide(field) {
    return EditorView.decorations.from(field);
  },
});

/** Atomic ranges: cursor skips over hidden ==, %%sn:id%%, and footer syntax */
export const sidenotesAtomicRanges = EditorView.atomicRanges.of((view) => {
  const doc = view.state.doc.toString();
  const ranges: Range<AtomicMarker>[] = [];
  const marker = new AtomicMarker();

  const regex = /==((?:(?!==).)+)==%%sn:(\w+)%%/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(doc)) !== null) {
    const fullStart = match.index;
    const text = match[1];

    // Opening ==
    ranges.push({ from: fullStart, to: fullStart + 2, value: marker });

    // Closing ==%%sn:id%%
    const textEnd = fullStart + 2 + text.length;
    ranges.push({ from: textEnd, to: fullStart + match[0].length, value: marker });
  }

  // Footer block
  const footerRegex = /%%\nsidenotes:\n[\s\S]*?%%/g;
  let footerMatch: RegExpExecArray | null;
  while ((footerMatch = footerRegex.exec(doc)) !== null) {
    ranges.push({ from: footerMatch.index, to: footerMatch.index + footerMatch[0].length, value: marker });
  }

  // Must be sorted by from position
  ranges.sort((a, b) => a.from - b.from);

  const builder = new RangeSetBuilder<AtomicMarker>();
  for (const r of ranges) {
    builder.add(r.from, r.to, r.value);
  }
  return builder.finish();
});

function buildDecorations(doc: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const regex = /==((?:(?!==).)+)==%%sn:(\w+)%%/g;
  let match: RegExpExecArray | null;

  // Collect all decorations first, then sort by from position
  const decos: { from: number; to: number; deco: Decoration }[] = [];

  while ((match = regex.exec(doc)) !== null) {
    const fullStart = match.index;
    const text = match[1];
    const id = match[2];

    // Hide opening ==
    decos.push({ from: fullStart, to: fullStart + 2, deco: anchorHide });

    // Mark the highlighted text with annotation ID for interactivity
    const textFrom = fullStart + 2;
    const textTo = textFrom + text.length;
    const highlightMark = Decoration.mark({
      class: "sidenotes-highlight",
      attributes: { "data-sidenoteid": id },
    });
    decos.push({ from: textFrom, to: textTo, deco: highlightMark });

    // Hide closing == and %%sn:id%%
    decos.push({ from: textTo, to: fullStart + match[0].length, deco: anchorHide });
  }

  // Also hide the footer block
  const footerRegex = /%%\nsidenotes:\n[\s\S]*?%%/g;
  let footerMatch: RegExpExecArray | null;
  while ((footerMatch = footerRegex.exec(doc)) !== null) {
    decos.push({ from: footerMatch.index, to: footerMatch.index + footerMatch[0].length, deco: anchorHide });
  }

  // Sort by position (required by RangeSetBuilder)
  decos.sort((a, b) => a.from - b.from || a.to - b.to);

  for (const d of decos) {
    builder.add(d.from, d.to, d.deco);
  }

  return builder.finish();
}
