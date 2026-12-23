export const QR_MIN_SIZE = 80;
export const QR_MAX_SIZE = 500;

export const clampQrSize = (value: unknown, fallback = 220) => {
  const parsed = Number(String(value ?? '').replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(QR_MIN_SIZE, Math.min(QR_MAX_SIZE, Math.round(parsed)));
};

export async function safeQrDataUrl(render: () => Promise<string>): Promise<string> {
  try {
    return await render();
  } catch {
    return '';
  }
}
