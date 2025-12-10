import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

// --- Helper Functions ---

// Case-insensitive getElementsByTagName
const getNodesCI = (parent: Document | Element, tagName: string): Element[] => {
  const result: Element[] = [];
  const lowerTagName = tagName.toLowerCase();
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].nodeName.toLowerCase() === lowerTagName) {
      result.push(all[i]);
    }
  }
  return result;
};

// Get first child node case-insensitive
const getFirstNodeCI = (parent: Document | Element, tagName: string): Element | null => {
  const nodes = getNodesCI(parent, tagName);
  return nodes.length > 0 ? nodes[0] : null;
};

// Get text content case-insensitive
const getNodeTextCI = (parent: Element, tagName: string): string => {
  const node = getFirstNodeCI(parent, tagName);
  return node ? (node.textContent || "").trim() : "";
};

// Remove file extensions to allow Audio/Video of same shot to merge
const cleanFileName = (name: string): string => {
  if (!name) return "";
  // Strip common video/audio extensions (case insensitive)
  return name.replace(/\.(mov|mxf|mp4|wav|aif|mp3|r3d|avi|mpg|mts)$/i, "").trim();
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
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    let rawKey = cleanFileName(e.description);
    const isDescEmpty = !rawKey || rawKey === "" || rawKey === "UNKNOWN_SOURCE" || rawKey.includes("[NO SOURCE TC]");

    if (isDescEmpty) {
      const isTapeEmpty = !e.tapeName || e.tapeName.trim() === "" || e.tapeName === "UNKNOWN_TAPE";
      if (!isTapeEmpty) {
         rawKey = e.tapeName;
      } else {
         rawKey = "UNKNOWN_SOURCE";
      }
    }

    // Normalize spaces
    const normalizedKey = rawKey.trim().replace(/\s+/g, ' ');
    if (!bySource[normalizedKey]) bySource[normalizedKey] = [];
    
    // Store with normalized key as description
    bySource[normalizedKey].push({ ...e, description: normalizedKey });
  });

  const consolidated: PullListEntry[] = [];

  Object.values(bySource).forEach(sourceEntries => {
    if (sourceEntries.length === 0) return;

    sourceEntries.sort((a, b) => {
       const inA = timecodeToFrames(a.sourceIn, frameRate);
       const inB = timecodeToFrames(b.sourceIn, frameRate);
       return inA - inB;
    });

    const merged: PullListEntry[] = [];
    let currentMerge = sourceEntries[0];
    let currentMergeOutFrame = timecodeToFrames(currentMerge.sourceOut, frameRate);

    for (let i = 1; i < sourceEntries.length; i++) {
      const nextEntry = sourceEntries[i];
      const nextInFrame = timecodeToFrames(nextEntry.sourceIn, frameRate);
      const nextOutFrame = timecodeToFrames(nextEntry.sourceOut, frameRate);

      // Merge if overlapping or touching
      if (nextInFrame <= currentMergeOutFrame) {
        if (nextOutFrame > currentMergeOutFrame) {
          currentMergeOutFrame = nextOutFrame;
          const useDrop = isDropFrame(currentMerge.sourceOut, frameRate);
          currentMerge.sourceOut = framesToTimecode(currentMergeOutFrame, frameRate, useDrop);
        }
        currentMerge.avType = mergeTypes(currentMerge.avType, nextEntry.avType);
      } else {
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

// --- Parsers ---

// 1. FCP7 / Premiere / Standard XML Parser
const parseFCPXML = (xmlDoc: Document, frameRate: FrameRate): PullListEntry[] => {
  const clipitems = getNodesCI(xmlDoc, "clipitem");
  console.log(`[FCP/Premiere Parser] Found ${clipitems.length} clips.`);
  
  const rawEntries: PullListEntry[] = [];

  for (const clip of clipitems) {
    const id = (clip.getAttribute("id") || "").toLowerCase();
    const clipName = getNodeTextCI(clip, "name");
    const lowerName = clipName.toLowerCase();

    // Loose Generator Filter
    const isGenerator = 
      lowerName === "slug" || 
      lowerName === "text" || 
      lowerName === "black" || 
      lowerName === "generic" || 
      lowerName === "bars and tone" || 
      lowerName === "color matte" ||
      id.includes("slug") || 
      id.includes("generator");

    if (isGenerator) continue;

    // Determine Type (Robust)
    let type = "V"; // Default
    
    // Check local media type first
    const mediaNode = getFirstNodeCI(clip, "media");
    if (mediaNode) {
       if (getFirstNodeCI(mediaNode, "audio")) type = "A";
       else if (getFirstNodeCI(mediaNode, "video")) type = "V";
    } else {
      // Traverse up to find track type
      let parent = clip.parentNode;
      let depth = 0;
      while (parent && depth < 6) {
         const nodeName = parent.nodeName.toLowerCase();
         if (nodeName === "audio") { type = "A"; break; }
         if (nodeName === "video") { type = "V"; break; }
         if (nodeName === "media" || nodeName === "sequence") break;
         parent = parent.parentNode;
         depth++;
      }
    }

    // Extraction
    let fileName = "";
    let tapeName = "";
    let startTC = "";

    const fileNode = getFirstNodeCI(clip, "file");
    if (fileNode) {
        const fn = getNodeTextCI(fileNode, "name");
        if (fn) fileName = fn;
        
        const tcNode = getFirstNodeCI(fileNode, "timecode");
        if (tcNode) {
            startTC = getNodeTextCI(tcNode, "string");
            const reelNode = getFirstNodeCI(tcNode, "reel");
            if (reelNode) tapeName = getNodeTextCI(reelNode, "name");
        }
    }

    if (!startTC) {
         const directTCs = getNodesCI(clip, "timecode");
         for (const dtc of directTCs) {
             const s = getNodeTextCI(dtc, "string");
             if (s) {
                 startTC = s;
                 const reel = getFirstNodeCI(dtc, "reel");
                 if (reel) tapeName = getNodeTextCI(reel, "name");
                 break;
             }
         }
    }

    if (!fileName) fileName = clipName || `Clip ${id}`;

    const inStr = getNodeTextCI(clip, "in");
    const outStr = getNodeTextCI(clip, "out");
    const inOffset = inStr ? parseInt(inStr, 10) : 0;
    const outOffset = outStr ? parseInt(outStr, 10) : 0;
    
    const safeIn = Math.max(0, inOffset);
    const safeOut = Math.max(0, outOffset);

    // Build Entry
    let finalInTC = "00:00:00:00";
    let finalOutTC = "00:00:00:00";
    let descSuffix = "";
    let isValidTC = false;

    // Validate extracted TC structure before trying math
    const tcRegex = /^(\d{1,2})[:;](\d{2})[:;](\d{2})[:;](\d{2,3})$/;
    
    if (startTC && tcRegex.test(startTC)) {
        try {
            const startFrames = timecodeToFrames(startTC, frameRate);
            const sourceInFrames = startFrames + safeIn;
            const sourceOutFrames = startFrames + safeOut;
            const useDrop = isDropFrame(startTC, frameRate);
            finalInTC = framesToTimecode(sourceInFrames, frameRate, useDrop);
            finalOutTC = framesToTimecode(sourceOutFrames, frameRate, useDrop);
            isValidTC = true;
        } catch (e) {
            descSuffix = " [TC ERROR]";
        }
    }
    
    if (!isValidTC) {
        // Fallback: Assume start is 00:00:00:00 and just use In/Out points
        const defaultStart = 0; 
        finalInTC = framesToTimecode(defaultStart + safeIn, frameRate, false);
        finalOutTC = framesToTimecode(defaultStart + safeOut, frameRate, false);
        if (!startTC) {
           descSuffix = " [NO SOURCE TC]";
        } else {
           descSuffix = " [INVALID TC]";
        }
    }

    rawEntries.push({
        tapeName: tapeName || "UNKNOWN_TAPE",
        sourceIn: finalInTC,
        sourceOut: finalOutTC,
        avType: type,
        description: cleanFileName(fileName) + descSuffix
    });
  }
  return rawEntries;
};

// 2. Avid List Tool / Log Exchange Parser
const parseAvidList = (xmlDoc: Document, frameRate: FrameRate): PullListEntry[] => {
  const events = getNodesCI(xmlDoc, "Event");
  console.log(`[Avid List Parser] Found ${events.length} events.`);

  const rawEntries: PullListEntry[] = [];

  for (const evt of events) {
      const clipName = getNodeTextCI(evt, "ClipName") || getNodeTextCI(evt, "Name") || getNodeTextCI(evt, "SourceName");
      const tape = getNodeTextCI(evt, "Tape") || getNodeTextCI(evt, "Reel");
      
      const start = getNodeTextCI(evt, "SrcStart") || getNodeTextCI(evt, "Start");
      const end = getNodeTextCI(evt, "SrcEnd") || getNodeTextCI(evt, "End");
      
      let type = "V"; 
      const trackStr = getNodeTextCI(evt, "Tracks") || getNodeTextCI(evt, "Type");
      if (trackStr.toUpperCase().includes("A")) type = "A";
      if (trackStr.toUpperCase().includes("V") && trackStr.toUpperCase().includes("A")) type = "A/V";
      
      if (!clipName && !start) continue;

      const lowerName = (clipName || "").toLowerCase();
      if (lowerName === "filler" || lowerName.includes("color bar")) continue;

      if (start && end) {
          rawEntries.push({
              tapeName: tape || "UNKNOWN_TAPE",
              sourceIn: start,
              sourceOut: end,
              avType: type,
              description: cleanFileName(clipName || "Unknown Avid Clip")
          });
      }
  }
  return rawEntries;
};

// --- Main Export ---

export const parseXML = async (content: string, frameRate: FrameRate): Promise<PullListEntry[]> => {
  return new Promise((resolve, reject) => {
    try {
      console.log("Starting Universal XML Parse...");
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(content, "text/xml");

      const parseError = xmlDoc.getElementsByTagName("parsererror");
      if (parseError.length > 0) {
        console.error("DOMParser Error:", parseError[0].textContent);
        throw new Error("Invalid XML file.");
      }

      // Sniff Structure
      const rootNode = xmlDoc.documentElement;
      console.log(`Root Tag: ${rootNode.nodeName}`);

      let rawEntries: PullListEntry[] = [];

      // Check for FCP7/Premiere style <clipitem>
      const clipitems = getNodesCI(xmlDoc, "clipitem");
      if (clipitems.length > 0) {
          rawEntries = parseFCPXML(xmlDoc, frameRate);
      } else {
          // Check for Avid List Tool style <Event>
          const events = getNodesCI(xmlDoc, "Event");
          if (events.length > 0) {
              rawEntries = parseAvidList(xmlDoc, frameRate);
          }
      }

      console.log(`Debug: Extracted ${rawEntries.length} total entries.`);

      if (rawEntries.length === 0) {
         throw new Error("No valid clips found. This file does not appear to be a supported FCP7, Premiere, or Avid XML format.");
      }

      // Apply Handles (Skip entries that already had errors)
      const entriesWithHandles = rawEntries.map(entry => {
        if (entry.description.includes("[TC ERROR]") || entry.description.includes("[NO SOURCE TC]") || entry.description.includes("[INVALID TC]")) {
            return entry;
        }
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

      // Consolidate
      const consolidated = consolidateEvents(entriesWithHandles, frameRate);
      
      resolve(consolidated);

    } catch (err: any) {
      console.error("XML Parser Exception:", err);
      reject(new Error(err.message || "Failed to parse XML."));
    }
  });
};