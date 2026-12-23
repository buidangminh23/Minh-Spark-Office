const DAY = 86_400_000;
const LAST_SERIAL = 2_958_465;
const LEAP_SERIAL = 60;

export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, '').split(';')[0];
  return /[dy]|mmm/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare));
}

const epoch = (serial: number, from1904: boolean) => (from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < LEAP_SERIAL ? 31 : 30));
const two = (value: number) => String(value).padStart(2, '0');

export function dateText(value: string, from1904: boolean): string {
  const serial = Number(value);
  if (!value.trim() || !Number.isFinite(serial) || serial < (from1904 ? 0 : 1) || serial > LAST_SERIAL || Math.floor(serial) === LEAP_SERIAL) return value;
  const date = new Date(epoch(serial, from1904) + Math.round((serial * DAY) / 1000) * 1000);
  const day = `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
  if (Number.isInteger(serial)) return day;
  const seconds = date.getUTCSeconds();
  return `${day} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}${seconds ? `:${two(seconds)}` : ''}`;
}

const WRITTEN = /^(?:(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})|(\d{4})-(\d{1,2})-(\d{1,2}))(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

export function dateSerial(text: string, from1904: boolean): string | undefined {
  const value = text.trim();
  if (!value || Number.isFinite(Number(value))) return value;
  const match = WRITTEN.exec(value);
  if (!match) return undefined;
  const [year, month, day] = [match[3] ?? match[4], match[2] ?? match[5], match[1] ?? match[6]].map(Number);
  const [hour, minute, second] = [match[7], match[8], match[9]].map((item) => Number(item ?? 0));
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return undefined;
  const plain = (time - epoch(LEAP_SERIAL, from1904)) / DAY;
  const serial = from1904 || plain > LEAP_SERIAL ? plain : plain - 1;
  if (serial < (from1904 ? 0 : 1) || serial > LAST_SERIAL) return undefined;
  const part = (hour * 3600 + minute * 60 + second) / 86400;
  return String(part ? Number((serial + part).toFixed(8)) : serial);
}
