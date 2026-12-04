import type { ParseResult } from '../types';
import { parseEDL } from './edlParser';
import { parseXML } from './xmlParser';
import { buildPullList } from './pullList';

export function importPullList(content: string, fps: number): ParseResult {
  const input = content.trim();
  if (!input) throw new Error('The selected file is empty.');
  const warnings: string[] = [];
  const motionEdits: string[] = [];
  let ranges;
  if (input.startsWith('<')) {
    const xml = new DOMParser().parseFromString(input, 'application/xml');
    ranges = parseXML(xml.documentElement, fps, warnings, motionEdits);
  } else {
    ranges = parseEDL(input, fps, warnings, motionEdits);
  }
  const entries = buildPullList(ranges);
  if (!entries.length) {
    if (motionEdits.length) throw new Error(`Motion effect detected, but no usable source ranges were found. Check the affected edits in the timeline: ${motionEdits.join(', ')}. Match Frame at the first and last used frames and verify the source timecodes manually.`);
    throw new Error(warnings[0] ? `No source ranges found. ${warnings[0]}`
      : 'No source ranges found. Check that the file contains supported edit events.');
  }
  return { entries, motionEdits, warnings: [...new Set(warnings)] };
}
