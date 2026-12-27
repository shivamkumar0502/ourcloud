export type Cue = { start: number; end: number; text: string };
export function readSubtitles(text: string): Cue[];
export function writeVtt(cues: Cue[]): string;
