export type HeaderFooterContext = { page: number; pages: number; sheet: string; file: string; now: Date };

const two = (value: number) => String(value).padStart(2, '0');

export function expandHeaderFooter(template: string, ctx: HeaderFooterContext): string {
  const values: Record<string, string> = {
    page: String(ctx.page),
    pages: String(ctx.pages),
    sheet: ctx.sheet,
    file: ctx.file,
    date: `${two(ctx.now.getDate())}/${two(ctx.now.getMonth() + 1)}/${ctx.now.getFullYear()}`,
    time: `${two(ctx.now.getHours())}:${two(ctx.now.getMinutes())}`,
  };
  return template.replace(/&\[(Page|Pages|Sheet|File|Date|Time)\]/gi, (_, token: string) => values[token.toLowerCase()]);
}
