import React from 'react';
import { PullListEntry } from '../types';
import { Film, Volume2, MonitorPlay } from 'lucide-react';

interface ResultsTableProps {
  entries: PullListEntry[];
}

export const ResultsTable: React.FC<ResultsTableProps> = ({ entries }) => {
  if (entries.length === 0) {
    return (
      <div className="text-center py-12 text-slate-500">
        <p>No entries found. Process a file to see results.</p>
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
    <div className="overflow-hidden rounded-lg border border-slate-700 bg-slate-800 shadow-xl">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-900/50 text-xs uppercase text-slate-400 font-semibold tracking-wider">
            <tr>
              <th scope="col" className="px-6 py-4">Row</th>
              <th scope="col" className="px-6 py-4">Source IN</th>
              <th scope="col" className="px-6 py-4">Source OUT</th>
              <th scope="col" className="px-6 py-4">Type</th>
              <th scope="col" className="px-6 py-4 w-1/3">Description / Clip Name</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {entries.map((entry, index) => (
              <tr key={index} className="hover:bg-slate-700/30 transition-colors">
                <td className="px-6 py-4 font-mono text-slate-500">{index + 1}</td>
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
      <div className="bg-slate-900/50 px-6 py-3 text-xs text-slate-500 border-t border-slate-700 flex justify-between">
        <span>Total Events: {entries.length}</span>
      </div>
    </div>
  );
};
