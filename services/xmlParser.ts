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
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  // 1. Group by File Name (Description) OR Tape Name if Description is missing
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    // Determine the Grouping Key
    let rawKey = e.description;
    const isDescEmpty = !rawKey || rawKey.trim() === "" || rawKey === "UNKNOWN_SOURCE" || rawKey.includes("[NO SOURCE TC]");

    if (isDescEmpty) {
      const isTapeEmpty = !e.tapeName || e.tapeName.trim() === "" || e.tapeName === "UNKNOWN_TAPE";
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
      
      console.log(`Debug: Found ${clipitems.length} clipitems in XML.`);

      const rawEntries: PullListEntry[] = [];

      for (const clip of clipitems) {
        // 1. Filter out Generators (Slug, Black, Text)
        const id = clip.getAttribute("id") || "";
        const nameNode = clip.getElementsByTagName("name")[0];
        const clipName = nameNode ? nameNode.textContent || "" : "";
        
        const lowerId = id.toLowerCase();
        const lowerName = clipName.toLowerCase();

        const isGenerator = 
          lowerId.includes("slug") || 
          lowerId.includes("generator") ||
          lowerName.includes("slug") ||
          lowerName === "text" ||
          lowerName === "black" ||
          lowerName === "generic" ||
          lowerName === "bars and tone" ||
          lowerName === "color matte";

        if (isGenerator) continue;

        // 2. Determine Media Type (Video/Audio)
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

        // 3. Extract File Info - Cascading Lookup
        let fileName = "";
        let tapeName = "";
        let startTC = "";

        // Look for <file> tag
        const fileNode = clip.getElementsByTagName("file")[0];
        
        // Name Strategy
        if (fileNode) {
            const fnNode = fileNode.getElementsByTagName("name")[0];
            if (fnNode) fileName = fnNode.textContent || "";
        }
        if (!fileName) {
            // Fallback to clip name if file name is missing
            fileName = clipName;
        }
        if (!fileName) fileName = "UNKNOWN_SOURCE";

        // Timecode Strategy
        let timecodeNode: Element | null = null;
        
        // A: <file><timecode> (Standard)
        if (fileNode) {
            timecodeNode = fileNode.getElementsByTagName("timecode")[0];
        }

        // B: <clipitem><timecode> (Fallback if not in file, e.g. Merged Clips / Subclips in Premiere)
        if (!timecodeNode) {
             const potentialTCs = clip.getElementsByTagName("timecode");
             if (potentialTCs.length > 0) {
                 timecodeNode = potentialTCs[0];
             }
        }

        if (timecodeNode) {
             const stringNode = timecodeNode.getElementsByTagName("string")[0];
             if (stringNode) startTC = stringNode.textContent || "";

             const reelNode = timecodeNode.getElementsByTagName("reel")[0];
             if (reelNode) {
                 const reelNameNode = reelNode.getElementsByTagName("name")[0];
                 if (reelNameNode) tapeName = reelNameNode.textContent || "";
             }
        }

        // 4. In/Out points
        const inNode = clip.getElementsByTagName("in")[0];
        const outNode = clip.getElementsByTagName("out")[0];
        
        const inOffset = inNode ? parseInt(inNode.textContent || "0", 10) : 0;
        const outOffset = outNode ? parseInt(outNode.textContent || "0", 10) : 0;

        // 5. Calculate Source Timecodes
        if (startTC) {
          try {
            const startFrames = timecodeToFrames(startTC, frameRate);
            const sourceInFrames = startFrames + inOffset;
            const sourceOutFrames = startFrames + outOffset;
            
            const useDrop = isDropFrame(startTC, frameRate);
            const finalInTC = framesToTimecode(sourceInFrames, frameRate, useDrop);
            const finalOutTC = framesToTimecode(sourceOutFrames, frameRate, useDrop);

            rawEntries.push({
              tapeName: tapeName || "UNKNOWN_TAPE",
              sourceIn: finalInTC,
              sourceOut: finalOutTC,
              avType: type,
              description: fileName
            });
          } catch (e) {
             console.warn("Error calculating TC for clip:", fileName);
          }
        } else {
             // Fallback for Missing Source TC - Don't error, just flag it.
             // Default to 00:00:00:00
             try {
                const startFrames = 0;
                const sourceInFrames = startFrames + inOffset;
                const sourceOutFrames = startFrames + outOffset;
                const finalInTC = framesToTimecode(sourceInFrames, frameRate, false);
                const finalOutTC = framesToTimecode(sourceOutFrames, frameRate, false);

                rawEntries.push({
                    tapeName: tapeName || "UNKNOWN_TAPE",
                    sourceIn: finalInTC,
                    sourceOut: finalOutTC,
                    avType: type,
                    description: `${fileName} [NO SOURCE TC]`
                });
             } catch (e) {
                 console.warn("Error calculating fallback TC:", fileName);
             }
        }
      }
      
      console.log(`Debug: Extracted ${rawEntries.length} valid entries.`);

      if (rawEntries.length === 0) {
        throw new Error("No valid clip events found in XML. Ensure your XML contains clips with timecode information.");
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
      console.error(err);
      reject(new Error(err.message || "Failed to parse XML."));
    }
  });
};
