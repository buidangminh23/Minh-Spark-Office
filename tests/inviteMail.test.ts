import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildInviteMail, inviteSendable, inviteUrl, parseSendRequest, toInviteRecord, type InviteRecord } from '../api/_shared/inviteMail';
import { deliverMails, deliveryAnswer } from '../api/_shared/inviteMailDelivery';
import { inviteLink, PUBLIC_WEB_ORIGIN } from '../src/lib/teams';

const TEAM = 'T'.repeat(20);
const INVITE = 'A'.repeat(24);
const NOW = Date.UTC(2026, 10, 19, 12);
const invite = (patch: Partial<InviteRecord> = {}): InviteRecord => ({
  id: INVITE, teamId: TEAM, email: 'a@congty.vn', role: 'editor', invitedBy: 'owner', invitedByName: 'Minh',
  teamName: 'Phòng <Kỹ thuật>', createdAt: NOW - 60_000, expireAt: NOW + 86_400_000, ...patch,
});

describe('automatic invite email', () => {
  it('accepts only well-formed requests for at most twenty invites', () => {
    assert.deepEqual(parseSendRequest({ teamId: TEAM, inviteIds: [INVITE, INVITE] }), { teamId: TEAM, inviteIds: [INVITE], resend: false });
    assert.equal(parseSendRequest({ teamId: TEAM, inviteIds: [INVITE], resend: true })?.resend, true);
    assert.equal(parseSendRequest({ teamId: TEAM, inviteIds: [] }), null);
    assert.equal(parseSendRequest({ teamId: 'short', inviteIds: [INVITE] }), null);
    assert.equal(parseSendRequest({ teamId: TEAM, inviteIds: ['../x'] }), null);
    const many = Array.from({ length: 21 }, (_, index) => `${String(index).padStart(2, '0')}${'A'.repeat(22)}`);
    assert.equal(parseSendRequest({ teamId: TEAM, inviteIds: many }), null);
  });

  it('reads the Firestore invite and rejects malformed records', () => {
    const fields = { email: { stringValue: 'a@congty.vn' }, role: { stringValue: 'viewer' }, invitedBy: { stringValue: 'owner' }, invitedByName: { stringValue: 'Minh' }, teamName: { stringValue: 'Nhóm' }, createdAt: { timestampValue: new Date(NOW).toISOString() }, expireAt: { timestampValue: new Date(NOW + 1000).toISOString() } };
    assert.equal(toInviteRecord(TEAM, INVITE, { fields })?.email, 'a@congty.vn');
    assert.equal(toInviteRecord(TEAM, INVITE, { fields: { ...fields, role: { stringValue: 'owner' } } }), null);
    assert.equal(toInviteRecord(TEAM, INVITE, { fields: { ...fields, email: { stringValue: 'not-an-email' } } }), null);
  });

  it('sends only the caller\'s own live invites', () => {
    assert.equal(inviteSendable(invite(), 'owner', NOW), true);
    assert.equal(inviteSendable(invite(), 'someone-else', NOW), false);
    assert.equal(inviteSendable(invite({ expireAt: NOW - 1 }), 'owner', NOW), false);
  });

  it('links to the same place as the in-app invite link and identifies the sender by verified email', () => {
    assert.equal(inviteUrl(invite()), inviteLink(PUBLIC_WEB_ORIGIN, TEAM, INVITE));
    const mail = buildInviteMail(invite(), 'minh@congty.vn');
    assert.ok(mail.text.includes(inviteUrl(invite())));
    assert.ok(mail.html.includes('minh@congty.vn'));
    assert.ok(![mail.subject, mail.html, mail.text].some((part) => /Kỹ thuật|Minh/.test(part)));
    assert.equal(mail.subject, 'Lời mời tham gia nhóm trên Office 23');
    assert.ok(mail.text.includes('Biên tập viên'));
  });
});

describe('invite email delivery', () => {
  it('isolates a refused address and still sends the rest of the batch', async () => {
    const mails = Array.from({ length: 20 }, (_, index) => index);
    let calls = 0;
    const result = await deliverMails(mails, async (batch) => { calls++; return batch.includes(13) ? 'invalid' : 'sent'; });
    assert.deepEqual(result.refused, [13]);
    assert.deepEqual(result.sent.sort((a, b) => a - b), mails.filter((mail) => mail !== 13));
    assert.ok(calls <= 12);
  });

  it('stops when the service is unavailable or the answer is lost, and never calls an unknown send refused', async () => {
    assert.deepEqual(await deliverMails([1, 2, 3], async () => 'busy'), { sent: [], refused: [], busy: [1, 2, 3], unknown: [] });
    const lost = await deliverMails([1, 2, 3, 4], async (batch) => {
      if (batch.length === 4) return 'invalid';
      throw new Error('timeout');
    });
    assert.deepEqual(lost, { sent: [], refused: [], busy: [3, 4], unknown: [1, 2] });
    assert.deepEqual([200, 400, 401, 403, 408, 409, 422, 429, 500].map(deliveryAnswer), ['sent', 'invalid', 'busy', 'busy', 'unknown', 'unknown', 'invalid', 'busy', 'unknown']);
  });
});
