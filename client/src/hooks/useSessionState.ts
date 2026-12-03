import { Dispatch, SetStateAction, useEffect, useState } from 'react';

function read<T>(key: string, initial: T): T {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw === null ? initial : (JSON.parse(raw) as T);
  } catch {
    return initial;
  }
}

// useState that is kept for this browser tab, so leaving the page and coming back finds it again
export function useSessionState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => read(key, initial));

  useEffect(() => {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // sessionStorage unavailable or full; the value still lives in memory.
    }
  }, [key, value]);

  return [value, setValue];
}
