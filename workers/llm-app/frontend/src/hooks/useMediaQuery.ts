import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const getInitial = () => {
    if (typeof window === 'undefined') return false;
    if (!window.matchMedia) return false;
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };

  const [matches, setMatches] = useState<boolean>(getInitial);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mql = window.matchMedia(query);
    const handler = () => setMatches(mql.matches);
    handler();

    // Safari < 14
    if ((mql as any).addEventListener) {
      (mql as any).addEventListener('change', handler);
      return () => (mql as any).removeEventListener('change', handler);
    }

    (mql as any).addListener(handler);
    return () => (mql as any).removeListener(handler);
  }, [query]);

  return matches;
}

