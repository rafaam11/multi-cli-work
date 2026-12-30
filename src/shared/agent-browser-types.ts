/** The browser a session drives (see `main/browser/agent-browser.ts`), as the window sees it. */

export interface AgentBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentBrowserPageState {
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Why the agent asked the user to look at the page; null once they have opened it. */
  showReason: string | null;
}

/** A session wants to open a host the user has not allowed yet. */
export interface AgentBrowserApproval {
  id: string;
  sessionId: string;
  site: string;
}

/** `allow` saves the host in settings; `once` allows it until the session's browser closes. */
export type AgentBrowserApprovalAnswer = "allow" | "once" | "deny";

export interface AgentBrowserState {
  pages: AgentBrowserPageState[];
  approvals: AgentBrowserApproval[];
}
