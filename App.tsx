import { useMemo, useRef, useState } from 'react';
import { PanelTop, Download, Layers3, ArrowRight, HardDrive, SlidersHorizontal, ListVideo } from 'lucide-react';
import { FileUploader } from './components/FileUploader';
import { ResultsTable } from './components/ResultsTable';
import { importPullList } from './services/importPullList';
import type { ParseResult, PullListEntry } from './types';
import './styles.css';

const frameRates = [['24', '23.976 / 24'], ['25', '25'], ['30', '29.97 / 30'], ['50', '50'], ['60', '59.94 / 60']];

async function readSource(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0
    ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c
      ? 'utf-16be' : 'utf-8';
  const declared = encoding === 'utf-8'
    ? /^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']+)/i.exec(new TextDecoder().decode(bytes.subarray(0, 256)))?.[1]
    : undefined;
  try {
    return new TextDecoder(declared || encoding, { fatal: true }).decode(bytes);
  } catch {
    if (!declared && encoding === 'utf-8' && /\.edl$/i.test(file.name)) {
      return new TextDecoder('windows-1252').decode(bytes);
    }
    throw new Error('The file could not be decoded. Re-export it as UTF-8 or UTF-16.');
  }
}

export default function App() {
  const [file, setFile] = useState<File>();
  const [fps, setFps] = useState(24);
  const [result, setResult] = useState<ParseResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const revision = useRef(0);
  const groups = useMemo(() => {
    const grouped = new Map<string, PullListEntry[]>();
    for (const entry of result?.entries ?? []) {
      const group = grouped.get(entry.description) ?? [];
      group.push(entry);
      grouped.set(entry.description, group);
    }
    return [...grouped].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  }, [result]);

  function reset() {
    revision.current += 1;
    setError('');
    setResult(undefined);
    setBusy('');
  }

  function selectFile(next: File) {
    reset();
    setFile(undefined);
    if (!/\.(xml|edl)$/i.test(next.name)) {
      setError('Choose a file ending in .xml or .edl.');
      return;
    }
    setFile(next);
  }

  async function generate() {
    if (!file) return;
    reset();
    const request = revision.current;
    setBusy('Reading source…');
    try {
      const content = await readSource(file);
      if (request === revision.current) setResult(importPullList(content, fps));
    } catch (failure) {
      if (request === revision.current) setError(failure instanceof Error ? failure.message : 'Import failed.');
    } finally {
      if (request === revision.current) setBusy('');
    }
  }

  async function exportList(format: 'xlsx' | 'pdf') {
    const request = revision.current;
    const filename = `${file?.name.replace(/\.[^.]+$/, '') || 'sequence'}_pull_list.${format}`;
    setError('');
    setBusy('Preparing download…');
    try {
      const { generateExcel, generatePDF } = await import('./utils/exportHelper');
      if (request !== revision.current) return;
      const blob = format === 'xlsx' ? await generateExcel(groups) : await generatePDF(groups);
      if (request !== revision.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (request === revision.current) setError('Download failed. Try exporting again.');
    } finally {
      if (request === revision.current) setBusy('');
    }
  }

  return (
    <>
      <header className="mast">
        <div className="layout topbar">
          <span className="brand"><PanelTop size={18} aria-hidden="true" /> Pull List Generator</span>
          <span className="privacy"><HardDrive size={15} aria-hidden="true" /> Local processing</span>
        </div>
        <div className="layout intro">
          <div>
            <h1>Pull list workspace</h1>
            <p>Import a timeline, review the source ranges, and export your pulls.</p>
          </div>
          <div className="timeline-art" aria-hidden="true">
            <div className="ruler" />
            <div className="video-track"><i /><i /><i /></div>
            <div className="audio-track"><i /><i /></div>
            <div className="playhead" />
          </div>
        </div>
      </header>
      <main className="layout">
        <div className="workspace">
          <section className="panel settings">
            <h2><SlidersHorizontal size={18} aria-hidden="true" /> Import settings</h2>
            <FileUploader onSelect={selectFile} fileName={file?.name} />
            <p className="hint">Premiere / FCP 7 XML, Avid list XML, or CMX 3600 EDL</p>
            <label htmlFor="fps">Frame rate fallback</label>
            <select id="fps" value={fps} onChange={event => {
              reset();
              setFps(Number(event.target.value));
            }}>
              {frameRates.map(([value, label]) => <option key={value} value={value}>{label} fps</option>)}
            </select>
            <p className="hint">Set the rate when the file lacks timecode rate metadata.</p>
            <button type="button" className="primary" onClick={generate} disabled={!file || Boolean(busy)}>
              Generate pull list <ArrowRight size={17} aria-hidden="true" />
            </button>
            {busy && <p role="status">{busy}</p>}
            {error && <p className="error" role="alert">{error}</p>}
          </section>
          <section className="panel results">
            <div className="results-header">
              <div><h2><Layers3 size={19} aria-hidden="true" /> Source ranges</h2>{result && <p role="status">{result.entries.length} ranges · {groups.length} {groups.length === 1 ? 'source' : 'sources'}</p>}</div>
              {result && <div className="exports">
                <button type="button" disabled={Boolean(busy)} onClick={() => exportList('xlsx')}><Download size={16} /> Excel</button>
                <button type="button" disabled={Boolean(busy)} onClick={() => exportList('pdf')}><Download size={16} /> PDF</button>
              </div>}
            </div>
            {!result && <div className="empty"><span className="empty-icon"><ListVideo size={31} aria-hidden="true" /></span>
              <h3>{file ? 'Ready to generate' : 'Waiting for a timeline'}</h3>
              <p>{file ? 'Generate the pull list to review your source ranges.' : 'Choose an XML or EDL to get started.'}</p></div>}
            {result && <div className="results-body">
              {result.motionEdits.length > 0 && <section className="warnings motion-warning" aria-label="Motion adapter warning">
                <h3>Check source coverage for motion effects</h3>
                <p>This export contains a motion adapter or speed effect. A combined pull may miss frames used by the effect.</p>
                <ol>
                  <li>Open the affected edit in your timeline. Use Match Frame on its first and last visible frames and note the original source timecodes.</li>
                  <li>For a freeze, check the held frame. For a speed ramp or direction change, also check the frames at each turning point.</li>
                  <li>Check that the pull for that source covers the earliest and latest frames used, with one second of handles where media allows. If it falls short, extend the pull before sending it.</li>
                </ol>
                <details><summary>Show affected edits ({result.motionEdits.length})</summary>
                  <ul>{result.motionEdits.map((edit, index) => <li key={index}>{edit}</li>)}</ul>
                </details>
              </section>}
              {result.warnings.length > 0 && <details className="warnings" open>
                <summary>Review {result.warnings.length} import {result.warnings.length === 1 ? 'warning' : 'warnings'}</summary>
                <ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
              </details>}
              {groups.map(([title, entries]) => <ResultsTable key={title} title={title} entries={entries} />)}
            </div>}
            <footer className="rules"><span>Source handles <b>1 sec in / out</b></span><span>Merge gap <b>≤ 5 sec after handles</b></span></footer>
          </section>
        </div>
      </main>
    </>
  );
}
