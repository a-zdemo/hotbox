import { useEffect, useState } from 'react';

// Keep typing responsive and issue one request per settled search.
// Clearing the input restores the unfiltered list immediately.
export default function useDebouncedSearch(value, delay = 350) {
  const query = value.trim();
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    if (!query || query === settled) {
      setSettled(query);
      return;
    }
    const timer = setTimeout(() => setSettled(query), delay);
    return () => clearTimeout(timer);
  }, [query, settled, delay]);
  return query ? settled : '';
}
