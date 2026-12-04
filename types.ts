export interface PullListEntry {
  sourceIn: string;
  sourceOut: string;
  avType: string;
  description: string;
  tapeName: string;
}

export interface ParseResult {
  entries: PullListEntry[];
  warnings: string[];
  motionEdits: string[];
}
