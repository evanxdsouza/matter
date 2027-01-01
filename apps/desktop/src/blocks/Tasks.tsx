import { useState } from "react";
import type { Task } from "../builtins";
import { cellText } from "../data/fields";
import { collectionOf, ErrorLine, Panel, useShownRecords, useWrite, type BlockProps } from "./shared";

const isOverdue = (t: Task) => t.status !== "done" && !!t.dueAt && t.dueAt < new Date().toISOString().slice(0, 10);

export const Tasks = ({ instanceId, title, config, session, host }: BlockProps) => {
  const collectionId = collectionOf(config);
  const { records, error, setError, reload } = useShownRecords<Task>(session, instanceId);
  const write = useWrite(reload, setError);
  const [draft, setDraft] = useState("");
  const [due, setDue] = useState("");

  const add = async () => {
    const name = draft.trim();
    if (!name) return;
    await write(() => host.create<Task>(collectionId, "matter.task@1", { title: name, status: "todo", dueAt: due || null }));
    setDraft("");
    setDue("");
  };

  return (
    <Panel title={title}>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      <form
        className="task-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input aria-label="New task" placeholder="Add a task…" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <input aria-label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <button className="primary" type="submit" disabled={!draft.trim()}>Add</button>
      </form>
      {records === null ? (
        <p className="muted">Loading…</p>
      ) : records.length === 0 ? (
        <p className="empty muted">Nothing to do yet.</p>
      ) : (
        <ul className="tasks">
          {records.map((t) => (
            <li key={t.id} className={t.values.status === "done" ? "done" : ""}>
              <label>
                <input
                  type="checkbox"
                  checked={t.values.status === "done"}
                  onChange={(e) => write(() => host.update(collectionId, t, { ...t.values, status: e.target.checked ? "done" : "todo" }))}
                />
                <span>{t.values.title}</span>
              </label>
              {t.values.dueAt && <span className={isOverdue(t.values) ? "due overdue" : "due"}>{cellText(t.values.dueAt)}</span>}
              <button className="link" onClick={() => write(() => host.remove(collectionId, t))} aria-label={`Delete ${t.values.title}`}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};
