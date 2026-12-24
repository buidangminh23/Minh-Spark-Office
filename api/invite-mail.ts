import { createRemoteJWKSet, jwtVerify } from 'jose';
import { buildInviteMail, inviteSendable, parseSendRequest, toInviteRecord, type FirestoreDocument, type InviteRecord } from './_shared/inviteMail.js';
import { DAILY_MAIL_LIMIT, finishInviteMail, MAX_MAIL_ATTEMPTS, reserveInviteMail, type MailClaim } from './_shared/inviteMailQuota.js';
import { deliverMails, deliveryAnswer } from './_shared/inviteMailDelivery.js';
import { isKeyServiceFailure } from './_shared/tokenFailure.js';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'minh-spark-office';
const RESEND_API_KEY = (process.env.RESEND_API_KEY ?? '').trim();
const MAIL_FROM = (process.env.INVITE_MAIL_FROM ?? '').trim() || 'Office 23 <office@minhspark.com>';
const MAX_BODY_BYTES = 8_000;
const GOOGLE_KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const ALLOWED_ORIGINS = new Set(['https://office.minhspark.com', 'https://minh-spark-office.vercel.app', 'https://minhsparkoffice.minhspark.com', 'http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost']);

const MAIL_TIMEOUT_MS = 20_000;

type Caller = { uid: string; token: string; email: string };

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin') ?? '';
  const allowed = ALLOWED_ORIGINS.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
  return allowed ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' } : { Vary: 'Origin' };
}

function reply(request: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(request), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

async function verifyCaller(request: Request): Promise<Caller | null> {
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, GOOGLE_KEYS, { issuer: `https://securetoken.google.com/${PROJECT_ID}`, audience: PROJECT_ID });
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    return { uid: payload.sub, token, email: payload.email_verified === true && typeof payload.email === 'string' ? payload.email : '' };
  } catch (error) {
    if (isKeyServiceFailure(error)) throw error;
    return null;
  }
}

async function loadInvite(caller: Caller, teamId: string, inviteId: string): Promise<InviteRecord | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/teams/${teamId}/invites/${inviteId}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${caller.token}` } });
  if (!response.ok) return null;
  return toInviteRecord(teamId, inviteId, await response.json() as FirestoreDocument);
}

async function sendBatch(claims: MailClaim[], caller: Caller, signal: AbortSignal) {
  const messages = claims.map(({ invite }) => {
    const mail = buildInviteMail(invite, caller.email);
    return { from: MAIL_FROM, to: [invite.email], subject: mail.subject, html: mail.html, text: mail.text, reply_to: caller.email };
  });
  const response = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(messages),
    signal,
  });
  if (!response.ok) console.error(`invite-mail: Resend HTTP ${response.status}`);
  return deliveryAnswer(response.status);
}

async function recordResult(caller: Caller, claims: MailClaim[], state: 'sent' | 'failed') {
  if (!claims.length) return true;
  try {
    await finishInviteMail(PROJECT_ID, caller.uid, caller.token, claims, state);
    return true;
  } catch (error) {
    console.error('invite-mail: result not recorded', error instanceof Error ? error.message : error);
    return false;
  }
}

export async function POST(request: Request) {
  if (!RESEND_API_KEY) return reply(request, 503, { error: 'Máy chủ chưa bật gửi thư.', code: 'mail-disabled' });
  let caller: Caller | null;
  try {
    caller = await verifyCaller(request);
  } catch {
    return reply(request, 503, { error: 'Chưa xác thực được tài khoản. Vui lòng thử lại sau ít phút.', code: 'auth-unavailable' });
  }
  if (!caller) return reply(request, 401, { error: 'Hãy đăng nhập lại.', code: 'unauthenticated' });
  if (!caller.email) return reply(request, 403, { error: 'Hãy xác minh địa chỉ email trước khi gửi thư mời.', code: 'email-unverified' });
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return reply(request, 413, { error: 'Yêu cầu quá lớn.', code: 'too-large' });
  let parsed: ReturnType<typeof parseSendRequest> = null;
  try { parsed = parseSendRequest(JSON.parse(raw)); } catch { parsed = null; }
  if (!parsed) return reply(request, 400, { error: 'Yêu cầu không hợp lệ.', code: 'bad-request' });
  const now = Date.now();
  const loaded = await Promise.all(parsed.inviteIds.map((id) => loadInvite(caller, parsed.teamId, id).catch(() => null)));
  const sendable = loaded.filter((invite): invite is InviteRecord => Boolean(invite && inviteSendable(invite, caller.uid, now)));
  if (!sendable.length) return reply(request, 403, { error: 'Không có lời mời nào của bạn còn hiệu lực để gửi.', code: 'not-allowed', skipped: parsed.inviteIds });
  let reservation;
  try {
    reservation = await reserveInviteMail(PROJECT_ID, caller.uid, caller.token, sendable, fetch, parsed.resend);
  } catch {
    return reply(request, 503, { error: 'Chưa kiểm tra được lượt gửi thư. Vui lòng thử lại.', code: 'mail-unavailable' });
  }
  if (reservation.status === 'limit') return reply(request, 429, { error: `Mỗi tài khoản được gửi tối đa ${DAILY_MAIL_LIMIT} thư mời mỗi ngày.`, code: 'mail-limit' });
  if (reservation.status === 'cooldown') return reply(request, 429, { error: reservation.refused ? 'Máy chủ thư vừa từ chối thư này. Hãy đợi 1 phút rồi gửi lại.' : 'Thư mời vừa được gửi. Hãy đợi 10 phút rồi gửi lại.', code: 'resend-cooldown', retryAt: reservation.retryAt });
  if (reservation.status === 'exhausted') return reply(request, 409, { error: `Mỗi lời mời được gửi thư tối đa ${MAX_MAIL_ATTEMPTS} lần.`, code: 'resend-limit' });
  if (!reservation.claims.length) return reply(request, 409, { error: 'Các lời mời này đã được xử lý. Bạn có thể chia sẻ liên kết mời.', code: 'already-claimed', skipped: parsed.inviteIds });
  const signal = AbortSignal.timeout(MAIL_TIMEOUT_MS);
  const delivery = await deliverMails(reservation.claims, (claims) => sendBatch(claims, caller, signal));
  await recordResult(caller, delivery.sent, 'sent');
  const recorded = await recordResult(caller, [...delivery.refused, ...delivery.busy], 'failed');
  const sent = delivery.sent.map(({ invite }) => invite.id);
  if (sent.length) return reply(request, 200, { sent, skipped: parsed.inviteIds.filter((id) => !sent.includes(id)) });
  if (delivery.unknown.length || !recorded) return reply(request, 502, { error: 'Chưa xác nhận được thư đã gửi. Bạn có thể chia sẻ liên kết mời.', code: 'send-failed' });
  if (delivery.busy.length) return reply(request, 503, { error: 'Dịch vụ gửi thư đang tạm ngưng. Hãy thử lại sau ít phút hoặc chia sẻ liên kết mời.', code: 'mail-unavailable', retryable: true });
  return reply(request, 502, { error: 'Máy chủ thư đã từ chối địa chỉ này. Hãy kiểm tra lại email hoặc chia sẻ liên kết mời.', code: 'send-failed', retryable: true });
}
