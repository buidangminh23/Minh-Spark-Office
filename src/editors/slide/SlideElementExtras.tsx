import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CameraOff, FileText, Link2, Music2, Pause, Play } from 'lucide-react';
import type { SlideElement } from '../../lib/slideTypes';
import { safeSlideLinkUrl } from '../../lib/slideTextLinks';
import { boxDecoration, capsStyle, decoratesRuns, hasTextRanges, highlightsRuns, lineFormats, pieceStyler, showsBullet, slideTextPieces, withBullet, type ParagraphFormat } from '../../lib/slideTextMarks';
import { openExternalLink } from '../../lib/externalLinks';
import { INDENT_STEP_PX, displayText, listMarker, textDirectionStyle } from '../../lib/slideTextOps';
import { cropClipPath, imageFilterCss } from '../../lib/slideImageOps';
import { formatBytes } from '../../lib/download';
import { slideIcon } from './slideIconLibrary';

export function textDecorationOf(el: SlideElement): CSSProperties['textDecoration'] {
  return decoratesRuns(el) ? 'none' : boxDecoration(el);
}

export function lineFormatStyle(format: ParagraphFormat | undefined, first: boolean): CSSProperties {
  return {
    ...(format?.textAlign ? { textAlign: format.textAlign } : {}),
    ...(format?.lineHeight ? { lineHeight: format.lineHeight } : {}),
    ...(format?.spaceBefore && !first ? { marginBlockStart: format.spaceBefore } : {}),
    ...(format?.spaceAfter ? { marginBlockEnd: format.spaceAfter } : {}),
  };
}

export function textEffectStyle(el: SlideElement): CSSProperties {
  const style: CSSProperties = {
    letterSpacing: el.letterSpacing ? `${el.letterSpacing}px` : undefined,
    ...textDirectionStyle(el.textDirection),
    ...capsStyle(el.textCaps),
  };
  if (el.textColumns && el.textColumns > 1) {
    style.columnCount = el.textColumns;
    style.columnGap = '24px';
    style.display = 'block';
  }
  if (el.textOutline) style.WebkitTextStroke = `1.2px ${el.textOutline}`;
  const shadows: string[] = [];
  if (el.textShadow) shadows.push('0 2px 4px rgba(0,0,0,0.3)');
  if (el.textGlow) shadows.push(`0 0 6px ${el.textGlow}`, `0 0 14px ${el.textGlow}`, `0 0 24px ${el.textGlow}`);
  if (shadows.length) style.textShadow = shadows.join(', ');
  return style;
}

function lineInner(el: SlideElement, line: ReactNode): ReactNode {
  const text = line || ' ';
  if (el.textGradient) {
    return (
      <span style={{ backgroundImage: el.textGradient, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>{text}</span>
    );
  }
  if (el.highlight && !highlightsRuns(el)) {
    return <span style={{ background: el.highlight, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone', padding: '0 2px' }}>{text}</span>;
  }
  return text;
}

function textLinePositions(text: string) {
  let start = 0;
  let marker = -1;
  return text.split('\n').map((line) => {
    const markerIndex = line.trim() ? ++marker : undefined;
    const position = { line, start, end: start + line.length, markerIndex };
    start = position.end + 1;
    return position;
  });
}

export function RichTextLines({ el, slideIndex, readOnly, onLinkedSlide }: { el: SlideElement; slideIndex: number; readOnly?: boolean; onLinkedSlide?: (id: string) => void }) {
  const fullText = displayText(el, slideIndex);
  const lines = textLinePositions(fullText);
  const formats = lineFormats(el);
  const styleOf = pieceStyler(el);
  const ranged = hasTextRanges(el);
  return (
    <>
      {lines.map(({ line, start, end, markerIndex }, idx) => {
        const format = formats.get(start);
        const indent = (format?.indentLevel ?? el.indentLevel ?? 0) * INDENT_STEP_PX;
        const inset = indent + (el.isBullet ? 26 : 0);
        const bulletAt = showsBullet(line, format);
        const content = line && ranged ? slideTextPieces(fullText, start, end, el.textLinks, el.field ? undefined : el.textMarks).map((piece, key) => {
          const { link } = piece;
          const text = withBullet(piece, bulletAt < 0 ? -1 : start + bulletAt, format?.bullet);
          const style = styleOf(piece);
          if (!link) return style ? <span key={key} style={style}>{text}</span> : text;
          if (!onLinkedSlide) return <span key={key} style={style}>{text}</span>;
          const url = safeSlideLinkUrl(link.url);
          return <a key={key} href={url ?? '#'} target={url ? '_blank' : undefined} rel="noopener noreferrer"
            style={{ ...style, pointerEvents: 'auto' }} title={link.tooltip || url}
            onPointerDown={(event) => { if (readOnly || event.ctrlKey || event.metaKey) event.stopPropagation(); }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!readOnly && !event.ctrlKey && !event.metaKey && event.detail !== 0) return;
              if (url) openExternalLink(url);
              else if (link.slideId) onLinkedSlide(link.slideId);
            }}>{text}</a>;
        }) : line;
        return (
          <div key={idx} dir={format?.rtl ? 'rtl' : undefined} style={{ ...(format?.rtl ? { paddingRight: inset } : { paddingLeft: inset }), position: 'relative', breakInside: 'avoid', ...lineFormatStyle(format, idx === 0) }}>
            {el.isBullet && markerIndex !== undefined && (
              <span aria-hidden="true" style={{ position: 'absolute', ...(format?.rtl ? { right: indent, textAlign: 'left', paddingLeft: 6 } : { left: indent, textAlign: 'right', paddingRight: 6 }), width: 22, boxSizing: 'border-box' }}>
                {listMarker(el, markerIndex)}
              </span>
            )}
            {lineInner(el, content)}
          </div>
        );
      })}
    </>
  );
}

export function imageEffectStyle(el: SlideElement): { filter?: string; crop?: string } {
  return { filter: imageFilterCss(el.imageAdjust), crop: cropClipPath(el.crop) };
}

export function IconElementView({ el }: { el: SlideElement }) {
  const Icon = slideIcon(el.iconName);
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="img" aria-label={el.altText || el.iconName}>
      <Icon width="100%" height="100%" color={el.fill || el.color || '#1E293B'} strokeWidth={el.strokeWidth ? Math.max(0.5, el.strokeWidth) : 1.75} />
    </div>
  );
}

const sharedStreams = new Map<string, { stream: Promise<MediaStream>; users: number }>();

function acquireCamera(deviceId: string | undefined) {
  const key = deviceId ?? 'default';
  let entry = sharedStreams.get(key);
  if (!entry) {
    entry = {
      stream: navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false }),
      users: 0,
    };
    sharedStreams.set(key, entry);
  }
  entry.users += 1;
  return {
    stream: entry.stream,
    release: () => {
      const current = sharedStreams.get(key);
      if (!current) return;
      current.users -= 1;
      if (current.users > 0) return;
      sharedStreams.delete(key);
      void current.stream.then((s) => s.getTracks().forEach((track) => track.stop())).catch(() => undefined);
    },
  };
}

export function CameoElementView({ el, live }: { el: SlideElement; live: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failure, setFailure] = useState<{ deviceId?: string } | null>(null);
  const deviceId = el.cameoData?.deviceId;
  const error = failure && failure.deviceId === deviceId ? 'Chưa được cấp quyền camera' : '';
  useEffect(() => {
    if (!live || !navigator.mediaDevices?.getUserMedia) return;
    let cancelled = false;
    const handle = acquireCamera(deviceId);
    handle.stream
      .then((stream) => {
        if (cancelled || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => undefined);
      })
      .catch(() => {
        if (!cancelled) setFailure({ deviceId });
      });
    return () => {
      cancelled = true;
      handle.release();
    };
  }, [deviceId, live]);
  const shape = el.cameoData?.shape ?? 'circle';
  const radius = shape === 'circle' ? '50%' : shape === 'rounded' ? '16%' : '4px';
  return (
    <div className="ppt-cameo" style={{ borderRadius: radius, border: `${el.strokeWidth ?? 3}px solid ${el.stroke || '#FFFFFF'}` }}>
      {live && !error ? (
        <video ref={videoRef} muted playsInline style={{ transform: el.cameoData?.mirror === false ? undefined : 'scaleX(-1)' }} />
      ) : (
        <div className="ppt-cameo-placeholder">
          <CameraOff size={28} />
          <span>{error || 'Camera (Cameo)'}</span>
        </div>
      )}
    </div>
  );
}

export function AudioElementView({ el, presenting }: { el: SlideElement; presenting: boolean }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const data = el.audioData;
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !presenting || !data?.autoplay) return;
    audio.volume = data.volume ?? 1;
    void audio.play().catch(() => undefined);
    return () => audio.pause();
  }, [presenting, data?.autoplay, data?.volume, data?.url]);
  if (!data) return null;
  const hidden = presenting && data.hideDuringShow;
  const toggle = (event: React.MouseEvent) => {
    event.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = data.volume ?? 1;
    if (audio.paused) void audio.play().catch(() => undefined);
    else audio.pause();
  };
  return (
    <div className="ppt-audio-el" style={{ opacity: hidden ? 0 : 1 }}>
      <audio ref={audioRef} src={data.url} loop={data.loop} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
      <button type="button" className="ppt-audio-btn" onClick={toggle} onPointerDown={(e) => presenting && e.stopPropagation()} title={data.name || 'Âm thanh'}>
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <Music2 size={22} color="#D83B01" />
      <span className="ppt-audio-name">{data.name || 'Âm thanh'}</span>
    </div>
  );
}

export function ObjectElementView({ el }: { el: SlideElement }) {
  const data = el.objectData;
  if (!data) return null;
  return (
    <div className="ppt-object-el" title={`${data.name} (${formatBytes(data.size)})`}>
      <FileText size={34} color="#2563EB" />
      <span className="ppt-object-name">{data.name}</span>
      <span className="ppt-object-size">{formatBytes(data.size)}</span>
    </div>
  );
}

export function LinkBadge({ el }: { el: SlideElement }) {
  if (!el.link) return null;
  return (
    <div className="ppt-link-badge" title={el.link.tooltip || (el.link.kind === 'url' ? el.link.url : 'Liên kết trong bài')}>
      <Link2 size={10} />
    </div>
  );
}
