export interface Clock {
  fps: number;
  drop: boolean;
}

export function timecodeToFrames(value: string, { fps, drop }: Clock): number {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})([:;])(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid timecode: ${value}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frames = Number(match[5]);
  if (hours >= 24 || minutes >= 60 || seconds >= 60 || frames >= fps || (match[4] === ';' && !drop)
    || (drop && minutes % 10 !== 0 && seconds === 0 && frames < 2)) {
    throw new Error(`Invalid timecode: ${value}`);
  }
  const totalMinutes = hours * 60 + minutes;
  return ((totalMinutes * 60 + seconds) * fps + frames)
    - (drop ? 2 * (totalMinutes - Math.floor(totalMinutes / 10)) : 0);
}

export function framesPerDay({ fps, drop }: Clock): number {
  return 86400 * fps - (drop ? 2592 : 0);
}

export function framesToTimecode(frames: number, clock: Clock): string {
  const { fps, drop } = clock;
  let frame = frames % framesPerDay(clock);
  if (drop) {
    const blocks = Math.floor(frame / 17982);
    const remainder = frame % 17982;
    frame += 18 * blocks + 2 * Math.max(0, Math.floor((remainder - 2) / 1798));
  }
  const seconds = Math.floor(frame / fps);
  const pad = (value: number) => String(value).padStart(2, '0');
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':')
    + (drop ? ';' : ':') + pad(frame % fps);
}
