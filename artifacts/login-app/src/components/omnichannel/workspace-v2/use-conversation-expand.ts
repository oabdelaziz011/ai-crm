import { useCallback, useEffect, useRef, useState } from "react";
import {
  INBOX_PANEL_DEFAULT,
  INBOX_WIDTH_STORAGE_KEY,
} from "@/components/omnichannel/workspace-v2/use-inbox-panel-width";

export const CONVERSATION_EXPANDED_STORAGE_KEY = "desk.conversation.expanded";

function loadExpanded(): boolean {
  // The inbox list is the way back to WhatsApp, Messenger, and Instagram threads.
  // A previously expanded conversation must not hide that list on the next visit.
  try {
    localStorage.removeItem(CONVERSATION_EXPANDED_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  return false;
}

function persistExpanded(_expanded: boolean): void {
  try {
    localStorage.removeItem(CONVERSATION_EXPANDED_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function loadInboxWidth(): number {
  try {
    const raw = localStorage.getItem(INBOX_WIDTH_STORAGE_KEY);
    if (!raw) return INBOX_PANEL_DEFAULT;
    const parsed = Number.parseInt(raw, 10);
    return Number.isNaN(parsed) ? INBOX_PANEL_DEFAULT : parsed;
  } catch {
    return INBOX_PANEL_DEFAULT;
  }
}

/**
 * Expand conversation inside the workspace (not browser fullscreen).
 * Updates CSS vars / data attrs on the workspace body — no list/message re-render.
 */
export function useConversationExpand(getBody: () => HTMLElement | null) {
  const expandedRef = useRef(loadExpanded());
  const [expanded, setExpanded] = useState(expandedRef.current);

  const applyExpandedLayout = useCallback(
    (next: boolean) => {
      const body = getBody();
      if (!body) return;

      if (next) {
        body.setAttribute("data-conversation-expanded", "true");
        // True workspace fullscreen: conversation owns the full body width.
        body.style.setProperty("--ws-list-width", "0px");
      } else {
        body.removeAttribute("data-conversation-expanded");
        const restored =
          window.innerWidth >= 1400 ? loadInboxWidth() : INBOX_PANEL_DEFAULT;
        body.style.setProperty("--ws-list-width", `${restored}px`);
      }
    },
    [getBody],
  );

  useEffect(() => {
    applyExpandedLayout(expandedRef.current);
  }, [applyExpandedLayout]);

  useEffect(() => {
    const onResize = () => {
      if (expandedRef.current) applyExpandedLayout(true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyExpandedLayout]);

  const setConversationExpanded = useCallback(
    (next: boolean) => {
      expandedRef.current = next;
      persistExpanded(next);
      applyExpandedLayout(next);
      setExpanded(next);
    },
    [applyExpandedLayout],
  );

  const toggleConversationExpanded = useCallback(() => {
    const next = !expandedRef.current;
    setConversationExpanded(next);
    return next;
  }, [setConversationExpanded]);

  return {
    conversationExpanded: expanded,
    setConversationExpanded,
    toggleConversationExpanded,
    isConversationExpanded: () => expandedRef.current,
  };
}
