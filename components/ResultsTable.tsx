import type { PullListEntry } from '../types';

export function ResultsTable({ entries, title }: { entries: PullListEntry[]; title: string }) {
  return (
    <section className="result-group">
      <h3>{title} <small>{entries.length} {entries.length === 1 ? 'range' : 'ranges'}</small></h3>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={title}>
        <table aria-label={title}>
          <thead>
            <tr>{['Source In', 'Source Out', 'Type'].map(label =>
              <th key={label} scope="col">{label}</th>)}</tr>
          </thead>
          <tbody>
            {entries.map((entry, index) => (
              <tr key={index}>
                <td className="timecode">{entry.sourceIn}</td>
                <td className="timecode">{entry.sourceOut}</td>
                <td><span className="media-type">{entry.avType}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
