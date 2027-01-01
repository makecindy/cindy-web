import { useContext, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { KnownThreadLookupContext } from '../../messageLinks';
import { readBuddyTopicTask, type BuddyTopic, type BuddyTopicTask } from '../../net/buddyTopics';
import { makeThreadKey } from '../../threadKey';

export function useBuddyTopicTasks(
  executorId: string,
  topics: readonly BuddyTopic[],
  shown: boolean,
) {
  const knownThread = useContext(KnownThreadLookupContext);
  const [tasks, setTasks] = useState<Readonly<Record<string, BuddyTopicTask>>>({});
  const [asked, setAsked] = useState('');
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const writesRef = useRef(new Map<string, number>());

  const taskOf = (sessionId: string): BuddyTopicTask | undefined => {
    const task = tasks[sessionId];
    if (task?.title) return task;
    const known = knownThread(makeThreadKey(executorId, sessionId));
    return known?.title ? { title: known.title, pinnedAt: known.pinnedAt ?? null } : task;
  };

  const ids = shown ? JSON.stringify(topics.map(({ sessionId }) => sessionId).sort()) : '';
  useEffect(() => {
    if (!ids) {
      setAsked('');
      return undefined;
    }
    let live = true;
    const writes = new Map(writesRef.current);
    void api
      .readBuddyTopicTasks(executorId, JSON.parse(ids) as string[])
      .catch((): Record<string, BuddyTopicTask> => ({}))
      .then((found) => {
        if (!live) return;
        const isWritten = (id: string) => writesRef.current.get(id) !== writes.get(id);
        setTasks((prev) => ({
          ...Object.fromEntries(
            Object.entries(prev).filter(([id, task]) => task.title || isWritten(id)),
          ),
          ...Object.fromEntries(
            Object.entries(found).map(([id, task]) => {
              const written = isWritten(id) ? prev[id] : undefined;
              return [id, written ? { ...written, title: written.title || task.title } : task];
            }),
          ),
        }));
        setAnswered(new Set(Object.keys(found)));
        setAsked(ids);
      });
    return () => {
      live = false;
    };
  }, [executorId, ids]);

  const untitled =
    ids && asked === ids
      ? topics.find(({ sessionId }) => !answered.has(sessionId) && !taskOf(sessionId)?.title)?.sessionId
      : undefined;
  useEffect(() => {
    if (!untitled) return undefined;
    let live = true;
    void api
      .getThreadSession(makeThreadKey(executorId, untitled))
      .then((found) => readBuddyTopicTask(found.status === 'found' ? found.session : {}))
      .catch(() => readBuddyTopicTask({}))
      .then((task) => {
        if (!live) return;
        setAnswered((prev) => new Set(prev).add(untitled));
        setTasks((prev) => {
          const present = prev[untitled];
          return {
            ...prev,
            [untitled]: present ? { ...present, title: present.title || task.title } : task,
          };
        });
      });
    return () => {
      live = false;
    };
  }, [executorId, untitled]);

  const change = async (sessionId: string, patch: Partial<BuddyTopicTask>): Promise<boolean> => {
    const before = taskOf(sessionId) ?? readBuddyTopicTask({});
    const show = (source: BuddyTopicTask) => {
      writesRef.current.set(sessionId, (writesRef.current.get(sessionId) ?? 0) + 1);
      setTasks((prev) => ({
        ...prev,
        [sessionId]: {
          ...(prev[sessionId] ?? before),
          title: prev[sessionId]?.title || before.title,
          ...(patch.title !== undefined ? { title: source.title } : {}),
          ...(patch.pinnedAt !== undefined ? { pinnedAt: source.pinnedAt } : {}),
        },
      }));
    };
    const next = { ...before, ...patch };
    show(next);
    try {
      const saved = await api.patchThreadMeta(makeThreadKey(executorId, sessionId), patch);
      if (!saved) throw new Error('Topic was not updated');
      show(readBuddyTopicTask({ ...next, ...saved }));
      return true;
    } catch {
      show(before);
      return false;
    }
  };

  return { taskOf, change };
}
