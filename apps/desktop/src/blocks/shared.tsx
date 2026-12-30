import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import type { Bus } from "@matter/runtime";
import { errorText, type ScopedHost, type StoredRecord } from "../host";

export type BlockProps = {
  instanceId: string;
  title: string;
  config: Record<string, unknown>;
  bus: Bus;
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

export const usePort = <T,>(bus: Bus, instanceId: string, port: string): T | undefined => {
  const [value, setValue] = useState<T>();
  // shortcut: port values are trusted because only first-party blocks emit in v1; validate against the schema once third-party blocks can.
  useEffect(() => bus.subscribe(instanceId, port, (v) => setValue(v as T)), [bus, instanceId, port]);
  return value;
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
