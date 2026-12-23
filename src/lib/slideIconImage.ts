import type { ReactElement } from 'react';
import { slideIcon } from '../editors/slide/slideIconLibrary';
import type { SlideElement } from './slideTypes';

type IconNode = [string, Record<string, string>][];
type IconRenderer = { render?: (props: object, ref: null) => ReactElement<{ iconNode?: IconNode; icon?: { node?: IconNode } }> };

const ICON_PIXELS = 512;

function iconNodes(name: string | undefined): IconNode {
  const props = (slideIcon(name) as unknown as IconRenderer).render?.({}, null)?.props;
  return props?.iconNode ?? props?.icon?.node ?? [];
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export function iconSvg(el: Pick<SlideElement, 'iconName' | 'fill' | 'color' | 'strokeWidth'>): string | null {
  const nodes = iconNodes(el.iconName);
  if (!nodes.length) return null;
  const width = el.strokeWidth ? Math.max(0.5, el.strokeWidth) : 1.75;
  const body = nodes
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([name]) => name !== 'key').map(([name, value]) => `${name}="${escapeAttribute(String(value))}"`).join(' ')}/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_PIXELS}" height="${ICON_PIXELS}" viewBox="0 0 24 24" fill="none" stroke="${escapeAttribute(el.fill || el.color || '#1E293B')}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

export function iconDataUrl(el: Pick<SlideElement, 'iconName' | 'fill' | 'color' | 'strokeWidth'>): string | null {
  const svg = iconSvg(el);
  return svg ? `data:image/svg+xml;base64,${btoa(svg)}` : null;
}
