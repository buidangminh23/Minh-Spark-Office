import type { PresentationData, SlideElement } from './slideTypes';
import { getShapeDef, shapeDrawing, shapeMaskUrl } from './slideShapes';
import { elementHref, elementMarkup, masterMarkup, withRunDecoration, withoutDuplicates } from './slideHtmlElements';
import { slideWatermarkSpec, watermarkCss } from './watermark';

const DEFAULT_TITLE = 'Bài Thuyết Trình 23 Slides';

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const PLAYER_SCRIPT = `
(function () {
  var deck = JSON.parse(document.getElementById('deck-data').textContent);
  var extras = deck.extras || [];
  var slides = [];
  var slideExtras = [];
  deck.slides.forEach(function (slide, index) {
    if (slide.hidden) return;
    slides.push(slide);
    slideExtras.push(extras[index] || { markup: {}, href: {}, master: '' });
  });
  var stage = document.getElementById('stage');
  var pageIndicator = document.getElementById('pageIndicator');
  var currentIdx = 0;
  if (deck.aspectRatio === '4:3') stage.className = 'slide-stage is-4x3';
  else if (deck.aspectRatio && deck.aspectRatio !== '16:9') {
    var baseWidth = ({ '16:10': 864, A4: 764, '1:1': 540 })[deck.aspectRatio] || 960;
    var limit = 'min(90vw, ' + (87.75 * baseWidth / 540) + 'vh)';
    stage.style.setProperty('aspect-ratio', String(baseWidth / 540));
    stage.style.setProperty('width', limit);
    stage.style.setProperty('--unit', 'calc(' + limit + ' / ' + baseWidth + ')');
  }

  function backgroundCss(background) {
    if (!background || !background.value) return '#FFFFFF';
    if (background.type === 'image') {
      var value = String(background.value);
      if (/^url\\(/i.test(value)) return value.slice(-1) !== ')' ? value : value + ' center / cover no-repeat';
      return 'url("' + value.replace(/["\\\\]/g, '') + '") center / cover no-repeat';
    }
    return background.value;
  }

  function applyBox(node, el) {
    node.style.left = el.x + '%';
    node.style.top = el.y + '%';
    node.style.width = el.width + '%';
    node.style.height = el.height + '%';
    if (el.rotation) node.style.transform = 'rotate(' + el.rotation + 'deg)';
    if (el.opacity !== undefined && el.opacity !== null) node.style.opacity = String(el.opacity);
    if (el.zIndex !== undefined && el.zIndex !== null) node.style.zIndex = String(el.zIndex);
  }

  function applyText(node, el) {
    var shape = el.type === 'shape';
    node.style.color = el.color || (shape ? '#FFFFFF' : '#1E293B');
    node.style.fontSize = 'calc(' + (el.fontSize || (shape ? 16 : 18)) + ' * var(--unit))';
    node.style.fontWeight = el.fontWeight || (shape ? 'bold' : 'normal');
    node.style.fontStyle = el.fontStyle || 'normal';
    var strike = el.strikethrough || el.textDecoration === 'line-through';
    node.style.textDecoration = [el.textDecoration === 'underline' ? 'underline' : '', strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none';
    var align = el.textAlign || (shape ? 'center' : 'left');
    node.style.textAlign = align;
    node.style.padding = 'calc(' + (el.padding === undefined || el.padding === null ? 8 : el.padding) + ' * var(--unit))';
    node.style.lineHeight = String(el.lineHeight || 1.4);
    if (el.letterSpacing) node.style.letterSpacing = 'calc(' + el.letterSpacing + ' * var(--unit))';
    if (el.textOutline) node.style.webkitTextStroke = 'calc(1.2 * var(--unit)) ' + el.textOutline;
    if (el.textGlow) node.style.textShadow = '0 0 6px ' + el.textGlow + ', 0 0 14px ' + el.textGlow;
    if (el.textDirection && el.textDirection !== 'horizontal') {
      node.style.writingMode = 'vertical-rl';
      if (el.textDirection === 'stacked') node.style.textOrientation = 'upright';
      if (el.textDirection === 'rotate-270') node.style.transform = (node.style.transform || '') + ' rotate(180deg)';
    }
    if (el.fontFamily) node.style.fontFamily = el.fontFamily;
    var vertical = el.verticalAlign || (shape ? 'middle' : 'top');
    node.style.justifyContent = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
    node.style.alignItems = vertical === 'top' ? 'flex-start' : vertical === 'bottom' ? 'flex-end' : 'center';
  }

  function renderElement(el, markup, href) {
    var node = document.createElement(href ? 'a' : 'div');
    node.className = 'element';
    if (href) {
      node.href = href;
      if (href.charAt(0) !== '#') { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
    }
    applyBox(node, el);
    if (markup && el.type !== 'shape') {
      if (el.type === 'text') { applyText(node, el); node.style.whiteSpace = 'normal'; }
      node.innerHTML = markup;
      return node;
    }
    if (el.type === 'image' && el.src) {
      var img = document.createElement('img');
      img.src = el.src;
      img.alt = el.alt || '';
      img.style.objectFit = el.objectFit || 'cover';
      node.appendChild(img);
      return node;
    }
    if (el.type === 'shape') {
      var gradient = el.fillType === 'gradient' && el.gradient;
      node.style.background = el.fillType === 'none' ? 'transparent' : (gradient || el.fill || '#0284C7');
      if (el.stroke && el.strokeWidth) node.style.border = el.strokeWidth + 'px ' + (el.borderStyle || 'solid') + ' ' + el.stroke;
      if (el.shapeLine) {
        var lineColor = el.stroke && el.stroke !== 'transparent' ? el.stroke : (el.fill || '#0284C7');
        node.style.border = 'none';
        node.style.background = 'linear-gradient(' + lineColor + ', ' + lineColor + ') center / 100% ' + (el.strokeWidth || 2) + 'px no-repeat';
      } else if (el.shapeMask) {
        node.style.webkitMaskImage = el.shapeMask;
        node.style.maskImage = el.shapeMask;
        node.style.webkitMaskSize = '100% 100%';
        node.style.maskSize = '100% 100%';
        node.style.webkitMaskRepeat = 'no-repeat';
        node.style.maskRepeat = 'no-repeat';
      }
    }
    applyText(node, el);
    if (markup) node.innerHTML = markup;
    else node.textContent = el.text || '';
    return node;
  }

  function renderSlide(idx) {
    stage.innerHTML = '';
    if (slides.length === 0) {
      stage.style.background = '#FFFFFF';
      pageIndicator.textContent = '0 / 0';
      return;
    }
    var slide = slides[idx];
    stage.style.background = backgroundCss(slide.background);
    var extra = slideExtras[idx];
    (slide.elements || []).forEach(function (el, index) { if (!el.hidden) stage.appendChild(renderElement(el, extra.markup[index], extra.href[index])); });
    if (extra.master) { var master = document.createElement('div'); master.className = 'master'; master.innerHTML = extra.master; stage.appendChild(master); }
    if (deck.watermark) { var mark = document.createElement('div'); mark.className = 'wm'; mark.innerHTML = deck.watermark; stage.appendChild(mark); }
    pageIndicator.textContent = (idx + 1) + ' / ' + slides.length;
  }

  function go(delta) {
    var next = currentIdx + delta;
    if (next < 0 || next >= slides.length) return;
    currentIdx = next;
    renderSlide(currentIdx);
  }

  function follow(event) {
    var node = event.target;
    while (node && node !== stage && node.tagName !== 'A') node = node.parentNode;
    var href = node && node !== stage && node.getAttribute ? node.getAttribute('href') || '' : '';
    if (href.charAt(0) !== '#') return;
    event.preventDefault();
    if (href === '#next') go(1);
    else if (href === '#prev') go(-1);
    else if (href === '#first') go(-currentIdx);
    else if (href === '#last') go(slides.length - 1 - currentIdx);
    else if (href.indexOf('#slide-') === 0) go(Number(href.slice(7)) - currentIdx);
  }

  stage.onclick = follow;
  renderSlide(0);
  function onStep(id, delta) {
    var button = document.getElementById(id);
    button.onclick = function (e) {
      go(delta);
      if (e && e.detail && button.blur) button.blur();
    };
  }
  onStep('prevBtn', -1);
  onStep('nextBtn', 1);
  window.onkeydown = function (e) {
    var target = e.target;
    if ((e.key === ' ' || e.key === 'Enter') && target && target.closest && target.closest('button,a,video,audio')) return;
    var delta = ['ArrowRight', ' ', 'PageDown', 'Enter'].indexOf(e.key) >= 0 ? 1 : ['ArrowLeft', 'PageUp', 'Backspace'].indexOf(e.key) >= 0 ? -1 : 0;
    if (!delta) return;
    if (e.preventDefault) e.preventDefault();
    go(delta);
  };
})();
`;

function withShapeMask(el: SlideElement): SlideElement & { shapeMask?: string; shapeLine?: boolean } {
  if (el.type !== 'shape') return el;
  const custom = el.shapeType === 'custom' && el.customPath;
  const def = getShapeDef(el.shapeType);
  if (!custom && def.line) return { ...el, shapeLine: true };
  if (!custom && def.id === 'rectangle') return el;
  return { ...el, shapeMask: shapeMaskUrl(shapeDrawing(el)) };
}

const cssKey = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function watermarkMarkup(presentation: PresentationData): string {
  const spec = slideWatermarkSpec(presentation.watermark);
  if (!spec) return '';
  const style = Object.entries(watermarkCss(spec))
    .map(([key, value]) => `${cssKey(key)}:${key === 'fontSize' || key === 'letterSpacing' ? `calc(${value} * var(--unit))` : value}`)
    .join(';');
  if (spec.kind === 'image') return `<img src="${escapeHtmlText(spec.image ?? '')}" alt="" style="${escapeHtmlText(style)}">`;
  return `<span style="${escapeHtmlText(style)}">${escapeHtmlText(spec.text ?? '')}</span>`;
}

function slideExtras(presentation: PresentationData) {
  return presentation.slides.map((slide, slideIndex) => {
    const markup: Record<number, string> = {};
    const href: Record<number, string> = {};
    slide.elements.forEach((el, index) => {
      const html = elementMarkup(el, slideIndex, presentation.slides);
      const target = elementHref(el, presentation.slides);
      if (html) markup[index] = html;
      if (target) href[index] = target;
    });
    return { markup, href, master: masterMarkup(presentation, slide, slideIndex) };
  });
}

export function buildStandaloneHtml(presentation: PresentationData): string {
  const title = escapeHtmlText(presentation.title || DEFAULT_TITLE);
  const extras = slideExtras(presentation);
  const deck = {
    aspectRatio: presentation.aspectRatio,
    slides: presentation.slides.map((slide, index) => ({ ...slide, elements: slide.elements.map((source, at) => {
      const el = withRunDecoration(source);
      const kept = withoutDuplicates(el, extras[index].markup[at]);
      return kept === el || el.type !== 'shape' ? withShapeMask(kept) : kept;
    }) })),
    extras,
    watermark: watermarkMarkup(presentation),
  };
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #0F172A; color: #FFF; font-family: Segoe UI, sans-serif; overflow: hidden; width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; }
    .slide-stage { --unit: calc(min(90vw, 156vh) / 960); width: min(90vw, 156vh); aspect-ratio: 16 / 9; background: #FFF; border-radius: 8px; position: relative; overflow: hidden; box-shadow: 0 10px 40px rgba(0,0,0,0.5); }
    .slide-stage.is-4x3 { --unit: calc(min(90vw, 117vh) / 720); width: min(90vw, 117vh); aspect-ratio: 4 / 3; }
    .element { position: absolute; display: flex; align-items: center; white-space: pre-wrap; overflow: hidden; }
    .element img { width: 100%; height: 100%; }
    .element table { width: 100%; height: 100%; border-collapse: collapse; color: #1E293B; font-size: calc(14 * var(--unit)); }
    .element th, .element td { border: 1px solid #CBD5E1; padding: calc(8 * var(--unit)) calc(12 * var(--unit)); white-space: pre-wrap; overflow-wrap: anywhere; }
    .controls { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: rgba(15,23,42,0.9); padding: 8px 16px; border-radius: 999px; display: flex; gap: 12px; align-items: center; z-index: 100; font-size: 13px; }
    .btn { background: #334155; border: none; color: #FFF; padding: 6px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; }
    .btn:hover { background: #475569; }
    .master { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 5; }
    a.element { color: inherit; text-decoration: none; }
    .wm { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 50; }
  </style>
</head>
<body>
  <div class="slide-stage" id="stage"></div>
  <div class="controls">
    <button class="btn" id="prevBtn">&lsaquo; Trước</button>
    <span id="pageIndicator" style="font-weight: 700; color: #38BDF8;"></span>
    <button class="btn" id="nextBtn">Sau &rsaquo;</button>
  </div>
  <script type="application/json" id="deck-data">${serializeJsonForHtml(deck)}</script>
  <script>${PLAYER_SCRIPT}</script>
</body>
</html>`;
}
