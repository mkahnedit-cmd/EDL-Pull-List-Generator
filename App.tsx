import React, { useState, useMemo } from 'react';
import { FileUploader } from './components/FileUploader';
import { ResultsTable } from './components/ResultsTable';
import { FrameRate, PullListEntry } from './types';
import { parseEDLWithGemini } from './services/geminiService';
import { generateExcel, generatePDF } from './utils/exportHelper';
import { Clapperboard, Loader2, Sparkles, Settings2, AlertCircle, AlertTriangle, ExternalLink, FileSpreadsheet, FileText } from 'lucide-react';

const App: React.FC = () => {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [entries, setEntries] = useState<PullListEntry[]>([]);
  const [frameRate, setFrameRate] = useState<FrameRate>(FrameRate.FPS_23_98);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Separate Valid entries from Unknown sources
  const { validEntries, unknownEntries } = useMemo(() => {
    const valid: PullListEntry[] = [];
    const unknown: PullListEntry[] = [];

    entries.forEach(entry => {
      // Filter out items normalized to UNKNOWN_SOURCE in geminiService
      if (entry.description === 'UNKNOWN_SOURCE') {
        unknown.push(entry);
      } else {
        valid.push(entry);
      }
    });

    return { validEntries: valid, unknownEntries: unknown };
  }, [entries]);

  // Group valid entries by File Name (Description)
  const groupedEntries = useMemo(() => {
    if (validEntries.length === 0) return {};

    return validEntries.reduce((acc, entry) => {
      const key = entry.description || "Unknown File";
      if (!acc[key]) {
        acc[key] = [];
      }
      acc[key].push(entry);
      return acc;
    }, {} as Record<string, PullListEntry[]>);
  }, [validEntries]);

  const sortedGroupKeys = useMemo(() => {
    return Object.keys(groupedEntries).sort();
  }, [groupedEntries]);

  const handleFileLoaded = (content: string, name: string) => {
    setFileContent(content);
    setFileName(name);
    setEntries([]); // Reset previous results
    setError(null);
  };

  const handleProcess = async () => {
    if (!fileContent) return;

    setIsProcessing(true);
    setError(null);
    try {
      const parsedData = await parseEDLWithGemini(fileContent, frameRate);
      setEntries(parsedData);
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred processing the list.");
    } finally {
      setIsProcessing(false);
    }
  };

  const getExportName = (ext: string) => {
    return fileName ? fileName.replace(/\.[^/.]+$/, "") + "_pull_list." + ext : "pull_list." + ext;
  };

  const handleExportExcel = () => {
    if (validEntries.length === 0) return;
    generateExcel(groupedEntries, getExportName('xlsx'));
  };

  const handleExportPDF = () => {
    if (validEntries.length === 0) return;
    generatePDF(groupedEntries, getExportName('pdf'));
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 selection:bg-blue-500/30 font-sans">
      
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/50 backdrop-blur-sm sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-blue-600 p-2 rounded-lg shadow-lg shadow-blue-900/20">
              <Clapperboard size={24} className="text-white" />
            </div>
            <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-blue-400 to-indigo-400">
              EDL Parser Pro
            </h1>
          </div>
          <div className="text-xs font-mono text-slate-500 bg-slate-900 py-1 px-3 rounded-full border border-slate-800">
            v1.0.0
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-12 space-y-8">
        
        {/* Intro Text */}
        <div className="max-w-2xl">
          <h2 className="text-3xl font-semibold text-white mb-3">Convert Edit Lists to Production Pull Lists</h2>
          <p className="text-slate-400 text-lg">
            Upload your sequence file, select your timeline frame rate, and generate a clean, formatted pull list in Excel or PDF.
            <br/>
            <span className="text-sm text-slate-500 mt-2 block">Supports: CMX3600 EDL, FCP7 XML, Premiere Pro XML, CSV, Tab-delimited, and Assemble Lists.</span>
          </p>
        </div>

        {/* Control Panel Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          {/* Left Column: Input & Settings */}
          <div className="space-y-6 lg:col-span-1">
            
            {/* 1. File Upload */}
            <div className="space-y-3">
              <label className="text-sm font-medium text-slate-300 uppercase tracking-wide">
                1. Upload Source
              </label>
              <FileUploader onFileLoaded={handleFileLoaded} fileName={fileName} />
            </div>

            {/* 2. Frame Rate Settings */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-300 uppercase tracking-wide">
                <span>2. Timeline Settings</span>
                <Settings2 size={14} className="text-slate-500" />
              </div>
              
              <div className="bg-slate-900 rounded-lg p-1 border border-slate-800 flex relative">
                 <button
                    onClick={() => setFrameRate(FrameRate.FPS_23_98)}
                    className={`flex-1 py-2 text-sm font-medium rounded-md transition-all duration-200 ${
                      frameRate === FrameRate.FPS_23_98
                        ? 'bg-blue-600 text-white shadow-md'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                 >
                   23.98 fps
                 </button>
                 <button
                    onClick={() => setFrameRate(FrameRate.FPS_29_97)}
                    className={`flex-1 py-2 text-sm font-medium rounded-md transition-all duration-200 ${
                      frameRate === FrameRate.FPS_29_97
                        ? 'bg-blue-600 text-white shadow-md'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                 >
                   29.97 fps
                 </button>
              </div>
              <p className="text-xs text-slate-500 px-1">
                Selected: <span className="text-blue-400 font-mono">{frameRate}</span>
              </p>
            </div>

            {/* 3. Action Button */}
            <button
              onClick={handleProcess}
              disabled={!fileContent || isProcessing}
              className={`w-full py-4 rounded-lg font-bold text-lg flex items-center justify-center gap-2 transition-all shadow-lg
                ${!fileContent || isProcessing 
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700' 
                  : 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-blue-900/30 hover:scale-[1.02] active:scale-[0.98]'
                }`}
            >
              {isProcessing ? (
                <>
                  <Loader2 className="animate-spin" />
                  Processing...
                </>
              ) : (
                <>
                  <Sparkles size={20} />
                  Generate Pull List
                </>
              )}
            </button>

            {error && (
              <div className="bg-red-500/10 border border-red-500/50 rounded-lg p-4 flex flex-col gap-2 text-red-200 text-sm animate-in fade-in slide-in-from-top-2">
                <div className="flex items-start gap-3">
                  <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-400" />
                  <p className="leading-snug">{error}</p>
                </div>
                {error.toLowerCase().includes('api key') && (
                  <a 
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-8 flex items-center gap-1 text-blue-400 hover:text-blue-300 underline underline-offset-2 text-xs font-medium w-fit transition-colors"
                  >
                    Get a free API Key <ExternalLink size={10} />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Right Column: Output */}
          <div className="lg:col-span-2 space-y-4">
             <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-slate-300 uppercase tracking-wide">
                  3. Output Preview
                </label>
                {validEntries.length > 0 && (
                  <div className="flex gap-2">
                    <button
                      onClick={handleExportExcel}
                      className="flex items-center gap-2 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium rounded-md transition-colors shadow-lg shadow-emerald-900/20"
                      title="Export as Excel"
                    >
                      <FileSpreadsheet size={16} />
                      Excel
                    </button>
                    <button
                      onClick={handleExportPDF}
                      className="flex items-center gap-2 px-3 py-2 bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium rounded-md transition-colors shadow-lg shadow-rose-900/20"
                      title="Export as PDF"
                    >
                      <FileText size={16} />
                      PDF
                    </button>
                  </div>
                )}
             </div>

             {unknownEntries.length > 0 && (
               <div className="bg-amber-500/10 border border-amber-500/50 rounded-lg p-4 flex flex-col gap-2 text-amber-200 text-sm animate-in fade-in slide-in-from-top-2">
                 <div className="flex items-start gap-3">
                   <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
                   <div>
                     <p className="font-semibold text-amber-100">Attention Needed</p>
                     <p className="mt-1 text-slate-300">
                       {unknownEntries.length} event{unknownEntries.length > 1 ? 's' : ''} could not be associated with a specific Tape or File Name ("Unknown Source"). 
                       These have been excluded from the list but require manual verification.
                     </p>
                   </div>
                 </div>
               </div>
             )}

             {validEntries.length === 0 ? (
               <div className="text-center py-12 text-slate-500 border border-slate-800 rounded-lg bg-slate-900/30">
                 <p>No valid entries found. Process a file to see results.</p>
               </div>
             ) : (
               // Render a table for each File Name (Group)
               sortedGroupKeys.map(fileNameKey => (
                 <ResultsTable 
                   key={fileNameKey} 
                   title={fileNameKey} 
                   entries={groupedEntries[fileNameKey]} 
                 />
               ))
             )}
          </div>

        </div>
      </main>
    </div>
  );
};

export default App;