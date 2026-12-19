export const fmtInt = (n: number | null | undefined) =>
  n == null ? '–' : Math.round(n).toLocaleString('en-IN');
export const fmtCrore = (inr: number | null | undefined) =>
  inr == null ? '–' : `₹${(inr / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} cr`;
export const aoiLabel = (aoiId: string) =>
  aoiId.replace(/^[A-Z]{2}_/, '').replace(/_(sand|coal|iron)$/, '').replace(/_/g, ' ');

export type StatusKey = 'review' | 'pending' | 'issued';
export const statusKey = (s: string): StatusKey =>
  s.includes('notice issued') ? 'issued' : s.startsWith('verified') ? 'pending' : 'review';
export const STATUS_COLOR: Record<StatusKey, string> = { review: '#f59e0b', pending: '#dc2626', issued: '#16a34a' };
