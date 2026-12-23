import { convertWordLists } from './wordPaste';
import { useEffect } from 'react';
import type { Editor } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { getSettings, setSettings, useSettings, type AppSettings, type PasteMode } from '../../lib/appSettings';
import { resolvedTheme } from '../../lib/appChrome';
import type { ViewState } from './DocContext';
import type { AutoCorrectFlags } from './extensionsExtra';

const INTERNAL_SLICE = /data-pm-slice=/;
const HTML_TAG = /<(\/?)([a-z][\w:-]*)((?:\s(?:"[^"]*"|'[^']*'|[^"'>])*)?)>/gi;
const STYLE_ATTRS = /\s(?:style|class|face|color|size|bgcolor|lang)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi;

export function viewFromSettings(saved: Pick<ViewState, 'ribbonCollapsed'>, settings = getSettings()): Partial<ViewState> {
  return {
    showRuler: settings.docRuler,
    showNav: settings.docNavPane,
    zoom: settings.docZoom,
    spellcheck: settings.spellcheck,
    ribbonCollapsed: settings.collapseRibbon || saved.ribbonCollapsed,
    dark: resolvedTheme(settings) === 'dark',
    showMarks: settings.markAll,
  };
}

export function rememberView(view: Pick<ViewState, 'showRuler' | 'showNav' | 'spellcheck'>) {
  const current = getSettings();
  const patch: Partial<AppSettings> = {};
  if (current.docRuler !== view.showRuler) patch.docRuler = view.showRuler;
  if (current.docNavPane !== view.showNav) patch.docNavPane = view.showNav;
  if (current.spellcheck !== view.spellcheck) patch.spellcheck = view.spellcheck;
  if (Object.keys(patch).length) setSettings(patch);
}

export function pasteModeFor(html: string, settings = getSettings()): PasteMode {
  return INTERNAL_SLICE.test(html) ? settings.pasteSame : settings.pasteOther;
}

export function mergeFormatting(html: string) {
  const spans: boolean[] = [];
  return html.replace(HTML_TAG, (tag: string, closing: string, name: string, attributes: string) => {
    const kind = name.toLowerCase();
    if (closing) return kind === 'font' || (kind === 'span' && !spans.pop()) ? '' : tag;
    const carriesNode = /\sdata-/i.test(attributes);
    if (kind === 'span') spans.push(carriesNode);
    if (kind === 'font' || (kind === 'span' && !carriesNode)) return '';
    return `<${name}${attributes.replace(STYLE_ATTRS, '')}>`;
  });
}

export function pastePlainText(editor: Editor, text: string) {
  const { state } = editor;
  const { paragraph } = state.schema.nodes;
  const marks = state.storedMarks ?? state.selection.$from.marks();
  const lines = text.split(/\r\n?|\n/);
  const tr = state.tr;
  if (lines.length === 1) tr.insertText(lines[0]);
  else tr.replaceSelection(new Slice(Fragment.fromArray(lines.map((line) => paragraph.create(null, line ? state.schema.text(line, marks) : null))), 1, 1));
  editor.view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
}

export function handleConfiguredPaste(editor: Editor, event: ClipboardEvent) {
  const data = event.clipboardData;
  const source = data?.getData('text/html') ?? '';
  if (!data || !source) return false;
  const mode = pasteModeFor(source);
  const html = convertWordLists(source);
  if (mode === 'keep' && html === source) return false;
  event.preventDefault();
  if (mode === 'text') {
    pastePlainText(editor, data.getData('text/plain'));
    return true;
  }
  editor.view.pasteHTML(mode === 'keep' ? html : mergeFormatting(html));
  return true;
}

export function shellClasses(settings: AppSettings) {
  return [
    settings.markAll || settings.markParagraphs ? 'mark-paras' : '',
    settings.docHighlight ? '' : 'no-highlight',
    settings.printDrawings ? '' : 'print-no-ink',
    settings.printBackground ? 'print-bg' : '',
    settings.miniToolbar ? '' : 'no-mini-toolbar',
  ].filter(Boolean).join(' ');
}

export function useDocEditorSettings(editor: Editor, pageAutocorrect: boolean | undefined, setView: (patch: Partial<ViewState>) => void) {
  const settings = useSettings();
  const theme = resolvedTheme(settings);

  useEffect(() => {
    const storage = editor.storage as unknown as { autoCorrect?: AutoCorrectFlags };
    if (!storage.autoCorrect) return;
    Object.assign(storage.autoCorrect, {
      enabled: settings.acEnabled && pageAutocorrect !== false,
      capitalize: settings.acCapitalize,
      symbols: settings.acSymbols,
      math: settings.acMath,
      superscript: settings.acSuperscript,
      smartQuotes: settings.acSmartQuotes,
      customList: settings.acCustomList,
    });
  }, [editor, pageAutocorrect, settings.acEnabled, settings.acCapitalize, settings.acSymbols, settings.acMath, settings.acSuperscript, settings.acSmartQuotes, settings.acCustomList]);

  useEffect(() => {
    editor.view.dom.setAttribute('lang', settings.proofLanguage);
  }, [editor, settings.proofLanguage]);

  useEffect(() => {
    if (editor.isDestroyed) return;
    editor.commands.setFormattingMarks({
      spaces: settings.markAll || settings.markSpaces,
      tabs: settings.markAll || settings.markTabs,
      breaks: settings.markAll || settings.markBreaks,
    });
  }, [editor, settings.markAll, settings.markSpaces, settings.markTabs, settings.markBreaks]);

  useEffect(() => {
    setView({ dark: theme === 'dark' });
  }, [theme, setView]);

  useEffect(() => {
    setView({ showRuler: settings.docRuler, showNav: settings.docNavPane, spellcheck: settings.spellcheck });
  }, [settings.docRuler, settings.docNavPane, settings.spellcheck, setView]);

  useEffect(() => {
    if (settings.markAll) setView({ showMarks: true });
  }, [settings.markAll, setView]);

  return settings;
}
