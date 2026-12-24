import type { CSSProperties } from 'react';

export const splitColumns = (columns: string): CSSProperties => ({ '--split-columns': columns }) as CSSProperties;
