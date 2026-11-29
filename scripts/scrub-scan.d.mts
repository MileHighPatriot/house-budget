export interface ScrubTerms { amounts: number[]; names: string[]; people: string[]; words: string[]; fixed: string[] }
export interface ScrubHit { line: number; kind: 'amount' | 'name' | 'person' | 'merchant' | 'fixed' | 'digits'; term: string }
export function isRound(cents: number): boolean;
export function amountForms(cents: number): string[];
export function buildTerms(backup: unknown): ScrubTerms;
export function scanText(text: string, terms: ScrubTerms, allowDigits?: string[]): ScrubHit[];
export function scanFolder(folder: string, terms: ScrubTerms, allowDigits?: string[], digitFiles?: string[]): { files: number; hits: (ScrubHit & { file: string })[] };
