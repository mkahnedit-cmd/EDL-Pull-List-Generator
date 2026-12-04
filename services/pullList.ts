import type { PullListEntry } from '../types';
import { framesPerDay, framesToTimecode, timecodeToFrames, type Clock } from '../utils/timecodeHelper';

export type Media = Pick<PullListEntry, 'description' | 'tapeName' | 'avType'>;

export interface Range extends Media {
  start: number;
  end: number;
  clock: Clock;
}

export function isGenerator(name: string): boolean {
  return /^(slug|black|blk|bl|filler|bars|tone|bars and tone|color matte|text|generic|opt\. #1)$/i.test(name.trim());
}

export function fromTimecodes(media: Media, sourceIn: string, sourceOut: string, clock: Clock): Range {
  const start = timecodeToFrames(sourceIn, clock);
  let end = timecodeToFrames(sourceOut, clock);
  if (end < start) {
    if (!sourceIn.startsWith('23:') || !/^0?0:/.test(sourceOut)) {
      throw new Error('Source Out precedes Source In');
    }
    end += framesPerDay(clock);
  }
  return { ...media, start, end, clock };
}

export function buildPullList(ranges: Range[]): PullListEntry[] {
  const groups = new Map<string, Range[]>();
  for (const range of ranges) {
    const { description, tapeName, clock, start, end } = range;
    if (end <= start || isGenerator(description)) continue;
    const key = JSON.stringify([description, tapeName, clock.fps, clock.drop]);
    const group = groups.get(key) ?? [];
    group.push({ ...range, start: Math.max(0, start - clock.fps), end: end + clock.fps });
    groups.set(key, group);
  }

  const entries: PullListEntry[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.start - b.start);
    const merged: Range[] = [];
    for (const next of group) {
      const current = merged.at(-1);
      if (current && next.start <= current.end + current.clock.fps * 5) {
        current.end = Math.max(current.end, next.end);
        if (current.avType !== next.avType) current.avType = 'A/V';
      } else {
        merged.push(next);
      }
    }
    for (const { description, tapeName, avType, clock, start, end } of merged) {
      entries.push({
        description, tapeName, avType,
        sourceIn: framesToTimecode(start, clock),
        sourceOut: framesToTimecode(end, clock),
      });
    }
  }
  return entries;
}
