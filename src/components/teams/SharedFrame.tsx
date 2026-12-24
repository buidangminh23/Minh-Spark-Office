import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ShieldAlert, Users } from 'lucide-react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { useAccount } from '../Authentication';
import { useUi } from '../ui';
import { loadEditor, loadedEditors } from '../../lib/editorModules';
import { withTimeout } from '../../lib/desktopClose';
import { tabHost } from '../../lib/documentTabs';
import { basePage, useWorkspace, type FileContent, type FileMeta, type WorkspaceStorage } from '../../lib/storage';
import { contentPreview, teamErrorMessage, type TeamStore } from '../../lib/teamStore';
import { can, colorForUid, type TeamItem, type TeamRole } from '../../lib/teams';
import { createPeerMesh, type LivePeer, type MeshStatus, type PeerMesh } from '../../lib/live/peerMesh';
import { createLiveDocument, EDIT_SETTLE_MS, type LiveDocument, type OpenResult, type SaveState } from '../../lib/live/liveDoc';
import { hasLiveContent, seedLate as seedLateContent, seedStructured } from '../../lib/live/liveSeed';
import { roleWatcher } from '../../lib/live/roleWatcher';
import { parseSharedTabId, pickLeader, rememberSharedMeta, restoredSharedMeta, sharedMeta } from '../../lib/live/sharedTabs';
import { caretColorsByUid, keepCaretColorUnique } from '../../lib/live/caretColors';
import { contentFromLive } from '../../lib/live/liveContent';
import { rescueReplacedCopies, rescueStrandedCopies } from '../../lib/live/liveRecovery';
import { newFileId } from '../../lib/fileIds';
import { LiveBar, LivePeople } from './LiveBar';
import { TmButton } from './TeamParts';
import { useTeamStore } from './useTeams';

const SNAPSHOT_INTERVAL_MS = 120_000;
const WAIT_PREVIEW_MS = 20_000;
const SEED_RETRY_MS = 15_000;
const LIVE_SAVE_LIMIT_MS = 12_000;
const SNAPSHOT_SAVE_LIMIT_MS = 10_000;
const LOST_ACCESS = new Set(['team/not-member', 'team/item-gone']);

type Session = { store: TeamStore; item: TeamItem; role: TeamRole; content: FileContent; mesh: PeerMesh; live: LiveDocument; opened: OpenResult };
type Phase = { kind: 'loading'; text: string } | { kind: 'error'; text: string } | { kind: 'ready'; session: Session };

function SharedMessage({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="tm-shared-state">
      <section className="tm-gate" role="status">
        <span className="tm-gate-icon" aria-hidden="true">{icon}</span>
        <h1>{title}</h1>
        <p>{text}</p>
        {action}
      </section>
    </div>
  );
}

async function openSession(store: TeamStore, teamId: string, itemId: string, onProgress: (text: string) => void): Promise<Session> {
  const role = await store.getMyRole(teamId).catch((failure: unknown) => {
    if ((failure as { code?: string } | null)?.code === 'permission-denied') return null;
    throw failure;
  });
  if (!role) throw new Error('team/not-member');
  const found = await store.getItem(teamId, itemId);
  if (!found) throw new Error('team/item-gone');
  onProgress('Đang tải tài liệu chung…');
  const { item, content } = await store.loadItem(found);
  const user = store.user;
  const mesh = createPeerMesh(store.db, { teamId, itemId, epoch: item.liveEpoch }, { uid: user.uid, name: user.name, photoURL: user.photoURL, color: colorForUid(user.uid), role });
  const live = createLiveDocument(store.db, { teamId, itemId, epoch: item.liveEpoch }, mesh, { canWrite: can(role, 'editDocument'), userName: user.name, uid: user.uid });
  onProgress('Đang đồng bộ với nhóm…');
  let opened: OpenResult;
  try { opened = await live.open(); }
  catch (failure) {
    void live.destroy(true);
    mesh.stop();
    const latest = await store.getItem(teamId, itemId);
    if (latest && latest.liveEpoch > item.liveEpoch) return openSession(store, teamId, itemId, onProgress);
    throw failure;
  }
  live.start();
  mesh.start();
  if (opened === 'seed' && seedStructured(live, content)) void live.save(true);
  return { store, item, role, content, mesh, live, opened };
}

function liveContent(session: Session): FileContent {
  return (session.content.kind === 'doc' ? null : contentFromLive(session.live.ydoc, session.content)) ?? session.content;
}

async function keepAsFile(update: Uint8Array, base: FileContent, title: string, label: string, workspace: WorkspaceStorage) {
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, update);
    const kept = contentFromLive(ydoc, base);
    if (!kept || kept.kind === 'image') return;
    const now = Date.now();
    const extension = kept.kind === 'doc' ? '.docx' : kept.kind === 'sheet' ? '.xlsx' : '.pptx';
    const name = `${title.replace(/\.(docx?|xls[xm]?|pptx?)$/i, '')} (${label})${extension}`;
    await workspace.saveFile({ id: newFileId(kept.kind), name, kind: kept.kind, createdAt: now, updatedAt: now, openedAt: now, starred: false, deletedAt: null, size: update.length, preview: contentPreview(kept).slice(0, 160) }, kept);
  } finally { ydoc.destroy(); }
}

async function rescueUnsavedWork(session: Session, workspace: WorkspaceStorage) {
  const { item, content } = session;
  const readOnly = !can(session.role, 'editDocument');
  return rescueReplacedCopies(item.teamId, item.id, item.liveEpoch + (readOnly ? 1 : 0), (update) => keepAsFile(update, content, item.name, readOnly ? 'bản của tôi chưa lưu' : 'bản của tôi trước khi thay', workspace));
}

async function rescueLostAccess(frameId: string, ids: { teamId: string; itemId: string }, workspace: WorkspaceStorage) {
  const meta = restoredSharedMeta(frameId);
  if (!meta) return 0;
  const base = (meta.kind === 'doc' ? { kind: 'doc', json: '', page: basePage() } : { kind: meta.kind }) as FileContent;
  return rescueStrandedCopies(ids.teamId, ids.itemId, (update) => keepAsFile(update, base, meta.name, 'bản của tôi chưa lưu', workspace));
}

function useMeshState(mesh: PeerMesh | null) {
  const [peers, setPeers] = useState<LivePeer[]>([]);
  const [status, setStatus] = useState<MeshStatus>('connecting');
  useEffect(() => {
    if (!mesh) return;
    let alive = true;
    const stop = mesh.onPeers((next) => queueMicrotask(() => {
      if (!alive) return;
      setPeers(next);
      setStatus(mesh.status());
    }));
    return () => { alive = false; stop(); };
  }, [mesh]);
  return { peers, status };
}

function useCaretColors(session: Session | null) {
  const [colors, setColors] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    if (!session) return;
    const awareness = session.live.awareness;
    const stopUnique = keepCaretColorUnique(awareness, session.store.user.uid);
    let alive = true;
    let queued = false;
    const update = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive) setColors(caretColorsByUid(awareness));
      });
    };
    update();
    awareness.on('change', update);
    return () => { alive = false; stopUnique(); awareness.off('change', update); };
  }, [session]);
  return colors;
}

function useSaveState(live: LiveDocument | null) {
  const [state, setState] = useState<{ value: SaveState; at: number }>({ value: 'saved', at: Date.now() });
  useEffect(() => {
    if (!live) return;
    let alive = true;
    const stop = live.onSaveState((value, at) => queueMicrotask(() => {
      if (alive) setState({ value, at });
    }));
    return () => { alive = false; stop(); };
  }, [live]);
  return state;
}

export function SharedFrame({ frameId, onEditing }: { frameId: string; onEditing: (editing: boolean) => void }) {
  const ids = useMemo(() => parseSharedTabId(frameId), [frameId]);
  const ui = useUi();
  const workspace = useWorkspace();
  const { user, ready } = useAccount();
  const { store, error: storeError } = useTeamStore(user);
  const host = useMemo(() => tabHost(), []);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading', text: 'Đang mở tài liệu chung…' });
  const [editorReady, setEditorReady] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [preview, setPreview] = useState(false);
  const [seedLate, setSeedLate] = useState(false);
  const [reopened, setReopened] = useState(0);
  const session = phase.kind === 'ready' ? phase.session : null;
  const meshState = useMeshState(session?.mesh ?? null);
  const saveState = useSaveState(session?.live ?? null);
  const caretColors = useCaretColors(session);
  const openedContent = useMemo(() => (session && !waiting ? liveContent(session) : null), [session, waiting]);
  const snapshot = useRef<{ session: Session | null; content: FileContent } | null>(null);
  const lastFlush = useRef(0);
  const flushing = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (!ready) return;
    if (!user) { setPhase({ kind: 'error', text: 'Hãy đăng nhập Google ở cửa sổ chính để mở tài liệu chung của nhóm.' }); return; }
    if (storeError) { setPhase({ kind: 'error', text: storeError }); return; }
    if (!store || !ids) return;
    let alive = true;
    let opened: Session | null = null;
    openSession(store, ids.teamId, ids.itemId, (text) => { if (alive) setPhase({ kind: 'loading', text }); }).then((next) => {
      opened = next;
      if (!alive) { void next.live.destroy(); next.mesh.stop(); return; }
      const meta = sharedMeta(next.item);
      rememberSharedMeta(meta);
      tabHost()?.updateMeta(meta);
      setPreview(false);
      setSeedLate(false);
      setWaiting(next.opened === 'wait');
      setPhase({ kind: 'ready', session: next });
    }, (failure) => {
      if (!alive) return;
      const code = failure instanceof Error ? failure.message : '';
      if (LOST_ACCESS.has(code)) rescueLostAccess(frameId, ids, workspace).then((count) => {
        if (count) ui.toast('Phần bạn soạn chưa kịp lưu lên nhóm đã được giữ thành tệp riêng ở Trang chủ.');
      }, (problem) => console.warn('shared: unsaved work could not be kept as a file', problem));
      setPhase({ kind: 'error', text: code === 'team/not-member' ? 'Bạn không còn là thành viên của nhóm này.' : code === 'team/item-gone' ? 'Tài liệu chung này đã bị xoá khỏi nhóm.' : teamErrorMessage(failure) });
    });
    return () => {
      alive = false;
      if (opened) { void opened.live.destroy(); opened.mesh.stop(); }
    };
  }, [ready, user, store, storeError, ids, reopened, frameId, workspace, ui]);

  useEffect(() => {
    if (!session) return;
    let handled = false;
    const { teamId, id } = session.item;
    const close = (text: string) => {
      handled = true;
      const reopen = () => setReopened((count) => count + 1);
      session.live.destroy(true).then(reopen, reopen);
      session.mesh.stop();
      setPhase({ kind: 'loading', text });
    };
    const stop = session.store.subscribeItem(teamId, id, (latest) => {
      if (handled) return;
      if (!latest) {
        session.store.getItem(teamId, id).then((item) => { if (!item && !handled) close('Đang mở tài liệu chung…'); }, () => undefined);
        return;
      }
      if (latest.liveEpoch <= session.item.liveEpoch) return;
      close('Đang mở nội dung mới…');
      ui.toast('Tài liệu chung vừa được thay bằng nội dung mới. Đang mở lại.');
    }, (failure) => console.warn('shared: item listener failed', failure));
    return () => { handled = true; stop(); };
  }, [session, ui]);

  useEffect(() => {
    if (!session) return;
    let role = session.role;
    let change = roleWatcher(session.item.teamId, role);
    return session.store.subscribeMemberships((memberships) => {
      if (!change(memberships)) return;
      const next = memberships.find(({ team }) => team.id === session.item.teamId)?.role;
      if (next && can(next, 'editDocument') === can(role, 'editDocument')) {
        role = next;
        change = roleWatcher(session.item.teamId, role);
        session.mesh.setRole(role);
        return;
      }
      const reopen = () => setReopened((count) => count + 1);
      new Promise((resolve) => { setTimeout(resolve, EDIT_SETTLE_MS); }).then(() => session.live.destroy()).then(reopen, reopen);
      session.mesh.stop();
      setPhase({ kind: 'loading', text: 'Đang mở lại theo quyền mới…' });
      ui.toast('Quyền của bạn với tài liệu này vừa thay đổi. Đang mở lại.');
    }, (failure) => console.warn('shared: membership listener failed', failure));
  }, [session, ui]);

  useEffect(() => {
    if (!session) return;
    rescueUnsavedWork(session, workspace).then((count) => {
      if (count) ui.toast(can(session.role, 'editDocument') ? 'Phần bạn soạn chưa kịp lưu trước khi tài liệu được thay đã được giữ thành tệp riêng ở Trang chủ.' : 'Phần bạn soạn chưa kịp lưu lên nhóm đã được giữ thành tệp riêng ở Trang chủ.');
    }, (failure) => console.warn('shared: unsaved work could not be kept as a file', failure));
  }, [session, workspace, ui]);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    if (loadedEditors[session.item.kind]) setEditorReady(true);
    else loadEditor(session.item.kind).then(() => { if (alive) setEditorReady(true); }, () => { if (alive) setPhase({ kind: 'error', text: 'Không tải được trình soạn thảo. Kiểm tra mạng rồi mở lại.' }); });
    return () => { alive = false; };
  }, [session]);

  useEffect(() => {
    if (!session || !waiting) return;
    let alive = true;
    const ydoc = session.live.ydoc;
    const hasContent = () => hasLiveContent(session.live, session.item.kind);
    const check = () => { if (alive && hasContent()) { setWaiting(false); setPreview(false); } };
    ydoc.on('update', check);
    check();
    const canWrite = can(session.role, 'editDocument');
    const timer = canWrite ? null : setTimeout(() => { if (alive && !hasContent()) setPreview(true); }, WAIT_PREVIEW_MS);
    const retry = canWrite ? setInterval(() => {
      void session.live.open().then((result) => {
        if (!alive) return;
        if (result === 'seed' && seedLateContent(session.live, session.content)) setSeedLate(true);
        if (result !== 'wait') setWaiting(false);
      }, (failure) => console.warn('shared: reopen failed', failure));
    }, SEED_RETRY_MS) : null;
    return () => {
      alive = false;
      ydoc.off('update', check);
      if (timer) clearTimeout(timer);
      if (retry) clearInterval(retry);
    };
  }, [session, waiting]);

  const previewBinding = useMemo(() => {
    if (!preview) return null;
    const ydoc = new Y.Doc();
    return { ydoc, awareness: new Awareness(ydoc) };
  }, [preview]);

  useEffect(() => () => { previewBinding?.awareness.destroy(); previewBinding?.ydoc.destroy(); }, [previewBinding]);

  useEffect(() => {
    onEditing(Boolean(session));
    return () => onEditing(false);
  }, [session, onEditing]);

  const isLeader = useCallback(() => {
    if (!session) return false;
    const writers = session.mesh.peers().filter((peer) => peer.self || peer.connected).map((peer) => peer.peerId);
    return pickLeader(writers) === session.mesh.peerId;
  }, [session]);

  const flushSnapshot = useCallback(async (force: boolean) => {
    if (!session || !can(session.role, 'editDocument') || snapshot.current?.session !== session) return;
    if (!force && (Date.now() - lastFlush.current < SNAPSHOT_INTERVAL_MS || !isLeader())) return;
    if (flushing.current) {
      await flushing.current;
      if (!force || snapshot.current?.session !== session || (flushing as { current: Promise<void> | null }).current) return;
    }
    const current = snapshot.current;
    const run = (async () => {
      try {
        const latest = await session.store.getItem(session.item.teamId, session.item.id);
        if (!latest || latest.liveEpoch !== session.item.liveEpoch) return;
        await session.store.replaceItemContent(latest, current.content);
        lastFlush.current = Date.now();
        if (snapshot.current === current) snapshot.current = null;
      } catch (failure) { console.warn('shared: snapshot flush failed', failure); }
    })();
    flushing.current = run;
    try { await run; } finally { flushing.current = null; }
  }, [session, isLeader]);

  useEffect(() => {
    if (!session || !host) return;
    return host.attach(frameId, {
      save: async () => {
        await new Promise((resolve) => { setTimeout(resolve, EDIT_SETTLE_MS); });
        if (!(await session.live.saveWithin(LIVE_SAVE_LIMIT_MS))) return false;
        await withTimeout(flushSnapshot(true), SNAPSHOT_SAVE_LIMIT_MS, undefined);
        return true;
      },
      rename: () => undefined,
    });
  }, [session, host, frameId, flushSnapshot]);

  const onSave = useCallback(async (_meta: FileMeta, content: FileContent) => {
    snapshot.current = { session, content };
    void flushSnapshot(false);
    return true;
  }, [session, flushSnapshot]);

  if (phase.kind === 'loading') return <SharedMessage icon={<Users size={32} />} title="Tài liệu chung" text={phase.text} />;
  if (phase.kind === 'error') return <SharedMessage icon={<ShieldAlert size={32} />} title="Không mở được tài liệu" text={phase.text} action={<TmButton onClick={() => host?.showHome()}>Về trang chủ</TmButton>} />;
  if (!session || !editorReady) return <SharedMessage icon={<Users size={32} />} title="Tài liệu chung" text="Đang tải trình soạn thảo…" />;
  if (waiting && !previewBinding) return <SharedMessage icon={<Users size={32} />} title="Đang chờ đồng bộ" text="Một thành viên khác đang chuẩn bị tài liệu này lần đầu. Vui lòng đợi vài giây…" />;

  const meta = sharedMeta(session.item);
  const readOnly = !can(session.role, 'editDocument');
  const peers = meshState.peers.map((peer) => ({ ...peer, color: caretColors.get(peer.uid) ?? peer.color }));
  const bar = <LiveBar peers={peers} status={meshState.status} saveState={saveState.value} savedAt={saveState.at} />;
  const people = <LivePeople peers={peers} />;
  const back = () => host?.showHome();

  if (session.item.kind === 'doc' && session.content.kind === 'doc' && loadedEditors.doc) {
    const DocEditor = loadedEditors.doc;
    if (waiting && previewBinding) {
      return (
        <DocEditor
          key="preview"
          meta={meta}
          content={session.content}
          onSave={async () => true}
          onRename={() => undefined}
          onBack={back}
          live={{ ydoc: previewBinding.ydoc, awareness: previewBinding.awareness, user: { name: session.store.user.name, color: colorForUid(session.store.user.uid) }, seed: true, readOnly: true, bar, people, onSeeded: () => undefined }}
        />
      );
    }
    return (
      <DocEditor
        key="live"
        meta={meta}
        content={session.content}
        onSave={(next, content) => onSave(next, content)}
        onRename={() => undefined}
        onBack={back}
        live={{
          ydoc: session.live.ydoc,
          awareness: session.live.awareness,
          user: { name: session.store.user.name, color: colorForUid(session.store.user.uid) },
          seed: session.opened === 'seed' || seedLate,
          readOnly,
          bar,
          people,
          onSeeded: () => { void session.live.save(true).then(() => ui.toast('Đã bật sửa chung cho tài liệu này.')); },
        }}
      />
    );
  }
  const liveUser = { uid: session.store.user.uid, name: session.store.user.name, color: colorForUid(session.store.user.uid) };
  const previewing = Boolean(waiting && previewBinding);
  const structured = previewing && previewBinding
    ? { ydoc: previewBinding.ydoc, awareness: previewBinding.awareness, user: liveUser, readOnly: true, bar, people }
    : { ydoc: session.live.ydoc, awareness: session.live.awareness, user: liveUser, readOnly, bar, people };
  const editorKey = previewing ? 'preview' : 'live';
  const current = openedContent ?? session.content;
  if (current.kind === 'sheet' && loadedEditors.sheet) {
    const SheetEditor = loadedEditors.sheet;
    return <SheetEditor key={editorKey} meta={meta} content={current} onSave={(next, content) => onSave(next, content)} onRename={() => undefined} onBack={back} live={structured} />;
  }
  if (current.kind === 'slide' && loadedEditors.slide) {
    const SlideEditor = loadedEditors.slide;
    return <SlideEditor key={editorKey} meta={meta} content={current} onSave={(next, content) => onSave(next, content)} onRename={() => undefined} onBack={back} live={structured} />;
  }
  return <SharedMessage icon={<Users size={32} />} title="Chưa hỗ trợ" text="Loại tài liệu này chưa sửa chung được." action={<TmButton onClick={back}>Về trang chủ</TmButton>} />;
}

