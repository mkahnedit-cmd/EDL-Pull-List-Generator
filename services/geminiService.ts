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

  const lines = content.split('\n');
  if (lines.length < 2) {
     // Might be a single line XML that wasn't caught or just too short
     if (content.includes('<xmeml') || content.includes('<sequence')) return;
     throw new Error("The file content is too short.");
  }

  // Check for CMX3600
  const hasEditLine = lines.some(line => /^\d{3,}\s+/.test(line.trim()));
  const hasCmxHeader = lines.some(line => /^(TITLE|FCM):/.test(line.trim()));
  if (hasEditLine || hasCmxHeader) return;

  // Check for CSV/Tabular/Columnar
  // Heuristic: Look for common headers or delimiter patterns with timecodes
  const commonHeaders = ['tape', 'reel', 'source', 'timecode', 'clip', 'name', 'in', 'out', 'tc', 'cam'];
  const hasColumnarHeader = lines.some(line => {
     const lower = line.toLowerCase();
     return commonHeaders.some(h => lower.includes(h)) && (line.includes('\t') || line.includes(','));
  });

  if (hasColumnarHeader) return;

  // Fallback: If it contains valid looking timecodes, we'll let the AI try to parse it
  const hasTimecode = lines.some(line => /\d{1,2}:\d{2}:\d{2}[:;]\d{2}/.test(line));
  if (hasTimecode) return;

  throw new Error("The file format is not recognized. Supported formats: CMX3600 EDL, FCP7/Premiere XML, CSV, or Tab-delimited lists.");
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

// Consolidate overlapping events on the same tape
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  // 1. Group by Tape
  const byTape: Record<string, PullListEntry[]> = {};
  entries.forEach(e => {
    const tape = e.tapeName || "UNKNOWN";
    if (!byTape[tape]) byTape[tape] = [];
    byTape[tape].push({ ...e }); // Clone to avoid mutation issues
  });

  const consolidated: PullListEntry[] = [];

  Object.values(byTape).forEach(tapeEntries => {
    if (tapeEntries.length === 0) return;

    // 2. Sort by Source IN Frame
    tapeEntries.sort((a, b) => {
       return timecodeToFrames(a.sourceIn, frameRate) - timecodeToFrames(b.sourceIn, frameRate);
    });

    const merged = [tapeEntries[0]];

    for (let i = 1; i < tapeEntries.length; i++) {
      const current = tapeEntries[i];
      const last = merged[merged.length - 1];

      const lastIn = timecodeToFrames(last.sourceIn, frameRate);
      const lastOut = timecodeToFrames(last.sourceOut, frameRate);
      const currIn = timecodeToFrames(current.sourceIn, frameRate);
      const currOut = timecodeToFrames(current.sourceOut, frameRate);

      // 3. Check for Overlap or Contiguity
      // Overlap exists if Current IN <= Last OUT.
      // We merge them to create a single pull range.
      if (currIn <= lastOut) {
         // Determine new extents
         const newOutFrame = Math.max(lastOut, currOut);
         const newInFrame = Math.min(lastIn, currIn); // Should be lastIn due to sort, but handling J-Cuts safely
         
         const useDrop = isDropFrame(last.sourceOut, frameRate);
         
         // Update the last entry with merged data
         last.sourceIn = framesToTimecode(newInFrame, frameRate, useDrop);
         last.sourceOut = framesToTimecode(newOutFrame, frameRate, useDrop);
         last.avType = mergeTypes(last.avType, current.avType);

         // Combine descriptions if they are different
         if (current.description && !last.description.includes(current.description)) {
             // Avoid super long strings if many small clips merge
             if (last.description.length < 100) {
                last.description += ` / ${current.description}`;
             }
         }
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
      if (!entry.sourceIn) throw new Error(`Row ${index + 1}: Missing Source IN`);
      if (!entry.sourceOut) throw new Error(`Row ${index + 1}: Missing Source OUT`);
      
      // Validate format
      validateTimecode(entry.sourceIn, frameRate);
      validateTimecode(entry.sourceOut, frameRate);
      
      if (!entry.avType) throw new Error(`Row ${index + 1}: Missing A/V Type`);

      return {
        tapeName: entry.tapeName || "UNKNOWN_TAPE",
        sourceIn: entry.sourceIn,
        sourceOut: entry.sourceOut,
        avType: entry.avType,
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