export const EXCEL_COMPAT_BASE = {
  xla: 'xls', xlk: 'xls', xlm: 'xls', xlw: 'xls', xlshtml: 'xls', xlthtml: 'xls',
  xlam: 'xlsm', iqy: 'xlsx', odc: 'xlsx', xll: 'xlsx',
} as const;

export const EXCEL_COMPAT_EXTENSIONS = Object.keys(EXCEL_COMPAT_BASE) as (keyof typeof EXCEL_COMPAT_BASE)[];

export function excelCompatExtension(name: string): keyof typeof EXCEL_COMPAT_BASE | null {
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(EXCEL_COMPAT_BASE, extension) ? extension as keyof typeof EXCEL_COMPAT_BASE : null;
}

export function excelCompatName(name: string): string {
  const extension = excelCompatExtension(name);
  return extension ? name.replace(/\.[^.]*$/, '.' + EXCEL_COMPAT_BASE[extension]) : name;
}
