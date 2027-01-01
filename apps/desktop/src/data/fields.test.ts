import { describe, expect, it } from "vitest";
import { checkSchemaDefinition, validateRecord } from "@matter/protocol";
import { buildSchema, cellText, dateText, draftsOf, emptyField, fieldLabel, nextMinor, parseInput, type FieldDraft } from "./fields";

const f = (over: Partial<FieldDraft>): FieldDraft => ({ ...emptyField(), ...over });
const meta = { id: "student.assignment", version: "1.0.0", title: "Assignment", description: "" };

describe("schema editor drafts", () => {
  const fields = [
    f({ name: "title", required: true }),
    f({ name: "deadline", kind: "date" }),
    f({ name: "completed", kind: "boolean", required: true, defaultValue: "false" }),
    f({ name: "weight", kind: "number", min: "0", max: "1" }),
    f({ name: "kind", kind: "choice", choices: "exam, essay" }),
    f({ name: "tags", kind: "tags", max: "5" }),
  ];
  const doc = buildSchema(meta, fields);

  it("builds a schema the protocol accepts, with no JSON typed by anyone", () => {
    expect(checkSchemaDefinition(doc)).toEqual([]);
    expect(doc.definition.properties!.completed!.default).toBe(false);
    expect(doc.definition.required).toEqual(["title", "completed"]);
  });

  it("form text becomes values the schema accepts, and blanks stay valid", () => {
    const n = doc.definition.properties!;
    const values = {
      title: parseInput(n.title!, "Essay"),
      deadline: parseInput(n.deadline!, ""),
      completed: parseInput(n.completed!, true),
      weight: parseInput(n.weight!, "0.4"),
      kind: parseInput(n.kind!, ""),
      tags: parseInput(n.tags!, "a, b"),
    };
    expect(values).toEqual({ title: "Essay", deadline: null, completed: true, weight: 0.4, kind: null, tags: ["a", "b"] });
    expect(validateRecord(doc, values)).toEqual([]);
    expect(validateRecord(doc, { ...values, weight: parseInput(n.weight!, "lots") })[0]!.path).toBe("/weight");
  });

  it("round-trips through the editor, and nested schemas fall back to JSON", () => {
    expect(draftsOf(doc)?.map((d) => [d.name, d.kind])).toEqual(fields.map((d) => [d.name, d.kind]));
    const nested = { ...doc, definition: { ...doc.definition, properties: { a: { type: "object" as const, properties: {} } } } };
    expect(draftsOf(nested)).toBeUndefined();
  });

  it("proposes the next minor version", () => expect(nextMinor("1.4.2")).toBe("1.5.0"));
});

describe("showing values to a person", () => {
  it("writes real dates out and leaves things that only look like dates alone", () => {
    expect(cellText("2027-01-15")).toBe(dateText("2027-01-15"));
    expect(cellText("2027-01-15")).toContain("2027");
    expect(cellText("2027-01-15")).not.toBe("2027-01-15");
    expect(cellText("2027-13-45")).toBe("2027-13-45");
    expect(cellText("2027-01-15 draft")).toBe("2027-01-15 draft");
  });

  it("says yes and no, and shows nothing for nothing", () => {
    expect([true, false, null, undefined, 0].map(cellText)).toEqual(["Yes", "No", "", "", "0"]);
  });

  it("turns field names into words", () => {
    expect(["lastContacted", "due_at", "title"].map(fieldLabel)).toEqual(["Last contacted", "Due at", "Title"]);
  });
});
