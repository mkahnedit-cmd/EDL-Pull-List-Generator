import { FrameRate } from '../types';

const getFPS = (rate: FrameRate): number => {
  return rate === FrameRate.FPS_23_98 ? 24 : 30;
};

// Regex for HH:MM:SS:FF or HH;MM;SS;FF
const TC_REGEX = /^(\d{1,2})[:;](\d{2})[:;](\d{2})[:;](\d{2,3})$/;

export const isDropFrame = (tc: string, rate: FrameRate): boolean => {
  if (!tc) return false;
  // If user selected 23.98, assume NDF.
  if (rate === FrameRate.FPS_23_98) return false;
  // If 29.97, check separator; typically ';' indicates Drop Frame in CMX3600
  return tc.indexOf(';') > -1;
};

export const timecodeToFrames = (tc: string, rate: FrameRate): number => {
  if (!tc || typeof tc !== 'string') {
    throw new Error("Invalid timecode: empty or not a string");
  }
  
  const match = tc.match(TC_REGEX);
  if (!match) {
     throw new Error(`Invalid timecode format: "${tc}"`);
  }

  const fps = getFPS(rate);
  const drop = isDropFrame(tc, rate);
  
  // parts are already captured in match [full, hh, mm, ss, ff]
  const hh = parseInt(match[1], 10);
  const mm = parseInt(match[2], 10);
  const ss = parseInt(match[3], 10);
  const ff = parseInt(match[4], 10);

  let totalFrames = ((hh * 60 + mm) * 60 + ss) * fps + ff;

  if (drop) {
    const totalMinutes = hh * 60 + mm;
    // Drop 2 frames every minute, except every 10th minute
    const drops = 2 * (totalMinutes - Math.floor(totalMinutes / 10));
    totalFrames -= drops;
  }
  return totalFrames;
};

export const framesToTimecode = (frames: number, rate: FrameRate, useDrop: boolean): string => {
  // Safety check for NaN
  if (typeof frames !== 'number' || isNaN(frames)) {
    return "00:00:00:00";
  }

  const fps = getFPS(rate);
  
  // Calculate frames per 24 hours to handle wrapping
  let framesPerDay = fps * 60 * 60 * 24;
  if (useDrop) {
    const totalMinutesInDay = 24 * 60;
    const dropsInDay = 2 * (totalMinutesInDay - Math.floor(totalMinutesInDay / 10));
    framesPerDay -= dropsInDay;
  }

  // Handle wrapping (modulo)
  // Ensure positive result for negative inputs
  let f = ((frames % framesPerDay) + framesPerDay) % framesPerDay;

  if (useDrop) {
    // Convert absolute frames back to DF timecode
    // Algorithm from SMPTE standard approximation
    const D = Math.floor(f / 17982);
    const M = f % 17982;
    f +=  18 * D + 2 * Math.floor((M - 2) / 1798);
  }

  const ff = f % fps;
  const sTotal = Math.floor(f / fps);
  const ss = sTotal % 60;
  const mTotal = Math.floor(sTotal / 60);
  const mm = mTotal % 60;
  const hh = Math.floor(mTotal / 60);

  const pad = (n: number) => n.toString().padStart(2, '0');
  const sep = useDrop ? ';' : ':';
  
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}${sep}${pad(ff)}`;
};

export const applyHandle = (tc: string, rate: FrameRate, seconds: number): string => {
  try {
    const fps = getFPS(rate);
    const framesToAdd = seconds * fps; 
    
    const currentFrames = timecodeToFrames(tc, rate);
    const useDrop = isDropFrame(tc, rate);
    
    return framesToTimecode(currentFrames + framesToAdd, rate, useDrop);
  } catch (e) {
    // If input TC is invalid, return default safe TC to prevent crash
    return "00:00:00:00";
  }
};