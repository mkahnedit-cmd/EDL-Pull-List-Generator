export interface PullListEntry {
  sourceIn: string;
  sourceOut: string;
  avType: string;
  description: string;
  tapeName: string;
}

export enum FrameRate {
  FPS_23_98 = "23.98",
  FPS_29_97 = "29.97"
}

export interface ParseResult {
  entries: PullListEntry[];
}