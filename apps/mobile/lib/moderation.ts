import { authFetch } from '@/lib/api';

export type ReportTargetType = 'COMMENT' | 'POST' | 'USER' | 'JOB' | 'MESSAGE';

export const REPORT_REASONS = [
  { id: 'spam_or_scam', label: 'Spam or scam' },
  { id: 'harassment', label: 'Harassment or bullying' },
  { id: 'inappropriate', label: 'Inappropriate content' },
  { id: 'fraudulent_job', label: 'Fraudulent job or employer' },
  { id: 'other', label: 'Something else' },
] as const;

export function submitReport(input: {
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  details?: string;
}) {
  return authFetch<{ success: boolean; message: string }>('/reports', {
    method: 'POST',
    body: JSON.stringify({
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      details: input.details?.trim() || undefined,
    }),
  });
}

export function blockUser(userId: string, reason?: string) {
  return authFetch(`/network/block/${userId}`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function unblockUser(userId: string) {
  return authFetch(`/network/block/${userId}`, { method: 'DELETE' });
}

export interface BlockedUserItem {
  userId: string;
  fullName: string | null;
  avatarUrl: string | null;
  blockedAt: string;
}

export function fetchBlockedUsers() {
  return authFetch<{ items: BlockedUserItem[] }>('/network/blocks');
}
