import { useState, useRef, useEffect, useLayoutEffect, useCallback, type ReactNode } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Save,
  Download,
  Printer,
  Upload,
  History,
  RotateCw,
  RotateCcw,
  FlipHorizontal,
  FlipVertical,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Eye,
  Crop,
  Sliders,
  PenTool,
  Share2,
  Info,
  Copy,
  Check,
  FileText,
  FileSpreadsheet,
  Presentation,
  Trash2,
  MessageSquare,
  X,
  Type,
  Square,
  Circle,
  MoveRight,
  ShieldAlert,
  Undo2,
  Redo2,
  Paintbrush,
  Sun,
  Contrast,
  Droplet,
} from 'lucide-react';

import { SuiteLogo } from '../../components/SuiteLogo';
import { useDialogKeys } from '../../components/useDialogKeys';
import { useAccount } from '../../components/Authentication';
import { useWorkspace } from '../../lib/storage';
import { useExternalRename } from '../../lib/externalRename';
import { saveAccountSnapshot } from '../../lib/accountSnapshots';
import { useDocumentCloser } from '../../lib/documentCloser';
import { createEditTracker } from '../../lib/editTracker';
import { getSettings } from '../../lib/appSettings';
import { useUi } from '../../components/ui';
import { ImagePrintDialog } from './ImagePrintDialog';
import { cropPercentsForView, cropRect, flipForView, imageSideForView } from './cropMath';
import { dataUrlBytes, dataUrlMime, imageBaseName, imageNameForType, imageTypeLabel } from './imageName';
import { fitImageZoom, lowestZoom, startsInStageControl } from './viewMath';
import { createEditHistory } from '../../lib/editHistory';
import { isEditingBlocked, isTextEntry, undoShortcut } from '../../lib/undoShortcut';
import { currentAuthorName } from '../../lib/currentAuthor';
import { downloadBlob } from '../../lib/download';
import {
  IMAGE_ACCEPT_STRING,
  formatFileSize,
  formatResolution,
  formatAspectRatio,
  exportImageAsPdf,
  readImageFile,
} from '../../lib/imageFormats';
import type {
  FileMeta,
  ImageContent,
  FileVersion,
  CommentItem,
} from '../../lib/storage';
import { drawMarkup, flattenEncoding, markupTouchesImage, screenOffsetToImagePoint, type MarkupShape, type MarkupTool } from './markupMath';
import { IMAGE_FILTER_PRESETS as PRESET_FILTERS, buildImageFilter, parseImageFilter, type ImageFilterSettings } from './imageFilters';
import { trackWorkspaceOperation } from '../../lib/workspaceLifecycle';
import './imageEditor.css';

function HistoryDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const keys = useDialogKeys(onClose);
  return <section {...keys} style={{ outline: 'none' }} className="sync-dialog" role="dialog" aria-modal="true" aria-labelledby="history-modal-title">{children}</section>;
}

interface ImageEditorProps {
  meta: FileMeta;
  content: ImageContent;
  startUnsaved?: boolean;
  onSave: (
    meta: FileMeta,
    content: ImageContent,
    explicit?: boolean
  ) => Promise<boolean>;
  onRename: (name: string) => void;
  onOpenFile: (file: File) => void;
  onBack: () => void;
  onOpenInDoc?: (dataUrl: string, name: string) => void;
  onOpenInSheet?: (dataUrl: string, name: string) => void;
  onOpenInSlide?: (dataUrl: string, name: string) => void;
}

type RibbonTab = 'view' | 'crop' | 'adjust' | 'markup' | 'office' | 'info';
type Backdrop = 'dark' | 'light' | 'checker';

type ImageEditState = {
  url: string;
  mime: string;
  width: number;
  height: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  filter: ImageFilterSettings;
  markup: MarkupShape[];
  comments: CommentItem[];
};

const NO_CROP = { top: 0, right: 0, bottom: 0, left: 0 };

function encodeCanvas(canvas: HTMLCanvasElement, mimeType: string) {
  const { mime, quality } = flattenEncoding(mimeType);
  const url = canvas.toDataURL(mime, quality);
  if (!url.startsWith('data:image/')) throw new Error('Canvas too large');
  canvas.width = canvas.height = 0;
  return { url, mime: dataUrlMime(url, mime) };
}

export default function ImageEditor({
  meta,
  content,
  onSave,
  onRename,
  onOpenFile,
  onBack,
  onOpenInDoc,
  onOpenInSheet,
  onOpenInSlide,
  startUnsaved = false,
}: ImageEditorProps) {
  const ui = useUi();
  const { user, login } = useAccount();
  const sourceStorage = useWorkspace();
  const { listVersions, deleteVersion } = sourceStorage;

  const [activeTab, setActiveTab] = useState<RibbonTab>('view');
  const [title, setTitle] = useState(() => (startUnsaved ? imageNameForType(meta.name, content.mimeType || 'image/png') : meta.name));
  useExternalRename(setTitle);
  const [printJob, setPrintJob] = useState<{ src: string; width: number; height: number } | null>(null);
  const [savedStatus, setSavedStatus] = useState<'saved' | 'saving' | 'unsaved'>(startUnsaved ? 'unsaved' : 'saved');
  const [currentDataUrl, setCurrentDataUrl] = useState(content.imageDataUrl);
  const [mimeType, setMimeType] = useState(content.mimeType || 'image/png');
  const [dimensions, setDimensions] = useState({
    width: content.width || 800,
    height: content.height || 600,
  });

  const [zoom, setZoom] = useState(content.zoom || 100);
  const [autoFit, setAutoFit] = useState(true);
  const fitZoomRef = useRef<number | null>(content.zoom || 100);
  const [rotation, setRotation] = useState(content.rotation || 0);
  const [flipX, setFlipX] = useState(content.flipX || false);
  const [flipY, setFlipY] = useState(content.flipY || false);
  const [backdrop, setBackdrop] = useState<Backdrop>('dark');

  const [filterSettings, setFilterSettings] = useState(() => parseImageFilter(content.filter));
  const { preset: selectedFilter, brightness, contrast, saturation } = filterSettings;

  const [cropAspect, setCropAspect] = useState<
    'free' | '1:1' | '4:3' | '16:9' | '3:2' | '9:16'
  >('free');
  const [cropPercents, setCropPercents] = useState(NO_CROP);

  const [markupTool, setMarkupTool] = useState<'none' | MarkupTool>('none');
  const [markup, setMarkup] = useState<MarkupShape[]>([]);
  const [flattened, setFlattened] = useState({ base: content.imageDataUrl, size: meta.size });
  const [markupColor, setMarkupColor] = useState('#ef4444');
  const [brushSize, setBrushSize] = useState(4);
  const [textInput, setTextInput] = useState('');

  const [comments, setComments] = useState<CommentItem[]>(
    content.comments || []
  );
  const [showComments, setShowComments] = useState(false);
  const [newCommentText, setNewCommentText] = useState('');

  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [copied, setCopied] = useState(false);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0 });

  const stageRef = useRef<HTMLDivElement>(null);
  const markupCanvasRef = useRef<HTMLCanvasElement>(null);
  const draftShape = useRef<MarkupShape | null>(null);

  const paintMarkup = useCallback((shapes: MarkupShape[]) => {
    const canvas = markupCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawMarkup(ctx, shapes);
  }, []);

  useLayoutEffect(() => {
    paintMarkup(markup);
  }, [markup, dimensions.width, dimensions.height, paintMarkup]);

  const paintPicture = useCallback(async (): Promise<HTMLImageElement | HTMLCanvasElement> => {
    const img = new Image();
    img.src = currentDataUrl;
    await img.decode();
    if (markup.length === 0) return img;
    const out = document.createElement('canvas');
    out.width = dimensions.width;
    out.height = dimensions.height;
    const outCtx = out.getContext('2d');
    if (!outCtx) throw new Error('Canvas unavailable');
    outCtx.drawImage(img, 0, 0, out.width, out.height);
    drawMarkup(outCtx, markup);
    return out;
  }, [currentDataUrl, markup, dimensions.width, dimensions.height]);

  const flattenMarkup = useCallback(async (): Promise<{ url: string; mime: string }> => {
    const picture = await (markup.length === 0 ? null : paintPicture());
    return picture && 'toDataURL' in picture ? encodeCanvas(picture, mimeType) : { url: currentDataUrl, mime: mimeType };
  }, [currentDataUrl, mimeType, markup, paintPicture]);

  const commitMarkup = useCallback(() => trackWorkspaceOperation(flattenMarkup), [flattenMarkup]);

  const [revision, setRevision] = useState(0);
  const [edits] = useState(() => createEditTracker(startUnsaved));
  const markDirty = useCallback(() => {
    setRevision(edits.edit());
    setSavedStatus('saving');
  }, [edits]);

  const [history] = useState(() => createEditHistory<ImageEditState>({ payloads: (state) => [state.url] }));
  const editState = useRef<ImageEditState | null>(null);
  editState.current = { url: currentDataUrl, mime: mimeType, width: dimensions.width, height: dimensions.height, rotation, flipX, flipY, filter: filterSettings, markup, comments };

  const showEdit = (next: ImageEditState) => {
    if (next.url !== editState.current?.url) {
      setCurrentDataUrl(next.url);
      setMimeType(next.mime);
      setDimensions({ width: next.width, height: next.height });
      setCropPercents(NO_CROP);
      setTitle((name) => imageNameForType(name, next.mime));
    }
    setRotation(next.rotation);
    setFlipX(next.flipX);
    setFlipY(next.flipY);
    setFilterSettings(next.filter);
    setMarkup(next.markup);
    setComments(next.comments);
    editState.current = next;
    markDirty();
  };

  const applyEdit = (patch: Partial<ImageEditState>, group?: string) => {
    const before = editState.current;
    if (!before) return;
    const after = { ...before, ...patch };
    history.record(before, after, group);
    showEdit(after);
  };

  const stepHistory = (direction: 'undo' | 'redo') => {
    if (draftShape.current || !editState.current) return;
    const next = history[direction](editState.current);
    if (next) showEdit(next);
  };
  const handleUndo = () => stepHistory('undo');
  const handleRedo = () => stepHistory('redo');

  useEffect(() => {
    let current = true;
    const img = new Image();
    img.onload = () => {
      if (!current) return;
      setDimensions({
        width: img.naturalWidth || 800,
        height: img.naturalHeight || 600,
      });
    };
    img.src = currentDataUrl;
    return () => { current = false; };
  }, [currentDataUrl]);

  const activeCssFilter = buildImageFilter(filterSettings);
  const turned = { flipX, flipY };
  const horizontalFlip = flipForView('horizontal', rotation);
  const verticalFlip = flipForView('vertical', rotation);
  const pictureSize = markup.length > 0 && flattened.base === currentDataUrl ? flattened.size : dataUrlBytes(currentDataUrl, meta.size);
  const pictureMime = markup.length > 0 ? flattenEncoding(mimeType).mime : mimeType;

  const describeSaved = useCallback((flat: { url: string; mime: string }, toFile: boolean) => {
    const typed = title.trim() || meta.name;
    const changed = flat.url !== content.imageDataUrl;
    const size = dataUrlBytes(flat.url, meta.size);
    const typeOnly = !toFile && typed === imageNameForType(meta.name, flat.mime);
    return {
      name: typeOnly ? meta.name : changed ? imageNameForType(typed, toFile ? flat.mime : content.mimeType) : typed,
      size,
      preview: `${dimensions.width} × ${dimensions.height} · ${formatFileSize(size)}`,
    };
  }, [title, meta.name, meta.size, content.imageDataUrl, content.mimeType, dimensions.width, dimensions.height]);

  const persistImage = useCallback(
    (explicit = false) => trackWorkspaceOperation(async () => {
      const savedRevision = edits.current();
      const toFile = explicit || getSettings().autoSave;
      let flat: { url: string; mime: string };
      try {
        flat = await commitMarkup();
      } catch {
        ui.toast('Không ghép được nét vẽ vào ảnh nên chưa lưu. Nét vẽ vẫn còn trên ảnh.', true);
        return false;
      }
      const described = describeSaved(flat, toFile);
      const updatedMeta: FileMeta = { ...meta, ...described, updatedAt: Date.now() };
      const updatedContent: ImageContent = {
        kind: 'image',
        imageDataUrl: flat.url,
        mimeType: flat.mime,
        width: dimensions.width,
        height: dimensions.height,
        comments,
        zoom,
        rotation,
        flipX,
        flipY,
        filter: activeCssFilter,
      };

      const saved = await onSave(updatedMeta, updatedContent, explicit);
      if (saved) {
        edits.stored(savedRevision, toFile);
        setFlattened({ base: currentDataUrl, size: described.size });
        if (toFile) setTitle((name) => (name === title ? described.name : name));
      }
      if (saved && edits.current() === savedRevision) {
        setSavedStatus(toFile ? 'saved' : 'unsaved');
      }
      return saved;
    }),
    [
      edits,
      meta,
      title,
      dimensions,
      currentDataUrl,
      describeSaved,
      commitMarkup,
      ui,
      comments,
      zoom,
      rotation,
      flipX,
      flipY,
      activeCssFilter,
      onSave,
    ]
  );

  const finish = async (close: boolean) => {
    const saved = !edits.needsSave(getSettings().autoSave) || await persistImage(false);
    if (saved && close) onBack();
    return saved;
  };
  useDocumentCloser(finish);

  const handleSaveNow = async () => {
    if (await persistImage(true)) {
      ui.toast('Đã lưu hình ảnh vào không gian làm việc!');
    }
  };

  useEffect(() => {
    if (savedStatus !== 'saving') return;
    const timer = setTimeout(() => void persistImage(false), 800);
    return () => clearTimeout(timer);
  }, [savedStatus, persistImage, revision]);

  useEffect(() => {
    if (savedStatus === 'saved') return;
    const flush = () => { if (edits.needsSave(getSettings().autoSave)) void persistImage(false); };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      event.preventDefault();
      event.returnValue = '';
    };
    const visibility = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [savedStatus, persistImage]);

  const handleTitleBlur = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== meta.name) {
      setTitle(trimmed);
      onRename(trimmed);
      markDirty();
    } else {
      setTitle(meta.name);
    }
  };

  const handleOpenHistory = async () => {
    try {
      setVersions(await listVersions(meta.id));
      setShowHistoryModal(true);
    } catch {
      ui.toast('Chưa tải được lịch sử phiên bản.', true);
    }
  };

  const handleCreateSnapshot = () => trackWorkspaceOperation(async () => {
    let flat: { url: string; mime: string };
    try {
      flat = await commitMarkup();
    } catch {
      ui.toast('Không ghép được nét vẽ vào ảnh nên chưa lưu phiên bản.', true);
      return;
    }
    const draft: ImageContent = {
      kind: 'image',
      imageDataUrl: flat.url,
      mimeType: flat.mime,
      width: dimensions.width,
      height: dimensions.height,
      comments,
      zoom,
      rotation,
      flipX,
      flipY,
      filter: activeCssFilter,
    };
    const currentMeta = { ...meta, ...describeSaved(flat, true), updatedAt: Date.now() };
    try {
      if (!user) await sourceStorage.saveFile(currentMeta, draft);
      const account = await login();
      if (!account) return;
      const { version: saved } = await saveAccountSnapshot({
        accountId: account.uid,
        sourceUserId: user?.uid,
        sourceStorage,
        meta: currentMeta,
        content: draft,
        label: `Bản lưu ${new Date().toLocaleTimeString('vi-VN')}`,
      });
      setVersions((prev) => [saved, ...prev]);
      ui.toast('Đã lưu bản chụp ảnh vào lịch sử');
    } catch {
      ui.toast('Chưa lưu được phiên bản.', true);
    }
  });

  const handleDeleteVersion = (versionId: string) => trackWorkspaceOperation(async () => {
    try {
      await deleteVersion(meta.id, versionId);
    } catch {
      ui.toast('Chưa xoá được phiên bản.', true);
      return;
    }
    setVersions((prev) => prev.filter((v) => v.id !== versionId));
    ui.toast('Đã xoá phiên bản lưu');
  });

  const zoomBy = (delta: number) => {
    setAutoFit(false);
    setZoom((z) => Math.min(800, Math.max(Math.min(z, lowestZoom(fitZoomRef.current)), Math.round(z + delta))));
  };
  const handleZoomIn = () => zoomBy(25);
  const handleZoomOut = () => zoomBy(-25);
  const handleResetZoom = () => {
    setAutoFit(false);
    setZoom(100);
    setPan({ x: 0, y: 0 });
  };
  const fitToStage = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !dimensions.width || !dimensions.height) return;
    const next = fitImageZoom({ width: stage.clientWidth, height: stage.clientHeight }, dimensions, rotation);
    fitZoomRef.current = next;
    setZoom(next);
    setPan({ x: 0, y: 0 });
  }, [dimensions, rotation]);

  const handleFitScreen = () => {
    setAutoFit(true);
    fitToStage();
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!autoFit || !stage || typeof ResizeObserver === 'undefined') return;
    fitToStage();
    const observer = new ResizeObserver(() => fitToStage());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [autoFit, fitToStage]);

  const handleWheel = (e: WheelEvent) => {
    if (startsInStageControl(e.target)) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 15 : -15;
      zoomBy(delta);
    } else if (zoom > 100) {
      e.preventDefault();
      setPan((p) => ({
        x: p.x - e.deltaX * 0.8,
        y: p.y - e.deltaY * 0.8,
      }));
    }
  };
  const wheelRef = useRef(handleWheel);
  useLayoutEffect(() => { wheelRef.current = handleWheel; });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => wheelRef.current(event);
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  const markupPoint = (e: React.MouseEvent, canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    return screenOffsetToImagePoint(
      e.clientX - (rect.left + rect.width / 2),
      e.clientY - (rect.top + rect.height / 2),
      { scale: zoom / 100, rotation, flipX, flipY, width: canvas.width, height: canvas.height }
    );
  };

  const handleMouseDown = (e: React.PointerEvent) => {
    if (e.isPrimary === false || startsInStageControl(e.target)) return;
    if (markupTool === 'none' || e.button !== 0) {
      setIsPanning(true);
      panStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      return;
    }
    const canvas = markupCanvasRef.current;
    if (!canvas) return;
    const text = textInput.trim();
    if (markupTool === 'text' && !text) return;
    const shape: MarkupShape = { tool: markupTool, color: markupColor, size: brushSize, points: [markupPoint(e, canvas)], text: markupTool === 'text' ? text : undefined };
    if (markupTool === 'text') {
      addShape(shape);
      return;
    }
    draftShape.current = shape;
    stageRef.current?.setPointerCapture?.(e.pointerId);
    paintMarkup([...markup, shape]);
  };

  const addShape = (shape: MarkupShape) => {
    if (markupTouchesImage(shape, dimensions.width, dimensions.height)) applyEdit({ markup: [...markup, shape] });
    else paintMarkup(markup);
  };

  const handleMouseMove = (e: React.PointerEvent) => {
    if (e.isPrimary === false) return;
    const shape = draftShape.current;
    if ((isPanning || shape) && e.buttons === 0) {
      handleMouseUp(e);
      return;
    }
    if (isPanning) {
      setPan({
        x: e.clientX - panStartRef.current.x,
        y: e.clientY - panStartRef.current.y,
      });
      return;
    }
    const canvas = markupCanvasRef.current;
    if (!shape || !canvas || (shape.tool !== 'pen' && shape.tool !== 'highlighter')) return;
    shape.points.push(markupPoint(e, canvas));
    paintMarkup([...markup, shape]);
  };

  const handleMouseUp = (e: React.PointerEvent) => {
    if (e.isPrimary === false) return;
    if (isPanning) {
      setIsPanning(false);
      return;
    }
    const shape = draftShape.current;
    draftShape.current = null;
    const canvas = markupCanvasRef.current;
    if (!shape || !canvas) return;
    if (shape.tool !== 'pen' && shape.tool !== 'highlighter') shape.points.push(markupPoint(e, canvas));
    addShape(shape);
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    if (e.isPrimary === false) return;
    setIsPanning(false);
    if (!draftShape.current) return;
    draftShape.current = null;
    paintMarkup(markup);
  };

  const handleClearMarkup = () => {
    if (markup.length === 0) return;
    applyEdit({ markup: [] });
    ui.toast('Đã xoá các nét vẽ');
  };

  const handleApplyCrop = async () => {
    if (Object.values(cropPercents).every((percent) => percent === 0)) {
      ui.toast('Chưa chọn phần cần cắt.', true);
      return;
    }
    ui.showBusy('Đang cắt ảnh…');
    try {
      const source = await trackWorkspaceOperation(paintPicture);
      const natural = 'naturalWidth' in source ? { width: source.naturalWidth, height: source.naturalHeight } : source;
      const rect = cropRect(natural.width || dimensions.width, natural.height || dimensions.height, cropPercents);
      const canvas = document.createElement('canvas');
      canvas.width = rect.width;
      canvas.height = rect.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      applyEdit({ ...encodeCanvas(canvas, mimeType), width: rect.width, height: rect.height, markup: [] });
      ui.toast('Đã cắt ảnh thành công');
    } catch {
      ui.toast('Không cắt được ảnh. Ảnh và nét vẽ vẫn được giữ lại.', true);
    } finally {
      ui.showBusy(null);
    }
  };

  const handleBakeAllToDataUrl = async (): Promise<string> => {
    const img = await paintPicture();

    const isQuarter = rotation % 180 !== 0;
    const w = isQuarter ? dimensions.height : dimensions.width;
    const h = isQuarter ? dimensions.width : dimensions.height;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    ctx.save();
    if (activeCssFilter && activeCssFilter !== 'none') {
      ctx.filter = activeCssFilter;
    }
    ctx.translate(w / 2, h / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(
      img,
      -dimensions.width / 2,
      -dimensions.height / 2,
      dimensions.width,
      dimensions.height
    );
    ctx.restore();

    const url = canvas.toDataURL('image/png');
    if (!url.startsWith('data:image/')) throw new Error('Canvas too large');
    return url;
  };

  const bakeOrReport = async () => {
    try {
      return await handleBakeAllToDataUrl();
    } catch {
      ui.toast('Không chuẩn bị được ảnh kèm nét vẽ', true);
      return null;
    }
  };

  const handleExport = async (format: 'png' | 'jpeg' | 'webp' | 'pdf') => {
    try {
      ui.showBusy(`Đang xuất ảnh dưới dạng ${format.toUpperCase()}…`);
      const bakedUrl = await handleBakeAllToDataUrl();
      const baseTitle = imageBaseName(title);

      if (format === 'pdf') {
        const pdfBlob = await exportImageAsPdf(bakedUrl, title);
        downloadBlob(pdfBlob, `${baseTitle}.pdf`);
        ui.toast('Đã tải xuống tài liệu PDF');
      } else {
        const img = new Image();
        img.src = bakedUrl;
        await img.decode();

        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          if (format === 'jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0);
        }

        const mime =
          format === 'jpeg'
            ? 'image/jpeg'
            : format === 'webp'
            ? 'image/webp'
            : 'image/png';
        const quality = format === 'jpeg' ? 0.92 : 0.95;
        const outUrl = canvas.toDataURL(mime, quality);

        const res = await fetch(outUrl);
        const blob = await res.blob();
        downloadBlob(blob, `${baseTitle}.${format}`);
        ui.toast(`Đã tải xuống ${baseTitle}.${format}`);
      }
    } catch {
      ui.toast('Có lỗi khi xuất ảnh', true);
    } finally {
      ui.showBusy(null);
    }
  };

  const handleOpenPrint = async () => {
    try {
      ui.showBusy('Đang chuẩn bị ảnh để in…');
      const bakedUrl = await handleBakeAllToDataUrl();
      const img = new Image();
      img.src = bakedUrl;
      await img.decode();
      setPrintJob({ src: bakedUrl, width: img.naturalWidth || dimensions.width, height: img.naturalHeight || dimensions.height });
    } catch {
      ui.toast('Không chuẩn bị được ảnh để in', true);
    } finally {
      ui.showBusy(null);
    }
  };

  const shortcutActions = { print: handleOpenPrint, save: handleSaveNow, undo: handleUndo, redo: handleRedo };
  const shortcutRef = useRef(shortcutActions);
  shortcutRef.current = shortcutActions;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = undoShortcut(event);
      if (step) {
        if (isTextEntry(event.target) || isEditingBlocked()) return;
        event.preventDefault();
        shortcutRef.current[step]();
        return;
      }
      if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'p' && key !== 's') return;
      event.preventDefault();
      if (!event.repeat) void (key === 'p' ? shortcutRef.current.print() : shortcutRef.current.save());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleCopyToClipboard = async () => {
    try {
      const bakedUrl = await handleBakeAllToDataUrl();
      const res = await fetch(bakedUrl);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      ui.toast('Đã sao chép ảnh vào bộ nhớ tạm');
    } catch {
      ui.toast('Không thể sao chép vào bộ nhớ tạm trên trình duyệt này', true);
    }
  };

  const handleUploadAnother = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (currentDataUrl) {
      onOpenFile(file);
      return;
    }
    try {
      ui.showBusy(`Đang tải ảnh ${file.name}…`);
      const parsed = await readImageFile(file);
      showEdit({
        url: parsed.dataUrl, mime: parsed.mimeType, width: parsed.width, height: parsed.height,
        rotation: 0, flipX: false, flipY: false, filter: parseImageFilter(undefined), markup: [], comments,
      });
      setTitle(file.name);
      history.clear();
      setAutoFit(true);
      ui.toast(`Đã nạp ảnh "${file.name}"`);
    } catch {
      ui.toast('Không đọc được tệp ảnh này', true);
    } finally {
      ui.showBusy(null);
    }
  };

  const handleAddComment = () => {
    if (!newCommentText.trim()) return;
    const cmt: CommentItem = {
      id: `cmt-${Date.now()}`,
      author: currentAuthorName(),
      text: newCommentText.trim(),
      createdAt: Date.now(),
      resolved: false,
    };
    applyEdit({ comments: [cmt, ...comments] });
    setNewCommentText('');
    ui.toast('Đã thêm ghi chú bình luận');
  };

  return (
    <div className="image-editor-shell">
      {printJob && <ImagePrintDialog src={printJob.src} width={printJob.width} height={printJob.height} title={imageBaseName(title)} onClose={() => setPrintJob(null)} />}
      {/* Top Bar */}
      <header className="image-editor-top">
        <div className="image-title-group">
          <button
            className="icon-btn"
            onClick={() => {
              void finish(true);
            }}
            title="Quay lại danh sách tệp"
          >
            <ArrowLeft size={18} />
          </button>
          <SuiteLogo kind="image" size={32} decorative={false} />
          <input
            className="image-title-input"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              markDirty();
            }}
            onBlur={handleTitleBlur}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            aria-label="Tên tệp"
            title="Nhấp để đổi tên tệp ảnh"
          />
          <div
            className={`save-pill ${savedStatus}`}
            onClick={handleOpenHistory}
            title="Xem lịch sử phiên bản"
            style={{ cursor: 'pointer' }}
          >
            {savedStatus === 'saved' ? (
              <>
                <CheckCircle2 size={13} />
                <span>{user ? 'Đã lưu' : 'Đã lưu nháp trên máy'}</span>
              </>
            ) : (
              <>
                <Clock size={13} />
                <span>{savedStatus === 'unsaved' ? 'Chưa lưu' : user ? 'Đang lưu…' : 'Đang lưu nháp…'}</span>
              </>
            )}
          </div>
          <button className="icon-btn" disabled={!history.canUndo()} onClick={handleUndo} title="Hoàn tác (Ctrl+Z)" aria-label="Hoàn tác">
            <Undo2 size={16} />
          </button>
          <button className="icon-btn" disabled={!history.canRedo()} onClick={handleRedo} title="Làm lại (Ctrl+Y)" aria-label="Làm lại">
            <Redo2 size={16} />
          </button>
        </div>

        <div className="image-top-actions">
          <label className="image-tool-btn" style={{ cursor: 'pointer' }}>
            <Upload size={14} />
            <span>Mở ảnh</span>
            <input
              type="file"
              accept={IMAGE_ACCEPT_STRING}
              hidden
              onChange={handleUploadAnother}
            />
          </label>
          <button
            className="image-tool-btn"
            onClick={handleOpenHistory}
            title="Lịch sử phiên bản"
          >
            <History size={14} />
            <span>Lịch sử</span>
          </button>
          <button
            className="image-tool-btn"
            onClick={handleSaveNow}
            title="Lưu (Ctrl+S)"
          >
            <Save size={14} />
            <span>Lưu</span>
          </button>
          <button
            className="image-tool-btn"
            onClick={() => handleExport('png')}
            title="Tải ảnh PNG về máy"
            style={{ background: '#2563eb', borderColor: '#1d4ed8', color: '#fff' }}
          >
            <Download size={14} />
            <span>Tải PNG</span>
          </button>
          <button
            className="image-tool-btn"
            onClick={() => handleExport('pdf')}
            title="Xuất sang tài liệu PDF"
            style={{ background: '#dc2626', borderColor: '#b91c1c', color: '#fff' }}
          >
            <Download size={14} />
            <span>Xuất PDF</span>
          </button>
          <button
            className="image-tool-btn"
            onClick={() => void handleOpenPrint()}
            title="In hình ảnh (Ctrl+P)"
          >
            <Printer size={14} />
          </button>
          <button
            className={`image-tool-btn ${showComments ? 'active' : ''}`}
            onClick={() => setShowComments(!showComments)}
            title="Bình luận & Ghi chú"
          >
            <MessageSquare size={14} />
            {comments.length > 0 && <span>({comments.length})</span>}
          </button>
        </div>
      </header>

      {/* Ribbon Bar */}
      <nav className="image-ribbon">
        <div className="image-ribbon-tabs">
          <button
            className={`image-ribbon-tab ${activeTab === 'view' ? 'active' : ''}`}
            onClick={() => setActiveTab('view')}
          >
            <Eye size={14} />
            <span>Xem & Thu phóng</span>
          </button>
          <button
            className={`image-ribbon-tab ${activeTab === 'crop' ? 'active' : ''}`}
            onClick={() => setActiveTab('crop')}
          >
            <Crop size={14} />
            <span>Cắt & Xoay</span>
          </button>
          <button
            className={`image-ribbon-tab ${activeTab === 'adjust' ? 'active' : ''}`}
            onClick={() => setActiveTab('adjust')}
          >
            <Sliders size={14} />
            <span>Màu sắc & Bộ lọc</span>
          </button>
          <button
            className={`image-ribbon-tab ${activeTab === 'markup' ? 'active' : ''}`}
            onClick={() => setActiveTab('markup')}
          >
            <PenTool size={14} />
            <span>Vẽ & Che thông tin</span>
          </button>
          <button
            className={`image-ribbon-tab ${activeTab === 'office' ? 'active' : ''}`}
            onClick={() => setActiveTab('office')}
          >
            <Share2 size={14} />
            <span>Chuyển sang Office</span>
          </button>
          <button
            className={`image-ribbon-tab ${activeTab === 'info' ? 'active' : ''}`}
            onClick={() => setActiveTab('info')}
          >
            <Info size={14} />
            <span>Thông tin</span>
          </button>
        </div>

        <div className="image-ribbon-content">
          {activeTab === 'view' && (
            <>
              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={handleZoomIn}
                  title="Phóng to (Ctrl + Cuộn lên)"
                >
                  <ZoomIn size={14} />
                  <span>Phóng to</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={handleZoomOut}
                  title="Thu nhỏ (Ctrl + Cuộn xuống)"
                >
                  <ZoomOut size={14} />
                  <span>Thu nhỏ</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={handleResetZoom}
                  title="Xem kích thước thật 100%"
                >
                  <span>100%</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={handleFitScreen}
                  title="Vừa màn hình"
                >
                  <Maximize2 size={14} />
                  <span>Vừa khung</span>
                </button>
              </div>

              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={() => applyEdit({ rotation: (rotation + 270) % 360 })}
                  title="Xoay trái 90°"
                >
                  <RotateCcw size={14} />
                  <span>Xoay trái</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={() => applyEdit({ rotation: (rotation + 90) % 360 })}
                  title="Xoay phải 90°"
                >
                  <RotateCw size={14} />
                  <span>Xoay phải</span>
                </button>
                <button
                  className={`image-tool-btn ${turned[horizontalFlip] ? 'active' : ''}`}
                  onClick={() => applyEdit({ [horizontalFlip]: !turned[horizontalFlip] })}
                  title="Lật ngang"
                >
                  <FlipHorizontal size={14} />
                  <span>Lật ngang</span>
                </button>
                <button
                  className={`image-tool-btn ${turned[verticalFlip] ? 'active' : ''}`}
                  onClick={() => applyEdit({ [verticalFlip]: !turned[verticalFlip] })}
                  title="Lật dọc"
                >
                  <FlipVertical size={14} />
                  <span>Lật dọc</span>
                </button>
              </div>

              <div className="image-tool-group">
                <button
                  className={`image-tool-btn ${backdrop === 'dark' ? 'active' : ''}`}
                  onClick={() => setBackdrop('dark')}
                  title="Nền tối"
                >
                  <span>Nền tối</span>
                </button>
                <button
                  className={`image-tool-btn ${backdrop === 'light' ? 'active' : ''}`}
                  onClick={() => setBackdrop('light')}
                  title="Nền sáng"
                >
                  <span>Nền sáng</span>
                </button>
                <button
                  className={`image-tool-btn ${backdrop === 'checker' ? 'active' : ''}`}
                  onClick={() => setBackdrop('checker')}
                  title="Nền caro trong suốt"
                >
                  <span>Nền caro</span>
                </button>
              </div>

              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={handleCopyToClipboard}
                  title="Sao chép ảnh vào Clipboard"
                >
                  {copied ? <Check size={14} color="#22c55e" /> : <Copy size={14} />}
                  <span>{copied ? 'Đã sao chép' : 'Sao chép ảnh'}</span>
                </button>
              </div>
            </>
          )}

          {activeTab === 'crop' && (
            <>
              <div className="image-tool-group">
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>Tỉ lệ:</span>
                {(['free', '1:1', '4:3', '16:9', '3:2', '9:16'] as const).map(
                  (ratio) => (
                    <button
                      key={ratio}
                      className={`image-tool-btn ${
                        cropAspect === ratio ? 'active' : ''
                      }`}
                      onClick={() => {
                        setCropAspect(ratio);
                        if (ratio !== 'free') {
                          setCropPercents(cropPercentsForView(dimensions.width, dimensions.height, ratio, { rotation, flipX, flipY }));
                        }
                      }}
                    >
                      <span>{ratio === 'free' ? 'Tự do' : ratio}</span>
                    </button>
                  )
                )}
              </div>

              <div className="image-tool-group">
                {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
                  <label key={side} className="slider-group">
                    <span>
                      {{ top: 'Trên', bottom: 'Dưới', left: 'Trái', right: 'Phải' }[
                        side
                      ]}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={45}
                      value={cropPercents[imageSideForView(side, { rotation, flipX, flipY })]}
                      onChange={(e) => {
                        setCropAspect('free');
                        setCropPercents({
                          ...cropPercents,
                          [imageSideForView(side, { rotation, flipX, flipY })]: Number(e.target.value),
                        });
                      }}
                    />
                    <span>{cropPercents[imageSideForView(side, { rotation, flipX, flipY })]}%</span>
                  </label>
                ))}
              </div>

              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={handleApplyCrop}
                  style={{ background: '#0284c7', borderColor: '#38bdf8' }}
                >
                  <Crop size={14} />
                  <span>Áp dụng cắt</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={() =>
                    setCropPercents(NO_CROP)
                  }
                >
                  <span>Huỷ</span>
                </button>
              </div>
            </>
          )}

          {activeTab === 'adjust' && (
            <>
              <div className="image-tool-group">
                <div className="filter-presets">
                  {PRESET_FILTERS.map((preset) => (
                    <button
                      key={preset.id}
                      className={`filter-thumb ${
                        selectedFilter === preset.id ? 'active' : ''
                      }`}
                      onClick={() => applyEdit({ filter: { ...filterSettings, preset: preset.id, preservedFilter: '' } })}
                    >
                      <span>{preset.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="image-tool-group">
                <label className="slider-group">
                  <Sun size={13} />
                  <span>Sáng:</span>
                  <input
                    type="range"
                    min={40}
                    max={200}
                    value={brightness}
                    onChange={(e) => applyEdit({ filter: { ...filterSettings, brightness: Number(e.target.value) } }, 'brightness')}
                  />
                  <span>{brightness}%</span>
                </label>
                <label className="slider-group">
                  <Contrast size={13} />
                  <span>Tương phản:</span>
                  <input
                    type="range"
                    min={40}
                    max={200}
                    value={contrast}
                    onChange={(e) => applyEdit({ filter: { ...filterSettings, contrast: Number(e.target.value) } }, 'contrast')}
                  />
                  <span>{contrast}%</span>
                </label>
                <label className="slider-group">
                  <Droplet size={13} />
                  <span>Bão hoà:</span>
                  <input
                    type="range"
                    min={0}
                    max={250}
                    value={saturation}
                    onChange={(e) => applyEdit({ filter: { ...filterSettings, saturation: Number(e.target.value) } }, 'saturation')}
                  />
                  <span>{saturation}%</span>
                </label>
              </div>

              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={() => applyEdit({ filter: parseImageFilter(undefined) })}
                >
                  <span>Đặt lại màu</span>
                </button>
              </div>
            </>
          )}

          {activeTab === 'markup' && (
            <>
              <div className="image-tool-group">
                <button
                  className={`image-tool-btn ${markupTool === 'pen' ? 'active' : ''}`}
                  onClick={() => setMarkupTool(markupTool === 'pen' ? 'none' : 'pen')}
                  title="Bút vẽ"
                >
                  <PenTool size={14} />
                  <span>Bút vẽ</span>
                </button>
                <button
                  className={`image-tool-btn ${
                    markupTool === 'highlighter' ? 'active' : ''
                  }`}
                  onClick={() =>
                    setMarkupTool(
                      markupTool === 'highlighter' ? 'none' : 'highlighter'
                    )
                  }
                  title="Dạ quang"
                >
                  <Paintbrush size={14} />
                  <span>Dạ quang</span>
                </button>
                <button
                  className={`image-tool-btn ${markupTool === 'rect' ? 'active' : ''}`}
                  onClick={() =>
                    setMarkupTool(markupTool === 'rect' ? 'none' : 'rect')
                  }
                  title="Khung chữ nhật"
                >
                  <Square size={14} />
                  <span>Khung</span>
                </button>
                <button
                  className={`image-tool-btn ${
                    markupTool === 'circle' ? 'active' : ''
                  }`}
                  onClick={() =>
                    setMarkupTool(markupTool === 'circle' ? 'none' : 'circle')
                  }
                  title="Hình tròn"
                >
                  <Circle size={14} />
                  <span>Tròn</span>
                </button>
                <button
                  className={`image-tool-btn ${
                    markupTool === 'arrow' ? 'active' : ''
                  }`}
                  onClick={() =>
                    setMarkupTool(markupTool === 'arrow' ? 'none' : 'arrow')
                  }
                  title="Mũi tên"
                >
                  <MoveRight size={14} />
                  <span>Mũi tên</span>
                </button>
                <button
                  className={`image-tool-btn ${
                    markupTool === 'censor' ? 'active' : ''
                  }`}
                  onClick={() =>
                    setMarkupTool(markupTool === 'censor' ? 'none' : 'censor')
                  }
                  title="Che mờ thông tin nhạy cảm"
                  style={{
                    background: markupTool === 'censor' ? '#dc2626' : undefined,
                  }}
                >
                  <ShieldAlert size={14} />
                  <span>Che thông tin</span>
                </button>
              </div>

              <div className="image-tool-group">
                <div className="color-swatch-picker">
                  {[
                    '#ef4444',
                    '#f59e0b',
                    '#10b981',
                    '#3b82f6',
                    '#8b5cf6',
                    '#ffffff',
                    '#000000',
                  ].map((color) => (
                    <div
                      key={color}
                      className={`color-swatch ${
                        markupColor === color ? 'active' : ''
                      }`}
                      style={{ background: color }}
                      onClick={() => setMarkupColor(color)}
                    />
                  ))}
                </div>
                <label className="slider-group">
                  <span>Cỡ nét:</span>
                  <input
                    type="range"
                    min={1}
                    max={20}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                  />
                  <span>{brushSize}px</span>
                </label>
              </div>

              <div className="image-tool-group">
                <input
                  type="text"
                  placeholder="Chữ cần chèn…"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  style={{
                    background: '#0f172a',
                    border: '1px solid #334155',
                    borderRadius: '4px',
                    padding: '4px 8px',
                    color: '#fff',
                    fontSize: '12px',
                    width: '110px',
                  }}
                />
                <button
                  className={`image-tool-btn ${markupTool === 'text' ? 'active' : ''}`}
                  onClick={() =>
                    setMarkupTool(markupTool === 'text' ? 'none' : 'text')
                  }
                  title="Chèn chữ lên ảnh"
                >
                  <Type size={14} />
                  <span>Chèn chữ</span>
                </button>
              </div>

              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={handleClearMarkup}
                  title="Xoá tất cả nét vẽ"
                >
                  <span>Xoá hết</span>
                </button>
              </div>
            </>
          )}

          {activeTab === 'office' && (
            <>
              <div className="image-tool-group">
                <button
                  className="image-tool-btn"
                  onClick={async () => {
                    const baked = await bakeOrReport();
                    if (!baked) return;
                    if (onOpenInDoc) onOpenInDoc(baked, title);
                    else ui.toast('Đã chuẩn bị ảnh cho 23 Docs');
                  }}
                  title="Tạo tài liệu Word mới chứa ảnh này"
                  style={{ background: '#1d4ed8', color: '#fff' }}
                >
                  <FileText size={14} />
                  <span>Mở trong 23 Docs (Word)</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={async () => {
                    const baked = await bakeOrReport();
                    if (!baked) return;
                    if (onOpenInSheet) onOpenInSheet(baked, title);
                    else ui.toast('Đã chuẩn bị ảnh cho 23 Sheets');
                  }}
                  title="Chèn ảnh vào bảng tính 23 Sheets"
                  style={{ background: '#059669', color: '#fff' }}
                >
                  <FileSpreadsheet size={14} />
                  <span>Mở trong 23 Sheets (Excel)</span>
                </button>
                <button
                  className="image-tool-btn"
                  onClick={async () => {
                    const baked = await bakeOrReport();
                    if (!baked) return;
                    if (onOpenInSlide) onOpenInSlide(baked, title);
                    else ui.toast('Đã chuẩn bị ảnh cho 23 Slides');
                  }}
                  title="Tạo Slide trình chiếu PowerPoint với ảnh này"
                  style={{ background: '#ea580c', color: '#fff' }}
                >
                  <Presentation size={14} />
                  <span>Mở trong 23 Slides (PowerPoint)</span>
                </button>
              </div>
            </>
          )}

          {activeTab === 'info' && (
            <div className="image-tool-group" style={{ fontSize: '12px' }}>
              <span>
                <strong>Độ phân giải:</strong>{' '}
                {formatResolution(dimensions.width, dimensions.height)}
              </span>
              <span>
                <strong>Tỉ lệ:</strong>{' '}
                {formatAspectRatio(dimensions.width, dimensions.height)}
              </span>
              <span>
                <strong>Dung lượng:</strong> {formatFileSize(pictureSize)}
              </span>
              <span>
                <strong>Định dạng:</strong>{' '}
                {imageTypeLabel(title, pictureMime)} ({pictureMime})
              </span>
            </div>
          )}
        </div>
      </nav>

      {/* Main Stage */}
      <main
        ref={stageRef}
        className={`image-stage-container backdrop-${backdrop} ${
          markupTool !== 'none'
            ? 'drawing'
            : zoom > 100
            ? isPanning
              ? 'is-panning'
              : 'panning'
            : ''
        }`}
        onPointerDown={handleMouseDown}
        onPointerMove={handleMouseMove}
        onPointerUp={handleMouseUp}
        onPointerCancel={handlePointerCancel}
      >
        <div
          className="image-info-pill"
          title="Thông số hiển thị của hình ảnh"
        >
          <span className="image-info-badge">
            {imageTypeLabel(title, pictureMime)}
          </span>
          <span>
            {dimensions.width} × {dimensions.height}
          </span>
          <span>·</span>
          <span>{formatFileSize(pictureSize)}</span>
        </div>

        <div
          className="image-canvas-wrapper"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${
              zoom / 100
            }) rotate(${rotation}deg) scaleX(${flipX ? -1 : 1}) scaleY(${
              flipY ? -1 : 1
            })`,
            filter: activeCssFilter,
            width: `${dimensions.width}px`,
            height: `${dimensions.height}px`,
          }}
        >
          <img
            src={currentDataUrl}
            alt={title}
            width={dimensions.width}
            height={dimensions.height}
            draggable={false}
            style={{
              display: 'block',
              pointerEvents: 'none',
              clipPath:
                activeTab === 'crop' && Object.values(cropPercents).some((percent) => percent > 0)
                  ? `inset(${cropPercents.top}% ${cropPercents.right}% ${cropPercents.bottom}% ${cropPercents.left}%)`
                  : undefined,
            }}
          />
          <canvas
            ref={markupCanvasRef}
            width={dimensions.width}
            height={dimensions.height}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              pointerEvents: markupTool !== 'none' ? 'auto' : 'none',
            }}
          />
        </div>

        {/* Floating Zoom HUD */}
        <div className="image-floating-hud">
          <button
            className="image-hud-btn"
            onClick={handleZoomOut}
            title="Thu nhỏ"
          >
            <ZoomOut size={15} />
          </button>
          <span className="image-zoom-text">{zoom}%</span>
          <button
            className="image-hud-btn"
            onClick={handleZoomIn}
            title="Phóng to"
          >
            <ZoomIn size={15} />
          </button>
          <button
            className="image-hud-btn"
            onClick={handleFitScreen}
            title="Vừa khung hình"
          >
            <Maximize2 size={15} />
          </button>
          <button
            className="image-hud-btn"
            onClick={handleResetZoom}
            title="Xem 100%"
          >
            <span style={{ fontSize: '11px', fontWeight: 600 }}>1:1</span>
          </button>
        </div>

        {/* Comments Sidebar */}
        {showComments && (
          <aside className="image-comments-drawer">
            <div className="image-comments-header">
              <span>Bình luận & Chú thích ({comments.length})</span>
              <button
                className="icon-btn"
                onClick={() => setShowComments(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="image-comments-list">
              {comments.length === 0 ? (
                <div style={{ color: '#94a3b8', fontSize: '13px', textAlign: 'center', marginTop: '40px' }}>
                  Chưa có bình luận nào cho bức ảnh này.
                </div>
              ) : (
                comments.map((cmt) => (
                  <div key={cmt.id} className="image-comment-item">
                    <div className="image-comment-meta">
                      <span className="image-comment-author">{cmt.author}</span>
                      <span>{new Date(cmt.createdAt).toLocaleTimeString('vi-VN')}</span>
                    </div>
                    <div className="image-comment-text">{cmt.text}</div>
                  </div>
                ))
              )}
            </div>
            <div className="image-comment-input-box">
              <input
                className="image-comment-input"
                type="text"
                placeholder="Thêm ghi chú cho bức ảnh…"
                value={newCommentText}
                onChange={(e) => setNewCommentText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddComment()}
              />
              <button
                className="btn btn-primary"
                onClick={handleAddComment}
                disabled={!newCommentText.trim()}
              >
                Gửi
              </button>
            </div>
          </aside>
        )}
      </main>

      {/* Version History Modal */}
      {showHistoryModal && (
        <div className="sync-dialog-backdrop">
          <HistoryDialog onClose={() => setShowHistoryModal(false)}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <h2 id="history-modal-title">Lịch sử phiên bản hình ảnh</h2>
              <button className="icon-btn" onClick={() => setShowHistoryModal(false)} aria-label="Đóng">
                <X size={18} />
              </button>
            </div>
            <p>Xem các bản chụp lưu của bức ảnh và khôi phục khi cần thiết.</p>

            <div style={{ maxHeight: '240px', overflowY: 'auto', width: '100%', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {versions.length === 0 ? (
                <div style={{ color: 'inherit', opacity: 0.8, fontSize: '13px', textAlign: 'center', padding: '20px 0' }}>
                  Chưa có bản chụp lưu nào được ghi nhận.
                </div>
              ) : (
                versions.map((ver) => (
                  <div
                    key={ver.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      background: '#0f172a',
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #334155',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '13px', color: '#f8fafc' }}>
                        {ver.label}
                      </div>
                      <div style={{ fontSize: '11px', color: 'inherit', opacity: 0.8 }}>
                        {new Date(ver.timestamp).toLocaleString('vi-VN')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        className="btn"
                        style={{ padding: '4px 8px', fontSize: '11px' }}
                        onClick={() => {
                          if (ver.content.kind === 'image') {
                            applyEdit({
                              url: ver.content.imageDataUrl,
                              mime: ver.content.mimeType || 'image/png',
                              width: ver.content.width || 800,
                              height: ver.content.height || 600,
                              rotation: ver.content.rotation || 0,
                              flipX: ver.content.flipX || false,
                              flipY: ver.content.flipY || false,
                              filter: parseImageFilter(ver.content.filter),
                              markup: [],
                              comments: ver.content.comments || [],
                            });
                            setZoom(ver.content.zoom || 100);
                            setAutoFit(false);
                            setPan({ x: 0, y: 0 });
                            setShowHistoryModal(false);
                            ui.toast('Đã khôi phục phiên bản đã chọn');
                          }
                        }}
                      >
                        Khôi phục
                      </button>
                      <button
                        className="icon-btn"
                        style={{ color: '#ef4444' }}
                        onClick={() => handleDeleteVersion(ver.id)}
                        title="Xoá bản chụp"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="sync-dialog-actions" style={{ width: '100%' }}>
              <button className="btn" onClick={() => setShowHistoryModal(false)}>
                Đóng
              </button>
              <button
                className="btn btn-primary"
                onClick={handleCreateSnapshot}
              >
                Tạo bản chụp mới
              </button>
            </div>
          </HistoryDialog>
        </div>
      )}
    </div>
  );
}
