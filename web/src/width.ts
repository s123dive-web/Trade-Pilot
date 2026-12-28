import { useEffect, useState } from 'react';

function useMedia(query: string): boolean {
  const [fits, setFits] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const look = () => setFits(media.matches);
    look();
    media.addEventListener('change', look);
    return () => media.removeEventListener('change', look);
  }, [query]);
  return fits;
}
export const usePhone = (): boolean => useMedia('(max-width: 699px)');
/** Room for the charts, the session result and the agents side by side. styles.css uses the same width. */
export const useWide = (): boolean => useMedia('(min-width: 1200px)');
