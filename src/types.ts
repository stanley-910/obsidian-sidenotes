export interface SidenotesSettings {
  displayMode: "margin" | "panel";
  marginPosition: "left" | "right";
  showTimestamps: boolean;
  compactMode: boolean;
  autoHideResolved: boolean;
  marginVisible: boolean;
  fontFamily: "text" | "interface" | "monospace";
}

export const DEFAULT_SETTINGS: SidenotesSettings = {
  displayMode: "margin",
  marginPosition: "right",
  showTimestamps: true,
  compactMode: false,
  autoHideResolved: false,
  marginVisible: true,
  fontFamily: "interface",
};

export interface ThreadEntry {
  text: string;
  ts: number;
}

export interface Annotation {
  id: string;
  thread: ThreadEntry[];
  resolved: boolean;
}

export interface AnnotationAnchor {
  id: string;
  highlightFrom: number;
  highlightTo: number;
  anchorFrom: number;
  anchorTo: number;
}

export interface ParsedSidenotes {
  anchors: AnnotationAnchor[];
  annotations: Map<string, Annotation>;
  footerFrom: number;
  footerTo: number;
}
