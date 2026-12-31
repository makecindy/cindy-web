import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';
import { api } from './api';
import { KnownThreadLookupContext, SessionDeviceLookupContext } from './messageLinks';
import type { TaskLinkPreview, TaskLinkState } from './net/taskReferences';
import {
  MAX_TASK_REFERENCES,
  qualifyTaskLinks,
  readTaskLinks,
  readTaskReferences,
  type TaskLink,
  type TaskReference,
} from './taskLinks';
import { makeThreadKey } from './threadKey';

const PREVIEW_DELAY_MS = 250;
const PREVIEW_RETRY_MS = 30_000;

export interface TaskLinkItem extends TaskLink {
  title: string | null;
  state: TaskLinkState | 'checking' | 'shared' | 'limit';
}

interface WantedPreview {
  previewKey: string;
  link: TaskLink;
}

export interface TaskLinksControl {
  items: readonly TaskLinkItem[];
  /** The text to send, and the messages the composer named as going along with it. */
  prepare: (text: string) => { text: string; taskReferences?: TaskReference[] };
}

const GOES_ALONG: ReadonlySet<TaskLinkItem['state']> = new Set(['ready', 'checking', 'offline']);

export function useTaskLinks(
  written: string,
  target: { deviceId: string; online: boolean },
): TaskLinksControl {
  const threadOf = useContext(KnownThreadLookupContext);
  const deviceOfSession = useContext(SessionDeviceLookupContext);
  const [previews, setPreviews] = useState<Readonly<Record<string, TaskLinkPreview>>>({});
  const askedRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const origin = window.location.origin;
  const context = {
    origin,
    deviceOf: (sessionId: string) => deviceOfSession(sessionId, target.deviceId),
    targetDeviceId: target.deviceId,
  };
  const links = useMemo(
    () => (written && target.deviceId ? readTaskLinks(written, context) : []),
    [written, origin, target.deviceId, deviceOfSession],
  );

  let messages = 0;
  const wanted: WantedPreview[] = [];
  const failed: WantedPreview[] = [];
  const shown = new Set<string>();
  const items = links.map((link): TaskLinkItem => {
    const known = threadOf(makeThreadKey(link.deviceId, link.sessionId));
    const settle = (state: TaskLinkItem['state'], title: string | null = null): TaskLinkItem => ({
      ...link,
      title: known?.title.trim() || title,
      state,
    });
    if (link.messageClientId) messages += 1;
    if (isSharedTaskPeer(target.deviceId)) return settle('shared');
    if (!link.messageClientId && isSharedTaskPeer(link.deviceId)) return settle('shared');
    // The computer would refuse the whole message over a reference like this.
    if (link.messageClientId && readTaskReferences([link]).length === 0) return settle('unreadable');
    if (messages > MAX_TASK_REFERENCES && link.messageClientId) return settle('limit');
    if (known && !known.executorOnline) return settle('offline');
    if (known && !link.messageClientId) return settle('ready');
    const previewKey = `${target.deviceId}\u0000${target.online}\u0000${link.key}`;
    shown.add(previewKey);
    const preview = previews[previewKey];
    if (!preview) wanted.push({ previewKey, link });
    else if (preview.state !== 'ready') failed.push({ previewKey, link });
    return settle(preview?.state ?? 'checking', preview?.title);
  });

  const shownRef = useRef(shown);
  shownRef.current = shown;
  const shownKey = [...shown].join('\u0001');
  useEffect(() => {
    // A link that was taken out is asked about again when it is put back.
    setPreviews((current) => {
      const kept = Object.entries(current).filter(([key]) => shownRef.current.has(key));
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });
  }, [shownKey]);

  const ask = (previewsToAsk: readonly WantedPreview[]) => {
    for (const { previewKey, link } of previewsToAsk.slice(0, MAX_TASK_REFERENCES)) {
      if (askedRef.current.has(previewKey)) continue;
      askedRef.current.add(previewKey);
      void api
        .previewTaskLink(target.deviceId, link)
        .catch((): TaskLinkPreview => ({ title: null, state: 'offline' }))
        .then((preview) => {
          if (!mountedRef.current) return;
          askedRef.current.delete(previewKey);
          if (!shownRef.current.has(previewKey)) return;
          setPreviews((current) => ({ ...current, [previewKey]: preview }));
        });
    }
  };

  const keysOf = (previewsToAsk: readonly WantedPreview[]) =>
    previewsToAsk.map(({ previewKey }) => previewKey).join('\u0001');
  const wantedKey = keysOf(wanted);
  useEffect(() => {
    if (!wantedKey) return undefined;
    // The rest follow as these are answered.
    const timer = setTimeout(() => ask(wanted), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wantedKey]);

  const failedKey = keysOf(failed);
  useEffect(() => {
    if (!failedKey) return undefined;
    // The message may arrive, or the computer come back, while the link stays in the composer.
    let next = 0;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      ask(failed.slice(next));
      next = next + MAX_TASK_REFERENCES < failed.length ? next + MAX_TASK_REFERENCES : 0;
    }, PREVIEW_RETRY_MS);
    return () => clearInterval(timer);
  }, [failedKey]);

  const itemsRef = useRef(items);
  itemsRef.current = items;

  return {
    items,
    prepare: (text) => {
      const named = new Set(
        itemsRef.current.filter(({ state }) => GOES_ALONG.has(state)).map(({ key }) => key),
      );
      const taskReferences = readTaskLinks(text, context).flatMap(
        ({ key, sessionId, messageClientId, deviceId }) =>
          messageClientId && named.has(key) ? [{ sessionId, messageClientId, deviceId }] : [],
      );
      return {
        text: qualifyTaskLinks(text, context, taskReferences),
        ...(taskReferences.length > 0 ? { taskReferences } : {}),
      };
    },
  };
}
