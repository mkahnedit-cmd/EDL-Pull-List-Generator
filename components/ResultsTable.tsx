import React from 'react';
import { PullListEntry } from '../types';
import { Film, Volume2, MonitorPlay, CassetteTape } from 'lucide-react';

interface ResultsTableProps {
  entries: PullListEntry[];
  title?: string;
}

export const ResultsTable: React.FC<ResultsTableProps> = ({ entries, title }) => {
  if (entries.length === 0) {
    return (
      <div className="text-center py-12 text-slate-500 border border-slate-800 rounded-lg bg-slate-900/30">
        <p>No entries found.</p>
      </div>
    );
  }

  const getTypeIcon = (type: string) => {
    const t = type.toLowerCase();
    if (t.includes('v') && t.includes('a')) return <MonitorPlay size={16} className="text-purple-400" />;
    if (t.includes('v')) return <Film size={16} className="text-blue-400" />;
    if (t.includes('a')) return <Volume2 size={16} className="text-green-400" />;
    return <Film size={16} className="text-slate-400" />;
  };

  return (
    <div className="mb-8">
      {title && (
        <div className="flex items-center gap-2 mb-3 pl-2">
          <Film size={20} className="text-indigo-400" />
          <h3 className="text-lg font-semibold text-slate-200">{title}</h3>
          <span className="text-xs text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full border border-slate-700">
            {entries.length} events
          </span>
        </div>
      )}
      
      <div className="overflow-hidden rounded-lg border border-slate-700 bg-slate-800 shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="bg-slate-900/50 text-xs uppercase text-slate-400 font-semibold tracking-wider">
              <tr>
                <th scope="col" className="px-6 py-4 w-16">#</th>
                <th scope="col" className="px-6 py-4">Tape</th>
                <th scope="col" className="px-6 py-4">Source IN</th>
                <th scope="col" className="px-6 py-4">Source OUT</th>
                <th scope="col" className="px-6 py-4">Type</th>
                <th scope="col" className="px-6 py-4 w-1/3">File Name</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {entries.map((entry, index) => (
                <tr key={index} className="hover:bg-slate-700/30 transition-colors">
                  <td className="px-6 py-4 font-mono text-slate-500">{index + 1}</td>
                  <td className="px-6 py-4 font-medium text-slate-400">{entry.tapeName}</td>
                  <td className="px-6 py-4 font-mono text-blue-200">{entry.sourceIn}</td>
                  <td className="px-6 py-4 font-mono text-blue-200">{entry.sourceOut}</td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      {getTypeIcon(entry.avType)}
                      <span>{entry.avType}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 font-medium text-white">{entry.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};