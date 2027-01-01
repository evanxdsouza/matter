// What a build of Matter adds to this app. The community build adds nothing; another build passes its
// own `Edition` to `App`. An edition is given what's here and no more: saving still goes through the
// host, which checks access for itself (see docs/EXTENDING.md).
import { createContext, useContext, type ReactNode } from "react";
import type { Manifest } from "@matter/protocol";
import type { Revision, Session } from "@matter/runtime";
import type { Mode } from "./Tour";

export type WorkspaceTools = {
  name: string;
  head: Revision;
  session: Session | null;
  mode: Mode;
  /** The person made this app the edition's own way (`start`), and it has only just opened. */
  started: boolean;
  go: (to: Mode | ((from: Mode) => Mode)) => void;
  say: (text: string) => void;
  /** Shows a version that has been saved, without leaving the page the person is on. */
  changed: (r: Revision) => void;
  /** Shows a version that has been saved, and goes to the app. */
  saved: (r: Revision) => void;
};

/** `page` is shown while the mode is "edition". */
export type Additions = { tab?: ReactNode; tool?: ReactNode; page?: ReactNode; aside?: ReactNode };

export type HistoryTools = {
  head: Revision;
  busy: string | null;
  /** Runs a job with History's buttons held, and shows what went wrong if it throws. */
  run: (id: string, job: () => Promise<void>) => Promise<void>;
  fail: (e: unknown) => void;
  onRestored: (r: Revision) => void;
};

export type Edition = {
  /** Another way to make an app, next to the ones that are always there. */
  start?: { title: string; hint: string; icon: ReactNode; lede: string };
  /** This build's host answers `ai.generate`. Without it, blocks that ask a model aren't offered. */
  hasModel: boolean;
  useWorkspace: (tools: WorkspaceTools) => Additions;
  /** What to show under each version in History. */
  useHistory: (tools: HistoryTools) => (r: Revision) => ReactNode;
};

const nothing = () => null;
export const community: Edition = { hasModel: false, useWorkspace: () => ({}), useHistory: () => nothing };

const Current = createContext(community);
export const EditionProvider = Current.Provider;
export const useEdition = () => useContext(Current);

/** Whether a block can do its job in this build, so it's worth offering. */
export const works = (edition: Edition, m: Manifest) => edition.hasModel || !m.capabilities?.includes("ai.generate");
