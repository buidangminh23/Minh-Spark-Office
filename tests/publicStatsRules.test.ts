import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, increment, setDoc, updateDoc, type Firestore } from 'firebase/firestore';

describe('publicStats rules', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  let environment: RulesTestEnvironment;
  before(async () => {
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
    environment = await initializeTestEnvironment({ projectId: 'demo-minh-office-stats', firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  });
  after(async () => { await environment?.cleanup(); });

  for (const uid of [null, 'alice']) {
    const database = () => (uid ? environment.authenticatedContext(uid) : environment.unauthenticatedContext()).firestore() as unknown as Firestore;
    test(`${uid ?? 'anonymous'} can read known public counters but cannot create, increment or remove them`, async () => {
      const db = database();
      await environment.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore() as unknown as Firestore, 'publicStats/downloadsWindows'), { count: 4 });
      });
      for (const counter of ['downloadsWindows', 'downloadsLinux', 'downloadsMac', 'users']) {
        await assertSucceeds(getDoc(doc(db, 'publicStats', counter)));
      }
      await assertFails(setDoc(doc(db, 'publicStats/users'), { count: increment(1) }, { merge: true }));
      const existing = doc(db, 'publicStats/downloadsWindows');
      await assertFails(updateDoc(existing, { count: increment(1) }));
      await assertFails(deleteDoc(existing));
      await assertFails(getDoc(doc(db, 'publicStats/revenue')));
    });

    test(`${uid ?? 'anonymous'} cannot access the AI quota ledger`, async () => {
      const db = database();
      for (const path of ['aiQuotaLedger/day', 'aiQuotaLedger/day/reservations/request']) {
        await environment.withSecurityRulesDisabled(async (context) => {
          await setDoc(doc(context.firestore() as unknown as Firestore, path), { count: 1 });
        });
        const existing = doc(db, path);
        await assertFails(getDoc(existing));
        await assertFails(updateDoc(existing, { count: 0 }));
        await assertFails(deleteDoc(existing));
      }
      await assertFails(setDoc(doc(db, 'aiQuotaLedger/new'), { count: 0 }));
      await assertFails(getDocs(collection(db, 'aiQuotaLedger')));
    });
  }
});
