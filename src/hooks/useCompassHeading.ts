import { useCallback, useEffect, useRef, useState } from 'react';
import { shortestAngleDiff } from '../utils/geometry';

export interface CompassHeadingState {
  headingDeg: number;
  hasHardwareCompass: boolean;
  needsCalibration: boolean;
  permissionNeeded: boolean;
  requestCompassPermission: () => Promise<void>;
  nudgeHeading: (deltaDeg: number) => void;
}

export function useCompassHeading(): CompassHeadingState {
  const [headingDeg, setHeadingDeg] = useState(0);
  const [hasHardwareCompass, setHasHardwareCompass] = useState(false);
  const [needsCalibration, setNeedsCalibration] = useState(false);
  const [permissionNeeded, setPermissionNeeded] = useState(false);

  const vecRef = useRef<{ sin: number; cos: number; initialized: boolean }>({
    sin: 0,
    cos: 1,
    initialized: false,
  });
  const manualOffsetRef = useRef(0);
  const lastSampleRef = useRef<{ raw: number; time: number; jitterCount: number }>({
    raw: 0,
    time: 0,
    jitterCount: 0,
  });

  useEffect(() => {
    const DOE = typeof DeviceOrientationEvent !== 'undefined'
      ? (DeviceOrientationEvent as unknown as {
          requestPermission?: () => Promise<'granted' | 'denied'>;
        })
      : undefined;
    if (typeof DOE?.requestPermission === 'function') {
      setPermissionNeeded(true);
    }
  }, []);

  const processHeadingSample = useCallback((rawCompassDeg: number, accuracyHint?: number) => {
    const now = Date.now();
    const last = lastSampleRef.current;

    if (last.time > 0) {
      const dt = now - last.time;
      const jump = Math.abs(shortestAngleDiff(rawCompassDeg, last.raw));
      if (dt < 260 && jump > 38) {
        last.jitterCount = Math.min(10, last.jitterCount + 2);
      } else {
        last.jitterCount = Math.max(0, last.jitterCount - 0.35);
      }
    }
    last.raw = rawCompassDeg;
    last.time = now;

    const unstable =
      last.jitterCount >= 4 || (typeof accuracyHint === 'number' && accuracyHint > 25);
    setNeedsCalibration(unstable);

    // Circular low-pass filter using unit vector smoothing
    const rad = (rawCompassDeg * Math.PI) / 180;
    const s = Math.sin(rad);
    const c = Math.cos(rad);
    const v = vecRef.current;

    if (!v.initialized) {
      v.sin = s;
      v.cos = c;
      v.initialized = true;
    } else {
      const alpha = 0.22;
      v.sin = v.sin + alpha * (s - v.sin);
      v.cos = v.cos + alpha * (c - v.cos);
    }

    const smoothed = ((Math.atan2(v.sin, v.cos) * 180) / Math.PI + 360) % 360;
    const combined = (Math.round(smoothed + manualOffsetRef.current) % 360 + 360) % 360;
    setHasHardwareCompass(true);
    setHeadingDeg(combined);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleAbsolute = (e: DeviceOrientationEvent) => {
      const iosHeading = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
      const iosAcc = (e as unknown as { webkitCompassAccuracy?: number }).webkitCompassAccuracy;
      if (typeof iosHeading === 'number' && Number.isFinite(iosHeading)) {
        processHeadingSample(iosHeading, iosAcc);
        return;
      }
      if (e.alpha != null) {
        const heading = (360 - e.alpha) % 360;
        processHeadingSample(heading);
      }
    };

    const handleStandard = (e: DeviceOrientationEvent) => {
      const iosHeading = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
      const iosAcc = (e as unknown as { webkitCompassAccuracy?: number }).webkitCompassAccuracy;
      if (typeof iosHeading === 'number' && Number.isFinite(iosHeading)) {
        processHeadingSample(iosHeading, iosAcc);
        return;
      }
      // On Android, only fall back if absolute flag is set
      if (e.absolute && e.alpha != null) {
        const heading = (360 - e.alpha) % 360;
        processHeadingSample(heading);
      }
    };

    window.addEventListener('deviceorientationabsolute', handleAbsolute as EventListener);
    window.addEventListener('deviceorientation', handleStandard as EventListener);
    return () => {
      window.removeEventListener('deviceorientationabsolute', handleAbsolute as EventListener);
      window.removeEventListener('deviceorientation', handleStandard as EventListener);
    };
  }, [processHeadingSample]);

  const requestCompassPermission = useCallback(async () => {
    const DOE = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DOE?.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        if (res === 'granted') {
          setPermissionNeeded(false);
        }
      } catch {
        // Ignore
      }
    }
  }, []);

  const nudgeHeading = useCallback(
    (deltaDeg: number) => {
      manualOffsetRef.current = (manualOffsetRef.current + deltaDeg + 360) % 360;
      if (!vecRef.current.initialized) {
        setHeadingDeg((prev) => (Math.round(prev + deltaDeg) % 360 + 360) % 360);
      } else {
        const smoothed =
          ((Math.atan2(vecRef.current.sin, vecRef.current.cos) * 180) / Math.PI + 360) %
          360;
        setHeadingDeg(
          (Math.round(smoothed + manualOffsetRef.current) % 360 + 360) % 360
        );
      }
    },
    []
  );

  return {
    headingDeg,
    hasHardwareCompass,
    needsCalibration,
    permissionNeeded,
    requestCompassPermission,
    nudgeHeading,
  };
}
