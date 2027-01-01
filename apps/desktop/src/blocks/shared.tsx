import { Component, createContext, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Manifest, PackageIndex } from "@matter/protocol";
import type { PortState, Session } from "@matter/runtime";
import { packages } from "../builtins";
import { errorText, scopedHost, type ScopedHost, type StoredRecord } from "../host";

/** Where views find packages and their way to the host. A trial run swaps in its own of both. */
export const Ground = createContext<{ packages: PackageIndex; hostFor: (appId: string, instanceId: string) => ScopedHost }>({ packages, hostFor: scopedHost });

export type BlockProps = {
  instanceId: string;
  title: string;
  /** The block's package, for views that draw several packages or versions. */
  manifest?: Manifest;
  config: Record<string, unknown>;
  session: Session;
  host: ScopedHost;
};

export const collectionOf = (config: Record<string, unknown>) => {
  const id = config.collectionId;
  if (typeof id !== "string") throw new Error("block is missing its collectionId");
  return id;
};

export const useRecords = <T,>(host: ScopedHost, collectionId: string) => {
  const [records, setRecords] = useState<StoredRecord<T>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setRecords(await host.list<T>(collectionId));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [host, collectionId]);
  useEffect(() => void reload(), [reload]);
  return { records, error, setError, reload };
};

// Runs a write, then reloads; a failure shows in the block instead of vanishing.
export const useWrite = (reload: () => Promise<void>, setError: (e: string | null) => void) =>
  useCallback(
    async (write: () => Promise<unknown>) => {
      try {
        await write();
        await reload();
      } catch (e) {
        setError(errorText(e));
      }
    },
    [reload, setError],
  );

export type ShownRecord<T> = { id: string; version: number; values: T };

/**
 * The records the session loaded for this block (what it shows and what its outputs carry), so a
 * view never reads on its own. Writes announce a change, and the session reloads.
 */
export const useShownRecords = <T,>(session: Session, instanceId: string) => {
  useBlock(session, instanceId);
  const [error, setError] = useState<string | null>(null);
  const s = session.shown(instanceId);
  const records = s.status === "ready" ? ((s.value as { records: ShownRecord<T>[] }).records) : s.status === "unset" ? [] : null;
  return { records, error: error ?? (s.status === "failed" ? s.error : null), setError, reload: async () => undefined };
};

/** Re-renders when anything about this block changes in the session; returns how often it has. */
export const useBlock = (session: Session, instanceId: string) => {
  const [seen] = useState(() => ({ n: 0 }));
  return useSyncExternalStore(
    useCallback((done: () => void) => {
      const stop = session.watch(instanceId, () => (seen.n++, done()));
      // A reply can land between the first render and this subscribe; bumping makes React look again.
      seen.n++;
      return stop;
    }, [session, instanceId, seen]),
    () => seen.n,
  );
};

/** The value on one of this block's inputs once it's ready. The session has already checked it against the port's contract. */
export const useInput = <T,>(session: Session, instanceId: string, port: string): T | undefined => {
  useBlock(session, instanceId);
  const s: PortState = session.input(instanceId, port);
  return s.status === "ready" ? (s.value as T) : undefined;
};

export const Panel = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => (
  <section className="panel" aria-label={title}>
    <header className="panel-head">
      <h2>{title}</h2>
      {actions}
    </header>
    <div className="panel-body">{children}</div>
  </section>
);

export const ErrorLine = ({ error, onDismiss }: { error: string | null; onDismiss: () => void }) =>
  error ? (
    <p className="error" role="alert">
      {error} <button className="link" onClick={onDismiss}>Dismiss</button>
    </p>
  ) : null;

// A crashed block becomes a fallback card; its data and the rest of the app stay put (section 13).
export class BlockBoundary extends Component<{ title: string; children: ReactNode }, { crashed: string | null }> {
  state = { crashed: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { crashed: errorText(e) };
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <Panel title={this.props.title}>
        <div className="empty">
          <p>This block stopped working. Your data is safe.</p>
          <p className="muted">{this.state.crashed}</p>
          <button onClick={() => this.setState({ crashed: null })}>Try again</button>
        </div>
      </Panel>
    );
  }
}
