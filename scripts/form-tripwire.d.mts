// Types for form-tripwire.mjs (ADR 0028).
export const FORM_HOSTS: string[];
export function isFormHost(host: string | null | undefined): boolean;
export function takeFormHits(): string[];
