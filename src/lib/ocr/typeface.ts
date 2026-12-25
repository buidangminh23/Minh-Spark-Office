export type StrokeProfile = { stem: number; contrast: number };

const MIN_RUNS = 4;
const SANS_CONTRAST = 0.6;
const BOLD_STEM = 0.125;
const BLOCK_REACH = 6;
const MIN_BLOCK_WEIGHT = 80;
const CONTRAST_MARGIN = 0.06;

function strokeMasses(coverage: Float32Array, width: number, height: number, isVertical: boolean): number[] {
  const masses: number[] = [];
  const limit = height * 0.3;
  const outer = isVertical ? width : height, inner = isVertical ? height : width;
  for (let first = 0; first < outer; first++) {
    let mass = 0;
    for (let second = 0; second <= inner; second++) {
      const value = second < inner ? coverage[isVertical ? second * width + first : first * width + second] : 0;
      if (value > 0.15) mass += value;
      else if (mass) {
        if (mass > 0.5 && mass < limit) masses.push(mass);
        mass = 0;
      }
    }
  }
  return masses.sort((left, right) => left - right);
}

export function strokeProfile(brightness: ArrayLike<number>, width: number, height: number): StrokeProfile | null {
  const sorted = Float32Array.from(brightness).sort();
  const paper = sorted[Math.floor(sorted.length * 0.9)], ink = sorted[Math.floor(sorted.length * 0.03)];
  if (!sorted.length || paper - ink < 30) return null;
  const coverage = Float32Array.from(brightness, (value) => Math.min(1, Math.max(0, (paper - value) / (paper - ink))));
  const stems = strokeMasses(coverage, width, height, false);
  const bars = strokeMasses(coverage, width, height, true);
  if (stems.length < MIN_RUNS || bars.length < MIN_RUNS) return null;
  const stem = stems[Math.floor(stems.length / 2)];
  return { stem, contrast: bars[Math.floor(bars.length / 4)] / stem };
}

type ProfiledLine = { profile: StrokeProfile | null; weight: number };
type PlacedLine = ProfiledLine & { x: number; y: number; width: number; height: number };

function medianContrast(lines: ProfiledLine[]): number | null {
  const known = lines.flatMap(({ profile, weight }) => profile ? [{ contrast: profile.contrast, weight }] : []).sort((left, right) => left.contrast - right.contrast);
  let remaining = known.reduce((sum, { weight }) => sum + weight, 0) / 2;
  for (const { contrast, weight } of known) if ((remaining -= weight) <= 0) return contrast;
  return null;
}

const familyOf = (contrast: number): 'sans' | 'serif' => contrast >= SANS_CONTRAST ? 'sans' : 'serif';

export function pageTypeface(lines: ProfiledLine[]): 'sans' | 'serif' {
  return familyOf(medianContrast(lines) ?? SANS_CONTRAST);
}

export function lineTypefaces(lines: PlacedLine[]): ('sans' | 'serif')[] {
  const page = pageTypeface(lines);
  return lines.map((line) => {
    const block = lines.filter((other) => Math.min(line.x + line.width, other.x + other.width) - Math.max(line.x, other.x) > Math.min(line.width, other.width) * 0.5
      && Math.abs(other.y - line.y) <= line.height * BLOCK_REACH);
    if (block.reduce((sum, { profile, weight }) => sum + (profile ? weight : 0), 0) < MIN_BLOCK_WEIGHT) return page;
    const contrast = medianContrast(block);
    return contrast === null || Math.abs(contrast - SANS_CONTRAST) < CONTRAST_MARGIN ? page : familyOf(contrast);
  });
}

export function isBoldStroke(profile: StrokeProfile | null, fontPixels: number): boolean {
  return profile !== null && fontPixels > 0 && profile.stem / fontPixels >= BOLD_STEM;
}
