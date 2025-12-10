import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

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
// Copied and adapted from geminiService to ensure continuity of logic
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  // 1. Group by File Name (Description) OR Tape Name if Description is missing
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    // Determine the Grouping Key
    let rawKey = e.description;
    const isDescEmpty = !rawKey || rawKey.trim() === "" || rawKey.toLowerCase() === "unknown";

    if (isDescEmpty) {
      const isTapeEmpty = !e.tapeName || e.tapeName.trim() === "" || e.tapeName.toLowerCase() === "unknown";
      // If description is bad, try tape name. If tape name is also bad, mark as UNKNOWN_SOURCE
      if (!isTapeEmpty) {
         rawKey = e.tapeName;
      } else {
         rawKey = "UNKNOWN_SOURCE";
      }
    }

    // Normalize: Trim and collapse multiple spaces to ensure consistent grouping
    const normalizedKey = rawKey.trim().replace(/\s+/g, ' ');
    
    if (!bySource[normalizedKey]) bySource[normalizedKey] = [];
    
    // Important: Update the entry's description to match the normalized key
    bySource[normalizedKey].push({ ...e, description: normalizedKey });
  });

  const consolidated: PullListEntry[] = [];

  Object.values(bySource).forEach(sourceEntries => {
    if (sourceEntries.length === 0) return;

    // 2. Sort by Source IN Frame
    sourceEntries.sort((a, b) => {
       const inA = timecodeToFrames(a.sourceIn, frameRate);
       const inB = timecodeToFrames(b.sourceIn, frameRate);
       return inA - inB;
    });

    // 3. Merge Loop
    const merged: PullListEntry[] = [];
    let currentMerge = sourceEntries[0];
    let currentMergeOutFrame = timecodeToFrames(currentMerge.sourceOut, frameRate);

    for (let i = 1; i < sourceEntries.length; i++) {
      const nextEntry = sourceEntries[i];
      const nextInFrame = timecodeToFrames(nextEntry.sourceIn, frameRate);
      const nextOutFrame = timecodeToFrames(nextEntry.sourceOut, frameRate);

      // Check for overlap or contiguity
      if (nextInFrame <= currentMergeOutFrame) {
        // Overlap detected
        if (nextOutFrame > currentMergeOutFrame) {
          currentMergeOutFrame = nextOutFrame;
          const useDrop = isDropFrame(currentMerge.sourceOut, frameRate);
          currentMerge.sourceOut = framesToTimecode(currentMergeOutFrame, frameRate, useDrop);
        }
        currentMerge.avType = mergeTypes(currentMerge.avType, nextEntry.avType);
      } else {
        // No overlap
        merged.push(currentMerge);
        currentMerge = nextEntry;
        currentMergeOutFrame = nextOutFrame;
      }
    }
    merged.push(currentMerge);
    consolidated.push(...merged);
  });

  return consolidated;
};

// Main Parsing Function
export const parseXML = async (content: string, frameRate: FrameRate): Promise<PullListEntry[]> => {
  return new Promise((resolve, reject) => {
    try {
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(content, "text/xml");

      const parseError = xmlDoc.getElementsByTagName("parsererror");
      if (parseError.length > 0) {
        throw new Error("Invalid XML content.");
      }

      // Find all clipitems
      const clipitems = Array.from(xmlDoc.getElementsByTagName("clipitem"));
      
      const rawEntries: PullListEntry[] = [];

      for (const clip of clipitems) {
        // 1. Filter out Generators (Slug, Black, Text)
        // Check 'id' attribute or 'name' tag
        const id = clip.getAttribute("id") || "";
        const nameNode = clip.getElementsByTagName("name")[0];
        const clipName = nameNode ? nameNode.textContent || "" : "";
        
        const isGenerator = 
          id.toLowerCase().includes("slug") || 
          id.toLowerCase().includes("generator") ||
          clipName.toLowerCase().includes("slug") ||
          clipName.toLowerCase() === "text" ||
          clipName.toLowerCase() === "black";

        if (isGenerator) continue;

        // 2. Determine Media Type (Video/Audio)
        // Traverse up to find <video> or <audio> parent
        let type = "V"; // Default
        let parent = clip.parentNode;
        while (parent && parent.nodeName !== "media" && parent.nodeName !== "sequence") {
           if (parent.nodeName === "audio") {
             type = "A";
             break;
           }
           if (parent.nodeName === "video") {
             type = "V";
             break;
           }
           parent = parent.parentNode;
        }

        // 3. Extract File Info
        const fileNode = clip.getElementsByTagName("file")[0];
        let fileName = "";
        let tapeName = "";
        let startTC = "";
        
        if (fileNode) {
            // Get File Name
            const fileNameNode = fileNode.getElementsByTagName("name")[0];
            fileName = fileNameNode ? fileNameNode.textContent || "" : "";

            // Get Tape Name (Reel)
            // <file> -> <timecode> -> <reel> -> <name>
            const timecodeNode = fileNode.getElementsByTagName("timecode")[0];
            if (timecodeNode) {
               const reelNode = timecodeNode.getElementsByTagName("reel")[0];
               if (reelNode) {
                   const reelNameNode = reelNode.getElementsByTagName("name")[0];
                   tapeName = reelNameNode ? reelNameNode.textContent || "" : "";
               }
               
               // Get Source Start TC
               const stringNode = timecodeNode.getElementsByTagName("string")[0];
               if (stringNode) {
                 startTC = stringNode.textContent || "";
               }
            }
        } else {
            // No file node? might be a subclip or just a clip without link.
            // Try to use clip name as file name
            fileName = clipName;
        }

        // If still no file name, skip or label unknown
        if (!fileName) fileName = "UNKNOWN_SOURCE";

        // 4. Extract In/Out Offsets
        const inNode = clip.getElementsByTagName("in")[0];
        const outNode = clip.getElementsByTagName("out")[0];
        
        const inOffset = inNode ? parseInt(inNode.textContent || "0", 10) : 0;
        const outOffset = outNode ? parseInt(outNode.textContent || "0", 10) : 0;

        // 5. Calculate Source Timecodes
        // If we have a startTC, calculate. If not, we can't determine source TC.
        if (startTC) {
          // Detect if source is drop frame? 
          // Use provided frameRate context for calculation as per existing logic
          // (assuming timeline and source share framerate characteristics or user selection overrides)
          const startFrames = timecodeToFrames(startTC, frameRate);
          const sourceInFrames = startFrames + inOffset;
          const sourceOutFrames = startFrames + outOffset;
          
          const useDrop = isDropFrame(startTC, frameRate);
          const finalInTC = framesToTimecode(sourceInFrames, frameRate, useDrop);
          const finalOutTC = framesToTimecode(sourceOutFrames, frameRate, useDrop);

          rawEntries.push({
            tapeName: tapeName,
            sourceIn: finalInTC,
            sourceOut: finalOutTC,
            avType: type,
            description: fileName
          });
        }
      }

      if (rawEntries.length === 0) {
        throw new Error("No valid clip events found in XML.");
      }

      // 6. Apply Handles
      const entriesWithHandles = rawEntries.map(entry => {
        try {
          return {
            ...entry,
            sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
            sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
          };
        } catch (e) {
          return entry;
        }
      });

      // 7. Consolidate
      const consolidated = consolidateEvents(entriesWithHandles, frameRate);
      
      resolve(consolidated);

    } catch (err: any) {
      reject(new Error(err.message || "Failed to parse XML."));
    }
  });
};