import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const keepsTouch = (source: string, selector: string) =>
  [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(([, selectors, body]) =>
    selectors.split(',').some((item) => item.trim() === selector) && /touch-action:\s*none/.test(body));

const DRAG_TARGETS: Record<string, string[]> = {
  'editors/slide/slideEditor.css': ['.ppt-resize-handle', '.ppt-rotate-handle', '.ppt-slideshow-overlay'],
  'editors/doc/docEditor.css': ['.ruler-handle.margin', '.ruler-marker', '.ruler-handle-v'],
  'editors/doc/ui/draw.css': ['.ink-ruler'],
  'editors/image/imageEditor.css': ['.image-stage-container'],
  'components/mos/mos.css': ['.mos-splitter'],
  'index.css': ['.sheet-hscroll-grip', '.sheet-hscroll-track'],
};

for (const [path, selectors] of Object.entries(DRAG_TARGETS)) {
  test(`${path} keeps finger drags from being taken over by scrolling`, () => {
    const source = css(path);
    for (const selector of selectors) assert.ok(keepsTouch(source, selector), selector);
  });
}
