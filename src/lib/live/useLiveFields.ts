import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import type * as Y from 'yjs';
import { diffFlat, readFlat, type FlatState } from './flatSync';
import { keepConcurrentWrites } from './concurrentWrites';
import { writeLocalChanges } from './localChanges';
import { fieldState, flattenFields, unflattenFields, type LiveFieldValues } from './liveFields';

const LOCAL_ORIGIN = 'fields-local';

export function useLiveFields(options: {
  ydoc: Y.Doc | undefined;
  mapName: string;
  readOnly: boolean;
  values: LiveFieldValues;
  legacy?: (map: Y.Map<unknown>) => LiveFieldValues;
  onRemote: (values: LiveFieldValues) => void;
}) {
  const { ydoc, mapName, readOnly } = options;
  const latest = useRef(options);
  latest.current = options;
  const synced = useRef<{ ydoc: Y.Doc; state: FlatState } | null>(null);
  const written = useRef<LiveFieldValues | null>(null);

  useEffect(() => {
    if (!ydoc) return;
    const map = ydoc.getMap(mapName);
    const show = (next: LiveFieldValues) => {
      const values = Object.fromEntries(Object.keys(latest.current.values).map((name) => [name, next[name]])) as LiveFieldValues;
      latest.current = { ...latest.current, values };
      latest.current.onRemote(values);
    };
    const adopt = (shared: FlatState) => {
      const shown = flattenFields(latest.current.values);
      const { set, removed } = diffFlat(shown, shared);
      synced.current = { ydoc, state: shared };
      if (set.length || removed.length) show(unflattenFields(shared));
    };
    const pull = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
      if (transaction.origin === LOCAL_ORIGIN) return;
      const shared = fieldState(readFlat(map));
      if (!shared.size || ![...event.keysChanged].some((key) => shared.has(key) || synced.current?.state.has(key))) return;
      if (!latest.current.readOnly && synced.current) writeLocalChanges(map, synced.current.state, flattenFields(latest.current.values), LOCAL_ORIGIN);
      flushSync(() => adopt(fieldState(readFlat(map))));
    };
    if (synced.current?.ydoc !== ydoc) {
      const shared = fieldState(readFlat(map));
      if (shared.size) adopt(shared);
      else {
        synced.current = { ydoc, state: new Map() };
        const legacy = latest.current.legacy?.(map);
        if (legacy && Object.keys(legacy).length) show({ ...latest.current.values, ...legacy });
      }
    }
    const release = keepConcurrentWrites(map);
    map.observe(pull);
    return () => { map.unobserve(pull); release(); };
  }, [ydoc, mapName]);

  useEffect(() => {
    if (!ydoc || readOnly || synced.current?.ydoc !== ydoc) return;
    const values = latest.current.values;
    const before = written.current;
    if (before && Object.keys(values).every((name) => before[name] === values[name])) return;
    written.current = values;
    const local = flattenFields(values);
    writeLocalChanges(ydoc.getMap(mapName), synced.current.state, local, LOCAL_ORIGIN);
    synced.current = { ydoc, state: local };
  });
}
