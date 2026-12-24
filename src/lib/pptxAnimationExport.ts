import type { AnimationDirection, ElementAnimation, SlideElement } from './slideTypes';
import { buildAnimationPlan, collectSlideAnimations, getAnimationDef, normalizeAnimationType, textUnitDelay, type SlideAnimationEntry, type TextUnitMode } from './slideEffects';

export type AnimatedText = { mode: TextUnitMode; paragraphs: number[]; background: boolean };
export type AnimationTarget = { token: string; animation: ElementAnimation; triggerToken?: string; text?: AnimatedText };

type Tween = [property: string, from: string, to: string];
type EffectBody = { presetId: number; presetClass: 'entr' | 'exit' | 'emph' | 'path'; subtype: number; xml: string; span: number };
type Writer = { id: () => number; target: string };
type TextBuilds = Map<string, { count: number; xml: string[] }>;

const SIDE_BITS: Record<string, number> = { top: 1, right: 2, bottom: 4, left: 8, 'top-left': 9, 'top-right': 3, 'bottom-left': 12, 'bottom-right': 6 };
const STRIP_NAMES: Record<number, string> = { 9: 'upLeft', 3: 'upRight', 12: 'downLeft', 6: 'downRight' };
const WIPE_NAMES: Record<number, string> = { 1: 'up', 2: 'right', 4: 'down', 8: 'left' };
const GROW: Tween[] = [['ppt_w', '0', '#ppt_w'], ['ppt_h', '0', '#ppt_h']];

const sideOf = (direction: AnimationDirection | undefined, fallback: number, allowed: number[]) => {
  const bits = SIDE_BITS[direction ?? ''] ?? fallback;
  return allowed.includes(bits) ? bits : fallback;
};

type Visibility = { presetId: number; subtype: number; filter?: string; tweens?: Tween[] };

const across = (presetId: number, name: string, direction: AnimationDirection | undefined): Visibility =>
  direction === 'vertical' ? { presetId, subtype: 5, filter: `${name}(vertical)` } : { presetId, subtype: 10, filter: `${name}(horizontal)` };

const radial = (presetId: number, name: string, direction: AnimationDirection | undefined, exit: boolean): Visibility => {
  const out = direction ? direction === 'out' : exit;
  return { presetId, subtype: out ? 32 : 16, filter: `${name}(${out ? 'out' : 'in'})` };
};

function flyTweens(bits: number): Tween[] {
  const x = bits & 8 ? '0-#ppt_w/2' : bits & 2 ? '1+#ppt_w/2' : '#ppt_x';
  const y = bits & 1 ? '0-#ppt_h/2' : bits & 4 ? '1+#ppt_h/2' : '#ppt_y';
  return [['ppt_x', x, '#ppt_x'], ['ppt_y', y, '#ppt_y']];
}

function visibilityEffect(base: string, direction: AnimationDirection | undefined, exit: boolean): Visibility {
  switch (base) {
    case 'appear': return { presetId: 1, subtype: 0 };
    case 'fly': {
      const bits = sideOf(direction, 4, Object.values(SIDE_BITS));
      return { presetId: 2, subtype: bits, tweens: flyTweens(bits) };
    }
    case 'blinds': return across(3, 'blinds', direction);
    case 'box': return radial(4, 'box', direction, exit);
    case 'checkerboard': return direction === 'vertical' ? { presetId: 5, subtype: 5, filter: 'checkerboard(down)' } : { presetId: 5, subtype: 10, filter: 'checkerboard(across)' };
    case 'circle': return radial(6, 'circle', direction, exit);
    case 'diamond': return radial(8, 'diamond', direction, exit);
    case 'dissolve': return { presetId: 9, subtype: 0, filter: 'dissolve' };
    case 'peek': {
      const bits = sideOf(direction, 4, [1, 2, 4, 8]);
      const tween: Tween = bits === 1 ? ['ppt_y', '#ppt_y-#ppt_h*1.125000', '#ppt_y'] : bits === 2 ? ['ppt_x', '#ppt_x+#ppt_w*1.125000', '#ppt_x'] : bits === 8 ? ['ppt_x', '#ppt_x-#ppt_w*1.125000', '#ppt_x'] : ['ppt_y', '#ppt_y+#ppt_h*1.125000', '#ppt_y'];
      const entering = { 1: 'down', 2: 'left', 4: 'up', 8: 'right' }[bits];
      return { presetId: 12, subtype: bits, filter: `wipe(${exit ? WIPE_NAMES[bits] : entering})`, tweens: [tween] };
    }
    case 'plus': return radial(13, 'plus', direction, exit);
    case 'random-bars': return across(14, 'randombar', direction);
    case 'split': return direction === 'horizontal' ? { presetId: 16, subtype: 26, filter: 'barn(inHorizontal)' } : direction === 'out' ? { presetId: 16, subtype: 37, filter: 'barn(outVertical)' } : { presetId: 16, subtype: 21, filter: 'barn(inVertical)' };
    case 'stretch': return { presetId: 17, subtype: 10, tweens: [['ppt_w', '0', '#ppt_w'], ['ppt_h', '#ppt_h', '#ppt_h']] };
    case 'strips': {
      const bits = sideOf(direction, 12, [3, 6, 9, 12]);
      return { presetId: 18, subtype: bits, filter: `strips(${STRIP_NAMES[bits]})` };
    }
    case 'wedge': return { presetId: 20, subtype: 0, filter: 'wedge' };
    case 'wheel': return { presetId: 21, subtype: 1, filter: 'wheel(1)' };
    case 'wipe': {
      const bits = sideOf(direction, 4, [1, 2, 4, 8]);
      return { presetId: 22, subtype: bits, filter: `wipe(${WIPE_NAMES[bits]})` };
    }
    case 'zoom': return { presetId: 23, subtype: exit ? 32 : 16, tweens: GROW };
    case 'credits': return { presetId: 28, subtype: 0, tweens: [['ppt_x', '#ppt_x', '#ppt_x'], ['ppt_y', '#ppt_y+1', '#ppt_y']] };
    case 'grow-turn': return { presetId: 31, subtype: 0, filter: 'fade', tweens: [...GROW, ['style.rotation', '90', '0']] };
    case 'rise-up': return { presetId: 37, subtype: 0, filter: 'fade', tweens: [['ppt_x', '#ppt_x', '#ppt_x'], ['ppt_y', '#ppt_y+1', '#ppt_y']] };
    case 'float': return direction === 'top'
      ? { presetId: 47, subtype: 0, filter: 'fade', tweens: [['ppt_x', '#ppt_x', '#ppt_x'], ['ppt_y', '#ppt_y-.1', '#ppt_y']] }
      : { presetId: 42, subtype: 0, filter: 'fade', tweens: [['ppt_x', '#ppt_x', '#ppt_x'], ['ppt_y', '#ppt_y+.1', '#ppt_y']] };
    case 'spinner': return { presetId: 49, subtype: 0, filter: 'fade', tweens: [...GROW, ['style.rotation', '360', '0']] };
    case 'compress': return { presetId: 50, subtype: 0, filter: 'fade', tweens: [['ppt_w', '#ppt_w+.3', '#ppt_w'], ['ppt_h', '#ppt_h', '#ppt_h']] };
    case 'basic-zoom': return { presetId: 53, subtype: exit ? 32 : 16, filter: 'fade', tweens: GROW };
    case 'expand': return { presetId: 55, subtype: 0, filter: 'fade', tweens: [['ppt_w', '#ppt_w*0.70', '#ppt_w'], ['ppt_h', '#ppt_h', '#ppt_h']] };
    default: return { presetId: 10, subtype: 0, filter: 'fade' };
  }
}

const behaviour = (writer: Writer, timing: string, attributes: string[], extra = '', delay?: number) =>
  `<p:cBhvr${extra}><p:cTn id="${writer.id()}" ${timing}${delay === undefined ? '/>' : `><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst></p:cTn>`}<p:tgtEl>${writer.target}</p:tgtEl>${attributes.length ? `<p:attrNameLst>${attributes.map((name) => `<p:attrName>${name}</p:attrName>`).join('')}</p:attrNameLst>` : ''}</p:cBhvr>`;

const setValue = (writer: Writer, attribute: string, value: string, timing: string, extra = '', delay?: number) =>
  `<p:set>${behaviour(writer, timing, [attribute], extra, delay)}<p:to>${value.startsWith('<') ? `<p:clrVal>${value}</p:clrVal>` : `<p:strVal val="${value}"/>`}</p:to></p:set>`;

const tweenXml = (writer: Writer, [property, from, to]: Tween, duration: number, exit: boolean) => {
  const [start, end] = exit ? [to, from] : [from, to];
  return `<p:anim calcmode="lin" valueType="num">${behaviour(writer, `dur="${duration}"${exit ? '' : ' fill="hold"'}`, [property], ' additive="base"')}<p:tavLst><p:tav tm="0"><p:val><p:strVal val="${start}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${end}"/></p:val></p:tav></p:tavLst></p:anim>`;
};

const ACCENT = '<a:schemeClr val="accent2"/>';
const CHILD_STYLE = ' override="childStyle"';

const recolour = (writer: Writer, attribute: string, timing: string) =>
  `<p:animClr clrSpc="rgb" dir="cw">${behaviour(writer, timing, [attribute], attribute === 'style.color' ? CHILD_STYLE : '')}<p:to>${ACCENT}</p:to></p:animClr>`;

function shiftColours(writer: Writer, hsl: string, timing: string) {
  const change = (attribute: string) => `<p:animClr clrSpc="hsl" dir="cw">${behaviour(writer, timing, [attribute], attribute === 'style.color' ? CHILD_STYLE : '')}<p:by><p:hsl ${hsl}/></p:by></p:animClr>`;
  return ['style.color', 'fillcolor', 'stroke.color'].map(change).join('') + setValue(writer, 'fill.type', 'solid', timing);
}

const scaleBy = (writer: Writer, percent: number, timing: string, delay?: number) =>
  `<p:animScale>${behaviour(writer, timing, [], '', delay)}<p:by x="${percent * 1000}" y="${percent * 1000}"/></p:animScale>`;
const rotateBy = (writer: Writer, degrees: number, timing: string, delay?: number) =>
  `<p:animRot by="${degrees * 60000}">${behaviour(writer, timing, ['r'], '', delay)}</p:animRot>`;

const HSL_SHIFTS: Record<string, [number, string]> = {
  'complementary-color': [21, 'h="7200000" s="0" l="0"'],
  'complementary-color-2': [22, 'h="-7200000" s="0" l="0"'],
  'contrasting-color': [23, 'h="10842353" s="0" l="0"'],
  darken: [24, 'h="0" s="-12549" l="-25098"'],
  desaturate: [25, 'h="0" s="-70588" l="0"'],
  lighten: [30, 'h="0" s="12549" l="25098"'],
};

function emphasisEffect(writer: Writer, type: string, direction: AnimationDirection | undefined, duration: number): Omit<EffectBody, 'presetClass' | 'span'> {
  const hold = `dur="${duration}" fill="hold"`;
  const half = `dur="${Math.max(1, Math.round(duration / 2))}" autoRev="1" fill="hold"`;
  const shift = HSL_SHIFTS[type];
  if (shift) return { presetId: shift[0], subtype: 0, xml: shiftColours(writer, shift[1], hold) };
  switch (type) {
    case 'fill-color': return { presetId: 1, subtype: 2, xml: recolour(writer, 'fillcolor', hold) + setValue(writer, 'fill.type', 'solid', hold) + setValue(writer, 'fill.on', 'true', hold) };
    case 'font-color': return { presetId: 3, subtype: 2, xml: recolour(writer, 'style.color', hold) };
    case 'grow-shrink': return { presetId: 6, subtype: 0, xml: scaleBy(writer, 150, hold) };
    case 'line-color': return { presetId: 7, subtype: 2, xml: recolour(writer, 'stroke.color', hold) + setValue(writer, 'stroke.on', 'true', hold) };
    case 'spin': return { presetId: 8, subtype: 0, xml: rotateBy(writer, direction === 'left' ? -360 : 360, hold) };
    case 'transparency': return { presetId: 9, subtype: 0, xml: `${setValue(writer, 'style.opacity', '0.5', 'dur="indefinite"')}<p:animEffect filter="image" prLst="opacity: 0.5">${behaviour(writer, 'dur="indefinite"', [], ' rctx="IE"')}</p:animEffect>` };
    case 'bold-flash':
      return { presetId: 10, subtype: 0, xml: `<p:anim calcmode="discrete" valueType="str">${behaviour(writer, hold, ['style.fontWeight'], CHILD_STYLE)}<p:tavLst>${[[0, 'normal'], [50000, 'bold'], [60000, 'normal'], [100000, 'normal']].map(([tm, val]) => `<p:tav tm="${tm}"><p:val><p:strVal val="${val}"/></p:val></p:tav>`).join('')}</p:tavLst></p:anim>` };
    case 'bold-reveal': return { presetId: 15, subtype: 0, xml: setValue(writer, 'style.fontWeight', 'bold', 'dur="indefinite"', CHILD_STYLE) };
    case 'brush-color': return { presetId: 16, subtype: 0, xml: setValue(writer, 'style.color', ACCENT, hold, CHILD_STYLE) + setValue(writer, 'fillcolor', ACCENT, hold) + setValue(writer, 'fill.type', 'solid', hold) };
    case 'underline': return { presetId: 18, subtype: 0, xml: setValue(writer, 'style.textDecorationUnderline', 'true', hold, CHILD_STYLE) };
    case 'object-color': return { presetId: 19, subtype: 0, xml: recolour(writer, 'style.color', hold) + recolour(writer, 'fillcolor', hold) + setValue(writer, 'fill.type', 'solid', hold) + setValue(writer, 'fill.on', 'true', hold) };
    case 'color-pulse': return { presetId: 27, subtype: 0, xml: recolour(writer, 'style.color', half) + recolour(writer, 'fillcolor', half) + setValue(writer, 'fill.type', 'solid', half) + setValue(writer, 'fill.on', 'true', half) };
    case 'grow-with-color':
      return { presetId: 28, subtype: 0, xml: `${recolour(writer, 'style.color', hold)}${recolour(writer, 'fillcolor', hold)}${setValue(writer, 'fill.type', 'solid', hold)}<p:anim to="1.5" calcmode="lin" valueType="num">${behaviour(writer, hold, ['style.fontSize'], CHILD_STYLE)}</p:anim>` };
    case 'teeter': {
      const part = Math.max(1, Math.round(duration / 5));
      return { presetId: 32, subtype: 0, xml: [2, -4, 4, -4, 2].map((degrees, index) => rotateBy(writer, degrees, `dur="${part}" fill="hold"`, index * part)).join('') };
    }
    case 'blink':
      return { presetId: 35, subtype: 0, xml: `<p:anim calcmode="discrete" valueType="str">${behaviour(writer, hold, ['style.visibility'])}<p:tavLst>${[[0, 'hidden'], [50000, 'visible']].map(([tm, val]) => `<p:tav tm="${tm}"><p:val><p:strVal val="${val}"/></p:val></p:tav>`).join('')}</p:tavLst></p:anim>` };
    default:
      return { presetId: 26, subtype: 0, xml: `<p:animEffect transition="out" filter="fade">${behaviour(writer, `dur="${duration}" tmFilter="0, 0; .2, .5; .8, .5; 1, 0"`, [])}</p:animEffect>${scaleBy(writer, 105, half)}` };
  }
}

const PATH_SPACE = 100000;

export function motionPathValue(animation: Pick<ElementAnimation, 'type' | 'direction' | 'motionPathCoords'>, slideRatio = 16 / 9): string | undefined {
  const plan = buildAnimationPlan(animation, { slideW: PATH_SPACE * slideRatio, slideH: PATH_SPACE, x: 0, y: 0, w: 0, h: 0 });
  const points = (plan?.frames ?? []).flatMap((frame) => {
    const match = /^(-?[\d.]+)px (-?[\d.]+)px$/.exec(String(frame.translate ?? ''));
    return match ? [[Number(match[1]) / (PATH_SPACE * slideRatio), Number(match[2]) / PATH_SPACE]] : [];
  });
  if (points.length < 2) return undefined;
  const at = ([x, y]: number[]) => `${Number(x.toFixed(5))} ${Number(y.toFixed(5))}`;
  return `M ${at(points[0])} ${points.slice(1).map((point) => `L ${at(point)}`).join(' ')} E`;
}

export const MOTION_PRESETS: Record<string, number> = {
  'path-circle': 1, 'path-right-triangle': 2, 'path-diamond': 3, 'path-hexagon': 4, 'path-star-5': 5, 'path-crescent-moon': 6, 'path-square': 7, 'path-trapezoid': 8,
  'path-heart': 9, 'path-octagon': 10, 'path-star-6': 11, 'path-football': 12, 'path-triangle': 13, 'path-parallelogram': 14, 'path-pentagon': 15, 'path-star-4': 16, 'path-star-8': 17,
  'path-line-left': 35, 'path-line-down': 42, 'path-line-right': 63, 'path-line-up': 64,
};

function effectBody(writer: Writer, animation: ElementAnimation, duration: number, ratio: number): EffectBody {
  const type = normalizeAnimationType(animation.type);
  const direction = animation.direction ?? (animation.type === 'fly-in-left' ? 'left' : (getAnimationDef(type)?.direction as AnimationDirection | undefined));
  if (animation.category === 'motion-path') {
    const path = motionPathValue(animation, ratio) ?? 'M 0 0 L 0.2 0 E';
    return {
      presetId: MOTION_PRESETS[type] ?? 0,
      presetClass: 'path',
      subtype: 0,
      xml: `<p:animMotion origin="layout" path="${path}" pathEditMode="relative" ptsTypes="">${behaviour(writer, `dur="${duration}" fill="hold"`, ['ppt_x', 'ppt_y'])}</p:animMotion>`,
      span: duration,
    };
  }
  if (animation.category === 'emphasis') return { ...emphasisEffect(writer, type, direction, duration), presetClass: 'emph', span: duration };
  const exit = animation.category === 'exit';
  const base = type === 'disappear' ? 'appear' : type === 'shrink-turn' ? 'grow-turn' : type.replace(/-(in|out)$/, '');
  const effect = visibilityEffect(base, direction, exit);
  const instant = effect.presetId === 1;
  const tweens = (effect.tweens ?? []).map((tween) => tweenXml(writer, tween, duration, exit)).join('');
  const filter = effect.filter ? `<p:animEffect transition="${exit ? 'out' : 'in'}" filter="${effect.filter}">${behaviour(writer, `dur="${duration}"`, [])}</p:animEffect>` : '';
  const visibility = setValue(writer, 'style.visibility', exit ? 'hidden' : 'visible', 'dur="1" fill="hold"', '', exit && !instant ? Math.max(0, duration - 1) : 0);
  return { presetId: effect.presetId, presetClass: exit ? 'exit' : 'entr', subtype: effect.subtype, xml: exit ? tweens + filter + visibility : visibility + tweens + filter, span: instant ? 1 : duration };
}

type Step = { start: number; effects: string[]; end: number };
type Group = { auto: boolean; steps: Step[] };

const repeatAttributes = (animation: ElementAnimation) => {
  const repeat = animation.repeat;
  const count = repeat === 'until-end-of-slide' || repeat === 'until-next-click' ? 'indefinite' : typeof repeat === 'number' && repeat > 1 ? String(Math.round(repeat * 1000)) : '';
  return `${count ? ` repeatCount="${count}"` : ''}${animation.autoReverse ? ' autoRev="1"' : ''}`;
};

const ITERATE: Partial<Record<TextUnitMode, string>> = { word: 'wd', letter: 'lt' };

function buildGroup(builds: TextBuilds, spid: number, text: AnimatedText): string {
  const key = String(spid);
  const entry = builds.get(key) ?? { count: 0, xml: [] };
  const group = entry.count;
  entry.count += 1;
  entry.xml.push(`<p:bldP spid="${spid}" grpId="${group}"${text.mode === 'paragraph' ? ' build="p"' : ''}${text.background ? ' animBg="1"' : ''}/>`);
  builds.set(key, entry);
  return ` grpId="${group}"`;
}

function groupEffects(targets: AnimationTarget[], idsByToken: Map<string, number[]>, id: () => number, ratio: number, forceClick: boolean, builds: TextBuilds): Group[] {
  const groups: Group[] = [];
  targets.forEach(({ token, animation, text }, index) => {
    const trigger = forceClick && index === 0 ? 'on-click' : forceClick && animation.trigger !== 'after-previous' ? 'with-previous' : animation.trigger ?? 'on-click';
    const delay = Math.max(0, Math.round((animation.delay ?? 0) * 1000));
    const duration = Math.max(1, Math.round((animation.duration || 0.5) * 1000));
    let group = groups[groups.length - 1];
    if (!group || trigger === 'on-click') {
      group = { auto: trigger !== 'on-click', steps: [] };
      groups.push(group);
    }
    let step = group.steps[group.steps.length - 1];
    if (!step || trigger === 'after-previous') {
      step = { start: step ? step.end : 0, effects: [], end: step ? step.end : 0 };
      group.steps.push(step);
    }
    const nodeType = trigger === 'on-click' ? 'clickEffect' : trigger === 'after-previous' ? 'afterEffect' : 'withEffect';
    idsByToken.get(token)!.forEach((spid, position) => {
      const group = text ? buildGroup(builds, spid, text) : '';
      const iterate = text && ITERATE[text.mode] ? `<p:iterate type="${ITERATE[text.mode]}"><p:tmPct val="10000"/></p:iterate>` : '';
      const whole = `<p:spTgt spid="${spid}"/>`;
      const paragraphs = text?.mode === 'paragraph' ? text.paragraphs.map((line) => `<p:spTgt spid="${spid}"><p:txEl><p:pRg st="${line}" end="${line}"/></p:txEl></p:spTgt>`) : [];
      const wanted = paragraphs.length ? [...(text!.background ? [`<p:spTgt spid="${spid}"><p:bg/></p:spTgt>`] : []), ...paragraphs] : [whole];
      const pause = text ? Math.round(textUnitDelay(animation, text.mode) * 1000) : 0;
      wanted.forEach((target, unit) => {
        const body = effectBody({ id, target }, animation, duration, ratio);
        const kind = position === 0 && unit === 0 ? nodeType : 'withEffect';
        const wait = delay + Math.max(0, unit - (paragraphs.length && text!.background ? 1 : 0)) * pause;
        step.effects.push(`<p:par><p:cTn id="${id()}" presetID="${body.presetId}" presetClass="${body.presetClass}" presetSubtype="${body.subtype}"${repeatAttributes(animation)} fill="hold"${group} nodeType="${kind}"><p:stCondLst><p:cond delay="${wait}"/></p:stCondLst>${iterate}<p:childTnLst>${body.xml}</p:childTnLst></p:cTn></p:par>`);
        const times = (typeof animation.repeat === 'number' && animation.repeat > 0 ? animation.repeat : 1) * (animation.autoReverse ? 2 : 1);
        step.end = Math.max(step.end, step.start + wait + Math.round(body.span * times));
      });
    });
  });
  return groups;
}

const groupsXml = (groups: Group[], id: () => number, interactive: boolean) =>
  groups
    .map((group) => {
      const steps = group.steps.map((step) => `<p:par><p:cTn id="${id()}" fill="hold"><p:stCondLst><p:cond delay="${step.start}"/></p:stCondLst><p:childTnLst>${step.effects.join('')}</p:childTnLst></p:cTn></p:par>`).join('');
      const start = interactive ? '<p:cond delay="0"/>' : group.auto ? '<p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>' : '<p:cond delay="indefinite"/>';
      return `<p:par><p:cTn id="${id()}" fill="hold"><p:stCondLst>${start}</p:stCondLst><p:childTnLst>${steps}</p:childTnLst></p:cTn></p:par>`;
    })
    .join('');

export type MediaTiming = { kind: 'video' | 'audio'; spid: number; autoplay?: boolean; loop?: boolean; hidden?: boolean; acrossSlides?: boolean; volume?: number };

const DEFAULT_MEDIA_VOLUME = 0.8;

export function mediaTiming(element: SlideElement, spid: number): MediaTiming | undefined {
  const { videoData: video, audioData: audio } = element;
  const base: MediaTiming | undefined = element.type === 'video' && video
    ? { kind: 'video', spid, autoplay: video.autoplay, loop: video.loop }
    : element.type === 'audio' && audio ? { kind: 'audio', spid, autoplay: audio.autoplay, loop: audio.loop, hidden: audio.hideDuringShow, acrossSlides: audio.playAcrossSlides, volume: audio.volume } : undefined;
  return base && (base.autoplay || base.loop || base.hidden || base.acrossSlides || base.volume !== undefined) ? base : undefined;
}

function mediaNodeXml(media: MediaTiming, id: () => number): string {
  const volume = Math.round(Math.max(0, Math.min(1, Number(media.volume ?? DEFAULT_MEDIA_VOLUME) || 0)) * 100000);
  const stop = media.kind === 'audio' ? '<p:endCondLst><p:cond evt="onStopAudio" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:endCondLst>' : '';
  return `<p:${media.kind}><p:cMediaNode vol="${volume}"${media.acrossSlides ? ' numSld="999"' : ''}${media.hidden ? ' showWhenStopped="0"' : ''}><p:cTn id="${id()}"${media.loop ? ' repeatCount="indefinite"' : ''} fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst>${stop}</p:cTn><p:tgtEl><p:spTgt spid="${media.spid}"/></p:tgtEl></p:cMediaNode></p:${media.kind}>`;
}

function autoplayXml(media: MediaTiming[], id: () => number): string {
  if (!media.length) return '';
  const calls = media.map((item, index) => `<p:par><p:cTn id="${id()}" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="${index ? 'withEffect' : 'afterEffect'}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="${id()}" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="${item.spid}"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>`).join('');
  return `<p:par><p:cTn id="${id()}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst><p:par><p:cTn id="${id()}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${calls}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
}

export function animationTimingXml(targets: AnimationTarget[], idsByToken: Map<string, number[]>, ratio = 16 / 9, media: MediaTiming[] = []): string {
  const usable = targets.filter((target) => idsByToken.get(target.token)?.length);
  if (!usable.length && !media.length) return '';
  const builds: TextBuilds = new Map();
  let counter = 2;
  const id = () => ++counter;
  const triggerOf = (target: AnimationTarget) => (target.triggerToken ? idsByToken.get(target.triggerToken)?.[0] : undefined);
  const main = usable.filter((target) => triggerOf(target) === undefined);
  const triggered = new Map<number, AnimationTarget[]>();
  for (const target of usable) {
    const spid = triggerOf(target);
    if (spid !== undefined) triggered.set(spid, [...(triggered.get(spid) ?? []), target]);
  }
  const slideEvent = (tag: string, evt: string) => `<p:${tag}><p:cond evt="${evt}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:${tag}>`;
  const autoplay = autoplayXml(media.filter((item) => item.autoplay), id);
  const mediaXml = media.map((item) => mediaNodeXml(item, id)).join('');
  const mainXml = main.length || autoplay
    ? `<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${autoplay}${groupsXml(groupEffects(main, idsByToken, id, ratio, false, builds), id, false)}</p:childTnLst></p:cTn>${slideEvent('prevCondLst', 'onPrev')}${slideEvent('nextCondLst', 'onNext')}</p:seq>`
    : '';
  const interactiveXml = [...triggered].map(([spid, items]) => {
    const click = `<p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cond>`;
    return `<p:seq concurrent="1" nextAc="seek"><p:cTn id="${id()}" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst>${click}</p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>${groupsXml(groupEffects(items, idsByToken, id, ratio, true, builds), id, true)}</p:childTnLst></p:cTn><p:nextCondLst>${click}</p:nextCondLst></p:seq>`;
  }).join('');
  const buildList = [...builds.values()].flatMap((entry) => entry.xml).join('');
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>${mainXml}${interactiveXml}${mediaXml}</p:childTnLst></p:cTn></p:par></p:tnLst>${buildList ? `<p:bldLst>${buildList}</p:bldLst>` : ''}</p:timing>`;
}

export function animatedText(element: SlideElement, animation: ElementAnimation): AnimatedText | undefined {
  const mode = animation.animateText;
  if (!mode || mode === 'all' || animation.category === 'motion-path' || (element.type !== 'text' && element.type !== 'shape') || !element.text?.trim()) return undefined;
  const paragraphs = element.text.split('\n').flatMap((line, index) => (line.trim() ? [index] : []));
  return { mode, paragraphs, background: element.type === 'shape' };
}

export function slideAnimationTargets(elements: SlideElement[], tokenOf: (element: SlideElement) => string): AnimationTarget[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  return collectSlideAnimations(elements).map(({ element, anim }: SlideAnimationEntry) => {
    const trigger = anim.triggerElementId ? byId.get(anim.triggerElementId) : undefined;
    const text = animatedText(element, anim);
    return { token: tokenOf(element), animation: anim, ...(text ? { text } : {}), ...(trigger ? { triggerToken: tokenOf(trigger) } : {}) };
  });
}
