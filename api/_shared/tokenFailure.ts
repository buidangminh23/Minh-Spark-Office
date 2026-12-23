import { errors } from 'jose';

const SERVICE_CODES = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);
const NETWORK_ERRORS = new Set(['TypeError', 'AbortError', 'TimeoutError']);

export function isKeyServiceFailure(error: unknown) {
  if (error instanceof errors.JOSEError) return SERVICE_CODES.has(error.code);
  return error instanceof Error && NETWORK_ERRORS.has(error.name);
}
