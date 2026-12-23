import { Fragment, type CSSProperties } from 'react';
import type { SlideElement } from '../../lib/slideTypes';
import { getShapeDef, isFilledPath, shapeDrawing, shapeMaskUrl, TONE_OVERLAYS, type ShapeDef } from '../../lib/slideShapes';

const DEFAULT_FILL = '#0284C7';
const DETAIL_SHADE = 'rgba(15, 23, 42, 0.35)';

function isVisibleColor(color: string | undefined): color is string {
  return Boolean(color) && color !== 'transparent' && color !== 'none';
}

function dashArray(borderStyle: SlideElement['borderStyle'], width: number): string | undefined {
  if (borderStyle === 'dashed') return `${width * 4},${width * 2.5}`;
  if (borderStyle === 'dotted') return `${width},${width * 1.6}`;
  return undefined;
}

function flipTransform(el: SlideElement): string | undefined {
  return el.flipH || el.flipV ? `scale(${el.flipH ? -1 : 1}, ${el.flipV ? -1 : 1})` : undefined;
}

function LineShape({ el, def }: { el: SlideElement; def: ShapeDef }) {
  const color = isVisibleColor(el.stroke) ? el.stroke : el.fill || DEFAULT_FILL;
  const width = Math.max(1, el.strokeWidth || 2);
  const head = Math.max(8, width * 3.2);
  const headStyle = (side: 'left' | 'right'): CSSProperties => ({
    width: 0,
    height: 0,
    flex: 'none',
    borderTop: `${head / 2}px solid transparent`,
    borderBottom: `${head / 2}px solid transparent`,
    ...(side === 'left' ? { borderRight: `${head}px solid ${color}` } : { borderLeft: `${head}px solid ${color}` }),
  });
  return (
    <div style={{ display: 'flex', alignItems: 'center', width: '100%', height: '100%', transform: flipTransform(el) }}>
      {def.line === 'both' && <span style={headStyle('left')} />}
      <span
        style={{
          flex: 1,
          borderTop: `${width}px ${el.borderStyle || 'solid'} ${color}`,
        }}
      />
      {def.line !== 'none' && <span style={headStyle('right')} />}
    </div>
  );
}

export function ShapeSvg({ el }: { el: SlideElement }) {
  const def = getShapeDef(el.shapeType);
  if (el.shapeType !== 'custom' && def.line) return <LineShape el={el} def={def} />;

  const drawing = shapeDrawing(el);
  const rule = drawing.evenOdd ? 'evenodd' : 'nonzero';
  const hasGradient = el.fillType === 'gradient' && Boolean(el.gradient);
  const noFill = el.fillType === 'none';
  const hasStroke = isVisibleColor(el.stroke) && el.strokeWidth !== 0;
  const strokeWidth = el.strokeWidth || 1;
  const flip = flipTransform(el);
  const mask = hasGradient ? shapeMaskUrl(drawing) : undefined;

  return (
    <div style={{ position: 'absolute', inset: 0, transform: flip }}>
      {hasGradient && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: el.gradient,
            WebkitMaskImage: mask,
            maskImage: mask,
            WebkitMaskSize: '100% 100%',
            maskSize: '100% 100%',
            WebkitMaskRepeat: 'no-repeat',
            maskRepeat: 'no-repeat',
          }}
        />
      )}
      <svg
        className="ppt-shape-svg"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
      >
        {drawing.paths.map((path, index) => {
          const filled = isFilledPath(path) && !noFill;
          const overlay = filled ? TONE_OVERLAYS[path.tone ?? 'none'] : undefined;
          const outlined = hasStroke && path.outline !== false && path.tone !== 'stroke';
          const hinted = path.hint && !hasStroke;
          const base = path.tone === 'stroke' ? (hasStroke ? el.stroke : 'none') : filled && !hasGradient ? el.fill || DEFAULT_FILL : 'none';
          return (
            <Fragment key={index}>
              <path
                d={path.d}
                fill={base}
                fillRule={rule}
                stroke={outlined && !overlay ? el.stroke : hinted ? DETAIL_SHADE : 'none'}
                strokeWidth={hinted ? 1.25 : strokeWidth}
                strokeDasharray={path.hint ? undefined : dashArray(el.borderStyle, strokeWidth)}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
              {overlay && (
                <path
                  d={path.d}
                  fill={overlay}
                  fillRule={rule}
                  stroke={outlined ? el.stroke : 'none'}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dashArray(el.borderStyle, strokeWidth)}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </Fragment>
          );
        })}
      </svg>
    </div>
  );
}

export function ShapeGlyph({ def, size = 20 }: { def: ShapeDef; size?: number }) {
  if (def.line) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 20L20 4" />
        {def.line !== 'none' && <path d="M12 4H20V12" />}
        {def.line === 'both' && <path d="M4 12V20H12" />}
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="-8 -8 116 116" aria-hidden="true">
      <path d={def.d} fill="none" fillRule={def.evenOdd ? 'evenodd' : 'nonzero'} stroke="currentColor" strokeWidth={7} strokeLinejoin="round" />
      {def.detail && <path d={def.detail} fill="none" stroke="currentColor" strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />}
    </svg>
  );
}
