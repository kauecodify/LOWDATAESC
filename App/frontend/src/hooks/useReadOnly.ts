import { useState } from 'react';
import { useWsEvent } from './useWsEvent';

export function useReadOnlyFlag(): boolean {
  const [readOnly, setReadOnly] = useState(false);
  useWsEvent('read_only_entered', () => setReadOnly(true));
  useWsEvent('read_only_exited', () => setReadOnly(false));
  return readOnly;
}
