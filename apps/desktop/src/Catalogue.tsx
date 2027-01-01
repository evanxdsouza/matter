import { useEffect, useState } from "react";
import type { Manifest } from "@matter/protocol";
import type { Revision } from "@matter/runtime";
import registry from "./registry.json";
import { errorText, packageHost } from "./host";
import { Brick } from "./bricks";
import { applyInstalled, manifests, type InstalledPackage } from "./builtins";

// Older versions still run where an app uses them; the list names each block once.
const newest = [...new Map(manifests.map((m) => [m.id, m])).values()];

const keyOf = (m: { id: string; version: string }) => `${m.id}@${m.version}`;
const short = (d: string) => d.replace("sha256:", "").slice(0, 12);

export const Catalogue = ({ head, onChanged }: { head: Revision; onChanged: () => void }) => {
  const [installed, setInstalled] = useState<InstalledPackage[] | null>(null);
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

  const inUse = (key: string) => Object.values(head.graph.instances).some((i) => i.package === key);
  const fromFile = (installed ?? []).filter((p) => !registry.packages.some((c) => keyOf(c.manifest) === p.key));

  return (
    <div className="page">
      <h2>Catalogue</h2>
      <p className="muted">
        Blocks you can add to your workspace. Each version is pinned and checked against its digest when installed. Packages never run code: they use
        blocks built into Matter or a declarative view. Installed blocks appear in Compose.
      </p>
      {status && <p className="small" role="status">{status}</p>}
      <h3>Built in</h3>
      <ul className="revisions two-up">
        {newest.map((m) => (
          <li key={keyOf(m)}>
            <Brick of={m} />
            <div title={keyOf(m)}><strong>{m.title}</strong><p className="muted small">{m.description}</p></div>
          </li>
        ))}
      </ul>
      <h3>Available</h3>
      <ul className="revisions">
        {registry.packages.map((c) => {
          const key = keyOf(c.manifest);
          const mine = installed?.find((p) => p.key === key);
          return (
            <li key={key}>
              <Brick of={c.manifest as Manifest} />
              <div>
                <strong>{c.manifest.title}</strong> <span className="muted small">{key} · {c.manifest.entry.type}</span>
                <p className="muted small">{c.manifest.description}</p>
                <p className="muted small">Needs: {c.manifest.capabilities.join(", ")} · digest {short(c.digest)}</p>
              </div>
              {!installed ? null : mine ? (
                <button onClick={() => run(async () => (await packageHost.uninstall(key), `Removed ${c.manifest.title}.`))} disabled={busy || inUse(key)} title={inUse(key) ? "Remove its blocks in Compose first" : undefined}>
                  {inUse(key) ? "In use" : "Remove"}
                </button>
              ) : (
                <button className="primary" onClick={() => run(async () => (await packageHost.install(c.manifest, c.digest), `Installed ${c.manifest.title}. Add it from Compose.`))} disabled={busy}>
                  Install
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <h3>From a file</h3>
      {fromFile.length > 0 && (
        <ul className="revisions">
          {fromFile.map((p) => (
            <li key={p.key}>
              <div><strong>{p.key}</strong><p className="muted small">digest {short(p.digest)} · installed {new Date(p.installedAt).toLocaleDateString()}</p></div>
              <button onClick={() => run(async () => (await packageHost.uninstall(p.key), `Removed ${p.key}.`))} disabled={busy || inUse(p.key)}>
                {inUse(p.key) ? "In use" : "Remove"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button onClick={() => run(async () => { const p = await packageHost.installFile(); return p && `Installed ${p.key}.`; })} disabled={busy}>
          Install from file…
        </button>
        <p className="muted small">A JSON file with a manifest and its sha256 digest. Matter refuses it if the digest doesn't match.</p>
      </div>
    </div>
  );
};
