/** Ask Penge sign-out guard that outlives a remount of the route tree.
 *
 * A language switch remounts every route (ADR-0069), which would otherwise
 * reset the Ask page's guard: a failed sign-out must keep asking paused until
 * sign-out succeeds, and a sign-out still in flight must not be forgotten.
 * The provider sits above the router; without it each page keeps its own.
 */

import { createContext, useContext, useState } from "react";

export type SignOutGuard = {
  /** Resolves to whether sign-out succeeded; null when none is in flight. */
  pending: Promise<boolean> | null;
  failed: boolean;
};

function newGuard(): SignOutGuard {
  return { pending: null, failed: false };
}

const SignOutGuardContext = createContext<SignOutGuard | null>(null);

export function AskSignOutGuardProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [guard] = useState(newGuard);
  return <SignOutGuardContext.Provider value={guard}>{children}</SignOutGuardContext.Provider>;
}

export function useSignOutGuard(): SignOutGuard {
  const shared = useContext(SignOutGuardContext);
  const [local] = useState(newGuard);
  return shared ?? local;
}
