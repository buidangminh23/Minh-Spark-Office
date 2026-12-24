import { uid } from '../../lib/workbookBasics';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { DomScrollBar } from '../sheet/SheetScrollBar';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Play,
  Sliders,
  Ruler,
  Grid,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import type { FileMeta, SlideContent } from '../../lib/storage';
import { useSlideLive, type SlideLiveBinding } from './useSlideLive';
import type {
  PresentationData,
  SlideData,
  SlideElement,
  SlideLayout,
  ShapeType,
  ChartType,
  TransitionType,
  TransitionDirection,
  TransitionSound,
  AnimationType,
  AnimationCategory,
  AnimationDirection,
  AnimationTrigger,
  ElementAnimation,
  SlideBackground,
  SlideTheme,
} from '../../lib/slideTypes';
import { attachKeyboardInset } from '../../lib/keyboardInset';
import { SuiteLogo } from '../../components/SuiteLogo';
import { useUi } from '../../components/ui';
import { currentSlideDraftText, subscribeSlideDraftText, withPendingText } from './slideDraftText';
import { useDocumentCloser } from '../../lib/documentCloser';
import { SLIDE_THEMES } from '../../lib/slideThemes';
import { createSlideFromLayout } from '../../lib/slideTemplates';
import { playTransitionSound } from '../../lib/slideAudio';
import { SlideCanvas } from './SlideCanvas';
import { SlidePrintDialog } from './SlidePrintDialog';
import { SlideThumbnails, ThumbPreview } from './SlideThumbnails';
import { SlideRibbon, type RibbonTab } from './SlideRibbon';
import { SlideShow } from './SlideShow';
import { buildShowPlan } from '../../lib/slideShowPlan';
import { SlideBackstage } from './SlideBackstage';
import { SlideFormatPane } from './SlideFormatPane';
import { SlideAnimationPane } from './SlideAnimationPane';
import { SlideContextMenu, type ContextMenuPosition } from './SlideContextMenu';
import { SlideHorizontalRuler, SlideVerticalRuler } from './SlideRuler';
import { SlideFindReplaceModal } from './SlideFindReplaceModal';
import { SlideExportModal } from './SlideExportModal';
import { SlideAiModal } from './SlideAiModal';
import { SlideDesignerPane } from './SlideDesignerPane';
import { TipsPanel } from '../../components/tips/TipsPane';
import { SlideMailMergeModal } from './SlideMailMergeModal';
import { SlideBrandPaletteModal } from './SlideBrandPaletteModal';
import { SlideDiffModal } from './SlideDiffModal';
import { SlideMasterModal } from './SlideMasterModal';
import { SlideFileName } from './SlideFileName';
import { SlideSheetsLinkModal } from './SlideSheetsLinkModal';
import { SlideCustomShowsModal } from './SlideCustomShowsModal';
import {
  alignElements,
  applyPatch,
  canGroup,
  canUngroup,
  distributeElements,
  arrangeZOrder,
  type ZOrderMode,
  expandSelection,
  groupElements,
  ungroupElements,
  type AlignMode,
  type DistributeMode,
  type ElementPatch,
  placeOnTop,
} from '../../lib/slideArrange';
import { buildSelectionStylePatch } from '../../lib/slideSelectionStyle';
import { tableCellTexts } from '../../lib/slideTableOps';
import { applyBrandColors, applyDeckTheme, changeSlideLayout, replaceInSlides } from '../../lib/slideEditOps';
import { baseTheme, remapSlideTheme, resolveTheme } from '../../lib/slideThemeOps';
import { blocksBehindDialog, isDialogOpen, isEditableKeyTarget, isFindShortcut, isInsideDialog } from './slideKeyTarget';
import { playSlideTransition, previewSlideAnimations } from './slideFx';
import {
  animationLabel,
  collectSlideAnimations,
  elementAnimations,
  getAnimationDef,
  moveAnimationOrder,
  remapAnimationTriggers,
} from '../../lib/slideEffects';
import { getSettings, setSettings, useSettings } from '../../lib/appSettings';
import { AutoSaveToggle } from '../../components/AutoSaveToggle';
import { isRibbonTabVisible, slideBaseWidth as slideBaseWidthFor, trimHistory, zoomFromSetting } from '../../lib/settings/slideOptions';
import type { SlideQatCommand, SlideRibbonTabId } from '../../lib/settings/slideDefaults';
import { openSettings } from '../../components/settings/settingsShared';
import { SlideQuickAccess, type SlideQatAction } from './SlideQuickAccess';
import './slideEditor.css';
import './slideExtras.css';
import { SlideExtrasContext } from './slideExtrasContext';
import { copiedObjects, copiedObjectsId, pastedCells, putCopiedCells, putCopiedObjects } from './slideClipboard';
import { useSlideExtrasController } from './useSlideExtrasController';
import { SlideDialogHost, useShowSession } from './SlideExtrasHost';
import { CommentsPane } from './SlideCommentsPane';
import { SlideCommentMarkers } from './SlideCommentMarkers';
import { SharedTextarea, SplitCellsDialog } from './SlideTableTools';
import { useSlideTableTools } from './useSlideTableTools';
import { duplicateComments } from '../../lib/slideComments';
import { AccessibilityPane, NotesPageView, OutlinePanel, SelectionPane } from './SlideExtraPanes';
import { masterForSlide } from '../../lib/slideHeaderFooter';
import WatermarkDialog from '../../components/WatermarkDialog';
import { slideWatermarkSpec, toSlideWatermark, type WatermarkSpec } from '../../lib/watermark';


const exportToPptx = async (...args: Parameters<typeof import('../../lib/pptxExport').exportToPptx>) =>
  (await import('../../lib/pptxExport')).exportToPptx(...args);

interface SlideEditorProps {
  meta: FileMeta;
  content: SlideContent;
  onSave: (meta: FileMeta, content: SlideContent, explicit?: boolean) => Promise<boolean>;
  onRename: (name: string) => void;
  onBack: () => void;
  live?: SlideLiveBinding;
  startUnsaved?: boolean;
}

const AUTOSAVE_DEBOUNCE_MS = 1000;

const CONTEXTUAL_TAB_BY_TYPE: Partial<Record<SlideElement['type'], RibbonTab>> = {
  shape: 'shape-format',
  image: 'picture-format',
  table: 'table-design',
  chart: 'chart-design',
};
const CONTEXTUAL_TABS = new Set<RibbonTab>(Object.values(CONTEXTUAL_TAB_BY_TYPE));

const SLIDE_BASE_HEIGHT = 540;
const MIN_FIT_ZOOM = 15;
const MAX_FIT_ZOOM = 200;

export default function SlideEditor({
  meta,
  content,
  onSave,
  onRename,
  onBack,
  live,
  startUnsaved = false,
}: SlideEditorProps) {
  const ui = useUi();
  const [presentation, setPresentation] = useState<PresentationData>(content.presentation);
  const [requestedSlideIndex, setActiveSlideIndex] = useState(0);
  const activeSlideIndex = Math.max(0, Math.min(requestedSlideIndex, presentation.slides.length - 1));
  const [openedPresentation] = useState(content.presentation);
  const notesEditRef = useRef<{ presentation: PresentationData; index: number } | null>(null);
  const [selection, setSelection] = useState<{ primary: string | null; ids: string[] }>({ primary: null, ids: [] });
  const selectedElementId = selection.primary;
  const selectedIds = selection.ids;
  const setSelectedElementId = useCallback((id: string | null) => {
    setSelection({ primary: id, ids: id ? [id] : [] });
  }, []);
  const selectElements = useCallback((ids: string[], primary: string | null) => {
    setSelection({ primary: primary ?? ids[ids.length - 1] ?? null, ids });
  }, []);
  const historyHoldRef = useRef(false);
  const historyPendingRef = useRef<PresentationData | null>(null);
  const [activeTab, setActiveTab] = useState<RibbonTab>('home');
  const settings = useSettings();
  const [zoomSetting, setZoomSetting] = useState<number | null>(() => zoomFromSetting(getSettings().slideZoom));
  useEffect(() => {
    setZoomSetting(zoomFromSetting(settings.slideZoom));
  }, [settings.slideZoom]);
  const [fitZoom, setFitZoom] = useState(100);
  const zoom = zoomSetting ?? fitZoom;
  const setZoom = setZoomSetting;
  const [canvasContainer, setCanvasContainer] = useState<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<'normal' | 'sorter'>(() => (getSettings().slideOpenView === 'sorter' ? 'sorter' : 'normal'));
  const slideBaseWidth = slideBaseWidthFor(presentation.aspectRatio);

  useEffect(() => {
    const container = canvasContainer;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const style = getComputedStyle(container);
      const width = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
      const fit = Math.floor(Math.min(Math.max(width, 0) / slideBaseWidth, Math.max(height, 0) / SLIDE_BASE_HEIGHT) * 100);
      setFitZoom(Math.max(MIN_FIT_ZOOM, Math.min(MAX_FIT_ZOOM, fit)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [canvasContainer, slideBaseWidth]);

  useEffect(() => {
    const shell = canvasContainer?.closest<HTMLElement>('.ppt-editor');
    if (!canvasContainer || !shell) return;
    return attachKeyboardInset(shell, (element) => canvasContainer.contains(element), () => {
      document.activeElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }, [canvasContainer]);
  const showNotes = settings.slideNotes;
  const setShowNotes = (value: boolean) => setSettings({ slideNotes: value });

  // Advanced features state
  const showRuler = settings.slideRuler;
  const setShowRuler = (value: boolean) => setSettings({ slideRuler: value });
  const showGridlines = settings.slideGridlines;
  const setShowGridlines = (value: boolean) => setSettings({ slideGridlines: value });
  const showGuides = settings.slideGuides;
  const setShowGuides = (value: boolean) => setSettings({ slideGuides: value });
  const [isFormatPaneOpen, setIsFormatPaneOpen] = useState(false);

  // Drawing state
  const [drawMode, setDrawMode] = useState<'select' | 'pen' | 'highlighter' | 'eraser'>('select');
  const [inkColor, setInkColor] = useState('#000000');
  const [inkWidth, setInkWidth] = useState(3);

  // Context menu state
  const [contextMenuPos, setContextMenuPos] = useState<ContextMenuPosition | null>(null);
  const [contextMenuElementId, setContextMenuElementId] = useState<string | null>(null);

  // Modals state
  const [isFindReplaceOpen, setIsFindReplaceOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isPrintOpen, setIsPrintOpen] = useState(false);
  const [isAiModalOpen, setIsAiModalOpen] = useState(false);
  const [isSlideShowActive, setIsSlideShowActive] = useState(false);
  const [showFromTop, setShowFromTop] = useState(false);
  const [isPresenterMode, setIsPresenterMode] = useState(false);
  const [isBackstageOpen, setIsBackstageOpen] = useState(false);
  const [isAnimationPaneOpen, setIsAnimationPaneOpen] = useState(false);
  const [isDesignerOpen, setIsDesignerOpen] = useState(false);
  const [isWatermarkModalOpen, setIsWatermarkModalOpen] = useState(false);
  const [isMailMergeOpen, setIsMailMergeOpen] = useState(false);
  const [isBrandPaletteOpen, setIsBrandPaletteOpen] = useState(false);
  const [isSlideDiffOpen, setIsSlideDiffOpen] = useState(false);
  const [isSlideMasterOpen, setIsSlideMasterOpen] = useState(false);
  const [isSheetsLinkOpen, setIsSheetsLinkOpen] = useState(false);
  const [isCustomShowsOpen, setIsCustomShowsOpen] = useState(false);
  const [customShowSlideIds, setCustomShowSlideIds] = useState<string[] | null>(null);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const stopPreviewRef = useRef<(() => void) | null>(null);
  const [animationPainterActive, setAnimationPainterActive] = useState(false);
  const [copiedAnimation, setCopiedAnimation] = useState<ElementAnimation | null>(null);

  // Clipboard
  const [clipboardElements, setClipboardElements] = useState<SlideElement[]>([]);

  // Undo / Redo stacks
  const [undoStack, setUndoStack] = useState<PresentationData[]>([]);
  const [redoStack, setRedoStack] = useState<PresentationData[]>([]);

  // Autosave status indicator
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved'>(startUnsaved ? 'unsaved' : 'saved');
  const autoSave = useSettings().autoSave;
  const autosaveTimerRef = useRef<NodeJS.Timeout | null>(null);

  const currentSlide = presentation.slides[activeSlideIndex] || presentation.slides[0];
  const selectedElement = currentSlide?.elements.find((el) => el.id === selectedElementId) || null;
  const selectedElements = currentSlide?.elements.filter((el) => selectedIds.includes(el.id)) ?? [];
  const activeSlideIdRef = useRef(currentSlide?.id ?? '');
  activeSlideIdRef.current = currentSlide?.id ?? '';
  const applyRemotePresentation = useCallback((next: PresentationData) => {
    setPresentation(next);
    setUndoStack([]);
    setRedoStack([]);
    const index = next.slides.findIndex((slide) => slide.id === activeSlideIdRef.current);
    setActiveSlideIndex((current) => (index >= 0 ? index : Math.min(current, next.slides.length - 1)));
  }, []);
  const livePresence = useSlideLive(live, presentation, content.comments, applyRemotePresentation, { slideId: currentSlide?.id ?? '', ids: selectedIds });
  const liveReadOnly = Boolean(live?.readOnly);

  // Auto-switch contextual tab when element is selected
  const selectedElementType = selectedElement?.type;
  useEffect(() => {
    const contextualTab = selectedElementType ? CONTEXTUAL_TAB_BY_TYPE[selectedElementType] : undefined;
    setActiveTab((current) => {
      if (contextualTab) return contextualTab;
      return CONTEXTUAL_TABS.has(current) ? 'home' : current;
    });
  }, [selectedElementId, selectedElementType]);

  useEffect(() => {
    if (!CONTEXTUAL_TABS.has(activeTab) && !isRibbonTabVisible(settings.slideTabs, activeTab as SlideRibbonTabId)) setActiveTab('home');
  }, [activeTab, settings.slideTabs]);

  // Record history for Undo
  const pushHistory = useCallback((currentPres: PresentationData) => {
    setUndoStack((prev) => trimHistory([...prev, currentPres], getSettings().slideMaxUndo));
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setRedoStack((stack) => [...stack, presentation]);
    setPresentation(prev);
    setSaveStatus('unsaved');
  }, [undoStack, presentation]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((stack) => stack.slice(0, -1));
    setUndoStack((stack) => trimHistory([...stack, presentation], getSettings().slideMaxUndo));
    setPresentation(next);
    setSaveStatus('unsaved');
  }, [redoStack, presentation]);

  const presentationRef = useRef(presentation);
  useEffect(() => {
    void (async () => {
      const [{ stampSourceFile }, { presentationStamp }] = await Promise.all([import('../../lib/sourceFiles'), import('../../lib/sourceExport')]);
      await stampSourceFile(meta.id, () => presentationStamp(content.presentation));
    })();
  }, [meta.id]);
  const savedRef = useRef({ presentation: content.presentation, draft: currentSlideDraftText() });
  const isStored = () => presentationRef.current === savedRef.current.presentation && (currentSlideDraftText() === savedRef.current.draft || withPendingText(presentationRef.current) === withPendingText(presentationRef.current, savedRef.current.draft));
  const draftPendingRef = useRef(startUnsaved);
  const mountedRef = useRef(true);
  const saveContextRef = useRef({ meta, onSave, comments: content.comments });

  useLayoutEffect(() => {
    presentationRef.current = presentation;
    saveContextRef.current = { meta, onSave, comments: content.comments };
  });

  const clearAutosaveTimer = useCallback(() => {
    if (!autosaveTimerRef.current) return;
    clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = null;
  }, []);

  const saveLatest = useCallback(
    async (explicit: boolean) => {
      clearAutosaveTimer();
      const stored = { presentation: presentationRef.current, draft: currentSlideDraftText() };
      const snapshot = withPendingText(stored.presentation, stored.draft);
      const { meta: saveMeta, onSave: save, comments } = saveContextRef.current;
      if (mountedRef.current) setSaveStatus('saving');
      const ok = await save({ ...saveMeta, updatedAt: Date.now() }, { kind: 'slide', presentation: snapshot, comments }, explicit);
      if (ok) {
        savedRef.current = stored;
        draftPendingRef.current = false;
      }
      if (mountedRef.current) {
        setSaveStatus(ok && isStored() && (explicit || getSettings().autoSave) ? 'saved' : 'unsaved');
      }
      return ok;
    },
    [clearAutosaveTimer]
  );

  const scheduleSave = useCallback(() => {
    if (isStored()) return;
    setSaveStatus('unsaved');
    clearAutosaveTimer();
    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      void saveLatest(false);
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [saveLatest, clearAutosaveTimer]);

  useEffect(scheduleSave, [presentation, scheduleSave]);
  useEffect(() => subscribeSlideDraftText(scheduleSave), [scheduleSave]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAutosaveTimer();
      if (isStored()) return;
      const snapshot = withPendingText(presentationRef.current);
      const { meta: saveMeta, onSave: save, comments } = saveContextRef.current;
      void save({ ...saveMeta, updatedAt: Date.now() }, { kind: 'slide', presentation: snapshot, comments }, false);
    };
  }, [clearAutosaveTimer]);

  useEffect(() => {
    if (saveStatus === 'saved') return;
    const flush = () => {
      if (!isStored()) void saveLatest(false);
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      event.preventDefault();
      event.returnValue = '';
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [saveStatus, saveLatest]);

  const handleExplicitSave = useCallback(async () => {
    const ok = await saveLatest(true);
    if (ok) ui.toast('Đã lưu bài thuyết trình');
  }, [saveLatest, ui]);

  const handleBack = useCallback(async () => {
    if (!isStored()) {
      const ok = await saveLatest(false);
      if (!ok) {
        ui.toast('Chưa lưu được bài thuyết trình. Vui lòng thử lại trước khi thoát.', true);
        return;
      }
    }
    onBack();
  }, [onBack, saveLatest, ui]);

  useDocumentCloser(async (close) => {
    const settled = isStored() && !draftPendingRef.current;
    const saved = settled || (await saveLatest(false));
    if (saved && close) onBack();
    return saved;
  });

  const duplicateElementRef = useRef<() => void>(() => {});
  const groupShortcutRef = useRef<(ungroup: boolean) => void>(() => {});

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleGlobalKeys = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key !== 's' && (isInsideDialog(e.target) || isDialogOpen())) {
        if (blocksBehindDialog(e)) e.preventDefault();
        return;
      }
      const isTextEditingShortcut = (e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y' || key === 'd');
      if (isTextEditingShortcut && isEditableKeyTarget(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleExplicitSave();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && !e.shiftKey) {
        e.preventDefault();
        setIsPrintOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        handleRedo();
      } else if (isFindShortcut(e)) {
        e.preventDefault();
        setIsFindReplaceOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setIsExportModalOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (selectedElementId) duplicateElementRef.current();
      } else if ((e.ctrlKey || e.metaKey) && key === 'g') {
        if (isEditableKeyTarget(e.target)) return;
        e.preventDefault();
        groupShortcutRef.current(e.shiftKey);
      } else if (e.key === 'F5') {
        e.preventDefault();
        setShowFromTop(!e.shiftKey);
        if (!e.shiftKey) setActiveSlideIndex(0);
        setIsSlideShowActive(true);
      }
    };

    window.addEventListener('keydown', handleGlobalKeys);
    return () => window.removeEventListener('keydown', handleGlobalKeys);
  }, [handleExplicitSave, handleUndo, handleRedo, selectedElementId]);

  // Update elements
  const beginInteraction = () => {
    if (historyHoldRef.current) return;
    historyPendingRef.current = presentation;
    historyHoldRef.current = true;
  };

  const endInteraction = () => {
    historyHoldRef.current = false;
    historyPendingRef.current = null;
  };

  const recordEditHistory = () => {
    if (!historyHoldRef.current) {
      pushHistory(presentation);
      return;
    }
    const pending = historyPendingRef.current;
    if (!pending) return;
    historyPendingRef.current = null;
    pushHistory(pending);
  };

  const updateSlideElements = (patch: ElementPatch) => {
    if (Object.keys(patch).length === 0) return;
    recordEditHistory();
    setPresentation((current) => ({
      ...current,
      slides: current.slides.map((s, idx) =>
        idx === activeSlideIndex ? { ...s, elements: applyPatch(s.elements, patch) } : s
      ),
    }));
  };

  const deleteSlideElements = (ids: string[]) => {
    if (ids.length === 0) return;
    pushHistory(presentation);
    setPresentation((current) => ({
      ...current,
      slides: current.slides.map((s, idx) =>
        idx === activeSlideIndex ? { ...s, elements: s.elements.filter((el) => !ids.includes(el.id)) } : s
      ),
    }));
    setSelectedElementId(null);
  };

  const updateSlideElement = (elementId: string, updates: Partial<SlideElement>) => {
    recordEditHistory();
    setPresentation((current) => ({
      ...current,
      slides: current.slides.map((s, idx) => {
        if (idx !== activeSlideIndex) return s;
        return {
          ...s,
          elements: applyPatch(s.elements, { [elementId]: updates }),
        };
      }),
    }));
  };

  const deleteSlideElement = (elementId: string) => {
    pushHistory(presentation);
    const updatedSlides = presentation.slides.map((s, idx) => {
      if (idx !== activeSlideIndex) return s;
      return {
        ...s,
        elements: s.elements.filter((el) => el.id !== elementId),
      };
    });

    const newPres: PresentationData = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(null);
  };

  const tableTools = useSlideTableTools({
    element: !liveReadOnly && selectedIds.length === 1 ? selectedElement : null,
    update: updateSlideElement,
    beginInteraction,
    endInteraction,
    notify: (message) => ui.toast(message, true),
  });

  // Duplicate Element
  const cloneElements = (source: SlideElement[], offset: number): SlideElement[] => {
    const groupIds = new Map<string, string>();
    const idMap = new Map<string, string>();
    const cloned = source.map((el) => {
      let groupId = el.groupId;
      if (groupId) {
        if (!groupIds.has(groupId)) groupIds.set(groupId, uid('grp'));
        groupId = groupIds.get(groupId);
      }
      const id = uid('el');
      idMap.set(el.id, id);
      return {
        ...el,
        id,
        animations: el.animations?.map((anim, animIndex) => ({ ...anim, id: `${id}-fx${animIndex}` })),
        groupId,
        x: Math.min(100 - el.width, el.x + offset),
        y: Math.min(100 - el.height, el.y + offset),
      };
    });
    return remapAnimationTriggers(cloned, idMap);
  };

  const insertClones = (clones: SlideElement[]) => {
    pushHistory(presentation);
    setPresentation((current) => ({
      ...current,
      slides: current.slides.map((s, idx) =>
        idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, clones) } : s
      ),
    }));
    selectElements(clones.map((el) => el.id), clones[clones.length - 1]?.id ?? null);
  };

  const handleDuplicateElement = () => {
    if (selectedElements.length === 0) return;
    insertClones(cloneElements(selectedElements, 3));
    ui.toast(selectedElements.length > 1 ? `Đã nhân bản ${selectedElements.length} đối tượng` : 'Đã nhân bản phần tử');
  };

  useEffect(() => {
    duplicateElementRef.current = handleDuplicateElement;
  });

  // Clipboard Cut / Copy / Paste
  const copySelectedElements = (event?: ClipboardEvent) => {
    const elements = selectedElements.map((el) => ({ ...el }));
    setClipboardElements(elements);
    if (event?.clipboardData) {
      event.preventDefault();
      putCopiedObjects(event.clipboardData, elements);
      return;
    }
    const mark = (copyEvent: ClipboardEvent) => {
      if (!copyEvent.clipboardData) return;
      copyEvent.preventDefault();
      copyEvent.stopImmediatePropagation();
      putCopiedObjects(copyEvent.clipboardData, elements);
    };
    window.addEventListener('copy', mark, { capture: true, once: true });
    document.execCommand('copy');
    window.removeEventListener('copy', mark, { capture: true });
  };

  const handleCut = () => {
    if (selectedElements.length === 0) return;
    copySelectedElements();
    deleteSlideElements(selectedElements.map((el) => el.id));
    ui.toast(selectedElements.length > 1 ? `Đã cắt ${selectedElements.length} đối tượng` : 'Đã cắt phần tử');
  };

  const handleCopy = () => {
    if (selectedElements.length === 0) return;
    copySelectedElements();
    ui.toast(selectedElements.length > 1 ? `Đã sao chép ${selectedElements.length} đối tượng` : 'Đã sao chép phần tử');
  };

  const pasteElements = (elements: SlideElement[]) => {
    if (elements.length === 0) return;
    insertClones(cloneElements(elements, 4));
    ui.toast(elements.length > 1 ? `Đã dán ${elements.length} đối tượng` : 'Đã dán phần tử');
  };
  const handlePaste = () => pasteElements(clipboardElements);

  const clipboardKeys = useRef<(event: ClipboardEvent) => void>(() => {});
  useEffect(() => {
    clipboardKeys.current = (event) => {
      if (event.defaultPrevented || isEditableKeyTarget(event.target) || isInsideDialog(event.target) || isDialogOpen() || isSlideShowActive) return;
      if (event.type !== 'paste') {
        if (selectedElements.length === 0 || (event.type === 'cut' && liveReadOnly)) return;
        if (tableTools.range && selectedElement && event.clipboardData) {
          event.preventDefault();
          putCopiedCells(event.clipboardData, tableCellTexts(selectedElement, tableTools.range));
          if (event.type === 'cut') tableTools.clearText();
          return;
        }
        copySelectedElements(event);
        if (event.type === 'cut') deleteSlideElements(selectedElements.map((el) => el.id));
        const count = selectedElements.length;
        if (event.type === 'cut') ui.toast(count > 1 ? `Đã cắt ${count} đối tượng` : 'Đã cắt phần tử');
        else ui.toast(count > 1 ? `Đã sao chép ${count} đối tượng` : 'Đã sao chép phần tử');
        return;
      }
      if (liveReadOnly) return;
      const id = copiedObjectsId(event.clipboardData);
      if (id) {
        event.preventDefault();
        void copiedObjects(id).then((elements) => { if (elements) pasteElementsRef.current(elements); });
        return;
      }
      const cells = tableTools.range ? pastedCells(event.clipboardData) : null;
      if (cells) {
        event.preventDefault();
        tableTools.pasteCells(cells);
        return;
      }
      const image = [...(event.clipboardData?.files ?? [])].find((file) => file.type.startsWith('image/'));
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!image && !text) return;
      event.preventDefault();
      void extrasCtl.pasteExternal(image ?? null, text);
    };
  });
  useEffect(() => {
    const onClipboard = (event: ClipboardEvent) => clipboardKeys.current(event);
    const types = ['copy', 'cut', 'paste'] as const;
    for (const type of types) window.addEventListener(type, onClipboard);
    return () => { for (const type of types) window.removeEventListener(type, onClipboard); };
  }, []);
  const pasteElementsRef = useRef(pasteElements);
  useLayoutEffect(() => { pasteElementsRef.current = pasteElements; });

  // Group, align and distribute
  const handleGroup = () => {
    if (!currentSlide || !canGroup(currentSlide.elements, selectedIds)) {
      ui.toast('Hãy chọn từ hai đối tượng trở lên để nhóm');
      return;
    }
    updateSlideElements(groupElements(currentSlide.elements, selectedIds, uid('grp')));
    selectElements(expandSelection(currentSlide.elements, selectedIds), selectedElementId);
    ui.toast('Đã nhóm các đối tượng');
  };

  const handleUngroup = () => {
    if (!currentSlide || !canUngroup(currentSlide.elements, selectedIds)) {
      ui.toast('Các đối tượng đang chọn chưa được nhóm');
      return;
    }
    updateSlideElements(ungroupElements(currentSlide.elements, selectedIds));
    ui.toast('Đã bỏ nhóm');
  };

  useEffect(() => {
    groupShortcutRef.current = (ungroup) => (ungroup ? handleUngroup() : handleGroup());
  });

  const handleDistributeElements = (mode: DistributeMode) => {
    if (!currentSlide || selectedIds.length === 0) return;
    updateSlideElements(distributeElements(currentSlide.elements, selectedIds, mode));
  };

  // Layers Arrangement
  const handleArrangeZ = (mode: ZOrderMode) => {
    if (!currentSlide || selectedIds.length === 0) return;
    const patch = arrangeZOrder(currentSlide.elements, selectedIds, mode);
    if (Object.keys(patch).length > 0) updateSlideElements(patch);
  };
  const handleBringToFront = () => handleArrangeZ('front');
  const handleSendToBack = () => handleArrangeZ('back');
  const handleBringForward = () => handleArrangeZ('forward');
  const handleSendBackward = () => handleArrangeZ('backward');

  // Element Alignment
  const handleAlignElement = (align: AlignMode) => {
    if (!currentSlide || selectedIds.length === 0) return;
    updateSlideElements(alignElements(currentSlide.elements, selectedIds, align));
  };

  // Add Freehand Ink Element
  const handleAddInkElement = (inkData: Partial<SlideElement>) => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('el-ink'),
      type: 'ink',
      x: inkData.x ?? 10,
      y: inkData.y ?? 10,
      width: inkData.width || 30,
      height: inkData.height || 30,
      inkPoints: inkData.inkPoints || [],
      inkColor: inkData.inkColor || inkColor,
      inkWidth: inkData.inkWidth || inkWidth,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
  };

  // Slide Background
  const handleUpdateSlideBackground = (bg: SlideBackground) => {
    pushHistory(presentation);
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, background: bg } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleApplyBgToAll = () => {
    pushHistory(presentation);
    const bg = currentSlide.background;
    const updatedSlides = presentation.slides.map((s) => ({ ...s, background: { ...bg } }));
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    ui.toast('Đã áp dụng nền cho tất cả trang chiếu');
  };

  // Add Slide
  const themedLayout = (layout: SlideLayout, index: number) =>
    remapSlideTheme(createSlideFromLayout(layout, index, presentation.themeId), baseTheme(presentation.themeId), resolveTheme(presentation));

  const handleChangeLayout = (layout: SlideLayout) => {
    pushHistory(presentation);
    const changed = changeSlideLayout(currentSlide, themedLayout(layout, activeSlideIndex), themedLayout(currentSlide.layout, activeSlideIndex));
    setPresentation({ ...presentation, slides: presentation.slides.map((s, idx) => (idx === activeSlideIndex ? changed : s)) });
    setSelectedElementId(null);
  };

  const handleAddSlide = (layout: SlideLayout) => {
    pushHistory(presentation);
    const newSlide = themedLayout(layout, presentation.slides.length);
    const newSlides = [...presentation.slides];
    newSlides.splice(activeSlideIndex + 1, 0, newSlide);

    const newPres = { ...presentation, slides: newSlides };
    setPresentation(newPres);
    setActiveSlideIndex(activeSlideIndex + 1);
    setSelectedElementId(null);
    ui.toast('Đã thêm trang chiếu mới');
  };

  // Duplicate Slide
  const handleDuplicateSlide = (index: number) => {
    pushHistory(presentation);
    const sourceSlide = presentation.slides[index];
    const duplicateIds = new Map<string, string>();
    const duplicated: SlideData = {
      ...sourceSlide,
      id: uid('slide'),
      elements: remapAnimationTriggers(
        sourceSlide.elements.map((el) => {
          const id = uid('el');
          duplicateIds.set(el.id, id);
          return { ...el, id };
        }),
        duplicateIds,
      ),
    };
    if (sourceSlide.comments) duplicated.comments = duplicateComments(sourceSlide.comments, duplicateIds);

    const newSlides = [...presentation.slides];
    newSlides.splice(index + 1, 0, duplicated);

    const newPres = { ...presentation, slides: newSlides };
    setPresentation(newPres);
    setActiveSlideIndex(index + 1);
    ui.toast('Đã nhân bản trang chiếu');
  };

  // Delete Slide
  const handleDeleteSlide = (index: number) => {
    if (presentation.slides.length <= 1) {
      ui.toast('Không thể xoá trang chiếu duy nhất', true);
      return;
    }
    pushHistory(presentation);
    const newSlides = presentation.slides.filter((_, idx) => idx !== index);
    const nextIdx = Math.min(index, newSlides.length - 1);

    const newPres = { ...presentation, slides: newSlides };
    setPresentation(newPres);
    setActiveSlideIndex(nextIdx);
    setSelectedElementId(null);
    ui.toast('Đã xoá trang chiếu');
  };

  // Move Slide
  const handleMoveSlide = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= presentation.slides.length) return;
    pushHistory(presentation);
    const newSlides = [...presentation.slides];
    const [moved] = newSlides.splice(fromIndex, 1);
    newSlides.splice(toIndex, 0, moved);

    const newPres = { ...presentation, slides: newSlides };
    setPresentation(newPres);
    setActiveSlideIndex(toIndex);
  };

  // Add Elements
  const handleAddText = () => {
    pushHistory(presentation);
    const theme = resolveTheme(presentation);
    const newEl: SlideElement = {
      id: uid('el-text'),
      type: 'text',
      x: 25,
      y: 35,
      width: 50,
      height: 20,
      text: 'Nhập nội dung văn bản tại đây',
      fontSize: getSettings().slideTextSize,
      fontFamily: getSettings().slideTextFont || theme.bodyFont,
      color: theme.textColor,
      textAlign: 'left',
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
  };

  const handleAddShape = (shapeType: ShapeType) => {
    pushHistory(presentation);
    const theme = resolveTheme(presentation);
    const newEl: SlideElement = {
      id: uid('el-shape'),
      type: 'shape',
      shapeType,
      x: 35,
      y: 30,
      width: 30,
      height: 30,
      fill: theme.primaryColor,
      stroke: theme.primaryColor,
      strokeWidth: 1,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
  };

  const handleAddTable = (rows: number, cols: number) => {
    pushHistory(presentation);
    const data: string[][] = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => (r === 0 ? `Cột ${c + 1}` : `Ô ${r},${c + 1}`))
    );

    const newEl: SlideElement = {
      id: uid('el-table'),
      type: 'table',
      x: 10,
      y: 20,
      width: 80,
      height: 60,
      tableRows: rows,
      tableCols: cols,
      tableData: data,
      tableHeaderRow: true,
      tableHeaderColor: '#D83B01',
      tableHeaderTextColor: '#FFFFFF',
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn bảng biểu');
  };

  const handleAddChart = (chartType: ChartType) => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('el-chart'),
      type: 'chart',
      chartType,
      chartTitle: 'Biểu đồ tăng trưởng doanh số',
      chartCategories: ['Q1', 'Q2', 'Q3', 'Q4'],
      chartSeries: [
        { name: 'Kế hoạch', values: [30, 45, 60, 80], color: '#64748B' },
        { name: 'Thực tế', values: [35, 52, 75, 95], color: '#0284C7' },
      ],
      x: 15,
      y: 20,
      width: 70,
      height: 60,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn biểu đồ');
  };

  const handleAddSmartArt = (type: 'process' | 'cycle' | 'pyramid') => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('el-smartart'),
      type: 'smartart',
      smartArtType: type,
      smartArtItems: [
        { title: 'Giai đoạn 1', desc: 'Khởi động và lên ý tưởng', color: '#0284C7' },
        { title: 'Giai đoạn 2', desc: 'Nghiên cứu thị trường', color: '#059669' },
        { title: 'Giai đoạn 3', desc: 'Sản xuất và thử nghiệm', color: '#D97706' },
        { title: 'Giai đoạn 4', desc: 'Bàn giao và đánh giá', color: '#7C3AED' },
      ],
      x: 8,
      y: 25,
      width: 84,
      height: 50,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn sơ đồ SmartArt');
  };

  const handleAddImage = (src: string) => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('el-img'),
      type: 'image',
      src,
      x: 20,
      y: 20,
      width: 60,
      height: 60,
      borderRadius: 8,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã thêm hình ảnh vào trang chiếu');
  };

  const handleAddQrCode = async (url: string) => {
    const { default: QRCode } = await import('qrcode');
    const qrDataUrl = await QRCode.toDataURL(url, { width: 512, margin: 1 });
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('el-qr'),
      type: 'image',
      src: qrDataUrl,
      x: 40,
      y: 32,
      width: 20,
      height: (slideBaseWidthFor(presentation.aspectRatio) / SLIDE_BASE_HEIGHT) * 20,
      borderRadius: 8,
    };

    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn mã QR');
  };

  const handleAddCode = (lang: string = 'typescript') => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('code'),
      type: 'code',
      x: 15,
      y: 25,
      width: 70,
      height: 50,
      codeLang: lang,
      codeContent: '// Minh Spark Code Snippet\nexport function calculateGrowth(rate: number, years: number) {\n  return Math.pow(1 + rate, years);\n}',
      placeholder: 'Khối mã nguồn',
    };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn khối mã nguồn');
  };

  const handleAddMath = () => {
    pushHistory(presentation);
    const newEl: SlideElement = {
      id: uid('math'),
      type: 'math',
      x: 20,
      y: 35,
      width: 60,
      height: 25,
      mathFormula: 'f(x) = \\int_{-\\infty}^\\infty \\hat{f}(\\xi) e^{2\\pi i \\xi x} d\\xi',
    };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
    ui.toast('Đã chèn công thức Toán LaTeX');
  };

  const handleToggleLockElement = () => {
    if (!selectedElement) return;
    const isLocked = !selectedElement.locked;
    updateSlideElement(selectedElement.id, { locked: isLocked });
    ui.toast(isLocked ? 'Đã khóa đối tượng' : 'Đã mở khóa đối tượng');
  };

  const handleAddNewElement = (newEl: SlideElement) => {
    pushHistory(presentation);
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, elements: placeOnTop(s.elements, [newEl]) } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    setSelectedElementId(newEl.id);
  };

  const handleAdd3dModel = () => {
    const newEl: SlideElement = {
      id: uid('el_3d'),
      type: '3d',
      x: 25,
      y: 20,
      width: 50,
      height: 60,
      model3d: {
        type: 'cube',
        rotX: 25,
        rotY: -35,
        rotZ: 0,
        zoom: 1,
        color: '#0284C7',
      },
    };
    handleAddNewElement(newEl);
    ui.toast('Đã chèn mô hình 3D xoay 360 độ');
  };

  const handleAddVideo = () => {
    const newEl: SlideElement = {
      id: uid('el_video'),
      type: 'video',
      x: 20,
      y: 20,
      width: 60,
      height: 55,
      videoData: {
        url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
        trimStart: 0,
        trimEnd: 60,
        autoplay: true,
        loop: true,
        shape: 'rounded',
      },
    };
    handleAddNewElement(newEl);
    ui.toast('Đã chèn Video Studio vào slide');
  };

  const handleAddCountdown = () => {
    const newEl: SlideElement = {
      id: uid('el_countdown'),
      type: 'countdown',
      x: 30,
      y: 30,
      width: 40,
      height: 35,
      countdownData: {
        duration: 300,
        remaining: 300,
        running: false,
        title: 'Thảo luận nhóm: 05:00',
        theme: 'neon',
      },
    };
    handleAddNewElement(newEl);
    ui.toast('Đã chèn widget đồng hồ đếm ngược');
  };

  const handleAddLivePoll = () => {
    const newEl: SlideElement = {
      id: uid('el_poll'),
      type: 'poll',
      x: 20,
      y: 18,
      width: 60,
      height: 64,
      pollData: {
        question: 'Chiến lược trọng tâm của chúng ta trong Q4 là gì?',
        options: [
          { id: 'opt_1', text: 'Tối ưu trải nghiệm AI offline', votes: 42 },
          { id: 'opt_2', text: 'Mở rộng hệ sinh thái Office 23', votes: 68 },
          { id: 'opt_3', text: 'Bảo mật dữ liệu tuyệt đối & Cloud Sync', votes: 35 },
        ],
        type: 'multiple',
        active: true,
        qrCode: true,
      },
    };
    handleAddNewElement(newEl);
    ui.toast('Đã chèn thẻ bình chọn trực tiếp QR');
  };

  const handleAddSlideZoom = () => {
    const otherSlide = presentation.slides.find((s) => s.id !== currentSlide.id) || currentSlide;
    const newEl: SlideElement = {
      id: uid('el_zoom'),
      type: 'zoom',
      x: 30,
      y: 30,
      width: 40,
      height: 35,
      zoomSlideId: otherSlide.id,
      zoomSlideTitle: otherSlide.elements.find((e) => e.isTitle)?.text || 'Chi tiết Slide liên kết',
    };
    handleAddNewElement(newEl);
    ui.toast('Đã chèn Slide Zoom liên kết trang chiếu');
  };

  const handleMergeShapes = (op: 'union' | 'combine' | 'fragment' | 'intersect' | 'subtract') => {
    if (!selectedElement) return;
    updateSlideElement(selectedElement.id, {
      shapeType: op === 'combine' ? 'callout' : op === 'intersect' ? 'diamond' : op === 'subtract' ? 'star' : 'rounded-rectangle',
      fill: op === 'union' ? '#0284C7' : '#7C3AED',
    });
  };

  const handleCropToShape = (mask: 'none' | 'circle' | 'rounded' | 'hexagon' | 'star' | 'diamond') => {
    if (!selectedElement) return;
    updateSlideElement(selectedElement.id, { imageMask: mask });
  };

  const handleToggleReflection = () => {
    if (!selectedElement) return;
    updateSlideElement(selectedElement.id, { reflection: !selectedElement.reflection });
  };

  const handleBatchGenerateMailMerge = (newSlides: SlideData[]) => {
    pushHistory(presentation);
    setPresentation((prev) => ({
      ...prev,
      slides: [...prev.slides, ...newSlides],
    }));
  };

  const handleApplyBrandTheme = (themeUpdates: Partial<SlideTheme>) => {
    pushHistory(presentation);
    setPresentation((prev) => applyBrandColors(prev, themeUpdates));
  };

  const handleSaveSlideMaster = (master: {
    enabled: boolean;
    headerText?: string;
    footerText?: string;
    logoUrl?: string;
    showSlideNumber?: boolean;
  }) => {
    pushHistory(presentation);
    setPresentation((prev) => ({
      ...prev,
      slideMaster: master,
    }));
  };

  const handleSaveCustomShows = (shows: { id: string; name: string; slideIds: string[] }[]) => {
    pushHistory(presentation);
    setPresentation((prev) => {
      const savedId = prev.showSettings?.customShowId;
      const dropped = savedId !== undefined && !shows.some((show) => show.id === savedId);
      return {
        ...prev,
        customShows: shows,
        ...(dropped ? { showSettings: { ...prev.showSettings, customShowId: undefined } } : {}),
      };
    });
  };

  const handleStartCustomShow = (slideIds: string[]) => {
    setCustomShowSlideIds(slideIds.length > 0 ? slideIds : null);
    setActiveSlideIndex(0);
    setIsSlideShowActive(true);
  };

  const handleApplyDesignerLayout = (newElements: SlideElement[], newBackground?: SlideBackground) => {
    pushHistory(presentation);
    const updatedSlides = presentation.slides.map((s, idx) => {
      if (idx !== activeSlideIndex) return s;
      return {
        ...s,
        elements: newElements,
        background: newBackground || s.background,
      };
    });
    const updatedPres = { ...presentation, slides: updatedSlides };
    setPresentation(updatedPres);
    ui.toast('Đã áp dụng bố cục thiết kế từ AI Designer');
  };

  const handleSaveWatermark = (spec: WatermarkSpec | null) => {
    pushHistory(presentation);
    setPresentation({ ...presentation, watermark: toSlideWatermark(spec, presentation.watermark) });
    ui.toast(spec ? 'Đã lưu cấu hình hình mờ bài thuyết trình' : 'Đã tắt hình mờ');
  };

  // Change Theme
  const handleApplyTheme = (themeId: string) => {
    const themed = applyDeckTheme(presentation, themeId);
    if (!themed) return;
    pushHistory(presentation);
    setPresentation(themed);
    ui.toast(`Đã áp dụng chủ đề "${SLIDE_THEMES[themeId].name}"`);
  };

  // Transitions & Animations Handlers
  const handleChangeTransition = (type: TransitionType) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, type } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeTransitionDuration = (duration: number) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, duration } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeTransitionDirection = (direction: TransitionDirection) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, direction } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeTransitionSound = (sound: TransitionSound) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, sound } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    playTransitionSound(sound);
  };

  const handleChangeAdvanceOnClick = (advanceOnClick: boolean) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, advanceOnClick } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeAdvanceAfterSeconds = (advanceAfterSeconds: number) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, advanceAfterSeconds } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeTransitionMorphMode = (morphMode: 'objects' | 'words' | 'characters') => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, morphMode } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleChangeTransitionLoopSound = (loopSound: boolean) => {
    pushHistory(presentation);
    const prevTrans = currentSlide?.transition || { type: 'none', duration: 0.5 };
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, transition: { ...prevTrans, loopSound } } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };

  const handleSetTriggerElementId = (triggerElementId: string) => {
    if (!selectedElement) return;
    const animations = elementAnimations(selectedElement);
    if (animations.length === 0) return;
    updateSlideElement(selectedElement.id, {
      animations: animations.map((a) => ({ ...a, triggerElementId: triggerElementId || undefined })),
      ...(selectedElement.animation ? { animation: { ...selectedElement.animation, trigger: 'on-click' } } : {}),
    });
  };

  const handleToggleHideSlide = () => {
    pushHistory(presentation);
    const isCurHidden = !!currentSlide?.hidden;
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, hidden: !isCurHidden } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
  };


  const playAnimationPreview = (
    elements: SlideElement[],
    onlyElementId?: string | null,
    onlyAnimationId?: string | null
  ) => {
    stopPreviewRef.current?.();
    setIsPreviewPlaying(true);
    stopPreviewRef.current = previewSlideAnimations({
      root: canvasContainer,
      elements,
      size: { width: slideBaseWidth, height: SLIDE_BASE_HEIGHT },
      onlyElementId,
      onlyAnimationId,
      onDone: () => {
        stopPreviewRef.current = null;
        setIsPreviewPlaying(false);
      },
    });
  };

  const withElementUpdates = (elementId: string, updates: Partial<SlideElement>) =>
    currentSlide.elements.map((el) => (el.id === elementId ? { ...el, ...updates } : el));

  const handlePreviewTransition = () => {
    const canvasNode = canvasContainer?.querySelector<HTMLElement>('.ppt-slide-canvas');
    if (!canvasNode) return;
    playTransitionSound(currentSlide?.transition?.sound || 'none');
    playSlideTransition({
      outgoing: null,
      incoming: canvasNode,
      transition: currentSlide?.transition,
      onDone: () => {},
    });
  };

  const handlePreviewAnimation = () => {
    const hasOwnAnimation = selectedElement ? elementAnimations(selectedElement).length > 0 : false;
    playAnimationPreview(currentSlide.elements, hasOwnAnimation ? selectedElementId : null);
  };

  const handleAddAnimation = (type: AnimationType, category: AnimationCategory) => {
    if (!selectedElement) {
      ui.toast('Vui lòng chọn một đối tượng trên trang chiếu trước khi gán hoạt hình');
      return;
    }

    if (type === 'none') {
      updateSlideElement(selectedElement.id, { animations: [], animation: undefined });
      ui.toast('Đã gỡ hoạt hình khỏi đối tượng');
      return;
    }

    const def = getAnimationDef(type);
    const duration = def?.duration ?? 0.5;
    const direction = def?.direction as AnimationDirection | undefined;
    const lastOrder = Math.max(0, ...collectSlideAnimations(currentSlide.elements).map(({ anim }) => anim.order || 0));
    const newAnim: ElementAnimation = {
      id: uid('anim'),
      type,
      category,
      duration,
      delay: 0,
      trigger: 'on-click',
      direction,
      order: lastOrder + 1,
    };

    const updates: Partial<SlideElement> = {
      animations: [...elementAnimations(selectedElement), newAnim],
      animation: { type, duration, delay: 0, direction, trigger: 'on-click' },
    };
    updateSlideElement(selectedElement.id, updates);
    playAnimationPreview(withElementUpdates(selectedElement.id, updates), selectedElement.id, newAnim.id);
    ui.toast(`Đã gán hoạt hình "${animationLabel(type)}"`);
  };

  const handleUpdateAnimationTiming = (timing: {
    trigger?: AnimationTrigger;
    duration?: number;
    delay?: number;
    direction?: AnimationDirection;
  }) => {
    if (!selectedElement) return;
    const animations = elementAnimations(selectedElement);
    const last = animations[animations.length - 1];
    if (!last) {
      ui.toast('Đối tượng này chưa có hoạt hình');
      return;
    }
    const updated = { ...last, ...timing };
    updateSlideElement(selectedElement.id, {
      animations: [...animations.slice(0, -1), updated],
      animation: { type: updated.type, duration: updated.duration, delay: updated.delay, direction: updated.direction, trigger: updated.trigger },
    });
  };

  const handleReorderAnimation = (direction: 'earlier' | 'later') => {
    if (!selectedElement || !currentSlide) return;
    const moved = moveAnimationOrder(currentSlide.elements, selectedElement.id, direction);
    if (!moved) return;
    updateSlideElements(Object.fromEntries(Object.entries(moved).map(([id, animations]) => [id, { animations }])));
    ui.toast(direction === 'earlier' ? 'Đã di chuyển hoạt hình sớm hơn' : 'Đã di chuyển hoạt hình muộn hơn');
  };

  const handleToggleAnimationPainter = () => {
    if (!selectedElement) return;
    if (animationPainterActive) {
      setAnimationPainterActive(false);
      setCopiedAnimation(null);
      ui.toast('Đã tắt sao chép hoạt hình');
    } else {
      const anim = elementAnimations(selectedElement)[0];

      if (!anim) {
        ui.toast('Đối tượng này chưa có hoạt hình để sao chép');
        return;
      }
      setCopiedAnimation(anim);
      setAnimationPainterActive(true);
      ui.toast('Đã sao chép hoạt hình. Hãy bấm vào đối tượng khác để áp dụng');
    }
  };

  const handleSelectElementWithPainter = (elId: string | null) => {
    if (extrasCtl.interceptSelect(elId)) return;
    if (animationPainterActive && copiedAnimation && elId && elId !== selectedElementId) {
      const others = currentSlide.elements.filter((el) => el.id !== elId);
      const lastOrder = Math.max(0, ...collectSlideAnimations(others).map(({ anim }) => anim.order || 0));
      updateSlideElement(elId, {
        animations: [{ ...copiedAnimation, id: uid('anim'), order: lastOrder + 1 }],
        animation: {
          type: copiedAnimation.type,
          duration: copiedAnimation.duration,
          delay: copiedAnimation.delay,
          direction: copiedAnimation.direction,
          trigger: copiedAnimation.trigger,
        },
      });
      ui.toast('Đã dán định dạng hoạt hình vào đối tượng mới!');
      setAnimationPainterActive(false);
      setCopiedAnimation(null);
    }
    setSelectedElementId(elId);
  };

  const handleApplyTransitionToAll = () => {
    pushHistory(presentation);
    const trans = currentSlide.transition;
    const updatedSlides = presentation.slides.map((s) => ({
      ...s,
      transition: { ...trans },
    }));
    const newPres = { ...presentation, slides: updatedSlides };
    setPresentation(newPres);
    ui.toast('Đã áp dụng hiệu ứng chuyển tiếp cho tất cả các trang');
  };

  // Speaker notes change
  const handleNotesChange = (text: string) => {
    const lastEdit = notesEditRef.current;
    if (lastEdit?.presentation !== presentation || lastEdit.index !== activeSlideIndex) pushHistory(presentation);
    const updatedSlides = presentation.slides.map((s, idx) =>
      idx === activeSlideIndex ? { ...s, notes: text } : s
    );
    const newPres = { ...presentation, slides: updatedSlides };
    notesEditRef.current = { presentation: newPres, index: activeSlideIndex };
    setPresentation(newPres);
  };

  // Find & Replace All
  const handleReplaceAll = (find: string, replaceWith: string, matchCase: boolean) => {
    const { slides, count } = replaceInSlides(presentation.slides, find, replaceWith, matchCase);
    if (count === 0) return 0;
    pushHistory(presentation);
    setPresentation({ ...presentation, slides });
    return count;
  };

  const showSession = useShowSession({
    fileName: meta.name,
    getPresentation: () => presentationRef.current,
    commit: (updater) => {
      pushHistory(presentationRef.current);
      setPresentation(updater);
    },
    setActiveSlideIndex,
    activeSlideIndex,
    toast: (text, error) => ui.toast(text, error),
    confirm: (title, message) => ui.confirm(title, message),
  });
  const extrasCtl = useSlideExtrasController({
    presentation,
    getPresentation: () => presentationRef.current,
    setPresentation: (updater) => setPresentation(updater),
    pushHistory,
    activeSlideIndex,
    setActiveSlideIndex: (index) => {
      setActiveSlideIndex(Math.max(0, index));
      setSelectedElementId(null);
    },
    selectedIds,
    primaryId: selectedElementId,
    selectElements,
    toast: (text, error) => ui.toast(text, error),
    cut: handleCut,
    copy: handleCopy,
    pasteInternal: handlePaste,
    hasInternalClipboard: clipboardElements.length > 0,
    setEditorViewMode: setViewMode,
    startShow: (launch) => {
      if (launch.presenter) setIsPresenterMode(true);
      showSession.launch(launch);
    },
  });
  const startShow = (fromCurrent: boolean) => {
    if (!fromCurrent) setActiveSlideIndex(0);
    setCustomShowSlideIds(null);
    setShowFromTop(!fromCurrent);
    setIsSlideShowActive(true);
  };
  const showLaunch = showSession.show?.launch;
  const showPlan = useMemo(
    () =>
      isSlideShowActive || showLaunch
        ? buildShowPlan(presentation, {
            activeIndex: activeSlideIndex,
            customSlideIds: showLaunch ? null : customShowSlideIds,
            wholeDeck: Boolean(showLaunch?.exportVideo),
            dropNarrations: Boolean(showLaunch?.recording && !showLaunch.exportVideo),
            fromTop: showLaunch ? !showLaunch.fromCurrent : showFromTop || Boolean(customShowSlideIds),
          })
        : null,
    [isSlideShowActive, showLaunch, presentation, activeSlideIndex, customShowSlideIds, showFromTop]
  );
  const extrasViewMode = extrasCtl.api.viewMode;
  const { slides: deckSlides, slideMaster, headerFooter } = presentation;
  const [known] = useState(() => new Map<string, ReturnType<typeof masterForSlide>>());
  const slideMasters = useMemo(() => {
    return deckSlides.map((slide) => {
      const master = masterForSlide({ slideMaster, headerFooter } as PresentationData, slide);
      const key = JSON.stringify(master) ?? '';
      if (!known.has(key)) known.set(key, master);
      return known.get(key);
    });
  }, [known, deckSlides, slideMaster, headerFooter]);
  const currentMaster = slideMasters[activeSlideIndex];
  const editorClass = `ppt-editor ${extrasCtl.api.colorView === 'grayscale' ? 'is-grayscale' : extrasCtl.api.colorView === 'black-white' ? 'is-black-white' : ''} ${extrasCtl.api.hideInk ? 'is-ink-hidden' : ''}`;
  const qatAbove = settings.slideQatShow && settings.slideQatPosition === 'above' && settings.slideQatCommands.length > 0;
  const qatActions: Record<SlideQatCommand, SlideQatAction> = {
    save: { run: () => void handleExplicitSave() },
    undo: { run: handleUndo, disabled: undoStack.length === 0 },
    redo: { run: handleRedo, disabled: redoStack.length === 0 },
    present: { run: () => startShow(false) },
    presentCurrent: { run: () => startShow(true) },
    newSlide: { run: () => handleAddSlide('title-content') },
    textBox: { run: handleAddText },
    find: { run: () => setIsFindReplaceOpen(true) },
    print: { run: () => setIsPrintOpen(true) },
    pptx: { run: () => void exportToPptx(presentation, meta.name, meta.id) },
    notes: { run: () => setShowNotes(!showNotes), active: showNotes },
  };

  return (
    <SlideExtrasContext.Provider value={extrasCtl.api}>
    <div className={editorClass} lang={presentation.language || 'vi-VN'}>
      {/* 1. Office Title Bar */}
      <header className="ppt-titlebar">
        <div className="ppt-title-left">
          <button className="ppt-back-btn" onClick={() => void handleBack()} title="Trở về Trang chủ">
            <ArrowLeft size={16} />
          </button>
          <SuiteLogo kind="slide" size={26} decorative={false} />
          <div className="ppt-file-name-wrap">
            <SlideFileName name={meta.name} readOnly={Boolean(live)} onRename={onRename} />
            {!live && <AutoSaveToggle onEnable={() => { if (saveStatus !== 'saved') void saveLatest(false); }} />}
            {live ? live.bar : <span className="ppt-save-badge">
              {saveStatus !== 'saved' && !autoSave ? (
                <>
                  <Clock size={14} color="#B42318" /> Chưa lưu
                </>
              ) : saveStatus === 'saved' ? (
                <>
                  <CheckCircle2 size={14} color="#047857" /> Đã lưu
                </>
              ) : saveStatus === 'saving' ? (
                <>
                  <Clock size={14} color="#b45309" /> Đang lưu…
                </>
              ) : (
                'Chưa lưu'
              )}
            </span>}
            {qatAbove && <span style={{ width: '1px', height: '18px', background: '#E2E8F0', margin: '0 6px' }} />}
            <SlideQuickAccess placement="above" actions={qatActions} />
          </div>
        </div>

        <div className="ppt-title-quick">
          {live?.people}
          <button
            className="ppt-present-top-btn"
            onClick={() => startShow(false)}
            title="Bắt đầu Trình chiếu từ đầu (F5)"
          >
            <Play size={14} fill="#FFFFFF" /> Trình chiếu (F5)
          </button>
        </div>
      </header>

      {/* 2. Ribbon Tabs & Body */}
      <SlideRibbon
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenFileMenu={() => setIsBackstageOpen(true)}
        selectedElement={selectedElement}
        onUpdateSelectedElement={(updates) => {
          if (!currentSlide) return;
          updateSlideElements(buildSelectionStylePatch(currentSlide.elements, selectedIds, selectedElementId, updates));
        }}
        onDeleteSelectedElement={() => deleteSlideElements(selectedIds)}
        tableTools={tableTools}
        selectionCount={selectedIds.length}
        canGroup={Boolean(currentSlide) && canGroup(currentSlide.elements, selectedIds)}
        canUngroup={Boolean(currentSlide) && canUngroup(currentSlide.elements, selectedIds)}
        onGroup={handleGroup}
        onUngroup={handleUngroup}
        onDistribute={handleDistributeElements}
        onAddSlide={handleAddSlide}
        onAddShape={handleAddShape}
        onAddText={handleAddText}
        onAddTable={handleAddTable}
        onAddChart={handleAddChart}
        onAddSmartArt={handleAddSmartArt}
        onAddImage={handleAddImage}
        onAddQrCode={handleAddQrCode}
        currentThemeId={presentation.themeId}
        onApplyTheme={handleApplyTheme}
        aspectRatio={presentation.aspectRatio}
        onChangeAspectRatio={extrasCtl.changeAspect}
        fileName={meta.name}
        currentTransition={currentSlide?.transition.type || 'none'}
        onChangeTransition={handleChangeTransition}
        transitionDuration={currentSlide?.transition.duration ?? 0.5}
        onChangeTransitionDuration={handleChangeTransitionDuration}
        transitionDirection={currentSlide?.transition.direction ?? 'from-bottom'}
        onChangeTransitionDirection={handleChangeTransitionDirection}
        transitionSound={currentSlide?.transition.sound ?? 'none'}
        onChangeTransitionSound={handleChangeTransitionSound}
        advanceOnClick={currentSlide?.transition.advanceOnClick ?? true}
        onChangeAdvanceOnClick={handleChangeAdvanceOnClick}
        advanceAfterSeconds={currentSlide?.transition.advanceAfterSeconds ?? 0}
        onChangeAdvanceAfterSeconds={handleChangeAdvanceAfterSeconds}
        onApplyTransitionToAll={handleApplyTransitionToAll}
        slideElements={currentSlide?.elements || []}
        morphMode={currentSlide?.transition.morphMode || 'objects'}
        onChangeMorphMode={handleChangeTransitionMorphMode}
        loopSound={currentSlide?.transition.loopSound || false}
        onChangeLoopSound={handleChangeTransitionLoopSound}
        onSetTriggerElementId={handleSetTriggerElementId}
        isSlideHidden={!!currentSlide?.hidden}
        onToggleHideSlide={handleToggleHideSlide}
        onPreviewTransition={handlePreviewTransition}
        onPreviewAnimation={handlePreviewAnimation}
        isAnimationPaneOpen={isAnimationPaneOpen}
        onToggleAnimationPane={() => setIsAnimationPaneOpen(!isAnimationPaneOpen)}
        onAddAnimation={handleAddAnimation}
        animationPainterActive={animationPainterActive}
        onToggleAnimationPainter={handleToggleAnimationPainter}
        onUpdateAnimationTiming={handleUpdateAnimationTiming}
        onReorderAnimation={handleReorderAnimation}
        onStartSlideShow={(fromCurrent) => startShow(Boolean(fromCurrent))}
        onStartPresenterMode={() => {
          setIsPresenterMode(true);
          setShowFromTop(false);
          setIsSlideShowActive(true);
        }}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        zoom={zoom}
        onZoomChange={setZoom}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        showNotes={showNotes}
        onToggleNotes={() => setShowNotes(!showNotes)}
        showRuler={showRuler}
        onToggleRuler={() => setShowRuler(!showRuler)}
        showGridlines={showGridlines}
        onToggleGridlines={() => setShowGridlines(!showGridlines)}
        showGuides={showGuides}
        onToggleGuides={() => setShowGuides(!showGuides)}
        isFormatPaneOpen={isFormatPaneOpen}
        onToggleFormatPane={() => setIsFormatPaneOpen(!isFormatPaneOpen)}
        onOpenFindReplace={() => setIsFindReplaceOpen(true)}
        onOpenExportModal={() => setIsExportModalOpen(true)}
        onOpenAiModal={() => setIsAiModalOpen(true)}
        drawMode={drawMode}
        onChangeDrawMode={setDrawMode}
        inkColor={inkColor}
        onChangeInkColor={setInkColor}
        inkWidth={inkWidth}
        onChangeInkWidth={setInkWidth}
        onBringToFront={handleBringToFront}
        onSendToBack={handleSendToBack}
        onBringForward={handleBringForward}
        onSendBackward={handleSendBackward}
        onAlignElement={handleAlignElement}
        isDesignerOpen={isDesignerOpen}
        onToggleDesigner={() => setIsDesignerOpen(!isDesignerOpen)}
        onAddCode={handleAddCode}
        onAddMath={handleAddMath}
        onToggleLockElement={handleToggleLockElement}
        onOpenWatermarkModal={() => setIsWatermarkModalOpen(true)}
        onAdd3dModel={handleAdd3dModel}
        onAddVideo={handleAddVideo}
        onAddCountdown={handleAddCountdown}
        onAddLivePoll={handleAddLivePoll}
        onAddSlideZoom={handleAddSlideZoom}
        onOpenMailMerge={() => setIsMailMergeOpen(true)}
        onOpenBrandPalette={() => setIsBrandPaletteOpen(true)}
        onOpenSlideDiff={() => setIsSlideDiffOpen(true)}
        onOpenSlideMaster={() => setIsSlideMasterOpen(true)}
        onOpenLiveSheetsLink={() => {
          if (selectedElement) setIsSheetsLinkOpen(true);
          else ui.toast('Hãy chọn một bảng hoặc biểu đồ trên trang chiếu rồi liên kết với bảng tính.', true);
        }}
        onOpenCustomShows={() => setIsCustomShowsOpen(true)}
        onMergeShapes={handleMergeShapes}
        onCropToShape={handleCropToShape}
        onToggleReflection={handleToggleReflection}
      />
      <SlideQuickAccess placement="below" actions={qatActions} />

      {/* 3. Main Workspace Area */}
      <div className="ppt-workspace">
        {/* Left Thumbnails list */}
        {extrasViewMode === 'outline' ? (
          <div className="ppt-thumbnails ppx-outline-host" tabIndex={-1}>
            <OutlinePanel />
          </div>
        ) : (
        <SlideThumbnails
          slides={presentation.slides}
          activeSlideIndex={activeSlideIndex}
          onSelectSlide={(idx) => {
            setActiveSlideIndex(idx);
            setSelectedElementId(null);
          }}
          onAddSlide={handleAddSlide}
          onDuplicateSlide={handleDuplicateSlide}
          onDeleteSlide={handleDeleteSlide}
          onMoveSlide={handleMoveSlide}
          peerMarks={livePresence.marks}
          aspectRatio={presentation.aspectRatio}
          watermark={presentation.watermark}
          masters={slideMasters}
        />
        )}

        {/* Central Stage: Normal vs Slide Sorter */}
        <div className="ppt-stage">
          {viewMode === 'normal' && extrasViewMode === 'notes' ? (
            <NotesPageView onNotesChange={handleNotesChange} />
          ) : viewMode === 'normal' ? (
            <>
              {/* Optional Horizontal Ruler */}
              {showRuler && (
                <div className="ppt-ruler-h-container">
                  <SlideHorizontalRuler aspectRatio={presentation.aspectRatio} zoom={zoom} />
                </div>
              )}

              <div className="ppt-canvas-outer-wrap">
                {/* Optional Vertical Ruler */}
                {showRuler && (
                  <div className="ppt-ruler-v-container">
                    <SlideVerticalRuler aspectRatio={presentation.aspectRatio} zoom={zoom} />
                  </div>
                )}

                <DomScrollBar target={canvasContainer} storageKey="minh-office-slide-hscroll-width" />
                <div className="ppt-canvas-container" ref={setCanvasContainer}>
                  <div className="ppt-canvas-fit" style={{ width: (slideBaseWidth * zoom) / 100, height: (SLIDE_BASE_HEIGHT * zoom) / 100, '--slide-offset-x': `${(slideBaseWidth * (zoom / 100 - 1)) / 2}px`, '--slide-offset-y': `${(SLIDE_BASE_HEIGHT * (zoom / 100 - 1)) / 2}px` } as React.CSSProperties}>
                  <SlideCanvas
                    slide={currentSlide}
                    aspectRatio={presentation.aspectRatio}
                    zoom={zoom}
                    remotePeers={livePresence.onSlide}
                    readOnly={liveReadOnly}
                    tableTools={tableTools}
                    selectedElementId={selectedElementId}
                    selectedElementIds={selectedIds}
                    slideMaster={currentMaster}
                    slideIndex={activeSlideIndex}
                    onSelectElement={handleSelectElementWithPainter}
                    onLinkedSlide={(id) => {
                      const index = presentation.slides.findIndex((slide) => slide.id === id);
                      if (index >= 0) setActiveSlideIndex(index);
                    }}
                    onSelectElements={(ids, primary) => {
                      if (ids.length <= 1) handleSelectElementWithPainter(ids[0] ?? null);
                      else selectElements(ids, primary);
                    }}
                    onUpdateElement={updateSlideElement}
                    onUpdateElements={updateSlideElements}
                    onDeleteElement={deleteSlideElement}
                    onDeleteElements={deleteSlideElements}
                    onInteractionStart={beginInteraction}
                    onInteractionEnd={endInteraction}
                    showGridlines={showGridlines}
                    showGuides={showGuides}
                    snapToGrid={settings.slideSnapToGrid}
                    gridSize={settings.slideGridSize}
                    smartGuides={settings.slideSmartGuides}
                    drawMode={drawMode}
                    inkColor={inkColor}
                    inkWidth={inkWidth}
                    onAddInkElement={handleAddInkElement}
                    onContextMenu={(e, elId) => {
                      setContextMenuPos({ x: e.clientX, y: e.clientY });
                      setContextMenuElementId(elId);
                    }}
                    showAnimBadges={activeTab === 'animations' || isAnimationPaneOpen}
                    watermark={presentation.watermark}
                  />
                  <SlideCommentMarkers />
                  </div>
                </div>
              </div>

              {/* Bottom Speaker Notes */}
              {showNotes && (
                <div className="ppt-notes-pane">
                  <div className="ppt-notes-header">
                    <span>Ghi chú của Diễn giả (Trang chiếu {activeSlideIndex + 1})</span>
                  </div>
                  <SharedTextarea
                    key={currentSlide?.id}
                    className="ppt-notes-textarea"
                    placeholder="Bấm vào đây để thêm ghi chú cho người thuyết trình..."
                    value={currentSlide?.notes || ''}
                    onChange={handleNotesChange}
                  />
                </div>
              )}
            </>
          ) : (
            /* Slide Sorter Grid View */
            <div style={{ flex: 1, overflow: 'auto', padding: '30px', background: '#E2E8F0' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '20px' }}>
                {presentation.slides.map((s, idx) => (
                  <div
                    key={s.id}
                    onClick={() => {
                      setActiveSlideIndex(idx);
                      setViewMode('normal');
                    }}
                    style={{
                      cursor: 'pointer',
                      borderRadius: '8px',
                      overflow: 'hidden',
                      background: '#FFFFFF',
                      boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                      border: idx === activeSlideIndex ? '3px solid #D83B01' : '1px solid #CBD5E1',
                    }}
                  >
                    <div style={{ padding: '8px 12px', background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', fontWeight: 600, fontSize: '13px' }}>
                      Trang chiếu {idx + 1}
                    </div>
                    <div style={{ aspectRatio: `${slideBaseWidth} / ${SLIDE_BASE_HEIGHT}`, position: 'relative', overflow: 'hidden' }}>
                      <ThumbPreview slide={s} index={idx} aspectRatio={presentation.aspectRatio} watermark={presentation.watermark} slideMaster={slideMasters[idx]} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right-Hand Format Inspector Pane */}
        {isFormatPaneOpen && (
          <SlideFormatPane
            selectedElement={selectedElement}
            slide={currentSlide}
            onUpdateElement={(updates) => selectedElementId && updateSlideElement(selectedElementId, updates)}
            onUpdateSlideBackground={handleUpdateSlideBackground}
            onApplyBgToAll={handleApplyBgToAll}
            onClose={() => setIsFormatPaneOpen(false)}
            onBringToFront={handleBringToFront}
            onSendToBack={handleSendToBack}
            onBringForward={handleBringForward}
            onSendBackward={handleSendBackward}
            onAlignElement={handleAlignElement}
          />
        )}

        {/* Right-Hand Animation Pane */}
        {isAnimationPaneOpen && (
          <SlideAnimationPane
            slide={currentSlide}
            selectedElementId={selectedElementId}
            onSelectElement={setSelectedElementId}
            onUpdateElement={updateSlideElement}
            onUpdateElements={updateSlideElements}
            onClose={() => setIsAnimationPaneOpen(false)}
            onPlayPreview={handlePreviewAnimation}
            isPlayingPreview={isPreviewPlaying}
          />
        )}

        {extrasCtl.pane === 'selection' && <SelectionPane onClose={extrasCtl.closePane} />}
        {extrasCtl.pane === 'comments' && <CommentsPane author={live?.user.name} onClose={extrasCtl.closePane} />}
        {extrasCtl.pane === 'accessibility' && <AccessibilityPane onClose={extrasCtl.closePane} />}

        {/* Right-Hand AI Designer Pane */}
        {isDesignerOpen && (
          <SlideDesignerPane
            slide={currentSlide}
            themeId={presentation.themeId}
            onApplyDesign={handleApplyDesignerLayout}
            onClose={() => setIsDesignerOpen(false)}
          />
        )}

        <TipsPanel app="slide" />
      </div>

      {/* 4. Office Status Bar */}
      <footer className="ppt-statusbar">
        <div className="ppt-status-left">
          <span>
            Trang chiếu <strong>{activeSlideIndex + 1}</strong> trên <strong>{presentation.slides.length}</strong>
          </span>
          <span style={{ color: '#CBD5E1' }}>|</span>
          <span>Chủ đề: <strong>{SLIDE_THEMES[presentation.themeId]?.name || 'Office Classic'}</strong></span>
          <span style={{ color: '#CBD5E1' }}>|</span>
          <button className="ppt-status-btn" onClick={() => setShowNotes(!showNotes)}>
            Ghi chú {showNotes ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        </div>

        <div className="ppt-status-right">
          <button
            className={`ppt-status-btn ${showRuler ? 'is-active' : ''}`}
            onClick={() => setShowRuler(!showRuler)}
            title="Thước kẻ"
          >
            <Ruler size={14} />
          </button>
          <button
            className={`ppt-status-btn ${showGridlines ? 'is-active' : ''}`}
            onClick={() => setShowGridlines(!showGridlines)}
            title="Đường lưới"
          >
            <Grid size={14} />
          </button>
          <button
            className={`ppt-status-btn ${isFormatPaneOpen ? 'is-active' : ''}`}
            onClick={() => setIsFormatPaneOpen(!isFormatPaneOpen)}
            title="Khung định dạng"
          >
            <Sliders size={14} />
          </button>
          <button
            className={`ppt-status-btn ${isAnimationPaneOpen ? 'is-active' : ''}`}
            onClick={() => setIsAnimationPaneOpen(!isAnimationPaneOpen)}
            title="Ngăn Hoạt hình"
          >
            Ngăn Hoạt hình
          </button>
          <button
            className={`ppt-status-btn ${isDesignerOpen ? 'is-active' : ''}`}
            onClick={() => setIsDesignerOpen(!isDesignerOpen)}
            title="Ý tưởng Thiết kế AI (Slide Designer)"
          >
            Ý tưởng TK
          </button>

          <span style={{ color: '#CBD5E1' }}>|</span>

          <button
            className={`ppt-status-btn ${viewMode === 'normal' ? 'is-active' : ''}`}
            onClick={() => setViewMode('normal')}
            title="Chế độ xem Bình thường"
          >
            Bình thường
          </button>
          <button
            className={`ppt-status-btn ${viewMode === 'sorter' ? 'is-active' : ''}`}
            onClick={() => setViewMode('sorter')}
            title="Bộ sắp xếp trang chiếu (Slide Sorter)"
          >
            Bộ sắp xếp
          </button>
          <button
            className="ppt-status-btn"
            onClick={() => startShow(true)}
            title="Bắt đầu Trình chiếu (F5)"
          >
            Chiếu
          </button>

          <span style={{ color: '#CBD5E1' }}>|</span>

          {/* Zoom Controls */}
          <button className="ppt-status-btn" onClick={() => setZoom(Math.max(50, zoom - 10))} title="Thu nhỏ">
            -
          </button>
          <input
            type="range"
            min={50}
            max={150}
            step={5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="ppt-zoom-slider"
            aria-label="Thu phóng"
          />
          <button className="ppt-status-btn" onClick={() => setZoom(Math.min(150, zoom + 10))} title="Phóng to">
            +
          </button>
          <span style={{ minWidth: '36px', textAlign: 'right' }}>{zoom}%</span>
          <button className="ppt-status-btn" onClick={() => setZoomSetting(null)} title="Vừa màn hình">
            Vừa khung
          </button>
        </div>
      </footer>

      {/* Floating Context Menu */}
      <SlideContextMenu
        position={contextMenuPos}
        targetElementId={contextMenuElementId}
        canPaste={clipboardElements.length > 0}
        selectionCount={selectedIds.length}
        canGroup={Boolean(currentSlide) && canGroup(currentSlide.elements, selectedIds)}
        canUngroup={Boolean(currentSlide) && canUngroup(currentSlide.elements, selectedIds)}
        onGroup={handleGroup}
        onUngroup={handleUngroup}
        onAlign={handleAlignElement}
        onDistribute={handleDistributeElements}
        onClose={() => setContextMenuPos(null)}
        onCut={handleCut}
        onCopy={handleCopy}
        onPaste={handlePaste}
        onDuplicate={handleDuplicateElement}
        onDelete={() => {
          if (selectedIds.length > 1) deleteSlideElements(selectedIds);
          else if (contextMenuElementId) deleteSlideElement(contextMenuElementId);
        }}
        onEditText={() => {
          if (!contextMenuElementId) return;
          canvasContainer
            ?.querySelector(`[data-el-id="${CSS.escape(contextMenuElementId)}"]`)
            ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        }}
        onBringToFront={handleBringToFront}
        onSendToBack={handleSendToBack}
        onBringForward={handleBringForward}
        onSendBackward={handleSendBackward}
        onChangeShape={(shape) => {
          if (contextMenuElementId) updateSlideElement(contextMenuElementId, { shapeType: shape, customPath: undefined, geometry: undefined });
        }}
        onOpenFormat={() => setIsFormatPaneOpen(true)}
        onOpenAnimation={() => { setActiveTab('animations'); setIsAnimationPaneOpen(true); }}
        onAddSlide={handleAddSlide}
        onChangeLayout={handleChangeLayout}
        onDuplicateSlide={() => handleDuplicateSlide(activeSlideIndex)}
        tableTools={tableTools}
      />
      <SplitCellsDialog tools={tableTools} />

      {/* Find & Replace Modal */}
      <SlideFindReplaceModal
        isOpen={isFindReplaceOpen}
        onClose={() => setIsFindReplaceOpen(false)}
        presentation={presentation}
        onReplaceAll={handleReplaceAll}
        onNavigateToSlide={(idx) => {
          setActiveSlideIndex(idx);
          setIsFindReplaceOpen(false);
        }}
      />

      {/* Export & Print Modal */}
      <SlideExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        presentation={presentation}
        onExportPptx={() => exportToPptx(presentation, meta.name, meta.id)}
        onExportPdf={() => {
          setIsExportModalOpen(false);
          setIsPrintOpen(true);
        }}
      />

      {isPrintOpen && (
        <SlidePrintDialog
          presentation={presentation}
          title={meta.name.replace(/\.[^/.]+$/, '')}
          activeIndex={activeSlideIndex}
          onClose={() => setIsPrintOpen(false)}
        />
      )}

      {/* AI Presentation Copilot Modal */}
      <SlideAiModal
        isOpen={isAiModalOpen}
        onClose={() => setIsAiModalOpen(false)}
        currentThemeId={presentation.themeId}
        slides={presentation.slides}
        currentSlideIndex={activeSlideIndex}
        onApplyGeneratedDeck={(newSlides, themeId) => {
          pushHistory(presentation);
          const newPres = { ...presentation, slides: newSlides, themeId };
          setPresentation(newPres);
          setActiveSlideIndex(0);
          ui.toast('AI Copilot đã tạo bài thuyết trình mới hoàn chỉnh!');
        }}
        onUpdateSlideElements={(slideId, elements) => {
          pushHistory(presentation);
          const updatedSlides = presentation.slides.map((s) =>
            s.id === slideId ? { ...s, elements } : s
          );
          const newPres = { ...presentation, slides: updatedSlides };
          setPresentation(newPres);
        }}
        onUpdateSlideBackground={(slideId, bg) => {
          pushHistory(presentation);
          const updatedSlides = presentation.slides.map((s) =>
            s.id === slideId ? { ...s, background: bg } : s
          );
          const newPres = { ...presentation, slides: updatedSlides };
          setPresentation(newPres);
        }}
        onApplyTheme={handleApplyTheme}
        onUpdatePresentationSlides={(newSlides) => {
          pushHistory(presentation);
          const newPres = { ...presentation, slides: newSlides };
          setPresentation(newPres);
        }}
      />

      {isWatermarkModalOpen && (
        <WatermarkDialog
          title="Hình mờ bài thuyết trình"
          initial={slideWatermarkSpec(presentation.watermark)}
          aspect={presentation.aspectRatio === '4:3' ? 'portrait' : 'landscape'}
          note="Hình mờ hiện trên mọi trang chiếu, bản in và tệp xuất ra."
          onApply={handleSaveWatermark}
          onClose={() => setIsWatermarkModalOpen(false)}
          onError={(message) => ui.toast(message, true)}
        />
      )}

      {/* Mail Merge Modal */}
      <SlideMailMergeModal
        isOpen={isMailMergeOpen}
        onClose={() => setIsMailMergeOpen(false)}
        currentSlide={currentSlide}
        onBatchGenerate={handleBatchGenerateMailMerge}
      />

      {/* Brand Palette Modal */}
      <SlideBrandPaletteModal
        isOpen={isBrandPaletteOpen}
        onClose={() => setIsBrandPaletteOpen(false)}
        onApplyBrandTheme={handleApplyBrandTheme}
      />

      {/* Visual Slide Diff Modal */}
      <SlideDiffModal
        isOpen={isSlideDiffOpen}
        onClose={() => setIsSlideDiffOpen(false)}
        slides={presentation.slides}
        currentSlideIndex={activeSlideIndex}
        previousSlides={openedPresentation === presentation ? undefined : openedPresentation.slides}
        aspectRatio={presentation.aspectRatio}
      />

      {/* Slide Master Modal */}
      <SlideMasterModal
        isOpen={isSlideMasterOpen}
        onClose={() => setIsSlideMasterOpen(false)}
        slideMaster={presentation.slideMaster}
        onSaveSlideMaster={handleSaveSlideMaster}
      />

      {/* Live Linked Data from 23 Sheets Modal */}
      <SlideSheetsLinkModal
        isOpen={isSheetsLinkOpen}
        onClose={() => setIsSheetsLinkOpen(false)}
        selectedElement={selectedElement}
        onUpdateElement={updateSlideElement}
      />

      {/* Custom Shows Modal */}
      <SlideCustomShowsModal
        isOpen={isCustomShowsOpen}
        onClose={() => setIsCustomShowsOpen(false)}
        slides={presentation.slides}
        customShows={presentation.customShows}
        onSaveCustomShows={handleSaveCustomShows}
        onStartCustomShow={handleStartCustomShow}
      />

      {/* Fullscreen Slide Show Mode */}
      {showPlan && (
        <SlideShow
          slides={showPlan.slides}
          initialIndex={showPlan.startIndex}
          aspectRatio={presentation.aspectRatio}
          isPresenterMode={isPresenterMode}
          overlay={showSession.overlay}
          onIndexChange={(index) => showSession.onIndexChange(showPlan.indices[index] ?? index)}
          deckSettings={presentation.showSettings}
          watermark={presentation.watermark}
          masterOf={(slide) => masterForSlide(presentation, slide)}
          deckIndices={showPlan.indices}
          ignoreTimings={Boolean(showLaunch?.rehearse || (showLaunch?.recording && !showLaunch.exportVideo))}
          autoAdvanceSeconds={showSession.show?.autoAdvanceSeconds}
          useTimings={showSession.show?.useTimings}
          onFinished={() => void showSession.stopRecording()}
          initialCoach={Boolean(showSession.show?.launch.coach)}
          windowed={Boolean(showSession.show?.launch.windowed)}
          onClose={() => {
            setIsSlideShowActive(false);
            setIsPresenterMode(false);
            setCustomShowSlideIds(null);
            void showSession.closeShow();
          }}
        />
      )}

      <SlideDialogHost
        dialog={extrasCtl.dialog}
        onClose={extrasCtl.closeDialog}
        onInsertTable={handleAddTable}
        onChangeAspect={extrasCtl.changeAspect}
        onExportVideo={(seconds, useTimings) => {
          extrasCtl.closeDialog();
          showSession.exportVideo(seconds, useTimings);
        }}
      />
      {showSession.setupDialog}

      {/* Backstage File Modal */}
      {isBackstageOpen && (
        <SlideBackstage
          meta={meta}
          content={{ kind: 'slide', presentation }}
          onClose={() => setIsBackstageOpen(false)}
          onSave={handleExplicitSave}
          onExportPptx={() => exportToPptx(presentation, meta.name, meta.id)}
          onPrint={() => { setIsBackstageOpen(false); setIsPrintOpen(true); }}
          onNew={() => {
            setIsBackstageOpen(false);
            void handleBack();
          }}
          onBackToHome={() => void handleBack()}
          onOpenOptions={() => {
            setIsBackstageOpen(false);
            openSettings('slide-view');
          }}
        />
      )}
    </div>
    </SlideExtrasContext.Provider>
  );
}
