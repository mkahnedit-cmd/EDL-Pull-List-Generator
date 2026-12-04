import { fromTimecodes, isGenerator, type Range } from './pullList';

const TIMECODE = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

export function parseEDL(content: string, fps: number, warnings: string[], motionEdits: string[]): Range[] {
  const ranges: Range[] = [];
  const dropHeader = /^\s*FCM:\s*(NON[- ]DROP|DROP)\s+FRAME\b/im.exec(content)?.[1].toUpperCase();
  let pending: { line: string; number: number; motion?: boolean; fromName?: string; toName?: string } | undefined;

  function finishEvent() {
    if (!pending) return;
    const { line, number, fromName, toName, motion } = pending;
    pending = undefined;
    const [event, reel, track, transition, ...fields] = line.split(/\s+/);
    const timecodes = fields.slice(-4);
    if (motion) {
      const position = TIMECODE.test(timecodes[2] || '') ? ` at ${timecodes[2]}` : '';
      motionEdits.push(`Event ${event} · ${track || 'unknown track'}${position}`);
    }
    if (reel && isGenerator(reel)) return;
    if (!reel || !track || !transition || timecodes.length !== 4 || !timecodes.every(tc => TIMECODE.test(tc))) {
      warnings.push(`Line ${number}: event ${event} has an unsupported layout or missing timecode.`);
      return;
    }
    const video = /v/i.test(track);
    const audio = /a/i.test(track);
    if (!video && !audio) {
      warnings.push(`Line ${number}: unrecognized track ${track}.`);
      return;
    }
    const drop = dropHeader ? dropHeader === 'DROP' : timecodes.some(tc => tc.includes(';'));
    const clock = { fps: drop ? 30 : fps, drop };
    if (transition !== 'C') warnings.push(`Line ${number}: verify event ${event}'s transition against the timeline.`);
    try {
      const range = fromTimecodes({
        description: toName || fromName || reel,
        tapeName: reel,
        avType: video && audio ? 'A/V' : video ? 'V' : 'A',
      }, timecodes[0], timecodes[1], clock);
      if (range.start !== range.end) ranges.push(range);
      else if (transition !== 'C') warnings.push(`Line ${number}: event ${event} has an empty source range.`);
    } catch (error) {
      warnings.push(`Line ${number}: ${(error as Error).message}.`);
    }
  }

  for (const [index, rawLine] of content.split(/\r\n?|\n/).entries()) {
    const line = rawLine.trim();
    if (/^\d+\s/.test(line)) {
      finishEvent();
      pending = { line, number: index + 1 };
    } else if (/^M2(?:\s|$)|^\*\s*FREEZE FRAME\b/i.test(line)) {
      if (pending) pending.motion = true;
      else motionEdits.push(`Unassigned motion effect on line ${index + 1}`);
    } else if (pending) {
      const comment = /^\*\s*(?:(FROM|TO)\s+)?(?:CLIP NAME|SOURCE FILE)\s*:\s*(.+)$/i.exec(line);
      if (comment?.[1]?.toUpperCase() === 'TO') pending.toName ??= comment[2].trim();
      else if (comment) pending.fromName ??= comment[2].trim();
    }
  }
  finishEvent();
  return ranges;
}
