export type DeliveryAnswer = 'sent' | 'invalid' | 'busy' | 'unknown';
export type Delivery<T> = { sent: T[]; refused: T[]; busy: T[]; unknown: T[] };

export function deliveryAnswer(status: number): DeliveryAnswer {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 401 || status === 403 || status === 404 || status === 429) return 'busy';
  return status >= 400 && status < 500 && status !== 408 && status !== 409 ? 'invalid' : 'unknown';
}

export async function deliverMails<T>(mails: T[], send: (mails: T[]) => Promise<DeliveryAnswer>): Promise<Delivery<T>> {
  const result: Delivery<T> = { sent: [], refused: [], busy: [], unknown: [] };
  const queue = [mails];
  while (queue.length) {
    const batch = queue.shift()!;
    if (!batch.length) continue;
    const answer = await send(batch).catch(() => 'unknown' as const);
    if (answer === 'sent') result.sent.push(...batch);
    else if (answer === 'invalid' && batch.length > 1) {
      const half = Math.ceil(batch.length / 2);
      queue.unshift(batch.slice(0, half), batch.slice(half));
    } else if (answer === 'invalid') result.refused.push(...batch);
    else {
      result[answer].push(...batch);
      result.busy.push(...queue.flat());
      break;
    }
  }
  return result;
}
