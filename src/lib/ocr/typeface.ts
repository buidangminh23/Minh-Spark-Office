export type StrokeProfile = { stem: number; contrast: number };

const MIN_RUNS = 4;
const SANS_CONTRAST = 0.6;
const BOLD_STEM = 0.125;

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

export function pageTypeface(lines: { profile: StrokeProfile | null; weight: number }[]): 'sans' | 'serif' {
  const known = lines.flatMap(({ profile, weight }) => profile ? [{ contrast: profile.contrast, weight }] : []).sort((left, right) => left.contrast - right.contrast);
  let remaining = known.reduce((sum, { weight }) => sum + weight, 0) / 2;
  for (const { contrast, weight } of known) if ((remaining -= weight) <= 0) return contrast >= SANS_CONTRAST ? 'sans' : 'serif';
  return 'sans';
}

export function isBoldStroke(profile: StrokeProfile | null, fontPixels: number): boolean {
  return profile !== null && fontPixels > 0 && profile.stem / fontPixels >= BOLD_STEM;
}
