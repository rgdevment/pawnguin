import type { Mark } from '../shared/boards';

export const fieldClass =
  'min-h-12 w-full rounded-xl border border-field bg-white px-3.5 text-base text-ink placeholder:text-muted/70';
export const primaryClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl bg-accent px-4 font-semibold text-white disabled:opacity-60';
export const secondaryClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl border border-field bg-white px-4 font-semibold text-ink disabled:opacity-60';

export function formatTime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

export function formatMark(mark: Mark): string {
  const time = formatTime(mark.timeMs);
  if (mark.won) return mark.score === null ? time : `${mark.score} casillas · ${time}`;
  return `${mark.score} casillas · ${time} (sin terminar)`;
}
