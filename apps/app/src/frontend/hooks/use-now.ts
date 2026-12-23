import { useSyncExternalStore } from 'react';

let now = Date.now();
let intervalId: number | null = null;
const subscribers = new Set<() => void>();

function subscribe(callback: () => void) {
  subscribers.add(callback);

  if (intervalId === null) {
    now = Date.now();
    intervalId = window.setInterval(() => {
      now = Date.now();
      subscribers.forEach((subscriber) => subscriber());
    }, 1000);
  }

  return () => {
    subscribers.delete(callback);
    if (subscribers.size === 0 && intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  };
}

const doNotSubscribe = () => () => undefined;
const getNow = () => now;
const getCurrentTime = () => (intervalId === null ? Date.now() : now);

export function useNow(active = true): number {
  return useSyncExternalStore(active ? subscribe : doNotSubscribe, getNow, getNow);
}

export function useCountdown(targetTimestamp: number | null): number {
  const active = targetTimestamp !== null && targetTimestamp > getCurrentTime();
  const currentNow = useNow(active);

  if (targetTimestamp === null) {
    return 0;
  }

  return Math.max(0, Math.ceil((targetTimestamp - currentNow) / 1000));
}
