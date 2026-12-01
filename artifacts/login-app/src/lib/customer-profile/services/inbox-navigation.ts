import { toDashboardAbsolutePath } from "@/lib/routing";

/**
 * Keep in sync with `dashboard-route-registry` omnichannel `nestedPath`.
 * Do not import the page registry here — it lazy-loads the entire dashboard
 * graph and would drag React/DOM into api-server typechecking.
 */
const TEAM_INBOX_NESTED_PATH = "/omnichannel";

export const TEAM_INBOX_FOCUS_STORAGE_KEY = "customer-profile:inbox-focus-conversation";

type InboxFocusListener = (conversationId: string) => void;

let inboxFocusListener: InboxFocusListener | null = null;

export function subscribeTeamInboxConversationFocus(listener: InboxFocusListener): () => void {
  inboxFocusListener = listener;
  return () => {
    if (inboxFocusListener === listener) {
      inboxFocusListener = null;
    }
  };
}

export function requestTeamInboxConversationFocus(conversationId: string): boolean {
  if (!inboxFocusListener) return false;
  inboxFocusListener(conversationId);
  return true;
}

export function queueTeamInboxConversationFocus(conversationId: string): void {
  sessionStorage.setItem(TEAM_INBOX_FOCUS_STORAGE_KEY, conversationId);
}

export function consumeQueuedTeamInboxConversationFocus(): string | null {
  const conversationId = sessionStorage.getItem(TEAM_INBOX_FOCUS_STORAGE_KEY);
  if (conversationId) {
    sessionStorage.removeItem(TEAM_INBOX_FOCUS_STORAGE_KEY);
  }
  return conversationId;
}

/** Nest-relative path — only safe when already under the dashboard router root. */
export function getTeamInboxNestedPath(): string {
  return TEAM_INBOX_NESTED_PATH;
}

/**
 * Root-escaped dashboard path for Team Inbox.
 * Safe from nested routers (e.g. `/dashboard/operations/...`).
 */
export function getTeamInboxDashboardHref(): string {
  return `~${toDashboardAbsolutePath(getTeamInboxNestedPath())}`;
}
