import { suiteLogos } from './lib/suiteBranding';
import { Authentication, useAccount } from './components/Authentication';
import { WorkspaceContext, useWorkspace } from './lib/storage';
import { wasLaunchedByRequest, keepEditorDuring, requestHome, startReturningHome, takeLaunchRequests } from './lib/nativeHome';
import { documentWindowId } from './lib/nativeLibrary';
import { accountWorkspace, draftWorkspace, syncedWorkspace } from './lib/workspaces';
import { WorkspaceStatus } from './components/WorkspaceStatus';
import { DesktopUpdater } from './components/DesktopUpdater';
import { WebUpdateNotice } from './components/WebUpdateNotice';
import { DesktopCloseGuard } from './components/DesktopCloseGuard';
import { DocumentTabs, useDocumentTabs } from './components/DocumentTabs';
import { addToTabSession, createTabBootGuard, readTabSession, tabFrameId, tabHost } from './lib/documentTabs';
import { saveActiveDocumentForExit } from './lib/documentCloser';
import { createDesktopFileQueue } from './lib/desktopFileQueue';
import { newFileId } from './lib/fileIds';
import { copySourceFile, removeSourceFile, saveSourceFile } from './lib/sourceFiles';
import { guarded, isNewName, localDateStamp, renamePatch, withExtension } from './lib/shellActions';
import { importErrorMessage } from './lib/importErrors';
import { announceExternalRename, createRenameKeeper } from './lib/externalRename';
import { workspaceLifecycle } from './lib/workspaceLifecycle';
import { DesktopSignIn, isDesktopSignInRequest } from './components/DesktopSignIn';
import { isDesktop } from './lib/desktop';
import { EDITOR_LOADING_Z_INDEX } from './lib/layers';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { lazy, Suspense, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import Home from './components/Home';
import { isSharedTabId, rememberSharedMeta, sharedMeta } from './lib/live/sharedTabs';
import type { SharedOpen } from './components/teams/TeamsPage';
import { formatFileSize } from './lib/imageFormatNames';
import { UiProvider, useUi } from './components/ui';
import {
  estimateStorage,
  defaultPage,
  type FileMeta,
  type FileContent,
  type DocContent,
  type SheetContent,
  type PdfContent,
  type SlideContent,
  type ImageContent,
} from './lib/storage';
import { blankDoc, sampleDocHtml, sampleWorkbook } from './lib/templates';
import { blankPresentation, businessPitchPresentation, createSlideFromLayout } from './lib/slideTemplates';
import type { PresentationData } from './lib/slideTypes';
import { emptyWorkbook } from './lib/workbookBasics';
import { downloadBlob } from './lib/download';
import { isChunkLoadError, reloadOnceForStaleChunk } from './lib/staleChunk';
import type { FileKind } from './lib/storage';
import { loadEditor, loadedEditors, preloadEditor, type EditorKind } from './lib/editorModules';
import { decodeTextFile, importConversionOf, importReaderName, importTargetOf, isOleContainer } from './lib/importTarget';
import { excelCompatExtension } from './lib/excelCompatFormats';
import { getSettings } from './lib/appSettings';
import { createWindowSaves, openWindowSaveChannel } from './lib/windowSaves';
import { createDraftSession, discardUnsaved, loadCurrentContent, pruneUnsaved, sameDocument, withCurrentContents } from './lib/unsavedChanges';
import { SettingsHost } from './components/settings/SettingsHost';
import { registerBackupActions } from './components/settings/settingsShared';
import type { DesktopFileBatch } from './lib/desktopFileQueue';

const SharedFrame = lazy(() => import('./components/teams/SharedFrame').then((module) => ({ default: module.SharedFrame })));

const STARTUP_KEY = 'office-startup-done';
const LAUNCH_FILE_WAIT_MS = 4000;

function useLoadedEditors(kind: EditorKind | null, onError: (error: unknown) => void) {
  const [, setLoaded] = useState(0);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  useEffect(() => {
    if (!kind || loadedEditors[kind]) return;
    let alive = true;
    loadEditor(kind).then(() => { if (alive) setLoaded((count) => count + 1); }, (error) => { if (alive) errorRef.current(error); });
    return () => { alive = false; };
  }, [kind]);
  return loadedEditors;
}

const OPEN_FAILED = 'Không mở được tài liệu này. Có thể tệp đã bị xoá hoặc chuyển vào thùng rác.';
const BOOT_FAILED = 'Chưa mở được tài liệu. Hãy thử mở lại từ trang chủ.';

function EditorLoading({ kind }: { kind?: FileKind }) {
  return (
    <div role="status" aria-label="Đang tải trình soạn thảo" style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#f6f7fb', zIndex: EDITOR_LOADING_Z_INDEX }}>
      <div className="desktop-splash-content">
        <div className="desktop-splash-mark">
          <svg className="desktop-splash-ring" viewBox="0 0 132 132"><circle className="desktop-splash-track" cx="66" cy="66" r="64" /><circle className="desktop-splash-arc" cx="66" cy="66" r="64" /></svg>
          <div className="desktop-splash-tile"><img src={kind ? suiteLogos[kind] : '/logo-icon-256.webp'} alt="" width="62" height="62" /></div>
        </div>
        <p className="desktop-splash-name">Office<img src="/brand-23.png" alt="23" style={{ height: '1.1em', width: 'auto', verticalAlign: '-0.18em', marginLeft: '0.22em' }} /></p>
      </div>
    </div>
  );
}

function MainApp({ onEditing, frameId }: { onEditing: (editing: boolean) => void; frameId: string | null }) {
  const ui = useUi();
  const toast = ui.toast;
  const { user, ready, login } = useAccount();
  const storage = useWorkspace();
  const tabs = useDocumentTabs();
  const host = useMemo(() => (frameId ? tabHost() : null), [frameId]);
  const { listFiles, loadContent, saveFile, updateMeta, removeFile, exportBackup, importBackup } = useWorkspace();
  const [files, setFiles] = useState<FileMeta[]>([]);
  const [activeMeta, setActiveMeta] = useState<FileMeta | null>(null);
  const [activeContent, setActiveContent] = useState<FileContent | null>(null);
  const [openedUnsaved, setOpenedUnsaved] = useState(false);
  const [bootError, setBootError] = useState('');
  const bootGuard = useRef<ReturnType<typeof createTabBootGuard> | null>(null);
  const activeEditorKind = activeMeta && activeContent && activeMeta.kind === activeContent.kind ? activeMeta.kind : null;
  const editors = useLoadedEditors(activeEditorKind, (error) => {
    if (isChunkLoadError(error) && reloadOnceForStaleChunk()) return;
    console.error(error);
    bootGuard.current?.finish();
    setBootError('Không tải được trình soạn thảo. Hãy thử lại.');
  });
  const [storageInfo, setStorageInfo] = useState<{ usage: number; quota: number } | null>(null);

  const initialized = useRef<typeof storage | null>(null);
  const currentStorage = useRef(storage);
  currentStorage.current = storage;

  const activeDocument = useRef(activeMeta);
  activeDocument.current = activeMeta;
  const hasDocument = Boolean(activeMeta);
  const [renames] = useState(createRenameKeeper);
  const [draft] = useState(createDraftSession);
  const [windowSaves] = useState(createWindowSaves);
  const [reloads, setReloads] = useState(0);
  const saveChannel = useRef<ReturnType<typeof openWindowSaveChannel>>(null);

  const showDocument = (meta: FileMeta, content: FileContent) => {
    if (!frameId) { tabs?.open(meta, content); return; }
    if (activeDocument.current) { host?.open(meta, content); return; }
    activeDocument.current = meta;
    setActiveMeta(meta);
    setActiveContent(content);
  };

  const focusOpenTab = (meta: FileMeta) => {
    if (frameId || !tabs?.isOpen(meta.id)) return false;
    tabs.open(meta);
    void updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
    return true;
  };

  useEffect(() => {
    if (!frameId) return;
    onEditing(Boolean(activeMeta));
    syncedWorkspace(storage)?.setActiveFile(activeMeta?.id ?? null);
    return () => { syncedWorkspace(storage)?.setActiveFile(null); onEditing(false); };
  }, [frameId, activeMeta?.id, storage, onEditing]);

  useEffect(() => {
    if (frameId) return;
    let mounted = true;
    const stop = syncedWorkspace(storage)?.subscribe(() => {
      void storage.listFiles().then((list) => { if (mounted) setFiles(list); }).catch(() => undefined);
    });
    return () => { mounted = false; stop?.(); };
  }, [frameId, storage]);

  useEffect(() => {
    if (!frameId) return;
    setBootError('');
    const guard = createTabBootGuard(() => setBootError('Mở tài liệu mất nhiều thời gian hơn dự kiến. Hãy thử lại hoặc quay về trang chủ.'));
    bootGuard.current = guard;
    return () => guard.cancel();
  }, [frameId, storage]);

  const editorReady = Boolean(activeEditorKind && editors[activeEditorKind]);
  useEffect(() => {
    if (editorReady) bootGuard.current?.finish();
  }, [editorReady, storage]);

  useEffect(() => {
    if (!frameId || !ready) return;
    let alive = true;
    const guard = bootGuard.current;
    if (!guard?.isActive()) return;
    const boot = async () => {
      const handed = host?.take(frameId);
      const copy = handed ? structuredClone(handed) : null;
      const meta = copy?.meta ?? (await storage.listFiles()).find((file) => file.id === frameId && !file.deletedAt);
      const content = copy?.content ?? (meta ? await storage.loadContent(meta.id) : undefined);
      if (!alive || !guard.isActive()) return;
      if (!meta || !content || content.kind !== meta.kind) { guard.finish(); setBootError(OPEN_FAILED); return; }
      const scope = user?.uid ?? null;
      let found = await draft.open(scope, meta, content);
      let opened = content;
      let unsaved = false;
      if (!found && !guard.isActive()) return;
      while (found && !unsaved) {
        guard.finish();
        const at = new Date(found.copy.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
        const restore = Boolean(await ui.ask({
          title: 'Mở lại thay đổi chưa lưu?',
          message: found.savedSince
            ? `“${meta.name}” có thay đổi chưa lưu từ lúc ${at}, và bản đã lưu cũng đã thay đổi sau khi bạn bắt đầu sửa. Mở thay đổi chưa lưu rồi bấm Lưu sẽ thay thế bản đã lưu. Nếu mở bản đã lưu, thay đổi chưa lưu vẫn được giữ cho tới khi bạn sửa tiếp.`
            : `“${meta.name}” có thay đổi chưa lưu từ lúc ${at}. Bạn có thể tiếp tục với các thay đổi đó, hoặc mở bản đã lưu (thay đổi chưa lưu vẫn được giữ cho tới khi bạn sửa tiếp).`,
          confirmText: 'Mở thay đổi chưa lưu',
          cancelText: 'Mở bản đã lưu',
        }));
        if (!alive) return;
        await draft.choose(found.copy, restore);
        if (!alive) return;
        if (restore) { opened = found.copy.content; unsaved = true; }
        found = draft.next();
      }
      if (!alive) return;
      activeDocument.current = meta;
      windowSaves.opened(meta, content);
      setOpenedUnsaved(unsaved);
      setActiveMeta(meta);
      setActiveContent(opened);
    };
    boot().catch((error: unknown) => {
      if (!alive || !guard.isActive()) return;
      console.error('Document tab could not start', error);
      guard.finish();
      setBootError(BOOT_FAILED);
    });
    return () => { alive = false; };
  }, [frameId, ready, storage, host]);

  useEffect(() => {
    if (!frameId || !host || !hasDocument) return;
    return host.attach(frameId, {
      save: async () => {
        if (!(await saveActiveDocumentForExit())) return false;
        try {
          await draft.ensure((id) => currentStorage.current.loadContent(id));
          return true;
        } catch {
          ui.toast('Chưa giữ được thay đổi trên máy. Hãy bấm Lưu (Ctrl+S) để không mất nội dung.', true);
          return false;
        }
      },
      rename: (name) => {
        const current = activeDocument.current;
        if (!current) return;
        if (announceExternalRename(name)) renames.clear();
        else renames.renamed(current.name, name);
        setActiveMeta({ ...current, name });
      },
    });
  }, [frameId, host, hasDocument, renames, draft]);

  useEffect(() => {
    if (!frameId || !hasDocument) return;
    const scope = user?.uid ?? null;
    let alive = true;
    const adopt = async (id: string) => {
      if (document.fullscreenElement) return;
      const meta = (await storage.listFiles()).find((file) => file.id === id && !file.deletedAt);
      const content = meta && await storage.loadContent(id);
      const base = windowSaves.basedOn();
      if (!alive || !meta || !content || meta.updatedAt === base || activeDocument.current?.id !== id) return;
      if (!(await saveActiveDocumentForExit()) || !alive || windowSaves.basedOn() !== base) return;
      if (draft.startSave().copy) {
        ui.toast('Tệp này vừa được lưu ở cửa sổ khác. Khi bạn bấm Lưu, bản kia sẽ được giữ trong Lịch sử phiên bản.');
        return;
      }
      activeDocument.current = meta;
      windowSaves.opened(meta, content);
      await draft.open(scope, meta, content);
      if (!alive) return;
      setOpenedUnsaved(false);
      setActiveMeta(meta);
      setActiveContent(content);
      setReloads((count) => count + 1);
      host?.updateMeta(meta);
      ui.toast('Tệp vừa được sửa ở cửa sổ khác. Đã mở nội dung mới nhất.');
    };
    let turn: Promise<unknown> = Promise.resolve();
    saveChannel.current = openWindowSaveChannel((notice) => {
      if (notice.scope !== scope || notice.id !== activeDocument.current?.id) return;
      turn = turn.then(() => adopt(notice.id)).catch((error) => console.warn('A save from another window could not be shown', error));
    });
    return () => {
      alive = false;
      saveChannel.current?.close();
      saveChannel.current = null;
    };
  }, [frameId, hasDocument, storage, host, draft, windowSaves, ui, user?.uid]);

  useEffect(() => {
    if (!hasDocument) return;
    const ensure = () => { void draft.ensure((id) => currentStorage.current.loadContent(id)).catch(() => undefined); };
    const hidden = () => { if (document.visibilityState === 'hidden') ensure(); };
    window.addEventListener('pagehide', ensure);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', ensure);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [hasDocument, draft]);

  useEffect(() => {
    if (!frameId || !host) return;
    const sync = syncedWorkspace(storage);
    if (!sync) return;
    sync.setOpenFiles(host.openIds());
    return host.subscribe(frameId, (ids) => sync.setOpenFiles(ids));
  }, [frameId, host, storage]);

  // Refresh files list and storage
  const refreshFiles = useCallback(async () => {
    const list = await listFiles();
    setFiles(list);
    const est = await estimateStorage();
    if (est) setStorageInfo(est);
  }, [listFiles]);

  const refreshFilesSoon = () => { void refreshFiles().catch(() => undefined); };

  const handleCloseEditor = () => {
    host?.showHome();
  };

  const homeVisible = tabs?.homeVisible ?? false;
  useEffect(() => {
    if (!frameId && homeVisible) void refreshFiles().catch(() => undefined);
  }, [frameId, homeVisible, refreshFiles]);

  // Initial load & seed default files if empty
  useEffect(() => {
    if (frameId || initialized.current === storage) return;
    initialized.current = storage;
    const init = async () => {
      const list = await listFiles();
      void pruneUnsaved(user?.uid ?? null, list.map((item) => item.id)).catch(() => undefined);
      if (list.length === 0 && !user) {
        // Seed initial Word doc
        const docId = newFileId('doc');
        const docMeta: FileMeta = {
          id: docId,
          name: 'Kế hoạch hoạt động quý IV.docx',
          kind: 'doc',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: true,
          deletedAt: null,
          size: 15400,
          preview: 'CÔNG TY MINH SPARK · BÁO CÁO NỘI BỘ - Kế hoạch hoạt động quý IV/2026',
        };
        const docContent: DocContent = {
          kind: 'doc',
          json: sampleDocHtml() as any,
          page: defaultPage(),
        };
        await saveFile(docMeta, docContent);

        // Seed initial Excel sheet
        const sheetId = `sheet-${Date.now() + 1}`;
        const sheetMeta: FileMeta = {
          id: sheetId,
          name: 'Báo cáo ngân sách quý IV.xlsx',
          kind: 'sheet',
          createdAt: Date.now() + 1,
          updatedAt: Date.now() + 1,
          openedAt: Date.now() + 1,
          starred: false,
          deletedAt: null,
          size: 28500,
          preview: 'Ngân sách hoạt động quý IV/2026 - Chi tiêu nhân sự, marketing, công nghệ',
        };
        const sheetContent: SheetContent = {
          kind: 'sheet',
          workbook: sampleWorkbook('Báo cáo ngân sách'),
        };
        await saveFile(sheetMeta, sheetContent);

        // Seed initial PDF doc
        const pdfId = `pdf-${Date.now() + 2}`;
        const pdfMeta: FileMeta = {
          id: pdfId,
          name: 'Quy chuẩn văn phòng số.pdf',
          kind: 'pdf',
          createdAt: Date.now() + 2,
          updatedAt: Date.now() + 2,
          openedAt: Date.now() + 2,
          starred: false,
          deletedAt: null,
          size: 18400,
          preview: 'Văn bản PDF đã được kiểm duyệt chữ ký số. Cần chuẩn hoá định dạng trang trước khi ban hành.',
        };
        const pdfContent: PdfContent = {
          kind: 'pdf',
          pageCount: 3,
        };
        await saveFile(pdfMeta, pdfContent);

        // Seed initial Slide presentation
        const slideId = `slide-${Date.now() + 3}`;
        const slideMeta: FileMeta = {
          id: slideId,
          name: 'Kế hoạch phát triển & Báo cáo quý.pptx',
          kind: 'slide',
          createdAt: Date.now() + 3,
          updatedAt: Date.now() + 3,
          openedAt: Date.now() + 3,
          starred: false,
          deletedAt: null,
          size: 32000,
          preview: 'Chiến lược kinh doanh & Tăng trưởng 2026 — Công ty Minh Spark',
        };
        const slideContent: SlideContent = {
          kind: 'slide',
          presentation: businessPitchPresentation(),
        };
        await saveFile(slideMeta, slideContent);

        if (initialized.current === storage) setFiles(await listFiles());
      } else {
        if (initialized.current === storage) setFiles(list);
      }

      const est = await estimateStorage();
      if (est) setStorageInfo(est);
    };

    init().catch((error: unknown) => {
      console.error('Workspace could not be read', error);
      if (initialized.current === storage) toast('Chưa đọc được danh sách tài liệu trên máy. Hãy thử lại.', true);
    });
  }, [frameId, listFiles, saveFile, storage, user]);

  const createFailed = () => ui.toast('Chưa tạo được tài liệu mới. Bộ nhớ trên máy có thể đã đầy, hãy giải phóng dung lượng rồi thử lại.', true);
  const actionFailed = () => ui.toast('Chưa thực hiện được thao tác với tệp. Hãy thử lại.', true);

  // Open Document
  const handleOpenDoc = async (meta: FileMeta) => {
    if (focusOpenTab(meta)) return;
    try {
      preloadEditor(meta.kind);
      ui.showBusy('Đang mở tài liệu…');
      const content = await loadContent(meta.id);
      if (content && content.kind === 'doc') {
        showDocument(meta, content);
        await updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
      } else {
        ui.toast('Không tìm thấy nội dung tài liệu', true);
      }
    } catch {
      ui.toast('Lỗi khi mở tài liệu', true);
    } finally {
      ui.showBusy(null);
    }
  };

  // Open Spreadsheet
  const handleOpenSheet = async (meta: FileMeta) => {
    if (focusOpenTab(meta)) return;
    try {
      preloadEditor(meta.kind);
      ui.showBusy('Đang mở bảng tính…');
      const content = await loadContent(meta.id);
      if (content && content.kind === 'sheet') {
        showDocument(meta, content);
        await updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
      } else {
        ui.toast('Không tìm thấy nội dung bảng tính', true);
      }
    } catch {
      ui.toast('Lỗi khi mở bảng tính', true);
    } finally {
      ui.showBusy(null);
    }
  };

  // Create new Word Doc
  const handleCreateDoc = guarded(async (templateHtml?: string, templateName?: string) => {
    preloadEditor('doc');
    const id = newFileId('doc');
    const name = withExtension(templateName || (templateHtml ? 'Báo cáo mẫu' : 'Tài liệu mới'), '.docx');
    const meta: FileMeta = {
      id,
      name,
      kind: 'doc',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 1024,
      preview: '',
    };
    const content: DocContent = {
      kind: 'doc',
      json: (templateHtml || blankDoc()) as any,
      page: defaultPage(),
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo văn bản Word mới');
  }, createFailed);

  // Create new Excel Sheet
  const handleCreateSheet = guarded(async (templateWorkbook?: SheetContent['workbook']) => {
    preloadEditor('sheet');
    const id = newFileId('sheet');
    const baseName = templateWorkbook?.name
      ? templateWorkbook.name.replace(/\.(xlsx|xlsm|xls|csv|tsv)$/i, '')
      : 'Bảng tính mới';
    const name = `${baseName}.xlsx`;
    const meta: FileMeta = {
      id,
      name,
      kind: 'sheet',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 2048,
      preview: '',
    };
    const content: SheetContent = {
      kind: 'sheet',
      workbook: templateWorkbook || emptyWorkbook('Sheet1'),
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo bảng tính 23 Sheets mới');
  }, createFailed);

  // Open PDF Document
  const handleOpenPdf = async (meta: FileMeta) => {
    if (focusOpenTab(meta)) return;
    try {
      preloadEditor(meta.kind);
      ui.showBusy('Đang mở tài liệu PDF…');
      const content = await loadContent(meta.id);
      if (content && content.kind === 'pdf') {
        showDocument(meta, content);
        await updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
      } else {
        ui.toast('Không tìm thấy nội dung tài liệu PDF', true);
      }
    } catch {
      ui.toast('Lỗi khi mở tài liệu PDF', true);
    } finally {
      ui.showBusy(null);
    }
  };

  // Create new PDF Document
  const handleCreatePdf = guarded(async () => {
    preloadEditor('pdf');
    const [{ createBlankPdf }, { pdfBytesToDataUrl }] = await Promise.all([import('./editors/pdf/pdfTools'), import('./editors/pdf/pdfBytes')]);
    const blank = await createBlankPdf();
    const id = newFileId('pdf');
    const name = 'Tài liệu mới.pdf';
    const meta: FileMeta = {
      id,
      name,
      kind: 'pdf',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: blank.bytes.length,
      preview: '23 PDF — Bộ công cụ xử lý và ký số PDF chuyên nghiệp',
    };
    const content: PdfContent = {
      kind: 'pdf',
      pdfDataUrl: await pdfBytesToDataUrl(blank.bytes),
      pageCount: blank.pageCount,
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo tài liệu 23 PDF mới');
  }, createFailed);

  // Open Slide Presentation
  const handleOpenSlide = async (meta: FileMeta) => {
    if (focusOpenTab(meta)) return;
    try {
      preloadEditor(meta.kind);
      ui.showBusy('Đang mở bài thuyết trình…');
      const content = await loadContent(meta.id);
      if (content && content.kind === 'slide') {
        showDocument(meta, content);
        await updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
      } else {
        ui.toast('Không tìm thấy nội dung bài thuyết trình', true);
      }
    } catch {
      ui.toast('Lỗi khi mở bài thuyết trình', true);
    } finally {
      ui.showBusy(null);
    }
  };

  // Create new Slide Presentation
  const handleCreateSlide = guarded(async (templatePres?: PresentationData) => {
    preloadEditor('slide');
    const id = newFileId('slide');
    const name = withExtension(templatePres?.title || 'Bài thuyết trình mới', '.pptx');
    const meta: FileMeta = {
      id,
      name,
      kind: 'slide',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 8192,
      preview: '23 Slides — Bài thuyết trình phong cách Microsoft PowerPoint',
    };
    const content: SlideContent = {
      kind: 'slide',
      presentation: templatePres || blankPresentation(),
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo bài thuyết trình 23 Slides mới');
  }, createFailed);


  // Open Image Document
  const handleOpenImage = async (meta: FileMeta) => {
    if (focusOpenTab(meta)) return;
    try {
      preloadEditor(meta.kind);
      ui.showBusy('Đang mở hình ảnh…');
      const content = await loadContent(meta.id);
      if (content && content.kind === 'image') {
        showDocument(meta, content);
        await updateMeta(meta.id, { openedAt: Date.now() }).catch(() => undefined);
      } else {
        ui.toast('Không tìm thấy nội dung hình ảnh', true);
      }
    } catch {
      ui.toast('Lỗi khi mở hình ảnh', true);
    } finally {
      ui.showBusy(null);
    }
  };

  const handleCreateDocWithImage = guarded(async (imageDataUrl: string, imageName: string) => {
    preloadEditor('doc');
    const id = newFileId('doc');
    const name = `Tài liệu có ảnh ${imageName.replace(/\.[^/.]+$/, '')}.docx`;
    const html = `<p><img src="${imageDataUrl}" alt="${imageName}" style="max-width:100%" /></p><p></p>`;
    const meta: FileMeta = {
      id,
      name,
      kind: 'doc',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 2048,
      preview: `Văn bản chèn ảnh ${imageName}`,
    };
    const content: DocContent = {
      kind: 'doc',
      json: html as any,
      page: defaultPage(),
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo tài liệu 23 Docs từ hình ảnh');
  }, createFailed);

  const handleCreateSlideWithImage = guarded(async (imageDataUrl: string, imageName: string) => {
    preloadEditor('slide');
    const id = newFileId('slide');
    const name = `Trình chiếu ${imageName.replace(/\.[^/.]+$/, '')}.pptx`;
    const slide = createSlideFromLayout('blank', 0);
    slide.elements = [
      {
        id: 'el-title',
        type: 'text',
        x: 10,
        y: 8,
        width: 80,
        height: 12,
        text: imageName,
        fontSize: 28,
        fontWeight: 'bold',
      },
      {
        id: 'el-img',
        type: 'image',
        src: imageDataUrl,
        x: 10,
        y: 22,
        width: 80,
        height: 70,
      },
    ];
    const presentation: PresentationData = {
      title: name,
      aspectRatio: '16:9',
      themeId: 'office-classic',
      slides: [slide],
    };
    const meta: FileMeta = {
      id,
      name,
      kind: 'slide',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 4096,
      preview: `Bài thuyết trình chèn ảnh ${imageName}`,
    };
    const content: SlideContent = {
      kind: 'slide',
      presentation,
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo bài thuyết trình 23 Slides từ hình ảnh');
  }, createFailed);

  const handleCreateSheetWithImage = guarded(async (imageDataUrl: string, imageName: string) => {
    preloadEditor('sheet');
    const id = newFileId('sheet');
    const name = `Bảng tính ${imageName.replace(/\.[^/.]+$/, '')}.xlsx`;
    let wb;
    try {
      const { rasterizeToPng, buildImageWorkbookBlob } = await import('./lib/sheetFromImage');
      const picture = await rasterizeToPng(imageDataUrl);
      const blob = await buildImageWorkbookBlob(picture.url, picture.width, picture.height, imageName.replace(/\.[^/.]+$/, ''));
      const { importSpreadsheet } = await import('./lib/xlsxConvert');
      wb = await importSpreadsheet(await blob.arrayBuffer(), name);
    } catch {
      ui.toast('Chưa chèn được hình ảnh vào bảng tính. Hãy thử lại với ảnh khác.', true);
      return;
    }
    const meta: FileMeta = {
      id,
      name,
      kind: 'sheet',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      openedAt: Date.now(),
      starred: false,
      deletedAt: null,
      size: 2048,
      preview: `Bảng tính đính kèm ảnh ${imageName}`,
    };
    const content: SheetContent = {
      kind: 'sheet',
      workbook: wb,
    };
    await saveFile(meta, content);
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast('Đã tạo bảng tính 23 Sheets từ hình ảnh');
  }, createFailed);

  // Import file (.docx, .xlsx, .csv) with password decryption support
  const handleImportFile = async (file: File): Promise<boolean> => {
    try {
      ui.showBusy(`Đang xử lý ${file.name}…`);
      const target = importTargetOf(file.name);
      if (!target) throw new Error('Định dạng tệp không được hỗ trợ');
      preloadEditor(target.editor);
      const buffer = await file.arrayBuffer();
      let bytes: Uint8Array<any> = new Uint8Array(buffer);
      if (/\.xml$/i.test(file.name)) {
        const { detectWordXml, flatOpcToDocx, WORD_2003_MESSAGE } = await import('./lib/wordXml');
        const wordXml = detectWordXml(bytes);
        if (wordXml === 'word-2003') throw new Error(WORD_2003_MESSAGE);
        if (wordXml === 'flat-opc') {
          const docx = await flatOpcToDocx(bytes);
          return await handleImportFile(new File([docx as BlobPart], file.name.replace(/\.xml$/i, '.docx')));
        }
      }
      const isDoc = target?.format === 'word';
      const isText = target?.format === 'text';
      const isXls = target?.format === 'spreadsheet';
      const isPdf = target?.format === 'pdf';
      const isPpt = target?.format === 'presentation';
      const isImage = target?.format === 'image';

      // Check if file is encrypted with MS Office agile encryption
      const officeCrypto = isOleContainer(bytes) ? await import('./lib/officeCrypto') : null;
      if (officeCrypto?.isEncryptedOffice(bytes)) {
        const { decryptOfficeFile, DEFAULT_EXCEL_PASSWORD, WrongPasswordError } = officeCrypto;
        ui.showBusy('Đang thử mở khoá tệp bảo vệ…');
        let unlocked = false;
        let plainBytes: Uint8Array | null = null;

        // Try default VelvetSweatshop password first
        try {
          plainBytes = await decryptOfficeFile(bytes, DEFAULT_EXCEL_PASSWORD);
          unlocked = true;
        } catch (error) {
          if (!(error instanceof WrongPasswordError)) throw (await import('./lib/importConversion')).encryptedFileError(error);
        }

        while (!unlocked) {
          ui.showBusy(null);
          const res = await ui.ask({
            title: 'Tệp được bảo vệ bằng mật khẩu',
            message: `Tệp "${file.name}" đã được mã hoá bằng mật khẩu của Microsoft Office. Vui lòng nhập mật khẩu để mở:`,
            fields: [{ name: 'password', label: 'Mật khẩu', type: 'password', placeholder: 'Nhập mật khẩu tệp…' }],
            confirmText: 'Mở khoá',
            cancelText: 'Huỷ bỏ',
          });

          if (!res || !res.password) {
            ui.toast('Đã huỷ mở tệp mã hoá');
            return false;
          }

          ui.showBusy('Đang giải mã tệp…');
          try {
            plainBytes = await decryptOfficeFile(bytes, String(res.password));
            unlocked = true;
          } catch (error) {
            if (!(error instanceof WrongPasswordError)) throw (await import('./lib/importConversion')).encryptedFileError(error);
            ui.toast('Mật khẩu không chính xác, vui lòng thử lại', true);
          }
        }

        if (plainBytes) {
          bytes = plainBytes;
        }
      }

      const compat = excelCompatExtension(file.name)
        ? await (await import('./lib/excelCompat')).resolveExcelCompat(file.name, bytes) : null;
      if (compat) bytes = compat.bytes;
      const sourceName = compat?.name ?? file.name;
      const conversion = importConversionOf(sourceName, bytes);
      if (conversion) {
        ui.showBusy(`Đang chuyển "${file.name}" sang ${conversion.target.toUpperCase()} để mở…`);
        const { convertForImport } = await import('./lib/importConversion');
        bytes = await convertForImport(file.name, bytes, conversion, { onProgress: (message) => ui.showBusy(message) });
      }

      // Convert decrypted or plain buffer into document or sheet
      if (isDoc) {
        ui.showBusy('Đang chuyển đổi tệp Word…');
        const { importDocxFull } = await import('./lib/docxImport');
        const imported = await importDocxFull(bytes.buffer as ArrayBuffer).catch(async () => {
          const { importDocx } = await import('./lib/docxConvert');
          return { html: await importDocx(bytes.buffer as ArrayBuffer), page: defaultPage(), notice: undefined };
        });
        const id = newFileId('doc');
        const meta: FileMeta = {
          id,
          name: file.name,
          kind: 'doc',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: false,
          deletedAt: null,
          size: file.size,
          preview: '',
        };
        const content: DocContent = {
          kind: 'doc',
          json: imported.html as any,
          page: imported.page,
        };
        await saveFile(meta, content);
        if (/\.docx$/i.test(file.name)) await saveSourceFile(id, { name: file.name, bytes: new Uint8Array(bytes) });
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(imported.notice ?? `Đã nạp tệp Word "${file.name}"`);
      } else if (isText) {
        const source = decodeTextFile(bytes);
        const { extractHtmlBody, markdownToHtml, textToHtml } = await import('./lib/docxImport');
        const html = /\.(md|markdown)$/i.test(file.name) ? markdownToHtml(source) : /\.txt$/i.test(file.name) ? textToHtml(source) : extractHtmlBody(source);
        const meta: FileMeta = { id: newFileId('doc'), name: file.name, kind: 'doc', createdAt: Date.now(), updatedAt: Date.now(), openedAt: Date.now(), starred: false, deletedAt: null, size: file.size, preview: '' };
        const content: DocContent = { kind: 'doc', json: html as any, page: defaultPage() };
        await saveFile(meta, content);
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(`Đã mở "${file.name}"`);
      } else if (isXls) {
        ui.showBusy('Đang đọc dữ liệu bảng tính…');
        const { importSpreadsheet } = await import('./lib/xlsxConvert');
        const readOriginal = () => importSpreadsheet(bytes.buffer as ArrayBuffer, importReaderName(sourceName, conversion));
        const { isLegacySpreadsheet, readLegacySpreadsheet } = await import('./lib/legacySpreadsheet');
        const workbook = !conversion && isLegacySpreadsheet(sourceName)
          ? await readLegacySpreadsheet(sourceName, bytes, importSpreadsheet, { onProgress: (message) => ui.showBusy(message) })
          : await readOriginal();
        const id = newFileId('sheet');
        const meta: FileMeta = {
          id,
          name: file.name,
          kind: 'sheet',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: false,
          deletedAt: null,
          size: file.size,
          preview: '',
        };
        const content: SheetContent = {
          kind: 'sheet',
          workbook,
        };
        await saveFile(meta, content);
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(compat?.notice ?? `Đã nạp bảng tính "${file.name}"`);
      } else if (isPdf) {
        ui.showBusy('Đang mở tệp PDF…');
        const { looksLikePdf, pdfBytesToDataUrl } = await import('./editors/pdf/pdfBytes');
        if (!looksLikePdf(bytes)) throw new Error('Nội dung tệp không phải PDF hợp lệ hoặc đã bị hỏng.');
        const id = newFileId('pdf');
        const meta: FileMeta = {
          id,
          name: file.name,
          kind: 'pdf',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: false,
          deletedAt: null,
          size: file.size,
          preview: 'Tệp PDF tải lên từ thiết bị',
        };
        const content: PdfContent = {
          kind: 'pdf',
          pdfDataUrl: await pdfBytesToDataUrl(bytes),
        };
        await saveFile(meta, content);
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(`Đã nạp tệp PDF "${file.name}"`);
      } else if (isPpt) {
        ui.showBusy('Đang đọc bài thuyết trình…');
        const { importPptxDetailed } = await import('./lib/pptxImport');
        const { presentation, report: pptxReport } = await importPptxDetailed(bytes.buffer as ArrayBuffer, file.name);
        const id = newFileId('slide');
        const meta: FileMeta = {
          id,
          name: file.name,
          kind: 'slide',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: false,
          deletedAt: null,
          size: file.size,
          preview: `Bài thuyết trình PowerPoint ${presentation.slides.length} trang chiếu`,
        };
        const content: SlideContent = {
          kind: 'slide',
          presentation,
        };
        await saveFile(meta, content);
        if (/\.pptx$/i.test(file.name)) await saveSourceFile(id, { name: file.name, bytes: new Uint8Array(bytes) });
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(
          pptxReport.skipped.length > 0
            ? `Đã nạp "${file.name}": ${pptxReport.slides} trang, ${pptxReport.elements} đối tượng. Chưa đọc được: ${pptxReport.skipped.slice(0, 2).join('; ')}`
            : `Đã nạp bài thuyết trình "${file.name}": ${pptxReport.slides} trang, ${pptxReport.elements} đối tượng`
        );
      } else if (isImage) {
        ui.showBusy(`Đang nạp hình ảnh ${file.name}…`);
        const { readImageFile } = await import('./lib/imageFormats');
        const parsed = await readImageFile(file);
        const id = newFileId('image');
        const meta: FileMeta = {
          id,
          name: file.name,
          kind: 'image',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          openedAt: Date.now(),
          starred: false,
          deletedAt: null,
          size: file.size,
          preview: `${parsed.width} × ${parsed.height} · ${formatFileSize(file.size)}`,
        };
        const content: ImageContent = {
          kind: 'image',
          imageDataUrl: parsed.dataUrl,
          mimeType: parsed.mimeType,
          width: parsed.width,
          height: parsed.height,
        };
        await saveFile(meta, content);
        refreshFilesSoon();
        showDocument(meta, content);
        ui.toast(`Đã nạp hình ảnh "${file.name}"`);
      } else {
        ui.toast('Định dạng tệp không được hỗ trợ', true);
        return false;
      }
      if (/\.(docm|dotm|pptm|potm|ppsm)$/i.test(file.name)) ui.toast('Định dạng đích không giữ macro VBA. Hãy giữ tệp gốc để tiếp tục sử dụng macro.', true);
      return true;
    } catch (err) {
      ui.toast(`“${file.name}”: ${importErrorMessage(err)}`, true);
      return false;
    } finally {
      ui.showBusy(null);
    }
  };

  const launchFiles = useRef((() => {
    let resolve: (hadFiles: boolean) => void = () => undefined;
    const promise = new Promise<boolean>((done) => { resolve = done; });
    return { promise, resolve };
  })());
  const importFromDesktop = useRef(handleImportFile);
  importFromDesktop.current = handleImportFile;
  const drainDesktopFiles = useRef<() => void>(() => {});
  useEffect(() => {
    if (frameId || documentWindowId() || !ready || !isDesktop()) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    const queue = createDesktopFileQueue({
      isEditing: () => workspaceLifecycle.isBlocked(),
      drain: async () => {
        const batch = await keepEditorDuring(invoke<DesktopFileBatch>('drain_open_files'));
        launchFiles.current.resolve(batch.files.length > 0);
        return batch;
      },
      read: (file) => {
        const target = importTargetOf(file.name);
        if (target) preloadEditor(target.editor);
        return keepEditorDuring(invoke<ArrayBuffer>('take_open_file', { id: file.id }));
      },
      open: (file) => keepEditorDuring(importFromDesktop.current(file)),
      notify: toast,
    });
    drainDesktopFiles.current = () => { void queue.resume(); };
    const stopLifecycle = workspaceLifecycle.subscribe(() => {
      if (!workspaceLifecycle.isBlocked()) void queue.resume();
    });
    void listen('office-open-files-changed', () => { void queue.request(true); }).then((stop) => {
      if (!alive) { stop(); return; }
      unlisten = stop;
      void queue.request();
    }).catch(() => {
      if (alive) toast('Chưa nhận được yêu cầu mở tệp từ hệ điều hành. Có thể dùng nút Mở tệp từ máy để thử lại.', true);
    });
    return () => { alive = false; queue.stop(); stopLifecycle(); unlisten?.(); drainDesktopFiles.current = () => {}; };
  }, [frameId, ready, storage, toast]);

  const waitForLaunchFiles = () => isDesktop()
    ? Promise.race([launchFiles.current.promise, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LAUNCH_FILE_WAIT_MS))])
    : Promise.resolve(false);
  const openSaved = async (meta: FileMeta) => {
    if (meta.kind === 'doc') await handleOpenDoc(meta);
    else if (meta.kind === 'sheet') await handleOpenSheet(meta);
    else if (meta.kind === 'slide') await handleOpenSlide(meta);
    else if (meta.kind === 'pdf') await handleOpenPdf(meta);
    else if (meta.kind === 'image') await handleOpenImage(meta);
  };
  const startupHandled = useRef(false);
  useEffect(() => {
    const mode = getSettings().startup;
    const hasRestoredTab = () => readTabSession(user?.uid).ids.some((id) => files.some((file) => file.id === id && !file.deletedAt));
    if (frameId || !ready || startupHandled.current || mode === 'home' || (!files.length && mode === 'lastDocument')) return;
    startupHandled.current = true;
    if (wasLaunchedByRequest()) return;
    try {
      if (sessionStorage.getItem(STARTUP_KEY)) return;
      sessionStorage.setItem(STARTUP_KEY, '1');
      if (mode === 'lastDocument' && hasRestoredTab()) return;
    } catch {
      return;
    }
    void waitForLaunchFiles().then((hadLaunchFile) => {
      if (hadLaunchFile || (mode === 'lastDocument' && hasRestoredTab())) return;
      if (mode === 'newDoc') { void handleCreateDoc(); return; }
      const last = files.filter((file) => !file.deletedAt).sort((a, b) => b.openedAt - a.openedAt)[0];
      if (!last) return;
      void openSaved(last);
    });
  }, [ready, files]);

  const showLaunchRequest = async (request: string) => {
    const [kind, id] = request.split(':');
    if (kind === 'open') {
      const meta = (await listFiles()).find((file) => file.id === id && !file.deletedAt);
      if (meta) await openSaved(meta);
      else toast('Không tìm thấy tài liệu này trên máy. Hãy kiểm tra trong thùng rác.', true);
    } else if (kind !== 'new') requestHome(request);
    else if (id === 'doc') await handleCreateDoc();
    else if (id === 'sheet') await handleCreateSheet();
    else if (id === 'slide') await handleCreateSlide();
    else if (id === 'pdf') await handleCreatePdf();
  };
  const launchHandled = useRef(false);
  useEffect(() => {
    if (frameId || !ready || launchHandled.current) return;
    launchHandled.current = true;
    const work = async () => {
      for (const request of takeLaunchRequests()) await showLaunchRequest(request);
      await waitForLaunchFiles();
    };
    void work().catch(actionFailed).finally(startReturningHome);
  }, [ready]);

  // Save current active document or sheet
  const handleSaveActive = async (edited: FileMeta, content: FileContent, explicit = false, touched?: boolean) => {
    const meta = renames.apply(edited);
    const scope = user?.uid ?? null;
    if (!explicit && !getSettings().autoSave) {
      try {
        const shown = activeDocument.current;
        if (shown?.id === meta.id && isNewName(meta.name, shown.name)) {
          await updateMeta(meta.id, renamePatch(meta.name));
          const renamed = { ...shown, name: meta.name };
          activeDocument.current = renamed;
          setActiveMeta(renamed);
          host?.updateMeta(renamed);
        }
        const [stored, listed] = await Promise.all([loadContent(meta.id).catch(() => undefined), listFiles().catch(() => null)]);
        if (!stored && listed && !listed.some((file) => file.id === meta.id)) {
          if (sameDocument(content, activeContent) && touched !== true) return true;
          await saveFile(meta, content);
          setActiveContent(content);
          refreshFilesSoon();
          ui.toast('Tệp này đã bị xoá vĩnh viễn ở cửa sổ khác. Bản đang mở đã được lưu lại để giữ thay đổi của bạn.');
          return true;
        }
        await draft.keep(scope, meta, content, stored);
        return true;
      } catch {
        ui.toast('Chưa giữ được thay đổi trên máy. Hãy bấm Lưu (Ctrl+S) để không mất nội dung.', true);
        return false;
      }
    }
    const started = draft.startSave();
    const store = async () => {
      const replacedOther = await windowSaves.save(storage, meta, content);
      saveChannel.current?.announce({ scope, id: meta.id });
      if (replacedOther) ui.toast('Tệp này cũng vừa được sửa ở cửa sổ khác. Bản đó được giữ trong Lịch sử phiên bản.');
    };
    try {
      if (explicit && !user) await store();
      const account = explicit ? await login() : user;
      if (explicit && user && !account) return false;
      const target = account ? accountWorkspace(account.uid) : storage;
      if (account && !user) {
        const id = `${meta.kind}-${crypto.randomUUID()}`;
        const versions = (await storage.listVersions(meta.id)).map((version) => ({ ...version, fileId: id }));
        await target.replaceFile({ ...meta, id }, content, versions);
        await copySourceFile(meta.id, id);
        addToTabSession(account.uid, id);
        const shell = frameId ? window.parent : window;
        shell.dispatchEvent(new (shell as Window & typeof globalThis).CustomEvent('office-open-saved', { detail: { uid: account.uid, id } }));
      } else if (user || !explicit) {
        await store();
      }
      await draft.saved(meta, touched ?? !sameDocument(content, activeContent), started, content);
      if (currentStorage.current === storage && activeDocument.current?.id === meta.id) {
        setActiveMeta(meta);
        setActiveContent(content);
        host?.updateMeta(meta);
        if (!frameId) setFiles(await target.listFiles());
      }
      return true;
    } catch {
      ui.toast('Chưa lưu được tài liệu. Nội dung đang soạn vẫn được giữ nguyên, hãy thử lại.', true);
      return false;
    }
  };

  const handleRenameActive = async (name: string) => {
    const shown = activeDocument.current ?? activeMeta;
    if (!shown || !isNewName(name, shown.name)) return;
    const renamed = renames.apply({ ...shown, name }, true);
    activeDocument.current = renamed;
    setActiveMeta(renamed);
    host?.updateMeta(renamed);
    try {
      await updateMeta(shown.id, renamePatch(name));
      if (!frameId) refreshFilesSoon();
    } catch {
      ui.toast('Chưa đổi được tên tệp. Nội dung đang soạn vẫn được giữ nguyên, hãy thử lại.', true);
    }
  };

  // Rename file
  const handleRename = guarded(async (file: FileMeta) => {
    const res = await ui.ask({
      title: 'Đổi tên tệp',
      fields: [{ name: 'name', label: 'Tên tệp mới', value: file.name }],
      confirmText: 'Lưu tên',
    });
    if (!res || !res.name) return;
    const newName = String(res.name).trim();
    if (newName && newName !== file.name) {
      await updateMeta(file.id, renamePatch(newName));
      await refreshFiles();
      tabs?.rename(file.id, newName);
      ui.toast('Đã đổi tên tệp');
    }
  }, actionFailed);

  // Duplicate file
  const handleCreateFromContent = guarded(async (name: string, content: FileContent) => {
    if (content.kind !== 'doc' && content.kind !== 'sheet' && content.kind !== 'slide' && content.kind !== 'pdf') return;
    preloadEditor(content.kind);
    const extension = content.kind === 'doc' ? '.docx' : content.kind === 'sheet' ? '.xlsx' : content.kind === 'pdf' ? '.pdf' : '.pptx';
    const base = name.replace(/\.(docx?|xlsx|xlsm|xls|pptx?|pdf)$/i, '').trim() || 'Tài liệu từ mẫu';
    const now = Date.now();
    const meta: FileMeta = { id: newFileId(content.kind), name: `${base}${extension}`, kind: content.kind, createdAt: now, updatedAt: now, openedAt: now, starred: false, deletedAt: null, size: JSON.stringify(content).length, preview: '' };
    await saveFile(meta, structuredClone(content));
    refreshFilesSoon();
    showDocument(meta, content);
    ui.toast(`Đã tải mẫu về máy: “${meta.name}”. Đây là bản riêng của bạn, người khác không thấy thay đổi.`);
  }, createFailed);

  const handleOpenShared: SharedOpen = (item) => {
    preloadEditor(item.kind);
    const meta = sharedMeta(item);
    rememberSharedMeta(meta);
    tabs?.open(meta);
  };

  const handleDuplicate = async (file: FileMeta) => {
    try {
      const content = await loadCurrentContent(user?.uid ?? null, file, loadContent);
      if (!content) return;
      const newId = newFileId(file.kind);
      const newMeta: FileMeta = {
        ...file,
        id: newId,
        name: `Bản sao của ${file.name}`,
        starred: false,
        deletedAt: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        openedAt: Date.now(),
      };
      await saveFile(newMeta, content);
      await copySourceFile(file.id, newId);
      await refreshFiles();
      ui.toast(`Đã nhân bản "${file.name}"`);
    } catch {
      ui.toast('Lỗi khi nhân bản tệp', true);
    }
  };

  // Toggle star
  const handleToggleStar = guarded(async (file: FileMeta) => {
    const updated = !file.starred;
    await updateMeta(file.id, { starred: updated });
    await refreshFiles();
    ui.toast(updated ? 'Đã gắn sao' : 'Đã bỏ gắn sao');
  }, actionFailed);

  // Move to trash
  const handleTrash = guarded(async (file: FileMeta) => {
    if (tabs?.isOpen(file.id) && !(await tabs.close(file.id))) return;
    await updateMeta(file.id, { deletedAt: Date.now() });
    await refreshFiles();
    ui.toast('Đã chuyển tệp vào thùng rác');
  }, actionFailed);

  // Restore from trash
  const handleRestore = guarded(async (file: FileMeta) => {
    await updateMeta(file.id, { deletedAt: null });
    await refreshFiles();
    ui.toast('Đã khôi phục tệp');
  }, actionFailed);

  // Delete permanent
  const handleDeletePermanent = guarded(async (file: FileMeta) => {
    const ok = await ui.confirm(
      'Xoá vĩnh viễn tệp',
      `Bạn có chắc chắn muốn xoá vĩnh viễn "${file.name}"? Hành động này không thể hoàn tác.`,
      true
    );
    if (!ok) return;
    if (tabs?.isOpen(file.id) && !(await tabs.close(file.id))) return;
    await removeFile(file.id);
    await removeSourceFile(file.id);
    await discardUnsaved(user?.uid ?? null, file.id).catch(() => undefined);
    await refreshFiles();
    ui.toast('Đã xoá tệp vĩnh viễn');
  }, actionFailed);

  // Export full workspace backup
  const handleExportBackup = async () => {
    try {
      ui.showBusy('Đang tạo tệp sao lưu…');
      const backup = await withCurrentContents(user?.uid ?? null, await exportBackup());
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `Office23-Backup-${localDateStamp()}.json`);
      ui.toast('Đã tải xuống bản sao lưu toàn bộ');
    } catch {
      ui.toast('Lỗi khi tạo bản sao lưu', true);
    } finally {
      ui.showBusy(null);
    }
  };

  // Import full workspace backup
  const handleImportBackup = async (file: File) => {
    try {
      ui.showBusy('Đang khôi phục từ tệp sao lưu…');
      const text = await file.text();
      const data = JSON.parse(text);
      const count = await importBackup(data);
      await refreshFiles();
      if (count) ui.toast(`Đã khôi phục thành công ${count} tệp!`);
      else ui.toast('Mọi tệp trong bản sao lưu đều đang có trên máy hoặc trong thùng rác nên không có tệp nào được thêm.');
    } catch {
      ui.toast('Tệp sao lưu không hợp lệ', true);
    } finally {
      ui.showBusy(null);
    }
  };

  registerBackupActions({ exportBackup: () => void handleExportBackup(), importBackup: (file) => void handleImportBackup(file) });

  if (frameId && bootError) return (
    <div className="doc-frame-lost" role="alert">
      <h2>Chưa mở được tài liệu</h2>
      <p>{bootError}</p>
      <div className="doc-frame-lost-actions">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Thử lại</button>
        <button type="button" className="btn" onClick={() => host?.showHome()}>Về trang chủ</button>
      </div>
    </div>
  );
  if (frameId && (!activeMeta || !activeContent)) return <EditorLoading />;
  if (activeMeta && activeContent && activeEditorKind && !editors[activeEditorKind]) return <EditorLoading kind={activeEditorKind} />;
  const { doc: DocEditor, sheet: SheetEditor, slide: SlideEditor, image: ImageEditor, pdf: PdfEditor } = editors;

  if (activeMeta && activeContent) {
    if (activeMeta.kind === 'doc' && activeContent.kind === 'doc' && DocEditor) {
      return (
        <DocEditor
          key={`${activeMeta.id}:${reloads}`}
          meta={activeMeta}
          content={activeContent}
          startUnsaved={openedUnsaved}
          onSave={handleSaveActive}
          onRename={handleRenameActive}
          onNewDocument={(html, name) => void handleCreateDoc(html, name)}
          onOpenFile={(file) => void handleImportFile(file)}
          onOpenSaved={(meta, content) => { refreshFilesSoon(); showDocument(meta, content); }}
          onBack={handleCloseEditor}
        />
      );
    }

    if (activeMeta.kind === 'sheet' && activeContent.kind === 'sheet' && SheetEditor) {
      return (
        <SheetEditor
          key={`${activeMeta.id}:${reloads}`}
          meta={activeMeta}
          content={activeContent}
          startUnsaved={openedUnsaved}
          onSave={handleSaveActive}
          onRename={handleRenameActive}
          onBack={handleCloseEditor}
        />
      );
    }

    if (activeMeta.kind === 'slide' && activeContent.kind === 'slide' && SlideEditor) {
      return (
        <SlideEditor
          key={`${activeMeta.id}:${reloads}`}
          meta={activeMeta}
          content={activeContent}
          startUnsaved={openedUnsaved}
          onSave={handleSaveActive}
          onRename={handleRenameActive}
          onBack={handleCloseEditor}
        />
      );
    }

    if (activeMeta.kind === 'image' && activeContent.kind === 'image' && ImageEditor) {
      return (
        <ImageEditor
          key={`${activeMeta.id}:${reloads}`}
          meta={activeMeta}
          content={activeContent}
          startUnsaved={openedUnsaved}
          onSave={handleSaveActive}
          onRename={handleRenameActive}
          onOpenFile={(file) => void handleImportFile(file)}
          onBack={handleCloseEditor}
          onOpenInDoc={handleCreateDocWithImage}
          onOpenInSheet={handleCreateSheetWithImage}
          onOpenInSlide={handleCreateSlideWithImage}
        />
      );
    }

    if (activeMeta.kind === 'pdf' && activeContent.kind === 'pdf' && PdfEditor) {
      return (
        <PdfEditor
          key={`${activeMeta.id}:${reloads}`}
          meta={activeMeta}
          content={activeContent}
          startUnsaved={openedUnsaved}
          onSave={handleSaveActive}
          onRename={handleRenameActive}
          onOpenFile={(file) => void handleImportFile(file)}
          onBack={handleCloseEditor}
        />
      );
    }
  }

  return (
    <Home
      files={files}
      storageInfo={storageInfo}
      onOpenDoc={handleOpenDoc}
      onOpenSheet={handleOpenSheet}
      onOpenPdf={handleOpenPdf}
      onOpenSlide={handleOpenSlide}
      onOpenImage={handleOpenImage}
      onCreateDoc={handleCreateDoc}
      onCreateSheet={handleCreateSheet}
      onCreatePdf={handleCreatePdf}
      onCreateSlide={handleCreateSlide}
      onImportFile={handleImportFile}
      onRename={handleRename}
      onDuplicate={handleDuplicate}
      onToggleStar={handleToggleStar}
      onTrash={handleTrash}
      onRestore={handleRestore}
      onDeletePermanent={handleDeletePermanent}
      onExportBackup={handleExportBackup}
      onImportBackup={handleImportBackup}
      onCreateFromContent={(name, content) => void handleCreateFromContent(name, content)}
      onOpenShared={handleOpenShared}
    />
  );
}

const frameId = tabFrameId();

function Workspace({ userId, onEditing, editing }: { userId: string | null; onEditing: (editing: boolean) => void; editing: boolean }) {
  const workspace = useMemo(() => userId ? accountWorkspace(userId) : draftWorkspace(), [userId]);
  useEffect(() => (frameId ? undefined : syncedWorkspace(workspace)?.start()), [workspace]);
  return (
    <WorkspaceContext value={workspace}>
      <UiProvider>
        {frameId ? (
          <div className={`workspace-frame ${editing ? 'is-editing' : ''}`}><div className="workspace-content" role="main">{isSharedTabId(frameId) ? <Suspense fallback={null}><SharedFrame frameId={frameId} onEditing={onEditing} /></Suspense> : <MainApp onEditing={onEditing} frameId={frameId} />}</div><WorkspaceStatus /><SettingsHost /></div>
        ) : (
          <>
            <DesktopCloseGuard />
            <DocumentTabs onEditing={onEditing}><MainApp onEditing={onEditing} frameId={null} /></DocumentTabs>
            <SettingsHost />
          </>
        )}
      </UiProvider>
    </WorkspaceContext>
  );
}

export default function App() {
  const [editing, setEditing] = useState(false);
  if (isDesktopSignInRequest()) return <DesktopSignIn />;
  return <><Authentication>{(user, session) => <Workspace key={`${session}:${user?.uid ?? 'guest'}`} userId={user?.uid ?? null} onEditing={setEditing} editing={editing} />}</Authentication>{!frameId && <DesktopUpdater editing={editing} />}{!frameId && <WebUpdateNotice editing={editing} />}</>;
}
