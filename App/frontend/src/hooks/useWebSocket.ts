import { useEffect, useRef, useState } from 'react';

export type WsState = 'offline' | 'online' | 'reconnecting';

export function useWebSocket<T>(
  url: string,
  channels: string[],
  onEvent: (e: T) => void,
  opts?: { onReconnect?: () => void; maxAttempts?: number }
): { state: WsState } {
  const wsRef = useRef<WebSocket | null>(null);
  const [state, setState] = useState<WsState>('offline');
  const retry = useRef(0);
  const eventRef = useRef(onEvent);
  const optsRef = useRef(opts);
  eventRef.current = onEvent;
  optsRef.current = opts;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let everConnected = false;

    const connect = () => {
      const ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onopen = () => {
        if (cancelled) return;
        if (everConnected) optsRef.current?.onReconnect?.();
        everConnected = true;
        retry.current = 0;
        setState('online');
        ws.send(JSON.stringify({ type: 'subscribe', channels }));
      };
      ws.onmessage = (ev) => {
        try {
          eventRef.current(JSON.parse(ev.data as string) as T);
        } catch {
          return;
        }
      };
      ws.onclose = () => {
        if (cancelled) return;
        setState('reconnecting');
        const max = optsRef.current?.maxAttempts ?? 5;
        if (retry.current >= max) {
          setState('offline');
          return;
        }
        const delay = Math.min(30000, 1000 * 2 ** retry.current);
        retry.current += 1;
        timer = setTimeout(connect, delay);
      };
      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [url, channels]);

  return { state };
}
