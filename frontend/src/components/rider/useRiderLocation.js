import { useEffect, useState } from 'react';

// Only show the device's accuracy. Coordinates never leave the browser.
export function useRiderLocation() {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState('Location off');
  useEffect(() => {
    if (!enabled) return;
    const geo = navigator.geolocation;
    let active = true;
    let id;
    const failed = error => {
      if (!active) return;
      setStatus(error?.code === 1 ? 'Location permission denied' : 'Location unavailable');
      setEnabled(false);
    };
    try {
      id = geo.watchPosition(position => {
        if (active) setStatus('GPS accuracy ±' + Math.round(position.coords.accuracy) + ' m');
      }, failed, { timeout: 15000, maximumAge: 30000 });
    } catch { failed(); }
    return () => {
      active = false;
      if (id != null) geo.clearWatch(id);
    };
  }, [enabled]);

  return { enabled, status, toggle() {
    setStatus(enabled ? 'Location off' : 'Finding location…');
    setEnabled(!enabled);
  } };
}
