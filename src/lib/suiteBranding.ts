import type { FileKind } from './storage';

export const suiteFavicons: Record<FileKind, string> = {
  doc: '/logos/minh-docs-64.png',
  sheet: '/logos/minh-sheets-64.png',
  pdf: '/logos/minh-pdf-64.png',
  slide: '/logos/minh-slides-64.png',
  image: '/logos/minh-photos-64.png',
};

export const suiteLogos: Record<FileKind, string> = {
  doc: '/logos/minh-docs-256.webp',
  sheet: '/logos/minh-sheets-256.webp',
  pdf: '/logos/minh-pdf-256.webp',
  slide: '/logos/minh-slides-256.webp',
  image: '/logos/minh-photos-256.webp',
};

export const suiteNames: Record<FileKind, string> = {
  doc: '23 Docs',
  sheet: '23 Sheets',
  pdf: '23 PDF',
  slide: '23 Slides',
  image: '23 Photos',
};
