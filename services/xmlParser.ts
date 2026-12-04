import { timecodeToFrames, type Clock } from '../utils/timecodeHelper';
import { fromTimecodes, isGenerator, type Range } from './pullList';

const tag = (node: Element) => node.localName.toLowerCase();
const children = (node?: Element) => node ? Array.from(node.children) : [];
const child = (node: Element | undefined, name: string) => children(node).find(item => tag(item) === name);
const value = (node: Element | undefined, name: string) => child(node, name)?.textContent?.trim() ?? '';
const identifier = (node?: Element) => node?.getAttribute('id') || '';
const integer = (text: string) => /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : NaN;

function isNestedSequence(node: Element): boolean {
  for (let parent = node.parentNode; parent?.nodeType === 1; parent = parent.parentNode) {
    if (['sequence', 'clipitem', 'clip'].includes(tag(parent as Element))) return true;
  }
  return false;
}

function hasMotionEffect(edit: Element): boolean {
  const marker = /^(?:motionadapter|motioneffect|timewarp|timeremap(?:ping)?|speedramp|freezeframe)$/i;
  const matches = (text: string | null) => marker.test((text ?? '').replace(/[\s_-]/g, ''));
  return [edit, ...Array.from(edit.getElementsByTagName('*'))].some(node =>
    matches(tag(node)) || matches(node.getAttribute('Type') || node.getAttribute('type'))
    || (['effectid', 'effectname', 'listtype'].includes(tag(node)) && matches(node.textContent))
    || (tag(node) === 'effect' && matches(value(node, 'name'))));
}

function parseXmeml(root: Element, nodes: Element[], fps: number, warnings: string[], motionEdits: string[]): Range[] {
  const sequences = tag(root) === 'sequence' ? [root] : nodes.filter(node =>
    tag(node) === 'sequence' && child(node, 'media') && !isNestedSequence(node));
  if (sequences.length !== 1) {
    throw new Error(sequences.length ? 'This XML contains multiple timelines. Export one sequence at a time.'
      : 'No editable sequence found. Export a timeline as Final Cut Pro 7 XML.');
  }
  const sequence = sequences[0];
  const files = new Map(nodes.filter(node => tag(node) === 'file' && identifier(node) && children(node).length)
    .map(node => [identifier(node), node]));
  const ranges: Range[] = [];
  for (const kind of ['video', 'audio']) {
    const tracks = children(child(child(sequence, 'media'), kind)).filter(node => tag(node) === 'track');
    for (const track of tracks) {
      if (value(track, 'enabled').toUpperCase() === 'FALSE') continue;
      for (const clip of children(track).filter(node => tag(node) === 'clipitem')) {
        if (value(clip, 'enabled').toUpperCase() === 'FALSE') continue;
        const reference = child(clip, 'file');
        const file = children(reference).length ? reference : files.get(identifier(reference));
        const name = value(file, 'name') || value(clip, 'name');
        const tc = child(file, 'timecode');
        const tape = value(child(tc, 'reel'), 'name') || value(child(file, 'reel'), 'name');
        if (isGenerator(name)) continue;
        const label = name || tape || identifier(clip) || 'Unnamed clip';
        if (hasMotionEffect(clip)) motionEdits.push([label, kind, identifier(clip)].filter(Boolean).join(' · '));
        try {
          if (!file || (!name && !tape)) throw new Error('source media could not be resolved');
          const rate = [child(tc, 'rate'), child(file, 'rate'), child(clip, 'rate'), child(sequence, 'rate')]
            .find(node => value(node, 'timebase'));
          const sourceFps = rate ? integer(value(rate, 'timebase')) : fps;
          const tcString = value(tc, 'string');
          const clock: Clock = {
            fps: sourceFps,
            drop: value(tc, 'displayformat').toUpperCase() === 'DF' || tcString.includes(';'),
          };
          if (!(sourceFps > 0 && sourceFps <= 60) || (clock.drop && sourceFps !== 30)) {
            throw new Error('unsupported source timecode rate');
          }
          const origin = tcString ? timecodeToFrames(tcString, clock)
            : value(tc, 'frame') ? integer(value(tc, 'frame')) : 0;
          const start = integer(value(clip, 'in'));
          const end = integer(value(clip, 'out'));
          if (!Number.isSafeInteger(origin + end) || origin < 0 || start < 0 || !(end > start)) {
            throw new Error('invalid source in/out frames');
          }
          if (!tcString && !value(tc, 'frame')) warnings.push(`${label}: no source start timecode. Used 00:00:00:00.`);
          ranges.push({ description: name || tape, tapeName: tape || name, avType: kind === 'video' ? 'V' : 'A',
            clock, start: origin + start, end: origin + end });
        } catch (error) {
          warnings.push(`${label}: ${(error as Error).message}.`);
        }
      }
    }
  }
  return ranges;
}

function avidTimecode(node?: Element): string {
  if (!node) return '';
  const codes = children(node).filter(item => tag(item) === 'timecode');
  return (codes.find(item => /^start tc$/i.test(item.getAttribute('Type') || item.getAttribute('type') || ''))
    ?? codes[0] ?? node).textContent?.trim() ?? '';
}

function parseAvid(nodes: Element[], fps: number, warnings: string[], motionEdits: string[]): Range[] {
  const lists = nodes.filter(node => ['assemblelist', 'cutlist'].includes(tag(node)));
  const scopes = lists.length ? lists : [nodes[0]];
  const ranges: Range[] = [];
  for (const list of scopes) {
    const header = child(list, 'listhead');
    const tracks = value(header, 'tracks');
    const editRate = Number(value(header, 'editrate'));
    const nominalFps = editRate > 0 && editRate <= 60 ? Math.round(editRate) : fps;
    for (const event of Array.from(list.getElementsByTagName('*')).filter(node => tag(node) === 'event')) {
      const source = child(event, 'source');
      const master = child(event, 'master') ?? child(source, 'master');
      const tape = value(source, 'tapename') || value(master, 'reelnum') || value(event, 'tape');
      const name = value(source, 'clipname') || value(event, 'clipname');
      if (hasMotionEffect(event)) {
        motionEdits.push([`Event ${event.getAttribute('Num') || event.getAttribute('num') || '?'}`, tracks, name || tape].filter(Boolean).join(' · '));
      }
      if (isGenerator(name) || isGenerator(tape)) continue;
      if (!name && !tape) {
        continue;
      }
      const start = avidTimecode(child(source, 'start') ?? child(event, 'srcstart'));
      const end = avidTimecode(child(source, 'endout') ?? child(source, 'end') ?? child(event, 'srcend'));
      const track = value(event, 'track') || tracks;
      const avType = /a/i.test(track) ? (/v/i.test(track) ? 'A/V' : 'A') : 'V';
      const drop = start.includes(';') || end.includes(';');
      try {
        const range = fromTimecodes({ description: name || tape, tapeName: tape || name, avType },
          start, end, { fps: drop ? 30 : nominalFps, drop });
        if (range.start === range.end) throw new Error('empty source range');
        ranges.push(range);
      } catch (error) {
        warnings.push(`${name || tape}: ${(error as Error).message}.`);
      }
    }
  }
  return ranges;
}

export function parseXML(root: Element, fps: number, warnings: string[], motionEdits: string[]): Range[] {
  const nodes = [root, ...Array.from(root.getElementsByTagName('*'))];
  if (nodes.some(node => tag(node) === 'parsererror')) throw new Error('This XML is malformed. Re-export it and try again.');
  if (nodes.some(node => (tag(node) === 'opticallist' && children(node).length > 0)
    || (tag(node) === 'opticalcount' && Number(node.textContent) > 0)
    || (tag(node) === 'listtype' && /^optical$/i.test(node.textContent?.trim() ?? ''))
    || /^optical$/i.test(node.getAttribute('Type') || node.getAttribute('type') || ''))) {
    throw new Error('This XML contains optical clips. Re-export the Avid list without optical effects on master clips.');
  }
  if (['xmeml', 'sequence'].includes(tag(root))) return parseXmeml(root, nodes, fps, warnings, motionEdits);
  if (tag(root) === 'fcpxml') throw new Error('This is modern Final Cut Pro FCPXML. Use FCP 7 XML, Avid list XML, or CMX 3600 EDL.');
  if (tag(root) === 'filmscribefile' || nodes.some(node => tag(node) === 'event')) return parseAvid(nodes, fps, warnings, motionEdits);
  throw new Error('Unrecognized XML. Export FCP 7 XML from Premiere Pro or Avid FilmScribe list XML.');
}
