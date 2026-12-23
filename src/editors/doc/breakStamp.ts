export type BreakStamp = { author: string; date: number };

export const writeStamp = ({ author, date }: BreakStamp) => JSON.stringify({ author, date });

export const readStamp = (raw: unknown): BreakStamp | null => {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<BreakStamp>;
    return { author: String(value.author ?? ''), date: Number(value.date) || 0 };
  } catch {
    return null;
  }
};
