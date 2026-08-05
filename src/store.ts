import { App, TFile } from "obsidian";
import { Annotation, ThreadEntry } from "./types";
import { parseAnchors, parseFooter, serializeFooter, nextId } from "./parser";

export class SidenotesStore {
  private app: App;

  constructor(app: App) {
    this.app = app;
  }

  async getAnnotations(file: TFile): Promise<Map<string, Annotation>> {
    const content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);
    return annotations;
  }

  async addAnnotation(file: TFile, highlightText: string, commentText: string): Promise<string> {
    let content = await this.app.vault.read(file);
    const { annotations, from, to } = parseFooter(content);

    const id = nextId(annotations);
    const anchor = `%%sn:${id}%%`;

    // Find the highlight and insert anchor after it
    const highlightPattern = `==${highlightText}==`;
    const highlightIdx = content.indexOf(highlightPattern);
    if (highlightIdx === -1) return "";

    const insertPos = highlightIdx + highlightPattern.length;

    // Check if there's already an anchor here
    const afterHighlight = content.slice(insertPos, insertPos + 20);
    if (afterHighlight.startsWith("%%sn:")) return "";

    // Insert anchor
    content = content.slice(0, insertPos) + anchor + content.slice(insertPos);

    // Add annotation to map
    annotations.set(id, {
      id,
      thread: [{ text: commentText, ts: Date.now() }],
      resolved: false,
    });

    // Rewrite footer
    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
    return id;
  }

  async addAnnotationAtPos(file: TFile, from: number, to: number, commentText: string): Promise<string> {
    let content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);

    const id = nextId(annotations);
    const selectedText = content.slice(from, to);

    // Wrap in == and add anchor
    const replacement = `==${selectedText}==%%sn:${id}%%`;
    content = content.slice(0, from) + replacement + content.slice(to);

    annotations.set(id, {
      id,
      thread: [{ text: commentText, ts: Date.now() }],
      resolved: false,
    });

    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
    return id;
  }

  async reply(file: TFile, annotationId: string, text: string): Promise<void> {
    let content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);

    const annotation = annotations.get(annotationId);
    if (!annotation) return;

    annotation.thread.push({ text: `> ${text}`, ts: Date.now() });
    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
  }

  async clearAnnotation(file: TFile, annotationId: string): Promise<void> {
    let content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);

    // Remove anchor from body
    const anchorPattern = `%%sn:${annotationId}%%`;
    content = content.replace(anchorPattern, "");

    // Remove from annotations map
    annotations.delete(annotationId);

    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
  }

  async clearAll(file: TFile, annotationId: string): Promise<void> {
    let content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);

    // Find the full pattern ==text==%%sn:id%% and unwrap to plain text
    const regex = new RegExp(`==((?:(?!==).)+)==%%sn:${annotationId}%%`);
    const match = regex.exec(content);
    if (match) {
      content = content.slice(0, match.index) + match[1] + content.slice(match.index + match[0].length);
    }

    annotations.delete(annotationId);
    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
  }

  async resolve(file: TFile, annotationId: string): Promise<void> {
    let content = await this.app.vault.read(file);
    const { annotations } = parseFooter(content);

    const annotation = annotations.get(annotationId);
    if (!annotation) return;

    annotation.resolved = !annotation.resolved;
    content = this.replaceFooter(content, annotations);
    await this.app.vault.modify(file, content);
  }

  private replaceFooter(content: string, annotations: Map<string, Annotation>): string {
    // Remove existing footer
    const footerRegex = /\n*%%\nsidenotes:\n[\s\S]*?%%/g;
    content = content.replace(footerRegex, "");

    // Append new footer if there are annotations
    if (annotations.size > 0) {
      const footer = serializeFooter(annotations);
      content = content.trimEnd() + "\n\n" + footer + "\n";
    }

    return content;
  }
}
