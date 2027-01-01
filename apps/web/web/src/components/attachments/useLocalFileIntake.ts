import { useCallback, useEffect, useRef, useState } from 'react';
import {
  describeUnreadableFile,
  splitReadableFiles,
  type UnreadableFile,
  type UnreadableFileCode,
} from '../../fileReadability';

/** Lets files the user dropped, pasted or picked through only if they can be read. */
export function useLocalFileIntake({
  room,
  accept,
}: {
  /** How many more files the message can take. */
  room: () => number;
  accept: (files: File[]) => void;
}) {
  const latestRef = useRef({ room, accept });
  latestRef.current = { room, accept };
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const epochRef = useRef(0);
  const pendingRef = useRef(0);
  const filesRef = useRef<readonly File[][]>([]);
  const [checking, setChecking] = useState(false);
  const [unreadable, setUnreadable] = useState<readonly UnreadableFile[]>([]);

  const settle = (pending: number) => {
    pendingRef.current = pending;
    setChecking(pending > 0);
  };

  const admit = useCallback((incoming: Iterable<File> | FileList | null) => {
    // An input's list empties once its value is reset, so copy it now.
    const files = incoming ? Array.from(incoming) : [];
    if (files.length === 0) return;
    const epoch = epochRef.current;
    setUnreadable([]);
    filesRef.current = [...filesRef.current, files];
    settle(pendingRef.current + 1);
    // One selection at a time, so that they are attached in the order they were made.
    queueRef.current = queueRef.current.then(async () => {
      if (epoch !== epochRef.current) return;
      const result = await splitReadableFiles(files, latestRef.current.room());
      if (epoch !== epochRef.current) return;
      filesRef.current = filesRef.current.filter((batch) => batch !== files);
      settle(pendingRef.current - 1);
      if (result.unreadable.length > 0) {
        setUnreadable((present) => [...present, ...result.unreadable]);
      }
      if (result.readable.length > 0) latestRef.current.accept(result.readable);
    });
  }, []);

  /** A file that was accepted and then could not be read when it was uploaded. */
  const reject = useCallback((file: File, code: UnreadableFileCode) => {
    setUnreadable((present) => [...present, describeUnreadableFile(file, code)]);
  }, []);

  const dismiss = useCallback(() => setUnreadable([]), []);

  const reset = useCallback(() => {
    epochRef.current += 1;
    queueRef.current = Promise.resolve();
    filesRef.current = [];
    settle(0);
    setUnreadable([]);
  }, []);

  useEffect(
    () => () => {
      epochRef.current += 1;
      pendingRef.current = 0;
    },
    [],
  );

  const isChecking = useCallback(() => pendingRef.current > 0, []);

  const filesInCheck = useCallback(() => filesRef.current.flat(), []);

  return { admit, reject, dismiss, reset, checking, isChecking, filesInCheck, unreadable };
}
