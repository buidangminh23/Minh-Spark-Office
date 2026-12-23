export const parseWithin = (text: string, min: number, max: number): number | null => {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value >= min && value <= max ? value : null;
};

export const clampTyped = (text: string, min: number, max: number, fallback: number) => {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() === '' || !Number.isFinite(value) ? fallback : Math.max(min, Math.min(max, value));
};
