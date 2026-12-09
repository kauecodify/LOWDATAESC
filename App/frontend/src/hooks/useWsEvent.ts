import { useEffect, useRef } from 'react';
import { onWsEvent, type WsEventMap } from '../lib/ws-events';

export function useWsEvent<K extends keyof WsEventMap>(
  type: K,
  handler: (payload: WsEventMap[K]) => void
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    return onWsEvent((e) => {
      if (e.type === type) {
        ref.current(e.payload as WsEventMap[K]);
      }
    });
  }, [type]);
}
