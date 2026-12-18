import { useCallback, useEffect, useRef, useState } from 'react';
import type { GpsQuality } from '../types/game';
import { distanceMeters } from '../utils/geometry';

export interface FilteredGpsState {
  lat: number | null;
  lng: number | null;
  rawLat: number | null;
  rawLng: number | null;
  accuracy: number | null;
  quality: GpsQuality;
  gpsActive: boolean;
  lastFixAt: number | null;
  rejectedJumps: number;
}

export function getGpsQualityLabel(accuracy: number | null): GpsQuality {
  if (accuracy == null || accuracy > 25) return 'Poor';
  if (accuracy <= 10) return 'Good';
  return 'Medium';
}

export function useGpsTracker(enabled = true) {
  const [state, setState] = useState<FilteredGpsState>({
    lat: null,
    lng: null,
    rawLat: null,
    rawLng: null,
    accuracy: null,
    quality: 'Poor',
    gpsActive: false,
    lastFixAt: null,
    rejectedJumps: 0,
  });

  const filterRef = useRef<{
    lat: number | null;
    lng: number | null;
    variance: number;
    lastTime: number;
    rejectedJumps: number;
  }>({
    lat: null,
    lng: null,
    variance: 25,
    lastTime: 0,
    rejectedJumps: 0,
  });

  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const rawLat = pos.coords.latitude;
        const rawLng = pos.coords.longitude;
        const acc = Math.max(1, pos.coords.accuracy || 20);
        const now = Date.now();
        const f = filterRef.current;

        // First GPS fix initializes the Kalman filter directly
        if (f.lat == null || f.lng == null) {
          f.lat = rawLat;
          f.lng = rawLng;
          f.variance = acc * acc;
          f.lastTime = now;
          setState({
            lat: rawLat,
            lng: rawLng,
            rawLat,
            rawLng,
            accuracy: acc,
            quality: getGpsQualityLabel(acc),
            gpsActive: true,
            lastFixAt: now,
            rejectedJumps: f.rejectedJumps,
          });
          return;
        }

        // Ignore jumps caused by poor accuracy (> 25m) once we already have a lock
        if (acc > 25) {
          f.rejectedJumps += 1;
          setState((prev) => ({
            ...prev,
            rawLat,
            rawLng,
            accuracy: acc,
            quality: 'Poor',
            gpsActive: true,
            rejectedJumps: f.rejectedJumps,
          }));
          return;
        }

        // Reject physically impossible teleport spikes (> 45 m/s)
        const dtSec = Math.max(0.25, (now - f.lastTime) / 1000);
        const stepDist = distanceMeters(f.lat, f.lng, rawLat, rawLng);
        if (stepDist / dtSec > 45 && stepDist > 30) {
          f.rejectedJumps += 1;
          setState((prev) => ({
            ...prev,
            rawLat,
            rawLng,
            accuracy: acc,
            quality: getGpsQualityLabel(acc),
            gpsActive: true,
            rejectedJumps: f.rejectedJumps,
          }));
          return;
        }

        // Simple scalar 2D Kalman / low-pass update
        const qPerSec = 3.0; // process noise variance (meters/sec)^2
        f.variance += dtSec * qPerSec;
        const rVar = acc * acc;
        const k = Math.min(0.65, Math.max(0.18, f.variance / (f.variance + rVar)));

        f.lat = f.lat + k * (rawLat - f.lat);
        f.lng = f.lng + k * (rawLng - f.lng);
        f.variance = (1 - k) * f.variance;
        f.lastTime = now;

        setState({
          lat: f.lat,
          lng: f.lng,
          rawLat,
          rawLng,
          accuracy: acc,
          quality: getGpsQualityLabel(acc),
          gpsActive: true,
          lastFixAt: now,
          rejectedJumps: f.rejectedJumps,
        });
      },
      () => {
        setState((prev) => ({ ...prev, gpsActive: false }));
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 10000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [enabled]);

  // Manual nudge helper when GPS hardware is unavailable / demo indoor testing
  const setManualPosition = useCallback((lat: number, lng: number) => {
    filterRef.current.lat = lat;
    filterRef.current.lng = lng;
    filterRef.current.lastTime = Date.now();
    setState((prev) => ({
      ...prev,
      lat,
      lng,
      rawLat: lat,
      rawLng: lng,
      accuracy: prev.accuracy ?? 6,
      quality: prev.accuracy != null ? getGpsQualityLabel(prev.accuracy) : 'Good',
      lastFixAt: Date.now(),
    }));
  }, []);

  return {
    ...state,
    setManualPosition,
  };
}
