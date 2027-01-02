import { useEffect, useReducer } from 'react';
import type { Experience, Line } from './types';

const recentWindow = 12 * 60 * 60 * 1000;
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const pad = (n: number) => String(n).padStart(2, '0');

// Stream days follow the viewer’s local calendar, not UTC midnight.
export function lineClock(line: { createdAt: string | null; source?: {path: string} }, now = new Date()) {
  if (line.createdAt) {
    const date = new Date(line.createdAt);
    if (Number.isFinite(date.getTime())) {
      const monthDay = `${months[date.getMonth()]} ${date.getDate()}`;
      const day = `${monthDay}, ${date.getFullYear()}`;
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
      const recent = now.getTime() - date.getTime() < recentWindow;
      const label = date.getFullYear() === now.getFullYear() ? monthDay : day;
      return { day, time: recent ? clock : `${label} | ${clock}` };
    }
  }
  // The notebook import records the original day, but not a time of day.
  const source = line.source?.path.match(/(?:^|\/)_(\w{3})-(\d{1,2})-(\d{4})\.md$/i);
  const month = source?.[1].toLowerCase();
  return { day: source && month && months.includes(month) ? `${month} ${Number(source[2])}, ${source[3]}` : '', time: '' };
}

// One wake-up per view, at the next change to any displayed label.
export function useClock(rows?: (Line | Experience | string)[], live?: Experience) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const now = new Date();
  useEffect(() => {
    let next = new Date(now.getFullYear() + 1, 0, 1).getTime();
    function consider(timestamp: string) {
      const change = Date.parse(timestamp) + recentWindow;
      if (change > now.getTime() && change < next) next = change;
    }
    for (const row of rows ?? []) {
      if (typeof row !== 'string') consider('metadata' in row ? row.metadata.timestamp : row.createdAt);
    }
    if (live) consider(live.metadata.timestamp);
    // Browsers cap timeout delays at a signed 32-bit millisecond count.
    const timer = window.setTimeout(refresh, Math.min(next - Date.now(), 2147483647));
    const resume = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [rows, live, now]);
  return now;
}
