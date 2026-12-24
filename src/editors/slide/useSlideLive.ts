import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import type { CommentItem } from '../../lib/storage';
import type { PresentationData } from '../../lib/slideTypes';
import { createPartKeeper, goneParts, PART_RETRY_MS, SLIDE_PARTS } from '../../lib/live/deletedParts';
import { keepConcurrentWrites } from '../../lib/live/concurrentWrites';
import { diffFlat, type FlatState } from '../../lib/live/flatSync';
import { flattenPresentation, readSlides, sharedBase, SLIDE_COMMENT_MAP, SLIDE_MAP, unflattenPresentation, writeSlides } from '../../lib/live/slideSync';
import { onPageLeaving } from '../../lib/live/pageLeaving';
import { useLocalPresence, useLocalUser, useRemotePresence, type LiveUser } from '../../lib/live/presence';
import { withPendingText } from './slideDraftText';

export type SlideLiveBinding = {
  ydoc: Y.Doc;
  awareness: Awareness;
  user: LiveUser;
  readOnly: boolean;
  bar: ReactNode;
  people?: ReactNode;
};

type SlidePresence = { slideId: string; ids: string[] };

const LOCAL_ORIGIN = 'slide-local';
const WRITE_DELAY_MS = 80;

export function useSlideLive(
  live: SlideLiveBinding | undefined,
  presentation: PresentationData,
  comments: CommentItem[] | undefined,
  onRemote: (next: PresentationData) => void,
  presence: SlidePresence,
) {
  const latest = useRef({ presentation, comments });
  latest.current = { presentation, comments };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const synced = useRef<{ ydoc: Y.Doc; state: FlatState } | null>(null);
  const [keeper] = useState(() => createPartKeeper(SLIDE_PARTS));
  const remoteRef = useRef(onRemote);
  remoteRef.current = onRemote;
  const ydoc = live?.ydoc;
  const awareness = live?.awareness;
  const readOnly = live?.readOnly ?? true;

  const flush = useCallback((closing = false) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!ydoc || readOnly || synced.current?.ydoc !== ydoc) return;
    const { presentation: current, comments: notes } = latest.current;
    const local = flattenPresentation({ kind: 'slide', presentation: closing ? withPendingText(current) : current, comments: notes });
    keeper.track(synced.current.state, local);
    writeSlides(ydoc, synced.current.state, local, LOCAL_ORIGIN);
    synced.current = { ydoc, state: local };
  }, [ydoc, readOnly, keeper]);

  useEffect(() => {
    if (!ydoc || readOnly || timer.current) return;
    timer.current = setTimeout(flush, WRITE_DELAY_MS);
  }, [ydoc, readOnly, presentation, comments, flush]);

  useEffect(() => {
    const stop = onPageLeaving((closing) => flush(closing));
    return () => { stop(); flush(true); };
  }, [flush]);

  useEffect(() => {
    if (!ydoc) return;
    const maps = [ydoc.getMap(SLIDE_MAP), ydoc.getMap(SLIDE_COMMENT_MAP)];
    const flatten = () => flattenPresentation({ kind: 'slide', presentation: latest.current.presentation, comments: latest.current.comments });
    const show = () => {
      const shared = readSlides(ydoc);
      const next = unflattenPresentation(shared);
      if (!next) return;
      const shown = flatten();
      const state = flattenPresentation({ ...next, comments: latest.current.comments });
      const { set, removed } = diffFlat(shown, state);
      const base = sharedBase(state, shared);
      synced.current = { ydoc, state: base };
      if (!readOnly && !timer.current && [...state].some(([key, value]) => base.get(key) !== value)) timer.current = setTimeout(flush, WRITE_DELAY_MS);
      if (!set.length && !removed.length) return;
      latest.current = { ...latest.current, presentation: next.presentation };
      remoteRef.current(next.presentation);
    };
    let retry: ReturnType<typeof setTimeout> | null = null;
    const putBack = (ids?: string[]) => {
      if (readOnly) return;
      const shared = readSlides(ydoc);
      const kept = keeper.restore(shared, ids);
      if (kept) writeSlides(ydoc, shared, kept, LOCAL_ORIGIN);
    };
    const pull = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
      if (transaction.origin === LOCAL_ORIGIN) return;
      const losses = goneParts(SLIDE_PARTS, event);
      flush();
      if (synced.current) keeper.bury(synced.current.state, losses, transaction);
      putBack(losses.gone);
      flushSync(show);
      if (!readOnly && !retry && keeper.waiting(readSlides(ydoc))) retry = setTimeout(() => {
        retry = null;
        flush();
        putBack();
        show();
      }, PART_RETRY_MS);
    };
    if (synced.current?.ydoc !== ydoc) {
      synced.current = { ydoc, state: flatten() };
      show();
    }
    const releases = maps.map((map) => keepConcurrentWrites(map));
    maps.forEach((map) => map.observe(pull));
    return () => { if (retry) clearTimeout(retry); maps.forEach((map) => map.unobserve(pull)); releases.forEach((release) => release()); };
  }, [ydoc, readOnly, flush, keeper]);

  useLocalUser(awareness ?? null, live?.user ?? null);
  useLocalPresence(awareness ?? null, 'slide', live ? presence : null);
  const peers = useRemotePresence<SlidePresence>(awareness ?? null, 'slide', live?.user.uid ?? '');

  const slideId = presence.slideId;
  return useMemo(() => {
    const marks: Record<string, Array<{ key: string; name: string; color: string }>> = {};
    for (const peer of peers) (marks[peer.value.slideId] ??= []).push({ key: peer.key, name: peer.name, color: peer.color });
    const onSlide = peers.filter((peer) => peer.value.slideId === slideId).map((peer) => ({ key: peer.key, name: peer.name, color: peer.color, ids: peer.value.ids }));
    return { marks, onSlide };
  }, [peers, slideId]);
}
