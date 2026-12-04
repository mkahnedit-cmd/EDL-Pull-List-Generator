import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { importPullList } from '../services/importPullList';
import { generateExcel, generatePDF } from '../utils/exportHelper';
import ExcelJS from 'exceljs';
import { framesToTimecode, timecodeToFrames } from '../utils/timecodeHelper';

Object.defineProperty(globalThis, 'DOMParser', { value: DOMParser });

test('CMX 3600 honors drop-frame metadata, joins linked audio and preserves reels', () => {
  const source = [
    'TITLE: Example', 'FCM: DROP FRAME',
    '001 R001 V C 01:01:00:02 01:01:04:00 01:00:00:00 01:00:03:28',
    '* FROM CLIP NAME: interview.mov',
    '002 R001 A2 C 01:01:00:02 01:01:04:00 01:00:00:00 01:00:03:28',
    '* FROM CLIP NAME: interview.mov',
    '003 R002 V C 01:01:00:02 01:01:04:00 01:00:00:00 01:00:03:28',
    '* FROM CLIP NAME: interview.mov',
    '004 R003 V C 01:01:00:00 01:01:04:00 01:00:00:00 01:00:03:28',
  ].join('\r\n');
  const { entries, warnings } = importPullList(source, 24);
  assert.deepEqual(entries, [
    { description: 'interview.mov', tapeName: 'R001', avType: 'A/V', sourceIn: '01:00:59;00', sourceOut: '01:01:05;00' },
    { description: 'interview.mov', tapeName: 'R002', avType: 'V', sourceIn: '01:00:59;00', sourceOut: '01:01:05;00' },
  ]);
  assert.match(warnings[0], /Invalid timecode/);
});

test('FCP 7 XML resolves file IDs and uses source rate and start timecode', () => {
  const { entries, warnings } = importPullList(`<xmeml><sequence><media>
    <video><track><clipitem><in>50</in><out>100</out><file id="f1">
      <name>rushes.mov</name><rate><timebase>25</timebase></rate>
      <timecode><string>10:00:00:00</string><reel><name>R07</name></reel></timecode>
    </file></clipitem></track></video>
    <audio><track><clipitem><in>50</in><out>100</out><file id="f1"/></clipitem></track></audio>
  </media></sequence></xmeml>`, 24);
  assert.deepEqual(warnings, []);
  assert.deepEqual(entries, [
    { description: 'rushes.mov', tapeName: 'R07', avType: 'A/V', sourceIn: '10:00:01:00', sourceOut: '10:00:05:00' },
  ]);
});

test('Avid reads list tracks, edit rate and exclusive EndOut, including a one-frame event', () => {
  const { entries } = importPullList(`<FilmScribeFile><AssembleList>
    <ListHead><Tracks>A2</Tracks><EditRate>24</EditRate><OpticalCount>0</OpticalCount></ListHead>
    <Events><Event Type="Cut"><Source><ClipName>rush</ClipName><TapeName>R03</TapeName>
      <Start><Timecode Type="Start TC">00:00:00:00</Timecode></Start>
      <End><Timecode Type="Start TC">00:00:00:00</Timecode></End>
      <EndOut><Timecode Type="Start TC">00:00:00:01</Timecode></EndOut>
    </Source></Event></Events></AssembleList></FilmScribeFile>`, 30);
  assert.deepEqual(entries, [
    { description: 'rush', tapeName: 'R03', avType: 'A', sourceIn: '00:00:00:00', sourceOut: '00:00:01:01' },
  ]);
});

test('reports unsupported XML and Avid optical events directly', () => {
  assert.throws(() => importPullList('<fcpxml/>', 24), /modern Final Cut Pro/);
  assert.throws(() => importPullList('<FilmScribeFile><OpticalCount>1</OpticalCount></FilmScribeFile>', 24), /optical clips/);
});

test('drop-frame conversion survives minute, ten-minute and midnight boundaries', () => {
  const clock = { fps: 30, drop: true };
  for (const tc of ['00:00:00;00', '00:00:59;29', '00:01:00;02', '00:09:59;29', '00:10:00;00', '23:59:59;29']) {
    assert.equal(framesToTimecode(timecodeToFrames(tc, clock), clock), tc);
  }
  assert.equal(framesToTimecode(timecodeToFrames('23:59:59;29', clock) + 1, clock), '00:00:00;00');
});

test('Excel and PDF are generated with source and timecode columns', async () => {
  const { entries } = importPullList('001 R001 V C 00:05:00:00 00:05:20:00 01:00:00:00 01:00:20:00', 24);
  const groups: [string, typeof entries][] = [['R001', entries], ['R002', entries]];
  const xlsx = await generateExcel(groups);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await xlsx.arrayBuffer());
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['Pull List']);
  const sheet = workbook.getWorksheet('Pull List');
  assert.equal(sheet?.columnCount, 3);
  assert.equal(sheet?.getCell('A1').value, 'R001');
  assert.equal(sheet?.getCell('A2').value, 'Source In');
  assert.equal(sheet?.getCell('A3').value, '00:04:59:00');
  assert.equal(sheet?.getCell('A5').value, 'R002');
  assert.equal(sheet?.getCell('A7').value, '00:04:59:00');
  const pdf = await generatePDF(groups);
  assert.match(await pdf.text(), /^%PDF/);
});

test('M2 flags its edit without changing the generated pulls', () => {
  const first = '001 R1 V C 10:00:10:00 10:00:12:00 01:00:00:00 01:00:02:00';
  const second = first.replace('001', '002');
  const plain = importPullList([first, second].join('\n'), 30);
  const motion = importPullList([first, 'M2 R1 024.0 10:00:10:00', second].join('\n'), 30);
  assert.deepEqual(plain.motionEdits, []);
  assert.deepEqual(motion.motionEdits, ['Event 001 · V at 01:00:00:00']);
  assert.deepEqual(motion.entries, plain.entries);
});

test('explicit Avid motion adapters are reported by event', () => {
  const xml = '<FilmScribeFile><Event Num="3" Type="Motion Adapter"><Tape>R1</Tape><SrcStart>01:00:00:00</SrcStart><SrcEnd>01:00:01:00</SrcEnd></Event></FilmScribeFile>';
  assert.deepEqual(importPullList(xml, 24).motionEdits, ['Event 3 · R1']);
});
