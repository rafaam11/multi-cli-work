/** The browser a session drives (see `main/browser/agent-browser.ts`), as the window sees it. */

export interface AgentBrowserPageState {
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  /** The session's Chrome window is in front of the user (not off-screen, not minimised). */
  visible: boolean;
  /** Why the agent asked the user to look at the page; null once they have brought the window out. */
  showReason: string | null;
  /** The page stopped on Google's sign-in screen. Only the user can get past it, from the sign-in window. */
  needsGoogleSignIn: boolean;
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
  /** The sign-in window is open. Sessions cannot browse until the user closes it. */
  loginOpen: boolean;
  /** The browser sessions use. Null: none was found. */
  browser: "chrome" | "edge" | null;
}
