import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

// Keep validation regex on client for immediate feedback
const TIMECODE_REGEX = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

const validateFileStructure = (content: string): void => {
  if (!content || content.trim().length === 0) {
    throw new Error("The uploaded file is empty.");
  }

  // Check for XML
  if (content.trim().startsWith('<') || content.includes('<?xml')) {
     return; // Valid XML candidate
  }

  // Normalize line endings (handle \r, \r\n, \n) and split robustly
  // This ensures we don't get single-line files from legacy Mac formats
  const lines = content.split(/\r\n|\r|\n/).filter(line => line.trim().length > 0);

  if (lines.length === 0) {
     throw new Error("The file content appears to be empty.");
  }

  // Check for CMX3600
  const hasEditLine = lines.some(line => /^\d{3,}\s+/.test(line.trim()));
  const hasCmxHeader = lines.some(line => /^(TITLE|FCM):/.test(line.trim()));
  if (hasEditLine || hasCmxHeader) return;

  // Check for CSV/Tabular/Columnar/Assemble Lists
  // Heuristic: Look for common headers or delimiter patterns with timecodes
  const commonHeaders = ['tape', 'reel', 'source', 'timecode', 'clip', 'name', 'in', 'out', 'tc', 'cam', 'file', 'description', 'duration', 'assemble list', 'footage'];
  
  const hasColumnarHeader = lines.some(line => {
     const lower = line.toLowerCase();
     // Check for common delimiters OR just spacing if it looks like a report
     const hasDelimiters = line.includes('\t') || line.includes(',') || line.includes(';');
     // Check for at least one header keyword
     const hasKeyword = commonHeaders.some(h => lower.includes(h));
     return hasKeyword; // Relaxed check: Removed strict delimiter requirement to support space-separated lists
  });

  if (hasColumnarHeader) return;

  // Fallback: If it contains valid looking timecodes, we'll let the AI try to parse it
  // This is crucial for "Assemble Lists" which are just text reports
  const hasTimecode = lines.some(line => /\d{1,2}:\d{2}:\d{2}[:;]\d{2}/.test(line));
  if (hasTimecode) return;

  throw new Error("The file format is not recognized. Supported formats: CMX3600 EDL, FCP7/Premiere XML, CSV, Tab-delimited, or Assemble Lists.");
};

const validateTimecode = (tc: string, frameRate: FrameRate): void => {
  if (!TIMECODE_REGEX.test(tc)) {
    throw new Error(`Invalid timecode format: "${tc}". Expected HH:MM:SS:FF or HH:MM:SS;FF`);
  }

  const parts = tc.split(/[:;]/);
  const frames = parseInt(parts[3], 10);
  const maxFrames = frameRate === FrameRate.FPS_23_98 ? 24 : 30;
  
  if (frames >= maxFrames) {
    throw new Error(`Frame count ${frames} exceeds limit for ${frameRate}fps (max ${maxFrames - 1}). Timecode: ${tc}`);
  }
};

// Helper to merge AV types (e.g., V + A = A/V)
const mergeTypes = (type1: string, type2: string): string => {
  const t1 = type1.toUpperCase();
  const t2 = type2.toUpperCase();
  
  const hasV = t1.includes('V') || t2.includes('V');
  const hasA = t1.includes('A') || t2.includes('A');

  if (hasV && hasA) return 'A/V';
  if (hasV) return 'V';
  if (hasA) return 'A';
  return t1; // Fallback
};

// Consolidate overlapping events on the same tape AND same file
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  // 1. Group strictly by File Name (Description)
  // We ignore the Tape Name for grouping because different tracks (V1, A1) often show up 
  // as different "Tapes" in Assemble Lists, but refer to the same media file.
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    const file = e.description ? e.description.trim() : "UNKNOWN_FILE";
    // Use only the file name as the key to force A/V merging across different 'tape' labels
    const key = file;
    
    if (!bySource[key]) bySource[key] = [];
    bySource[key].push({ ...e }); // Clone to avoid mutation issues
  });

  const consolidated: PullListEntry[] = [];

  Object.values(bySource).forEach(sourceEntries => {
    if (sourceEntries.length === 0) return;

    // 2. Sort by Source IN Frame
    // Secondary sort by Source OUT to ensure deterministic ordering for identical starts
    sourceEntries.sort((a, b) => {
       const inDiff = timecodeToFrames(a.sourceIn, frameRate) - timecodeToFrames(b.sourceIn, frameRate);
       if (inDiff !== 0) return inDiff;
       return timecodeToFrames(a.sourceOut, frameRate) - timecodeToFrames(b.sourceOut, frameRate);
    });

    const merged = [sourceEntries[0]];

    for (let i = 1; i < sourceEntries.length; i++) {
      const current = sourceEntries[i];
      const last = merged[merged.length - 1];

      const lastIn = timecodeToFrames(last.sourceIn, frameRate);
      const lastOut = timecodeToFrames(last.sourceOut, frameRate);
      const currIn = timecodeToFrames(current.sourceIn, frameRate);
      const currOut = timecodeToFrames(current.sourceOut, frameRate);

      // 3. Check for Overlap, Contiguity, or Containment
      // Overlap exists if Current IN <= Last OUT.
      // This handles:
      // - Identical events (same In/Out)
      // - Contiguous events (Current In == Last Out)
      // - Partial overlaps (Current In < Last Out)
      // - Full containment (Current In >= Last In AND Current Out <= Last Out)
      if (currIn <= lastOut) {
         // Determine new extents (Earliest In, Latest Out)
         const newOutFrame = Math.max(lastOut, currOut);
         const newInFrame = Math.min(lastIn, currIn);
         
         const useDrop = isDropFrame(last.sourceOut, frameRate);
         
         // Update the last entry with merged data
         last.sourceIn = framesToTimecode(newInFrame, frameRate, useDrop);
         last.sourceOut = framesToTimecode(newOutFrame, frameRate, useDrop);
         
         // Merge A/V type (e.g. V + A = A/V)
         last.avType = mergeTypes(last.avType, current.avType);

         // Description is identical due to grouping.
      } else {
        // No overlap, add as new entry
        merged.push(current);
      }
    }
    consolidated.push(...merged);
  });

  return consolidated;
};

export const parseEDLWithGemini = async (
  edlContent: string,
  frameRate: FrameRate
): Promise<PullListEntry[]> => {
  
  // 1. Pre-validation (Client Side)
  try {
    validateFileStructure(edlContent);
  } catch (error: any) {
    throw new Error(`File Validation Error: ${error.message}`);
  }

  try {
    // 2. Call the Secure Serverless Function
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        edlContent,
        frameRate
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Server Error: ${response.status} ${response.statusText}`);
    }

    const parsed = await response.json();

    if (!parsed.entries || !Array.isArray(parsed.entries)) {
        throw new Error("Unexpected response format from server.");
    }

    if (parsed.entries.length === 0) {
        throw new Error("No valid edit events were found. Please verify the file content.");
    }

    // 3. Validating and Normalizing Data
    const normalizedEntries: PullListEntry[] = parsed.entries.map((entry: any, index: number) => {
      // Fallback for missing tape name to ensure grouping works
      const tape = entry.tapeName || "UNKNOWN_TAPE";
      
      if (!entry.sourceIn) throw new Error(`Row ${index + 1}: Missing Source IN`);
      if (!entry.sourceOut) throw new Error(`Row ${index + 1}: Missing Source OUT`);
      
      // Validate format
      validateTimecode(entry.sourceIn, frameRate);
      validateTimecode(entry.sourceOut, frameRate);
      
      // Default to V if missing, or trust AI
      const type = entry.avType || "V";

      return {
        tapeName: tape,
        sourceIn: entry.sourceIn,
        sourceOut: entry.sourceOut,
        avType: type,
        description: entry.description || ""
      };
    });

    // 4. Consolidate Overlapping Events (Merge A+V, J-Cuts, etc.)
    // This happens BEFORE handles to ensure we merge based on actual editorial overlaps.
    const consolidatedEntries = consolidateEvents(normalizedEntries, frameRate);

    // 5. Apply Handles (Client Side Business Logic)
    const finalEntries = consolidatedEntries.map((entry) => {
      try {
        // Apply 1 second handles
        return {
          ...entry,
          sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
          sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
        };
      } catch (err: any) {
        console.warn(`Error processing entry for tape ${entry.tapeName}: ${err.message}`);
        return entry;
      }
    });

    return finalEntries;

  } catch (error: any) {
    // Passthrough specific validation errors
    if (error.message.startsWith("Row") || error.message.startsWith("File Validation") || error.message.startsWith("No valid edit")) {
      throw error;
    }
    
    console.error("EDL Parsing Error:", error);
    throw new Error(error.message || "Failed to process file. Please try again.");
  }
};