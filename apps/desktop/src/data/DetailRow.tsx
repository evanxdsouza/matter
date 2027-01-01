// One thing to write down about each entry: what it's called and what kind of answer it takes.
import { Icon } from "../icons";
import { ANSWERS, type Detail } from "../simple";

type Props = { detail: Detail; nth: number; onChange: (d: Detail) => void; onRemove?: () => void; removable?: boolean };

export const DetailRow = ({ detail: d, nth, onChange, onRemove, removable = true }: Props) => {
  const called = d.label || `detail ${nth}`;
  return (
    <li>
      <input aria-label={`Detail ${nth}`} value={d.label} maxLength={60} placeholder={nth === 1 ? "Its name or title" : "Another detail"} onChange={(e) => onChange({ ...d, label: e.target.value })} />
      <select aria-label={`Kind of answer for ${called}`} value={d.kind} onChange={(e) => onChange({ ...d, kind: e.target.value as Detail["kind"] })}>
        {Object.entries(ANSWERS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </select>
      {onRemove && <button type="button" className="icon-button" aria-label={`Remove ${called}`} title="Remove" disabled={!removable} onClick={onRemove}><Icon name="close" /></button>}
      {d.kind === "choice" && <input className="choices-box" aria-label={`Choices for ${called}`} value={d.choices} placeholder="The choices, with commas: Idea, Writing, Done" onChange={(e) => onChange({ ...d, choices: e.target.value })} />}
    </li>
  );
};

export const blankDetail: Detail = { label: "", kind: "text", choices: "" };

export const DetailsList = ({ details, max, onChange }: { details: Detail[]; max: number; onChange: (ds: Detail[]) => void }) => (
  <fieldset className="details-box">
    <legend>For each one, I want to write down</legend>
    <ul className="details-list">
      {details.map((d, i) => (
        <DetailRow key={i} detail={d} nth={i + 1} removable={details.length > 1} onChange={(next) => onChange(details.map((x, j) => (j === i ? next : x)))} onRemove={() => onChange(details.filter((_, j) => j !== i))} />
      ))}
    </ul>
    {details.length < max && <button type="button" onClick={() => onChange([...details, blankDetail])}>Add a detail</button>}
  </fieldset>
);
