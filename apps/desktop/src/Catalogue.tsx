import { useEffect, useState } from "react";
import { packageRef, type Manifest } from "@matter/protocol";
import { asBundle, readBundle, runComponentTests, type Bundle, type Revision, type TestResult } from "@matter/runtime";
import { errorText, packageHost } from "./host";
import { Brick } from "./bricks";
import { applyInstalled, manifests, packages, type InstalledPackage } from "./builtins";
import { useEdition, works } from "./edition";
import { installFor, shelf } from "./install";
import { implementations, sandbox } from "./runtime";
import { accessLines } from "./studio/draft";

// Older versions still run where an app uses them; the list names each block once.
const newest = [...new Map(manifests.map((m) => [m.id, m])).values()];

/** A file someone picked, looked over before anything is installed. */
type Looking = { bundle: Bundle; tests: TestResult[] };

export const Catalogue = ({ head, onChanged }: { head: Revision; onChanged: () => void }) => {
  const edition = useEdition();
  const [installed, setInstalled] = useState<InstalledPackage[] | null>(null);
  const [looking, setLooking] = useState<Looking | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async (said?: string | null) => {
    const list = await packageHost.list();
    const skipped = applyInstalled(list);
    setInstalled(list);
    setStatus(said ?? (skipped.length ? `Ignoring invalid packages: ${skipped.join(", ")}` : null));
    onChanged();
  };
  useEffect(() => {
    void refresh().catch((e) => setStatus(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  const run = async (job: () => Promise<string | null>) => {
    setBusy(true);
    try {
      await refresh(await job());
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const look = () =>
    run(async () => {
      setLooking(null);
      const doc = await packageHost.pickFile();
      if (doc === null) return null;
      const read = await readBundle(asBundle(doc), packages);
      if (!read.ok) throw new Error(`That file can't be installed: ${read.diagnostics.map((d) => d.message).join("; ")}`);
      // Its tests run here before it's installed, against answers written in the file itself.
      const all = new Map([...packages, ...read.packages.map((p) => [packageRef(p.manifest), p.manifest] as const)]);
      const tests: TestResult[] = [];
      for (const p of read.packages) tests.push(...(await runComponentTests(p.manifest, { packages: all, implementations, sandbox })));
      setLooking({ bundle: { format: "matter/bundle/v1", packages: read.packages }, tests });
      return null;
    });

  const inUse = (key: string) => Object.values(head.graph.instances).some((i) => i.package === key);
  const mine = (installed ?? []).filter((p) => !shelf.has(p.key));
  const remove = (key: string, title: string) => run(async () => (await packageHost.uninstall(key), `Removed ${title}.`));

  return (
    <div className="page">
      <h2>Catalogue</h2>
      <p className="muted">
        Blocks you can add to your apps. Each version is pinned and checked when it's installed. Installing one gives it no access: each app that uses it
        asks you. Code in a component runs sealed off, with no way to reach your files, the web or your data.
      </p>
      {status && <p className="message small" role="status">{status}</p>}
      <h3>Built in</h3>
      <ul className="revisions two-up">
        {newest.filter((m) => works(edition, m)).map((m) => (
          <li key={packageRef(m)}>
            <Brick of={m} />
            <div title={packageRef(m)}><strong>{m.title}</strong><p className="muted small">{m.description}</p></div>
          </li>
        ))}
      </ul>
      <h3>Available</h3>
      <ul className="revisions">
        {[...shelf].map(([key, m]) => (
          <li key={key}>
            <Brick of={m} />
            <div>
              <strong>{m.title}</strong> <span className="muted small">{key}</span>
              <p className="muted small">{m.description}</p>
              <p className="muted small">{m.capabilities?.length ? `Can ask for: ${m.capabilities.join(", ")}` : "Asks for no access"}</p>
            </div>
            {!installed ? null : installed.some((p) => p.key === key) ? (
              <button onClick={() => remove(key, m.title)} disabled={busy || inUse(key)} title={inUse(key) ? "Remove its blocks in Compose first" : undefined}>{inUse(key) ? "In use" : "Remove"}</button>
            ) : (
              <button className="primary" onClick={() => run(async () => (await installFor({ instances: { it: { package: key } } }), `Installed ${m.title}. Add it from Compose.`))} disabled={busy}>Install</button>
            )}
          </li>
        ))}
      </ul>
      <h3>Yours</h3>
      {mine.length > 0 && (
        <ul className="revisions">
          {mine.map((p) => {
            const title = packages.get(p.key)?.title ?? p.key;
            return (
              <li key={p.key}>
                <Brick of={packages.get(p.key)} />
                <div><strong>{title}</strong> <span className="muted small">{p.key}</span><p className="muted small">{p.source === "file" ? "From a file" : "Made here"} · {new Date(p.installedAt).toLocaleDateString()}</p></div>
                <button onClick={() => remove(p.key, title)} disabled={busy || inUse(p.key)}>{inUse(p.key) ? "In use" : "Remove"}</button>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <button onClick={look} disabled={busy}>Open a package file…</button>
        <p className="muted small">You'll see what's in it before anything is installed.</p>
      </div>
      {looking && <Inside looking={looking} busy={busy} onCancel={() => setLooking(null)} onInstall={() => run(async () => { const done = await packageHost.installBundle(looking.bundle, "file"); setLooking(null); return `Installed ${done.map((p) => p.key).join(", ")}.`; })} />}
    </div>
  );
};

const Inside = ({ looking, busy, onInstall, onCancel }: { looking: Looking; busy: boolean; onInstall: () => void; onCancel: () => void }) => {
  const { bundle, tests } = looking;
  const index = new Map<string, Manifest>([...packages, ...bundle.packages.map((p) => [packageRef(p.manifest), p.manifest] as const)]);
  const failed = tests.filter((t) => !t.ok);
  return (
    <section className="data-card" aria-label="What's in this file">
      <h3>What's in this file</h3>
      {bundle.packages.map(({ manifest: m, digest }) => {
        const access = accessLines(m, index);
        return (
          <div key={digest}>
            <strong>{m.title}</strong> <span className="muted small">{packageRef(m)} · {m.entry.type === "sandboxed" ? "code, sealed off" : m.entry.type === "composite" ? "made of blocks" : m.entry.type}</span>
            {m.description && <p className="small">{m.description}</p>}
            <p className="muted small">{access.length ? `An app using it will ask to: ${access.join("; ")}` : "Asks for no access."}</p>
            {m.dependencies && Object.keys(m.dependencies).length > 0 && <p className="muted small">Made with {Object.entries(m.dependencies).map(([id, v]) => `${id}@${v}`).join(", ")}</p>}
            {m.entry.type === "sandboxed" && <details><summary className="small">Its code</summary><pre className="text-code">{m.entry.source}</pre></details>}
          </div>
        );
      })}
      <p className={failed.length ? "error small" : "small"}>{tests.length === 0 ? "It comes with no tests." : failed.length ? `${failed.length} of its ${tests.length} tests failed: ${failed[0]!.name}, ${failed[0]!.problems[0]}` : `All ${tests.length} of its tests passed here.`}</p>
      <div className="actions">
        <button className="primary" onClick={onInstall} disabled={busy || failed.length > 0}>Install</button>
        <button onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </section>
  );
};
