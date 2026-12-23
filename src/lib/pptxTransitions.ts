import { type XmlNode } from './miniXml';
import type { SlideTransition, TransitionDirection, TransitionType } from './slideTypes';

const DIRECTION_CODES: Record<string, string> = {
  'from-right': 'l',
  'from-left': 'r',
  'from-bottom': 'u',
  'from-top': 'd',
  horizontal: 'horz',
  vertical: 'vert',
  in: 'in',
  out: 'out',
};

const DIRECTIONS: Record<string, TransitionDirection> = Object.fromEntries(
  Object.entries(DIRECTION_CODES).map(([direction, code]) => [code, direction as TransitionDirection])
);

type Writer = (code: string | undefined) => string;

const pick = (code: string | undefined, allowed: string, fallback: string) => (code && allowed.split(' ').includes(code) ? code : fallback);
const SIDES = 'l r u d';
const AXES = 'horz vert';
const FACES = 'in out';

const BASIC: Record<string, Writer> = {
  fade: () => '<p:fade/>',
  cut: () => '<p:cut/>',
  push: (code) => `<p:push dir="${pick(code, SIDES, 'u')}"/>`,
  wipe: (code) => `<p:wipe dir="${pick(code, SIDES, 'l')}"/>`,
  cover: (code) => `<p:cover dir="${pick(code, SIDES, 'l')}"/>`,
  uncover: (code) => `<p:pull dir="${pick(code, SIDES, 'l')}"/>`,
  split: (code) => `<p:split orient="${pick(code, AXES, 'vert')}" dir="${code === 'in' ? 'in' : 'out'}"/>`,
  'random-bars': (code) => `<p:randomBar dir="${pick(code, AXES, 'vert')}"/>`,
  dissolve: () => '<p:dissolve/>',
  checkerboard: (code) => `<p:checker dir="${pick(code, AXES, 'horz')}"/>`,
  blinds: (code) => `<p:blinds dir="${pick(code, AXES, 'vert')}"/>`,
  clock: () => '<p:wheel spokes="1"/>',
  zoom: (code) => `<p:zoom dir="${pick(code, FACES, 'in')}"/>`,
  shape: () => '<p:circle/>',
  comb: (code) => `<p:comb dir="${pick(code, AXES, 'horz')}"/>`,
  random: () => '<p:random/>',
};

const EXTENDED: Record<string, Writer> = {
  vortex: (code) => `<p14:vortex dir="${pick(code, SIDES, 'r')}"/>`,
  switch: (code) => `<p14:switch dir="${pick(code, 'l r', 'r')}"/>`,
  flip: (code) => `<p14:flip dir="${pick(code, 'l r', 'r')}"/>`,
  ripple: () => '<p14:ripple/>',
  honeycomb: () => '<p14:honeycomb/>',
  cube: (code) => `<p14:prism dir="${pick(code, SIDES, 'l')}"/>`,
  rotate: (code) => `<p14:prism dir="${pick(code, SIDES, 'l')}" isContent="1"/>`,
  box: (code) => `<p14:prism dir="${pick(code, SIDES, 'l')}" isInverted="1"/>`,
  orbit: (code) => `<p14:prism dir="${pick(code, SIDES, 'l')}" isContent="1" isInverted="1"/>`,
  doors: (code) => `<p14:doors dir="${pick(code, AXES, 'vert')}"/>`,
  window: (code) => `<p14:window dir="${pick(code, AXES, 'horz')}"/>`,
  ferris: (code) => `<p14:ferris dir="${pick(code, 'l r', 'l')}"/>`,
  gallery: (code) => `<p14:gallery dir="${pick(code, 'l r', 'l')}"/>`,
  carousel: (code) => `<p14:gallery dir="${pick(code, 'l r', 'l')}"/>`,
  conveyor: (code) => `<p14:conveyor dir="${pick(code, 'l r', 'l')}"/>`,
  pan: (code) => `<p14:pan dir="${pick(code, SIDES, 'u')}"/>`,
  glitter: (code) => `<p14:glitter pattern="hexagon" dir="${pick(code, SIDES, 'l')}"/>`,
  'fly-through': (code) => `<p14:flythrough dir="${pick(code, FACES, 'in')}"/>`,
  flash: () => '<p14:flash/>',
  shred: (code) => `<p14:shred pattern="strip" dir="${pick(code, FACES, 'in')}"/>`,
  reveal: (code) => `<p14:reveal dir="${pick(code, 'l r', 'l')}"/>`,
};

const PRESETS: Record<string, string> = {
  'fall-over': 'fallOver',
  drape: 'drape',
  curtains: 'curtains',
  wind: 'wind',
  prestige: 'prestige',
  fracture: 'fracture',
  crush: 'crush',
  'peel-off': 'peelOff',
  'page-curl': 'pageCurlDouble',
  airplane: 'airplane',
  origami: 'origami',
};
const MIRRORED_FROM_LEFT = new Set(['wind', 'airplane', 'origami']);

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
const P15 = 'http://schemas.microsoft.com/office/powerpoint/2012/main';
const P159 = 'http://schemas.microsoft.com/office/powerpoint/2015/09/main';
const PLAIN_SECONDS = 0.5;

function alternate(namespace: string, prefix: string, attrs: string, duration: number, effect: string, fallback: string) {
  const ms = Math.max(0, Math.round(duration * 1000));
  const p14 = prefix === 'p14' ? '' : ` xmlns:p14="${P14}"`;
  return `<mc:AlternateContent xmlns:mc="${MC}"><mc:Choice xmlns:${prefix}="${namespace}" Requires="${prefix}"><p:transition ${attrs} p14:dur="${ms}"${p14}>${effect}</p:transition></mc:Choice><mc:Fallback><p:transition ${attrs}>${fallback}</p:transition></mc:Fallback></mc:AlternateContent>`;
}

export function transitionXml(transition: SlideTransition | undefined): string {
  const advance = transition && [
    transition.advanceOnClick === false ? 'advClick="0"' : '',
    transition.advanceAfterSeconds ? `advTm="${Math.round(transition.advanceAfterSeconds * 1000)}"` : '',
  ].filter(Boolean).join(' ');
  if (!transition) return '';
  if (transition.type === 'none') return advance ? `<p:transition ${advance}/>` : '';
  const duration = Number.isFinite(transition.duration) ? transition.duration : PLAIN_SECONDS;
  const attrs = [`spd="${duration >= 1 ? 'slow' : duration >= 0.7 ? 'med' : 'fast'}"`, advance].filter(Boolean).join(' ');
  const code = DIRECTION_CODES[transition.direction ?? ''];
  if (transition.type === 'morph') {
    const option = transition.morphMode === 'words' ? 'byWord' : transition.morphMode === 'characters' ? 'byChar' : 'byObject';
    return alternate(P159, 'p159', attrs, duration, `<p159:morph option="${option}"/>`, '<p:fade/>');
  }
  const preset = PRESETS[transition.type];
  if (preset) {
    const inverted = MIRRORED_FROM_LEFT.has(preset) ? code === 'r' : code === 'l';
    return alternate(P15, 'p15', attrs, duration, `<p15:prstTrans prst="${preset}"${inverted ? ' invX="1"' : ''}/>`, '<p:fade/>');
  }
  const extended = EXTENDED[transition.type];
  if (extended) return alternate(P14, 'p14', attrs, duration, extended(code), '<p:fade/>');
  const written = (BASIC[transition.type] ?? BASIC.fade)(code);
  const basic = transition.throughBlack ? written.replace(/^<p:(fade|cut)\/>$/, '<p:$1 thruBlk="1"/>') : written;
  return duration === PLAIN_SECONDS ? `<p:transition ${attrs}>${basic}</p:transition>` : alternate(P14, 'p14', attrs, duration, basic, basic);
}

const NAMES: Record<string, TransitionType> = {
  fade: 'fade', push: 'push', wipe: 'wipe', split: 'split', cut: 'cut', cover: 'cover', pull: 'uncover', randomBar: 'random-bars', dissolve: 'dissolve',
  checker: 'checkerboard', blinds: 'blinds', wheel: 'clock', wheelReverse: 'clock', zoom: 'zoom', circle: 'shape', diamond: 'shape', plus: 'shape', wedge: 'shape',
  newsflash: 'zoom', strips: 'wipe', comb: 'comb', random: 'random', vortex: 'vortex', switch: 'switch', flip: 'flip', ripple: 'ripple', honeycomb: 'honeycomb',
  doors: 'doors', window: 'window', ferris: 'ferris', gallery: 'gallery', conveyor: 'conveyor', pan: 'pan', glitter: 'glitter', warp: 'zoom', flythrough: 'fly-through',
  flash: 'flash', shred: 'shred', reveal: 'reveal', morph: 'morph', fallOver: 'fall-over', drape: 'drape', curtains: 'curtains', wind: 'wind', prestige: 'prestige',
  fracture: 'fracture', crush: 'crush', peelOff: 'peel-off', pageCurlDouble: 'page-curl', pageCurlSingle: 'page-curl', airplane: 'airplane', origami: 'origami',
};

const DEFAULT_CODES: Record<string, string> = {
  push: 'l', wipe: 'l', cover: 'l', pull: 'l', pan: 'l', prism: 'l', vortex: 'l', glitter: 'l', reveal: 'l', ferris: 'l', gallery: 'l', conveyor: 'l', switch: 'l', flip: 'l',
  blinds: 'horz', checker: 'horz', comb: 'horz', randomBar: 'horz', doors: 'horz', window: 'horz', zoom: 'out', warp: 'out', flythrough: 'in', shred: 'in',
};

const enabled = (value: string | undefined) => value === '1' || value === 'true';

export function readTransitionEffect(node: XmlNode): Pick<SlideTransition, 'type' | 'direction' | 'morphMode' | 'throughBlack'> {
  const effect = node.children.find((item) => !/(extLst|sndAc)$/.test(item.name));
  if (!effect) return { type: 'none' };
  const name = effect.name.slice(effect.name.indexOf(':') + 1);
  if (name === 'morph') return { type: 'morph', morphMode: effect.attrs.option === 'byWord' ? 'words' : effect.attrs.option === 'byChar' ? 'characters' : 'objects' };
  if (name === 'prstTrans') {
    const preset = effect.attrs.prst ?? '';
    const inverted = enabled(effect.attrs.invX);
    const direction = inverted ? DIRECTIONS[MIRRORED_FROM_LEFT.has(preset) ? 'r' : 'l'] : undefined;
    return { type: NAMES[preset] ?? 'fade', ...(direction ? { direction } : {}) };
  }
  const prism: TransitionType = enabled(effect.attrs.isContent) ? (enabled(effect.attrs.isInverted) ? 'orbit' : 'rotate') : enabled(effect.attrs.isInverted) ? 'box' : 'cube';
  const type = name === 'prism' ? prism : NAMES[name] ?? 'fade';
  const code = name === 'split' ? (effect.attrs.dir === 'in' ? 'in' : effect.attrs.orient ?? 'horz') : effect.attrs.dir ?? DEFAULT_CODES[name];
  const direction = DIRECTIONS[code ?? ''] ?? DIRECTIONS[code === 'lu' || code === 'ld' ? 'l' : code === 'ru' || code === 'rd' ? 'r' : ''];
  if (enabled(effect.attrs.thruBlk)) return { type, throughBlack: true };
  return { type, ...(direction && !['ripple', 'fade', 'cut'].includes(name) ? { direction } : {}) };
}

