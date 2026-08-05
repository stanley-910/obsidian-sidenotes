import { Annotation, AnnotationAnchor, ParsedSidenotes, ThreadEntry } from "./types";

const ANCHOR_REGEX = /==((?:(?!==).)+)==%%sn:(\w+)%%/g;
const FOOTER_REGEX = /%%\nsidenotes:\n([\s\S]*?)%%/;

export function parseAnchors(content: string): AnnotationAnchor[] {
  const anchors: AnnotationAnchor[] = [];
  let match: RegExpExecArray | null;
  const regex = new RegExp(ANCHOR_REGEX.source, "g");

  while ((match = regex.exec(content)) !== null) {
    const fullMatchStart = match.index;
    const highlightText = match[1];
    const id = match[2];

    // ==text== portion
    const highlightFrom = fullMatchStart;
    const highlightTo = fullMatchStart + 2 + highlightText.length + 2; // ==text==

    // %%sn:id%% portion
    const anchorFrom = highlightTo;
    const anchorTo = fullMatchStart + match[0].length;

    anchors.push({ id, highlightFrom, highlightTo, anchorFrom, anchorTo });
  }

  return anchors;
}

export function parseFooter(content: string): { annotations: Map<string, Annotation>; from: number; to: number } {
  const annotations = new Map<string, Annotation>();
  const match = FOOTER_REGEX.exec(content);

  if (!match) {
    return { annotations, from: -1, to: -1 };
  }

  const from = match.index;
  const to = match.index + match[0].length;
  const body = match[1];

  // Parse YAML-like structure
  let currentId: string | null = null;
  const lines = body.split("\n");

  for (const line of lines) {
    // Match "  sn:ID:" — annotation key
    const idMatch = line.match(/^\s{2}(sn:\w+):$/);
    if (idMatch) {
      currentId = idMatch[1].replace("sn:", "");
      annotations.set(currentId, { id: currentId, thread: [], resolved: false });
      continue;
    }

    // Match "    - "text"" or '    - "text" @1234567890' — thread entry with optional timestamp
    const entryMatch = line.match(/^\s{4}- "(.*)"(?:\s+@(\d+))?$/);
    if (entryMatch && currentId) {
      const annotation = annotations.get(currentId);
      if (annotation) {
        const ts = entryMatch[2] ? parseInt(entryMatch[2], 10) : Date.now();
        // Unescape stored newlines, quotes, and backslashes
        const text = entryMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        annotation.thread.push({ text, ts });
      }
      continue;
    }

    // Match resolved marker "    resolved: true"
    const resolvedMatch = line.match(/^\s{4}resolved:\s*true$/);
    if (resolvedMatch && currentId) {
      const annotation = annotations.get(currentId);
      if (annotation) {
        annotation.resolved = true;
      }
    }
  }

  return { annotations, from, to };
}

export function parseSidenotes(content: string): ParsedSidenotes {
  const anchors = parseAnchors(content);
  const { annotations, from, to } = parseFooter(content);
  return { anchors, annotations, footerFrom: from, footerTo: to };
}

export function serializeFooter(annotations: Map<string, Annotation>): string {
  if (annotations.size === 0) return "";

  let out = "%%\nsidenotes:\n";

  for (const [id, annotation] of annotations) {
    out += `  sn:${id}:\n`;
    if (annotation.resolved) {
      out += `    resolved: true\n`;
    }
    for (const entry of annotation.thread) {
      // Escape newlines and internal double quotes for single-line storage
      const escaped = entry.text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
      out += `    - "${escaped}" @${entry.ts}\n`;
    }
  }

  out += "%%";
  return out;
}

export function nextId(annotations: Map<string, Annotation>, content?: string): string {
  let max = 0;
  for (const id of annotations.keys()) {
    const num = parseInt(id, 10);
    if (!isNaN(num) && num > max) max = num;
  }
  // Also scan content for anchor IDs that might not be in the footer
  if (content) {
    const anchorRegex = /%%sn:(\w+)%%/g;
    let match: RegExpExecArray | null;
    while ((match = anchorRegex.exec(content)) !== null) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num) && num > max) max = num;
    }
  }
  return String(max + 1);
}
