import { child, descendants, type XmlNode } from './miniXml';
import type { AnimationCategory, AnimationDirection, AnimationTrigger, ElementAnimation, SlideElement } from './slideTypes';
import { MOTION_PRESETS, motionPathValue } from './pptxAnimationExport';
import { ANIMATION_DEFS } from './slideEffects';

type Preset = { type: string; direction?: AnimationDirection };

const ENTRANCE_PRESETS: Record<number, Preset> = {
  1: { type: 'appear' },
  2: { type: 'fly-in' },
  3: { type: 'blinds-in' },
  4: { type: 'box-in' },
  5: { type: 'checkerboard-in' },
  6: { type: 'circle-in' },
  8: { type: 'diamond-in' },
  9: { type: 'dissolve-in' },
  10: { type: 'fade-in' },
  12: { type: 'peek-in' },
  13: { type: 'plus-in' },
  14: { type: 'random-bars-in' },
  16: { type: 'split-in' },
  17: { type: 'stretch-in' },
  18: { type: 'strips-in' },
  20: { type: 'wedge-in' },
  21: { type: 'wheel-in' },
  22: { type: 'wipe-in' },
  23: { type: 'zoom-in' },
  26: { type: 'bounce-in' },
  28: { type: 'credits-in' },
  31: { type: 'grow-turn' },
  37: { type: 'rise-up-in' },
  42: { type: 'float-in', direction: 'bottom' },
  47: { type: 'float-in', direction: 'top' },
  49: { type: 'spinner-in' },
  50: { type: 'compress-in' },
  53: { type: 'basic-zoom-in' },
  55: { type: 'expand-in' },
};

const EMPHASIS_PRESETS: Record<number, Preset> = {
  1: { type: 'fill-color' },
  3: { type: 'font-color' },
  6: { type: 'grow-shrink' },
  7: { type: 'line-color' },
  8: { type: 'spin' },
  9: { type: 'transparency' },
  10: { type: 'bold-flash' },
  15: { type: 'bold-reveal' },
  16: { type: 'brush-color' },
  18: { type: 'underline' },
  19: { type: 'object-color' },
  21: { type: 'complementary-color' },
  22: { type: 'complementary-color-2' },
  23: { type: 'contrasting-color' },
  24: { type: 'darken' },
  25: { type: 'desaturate' },
  26: { type: 'pulse' },
  27: { type: 'color-pulse' },
  28: { type: 'grow-with-color' },
  30: { type: 'lighten' },
  32: { type: 'teeter' },
  34: { type: 'wave' },
  35: { type: 'blink' },
  36: { type: 'shimmer' },
};

const SUBTYPE_DIRECTIONS: Record<number, AnimationDirection> = {
  1: 'top',
  2: 'right',
  3: 'top-right',
  4: 'bottom',
  5: 'vertical',
  6: 'bottom-right',
  8: 'left',
  9: 'top-left',
  10: 'horizontal',
  12: 'bottom-left',
  21: 'vertical',
  26: 'horizontal',
  37: 'vertical',
  42: 'horizontal',
  16: 'in',
  32: 'out',
};

const TRIGGERS: Record<string, AnimationTrigger> = {
  clickEffect: 'on-click',
  withEffect: 'with-previous',
  afterEffect: 'after-previous',
};

const DIRECTIONAL = new Set(['fly', 'wipe', 'peek', 'split', 'float', 'stretch', 'strips', 'blinds', 'checkerboard', 'random-bars']);

const CATEGORIES: Record<string, AnimationCategory> = { entr: 'entrance', exit: 'exit', emph: 'emphasis', path: 'motion-path' };
const EXIT_NAMES: Record<string, string> = { appear: 'disappear', 'grow-turn': 'shrink-turn' };
const exitName = (type: string) => EXIT_NAMES[type] ?? type.replace(/-in$/, '-out');

function delayOf(cTn: XmlNode): number {
  const value = child(child(cTn, 'p:stCondLst'), 'p:cond')?.attrs.delay;
  const ms = value && /^\d+$/.test(value) ? parseInt(value, 10) : 0;
  return ms / 1000;
}

function durationOf(cTn: XmlNode): number {
  const spans = descendants(cTn, 'p:cTn')
    .map((node) => node.attrs.dur)
    .filter((dur): dur is string => !!dur && /^\d+$/.test(dur))
    .map((dur) => parseInt(dur, 10));
  const longest = spans.length > 0 ? Math.max(...spans) : 500;
  return Math.max(0.1, longest / 1000);
}

function presetFor(cTn: XmlNode): Preset | undefined {
  const id = parseInt(cTn.attrs.presetID ?? '', 10);
  const kind = cTn.attrs.presetClass;
  if (kind === 'emph') {
    if (id === 6 && cTn.attrs.autoRev === '1') return { type: 'pulse' };
    return EMPHASIS_PRESETS[id] ?? { type: 'pulse' };
  }
  const preset = ENTRANCE_PRESETS[id] ?? { type: 'fade-in' };
  const subtype = SUBTYPE_DIRECTIONS[parseInt(cTn.attrs.presetSubtype ?? '0', 10)];
  const direction = preset.direction ?? (subtype && DIRECTIONAL.has(preset.type.replace(/-in$/, '')) ? subtype : undefined);
  return { type: kind === 'exit' ? exitName(preset.type) : preset.type, ...(direction ? { direction } : {}) };
}

const ITERATE_MODES: Record<string, 'word' | 'letter' | undefined> = { wd: 'word', lt: 'letter' };
const MOTION_TYPES = ANIMATION_DEFS.filter((def) => def.category === 'motion-path').map((def) => def.type);
const LINE_PRESETS = new Set([35, 42, 63, 64]);

export function motionPathEnd(path: string): { x: number; y: number } | undefined {
  let [x, y] = [0, 0];
  let moved = false;
  for (const [, command, values] of path.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const numbers = (values.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    const step = /c/i.test(command) ? 6 : 2;
    if (!/[mlc]/i.test(command)) continue;
    for (let index = step; index <= numbers.length; index += step) {
      const relative = command === command.toLowerCase();
      x = numbers[index - 2] + (relative ? x : 0);
      y = numbers[index - 1] + (relative ? y : 0);
      moved = true;
    }
  }
  return moved ? { x, y } : undefined;
}

function motionPreset(cTn: XmlNode, ratio: number): (Preset & Pick<ElementAnimation, 'motionPathCoords'>) | undefined {
  const path = descendants(cTn, 'p:animMotion')[0]?.attrs.path;
  if (!path) return undefined;
  const own = MOTION_TYPES.find((type) => motionPathValue({ type }, ratio) === path);
  if (own) return { type: own };
  const id = parseInt(cTn.attrs.presetID ?? '', 10);
  const named = Object.entries(MOTION_PRESETS).find(([, preset]) => preset === id && !LINE_PRESETS.has(id))?.[0];
  if (named) return { type: named };
  const end = motionPathEnd(path);
  if (!end) return undefined;
  if (Math.abs(end.x) < 0.001 && Math.abs(end.y) < 0.001) return { type: 'path-circle' };
  const percent = (value: number) => Math.round(value * 10000) / 100;
  return { type: 'path-custom', motionPathCoords: { dx: percent(end.x), dy: percent(end.y) } };
}

function mediaSettings(root: XmlNode | undefined, shapes: Map<string, SlideElement[]>) {
  const timing = descendants(root, 'p:timing')[0];
  for (const node of ['p:video', 'p:audio'].flatMap((name) => descendants(timing, name))) {
    const media = child(node, 'p:cMediaNode');
    const element = shapes.get(descendants(media, 'p:spTgt')[0]?.attrs.spid ?? '')?.[0];
    if (!media) continue;
    const loop = child(media, 'p:cTn')?.attrs.repeatCount === 'indefinite';
    if (element?.videoData && loop) element.videoData.loop = true;
    if (!element?.audioData) continue;
    const volume = parseInt(media.attrs.vol ?? '', 10) / 100000;
    Object.assign(element.audioData, {
      ...(loop ? { loop } : {}),
      ...(['0', 'false'].includes(media.attrs.showWhenStopped ?? '') ? { hideDuringShow: true } : {}),
      ...(Number(media.attrs.numSld) > 1 ? { playAcrossSlides: true } : {}),
      ...(volume >= 0 && volume < 1 ? { volume } : {}),
    });
  }
  for (const effect of descendants(timing, 'p:cTn').filter((node) => node.attrs.presetClass === 'mediacall' && node.attrs.nodeType !== 'clickEffect')) {
    if (!descendants(effect, 'p:cmd').some((node) => node.attrs.cmd?.startsWith('playFrom'))) continue;
    const element = shapes.get(descendants(effect, 'p:spTgt')[0]?.attrs.spid ?? '')?.[0];
    const data = element?.videoData ?? element?.audioData;
    if (data) data.autoplay = true;
  }
}

export function readSlideAnimations(root: XmlNode | undefined, shapes: Map<string, SlideElement[]>, ratio = 16 / 9): number {
  const timing = descendants(root, 'p:timing')[0];
  if (!timing) return 0;
  mediaSettings(root, shapes);
  const triggers = new Map<XmlNode, string>();
  for (const sequence of descendants(timing, 'p:seq')) {
    const cTn = child(sequence, 'p:cTn');
    if (cTn?.attrs.nodeType !== 'interactiveSeq') continue;
    const source = descendants(child(cTn, 'p:stCondLst') ?? child(sequence, 'p:nextCondLst'), 'p:spTgt')[0]?.attrs.spid;
    const trigger = source ? shapes.get(source)?.[0]?.id : undefined;
    if (trigger) for (const node of descendants(cTn, 'p:cTn')) triggers.set(node, trigger);
  }
  const effects = descendants(timing, 'p:cTn').filter((cTn) => CATEGORIES[cTn.attrs.presetClass ?? '']);
  const byElement = new Map<string, ElementAnimation[]>();
  let order = 0;
  for (const cTn of effects) {
    const target = descendants(cTn, 'p:spTgt')[0];
    const elements = (target?.attrs.spid ? shapes.get(target.attrs.spid) : undefined) ?? [];
    const category = CATEGORIES[cTn.attrs.presetClass ?? ''];
    const preset: ReturnType<typeof motionPreset> = category === 'motion-path' ? motionPreset(cTn, ratio) : presetFor(cTn);
    if (!preset) continue;
    const triggerElementId = triggers.get(cTn);
    const isParagraph = !!child(target, 'p:txEl');
    const animateText = isParagraph ? 'paragraph' as const : ITERATE_MODES[child(cTn, 'p:iterate')?.attrs.type ?? ''];
    const repeat = cTn.attrs.repeatCount === 'indefinite' ? 'until-end-of-slide' : cTn.attrs.repeatCount ? Math.max(1, Math.round(parseInt(cTn.attrs.repeatCount, 10) / 1000)) : undefined;
    elements.forEach((element, position) => {
      const list = byElement.get(element.id) ?? [];
      const existing = list.find((anim) => anim.category === category && anim.type === preset.type);
      if (existing && isParagraph) {
        existing.animateText = 'paragraph';
        return;
      }
      order += 1;
      list.push({
        id: `anim-${element.id}-${list.length + 1}`,
        type: preset.type,
        category,
        duration: durationOf(cTn),
        delay: delayOf(cTn),
        trigger: position > 0 ? 'with-previous' : TRIGGERS[cTn.attrs.nodeType ?? ''] ?? 'on-click',
        order,
        ...(preset.direction ? { direction: preset.direction } : {}),
        ...(preset.motionPathCoords ? { motionPathCoords: preset.motionPathCoords } : {}),
        ...(triggerElementId ? { triggerElementId } : {}),
        ...(repeat ? { repeat } : {}),
        ...(cTn.attrs.autoRev === '1' ? { autoReverse: true } : {}),
        ...(animateText ? { animateText } : {}),
      });
      byElement.set(element.id, list);
    });
  }
  for (const [id, list] of byElement) {
    const element = [...shapes.values()].flat().find((item) => item.id === id);
    if (element) element.animations = list;
  }
  return order;
}

export function shapeIdOf(node: XmlNode): { id?: string; name?: string } {
  for (const holder of ['p:nvSpPr', 'p:nvPicPr', 'p:nvGraphicFramePr', 'p:nvCxnSpPr', 'p:nvGrpSpPr']) {
    const props = child(child(node, holder), 'p:cNvPr');
    if (props) return { id: props.attrs.id, name: props.attrs.name };
  }
  return {};
}
