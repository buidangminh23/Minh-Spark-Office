import type { CSSProperties } from 'react';
import { suiteLogos, suiteNames } from '../lib/suiteBranding';
import type { FileKind } from '../lib/storage';

export function SuiteLogo({ kind, size = 28, decorative = true }: { kind: FileKind; size?: number; decorative?: boolean }) {
  const style = { '--suite-logo-size': `${size}px` } as CSSProperties;
  if (decorative) return <span className="suite-logo" style={{ ...style, backgroundImage: `url(${suiteLogos[kind]})` }} aria-hidden="true" />;
  return (
    <span className="suite-logo" style={style}>
      <img src={suiteLogos[kind]} alt={suiteNames[kind]} width={256} height={256} draggable={false} />
    </span>
  );
}
