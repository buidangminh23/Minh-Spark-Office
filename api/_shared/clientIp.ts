import { isIP } from 'node:net';

export function clientIp(request: Request): string | null {
  let address: string | null = null;
  if ('cf' in request && request.cf) address = request.headers.get('cf-connecting-ip');
  else if (process.env.VERCEL === '1') address = request.headers.get('x-vercel-forwarded-for');
  return address && isIP(address) ? address : null;
}
