// The shared pieces every component draws with, and the search behind ⌘K.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Chart, pointsFrom, slices, ticksFor } from "./blocks/Chart";
import { columnsOf, DataTable } from "./blocks/DataTable";
import { Markdown } from "./blocks/Markdown";
import { narrow, type Command } from "./Palette";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("a chart", () => {
  const rows = [{ city: "Oslo", n: 4 }, { city: "Rome", n: "4" }, { city: "Lima", n: NaN }, { city: "Goa", n: -2 }, null];
  it("draws the numbers, counts what isn't one, and never makes it a zero", () => {
    expect(pointsFrom(rows, "city", "n")).toEqual({ points: [{ label: "Oslo", value: 4 }, { label: "Goa", value: -2 }], skipped: 3 });
    expect(pointsFrom("nope", "city", "n")).toEqual({ points: [], skipped: 0 });
  });
  it("keeps zero on the axis and covers every value", () => {
    for (const values of [[3, 97], [-5, 12], [0], [0.001, 0.004], [1e9]]) {
      const ticks = ticksFor(values);
      expect(ticks).toContain(0);
      expect(ticks[0]!).toBeLessThanOrEqual(Math.min(0, ...values));
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(Math.max(0, ...values));
      expect(ticks.length).toBeLessThan(12);
    }
  });
  it("folds the small slices together without losing any", () => {
    const points = Array.from({ length: 12 }, (_, i) => ({ label: `p${i}`, value: i + 1 }));
    const drawn = slices(points);
    expect(drawn.length).toBeLessThanOrEqual(6);
    expect(drawn.reduce((a, p) => a + p.value, 0)).toBe(78);
  });
  it.each(["bar", "line", "pie"] as const)("has the numbers in words beside a %s", (as) => {
    const out = html(<Chart as={as} points={[{ city: "Oslo", n: 4 }, { city: "Goa", n: 2 }]} label="city" value="n" title="Sales" empty="Nothing yet." />);
    expect(out).toContain("Oslo");
    expect(out).toContain("See the numbers");
    expect(html(<Chart as={as} points={[]} label="city" value="n" title="Sales" empty="Nothing yet." />)).toContain("Nothing yet.");
  });
});

describe("a table", () => {
  it("has every column any row has, and shows a hundred rows at first", () => {
    expect(columnsOf([{ a: 1 }, { b: 2, a: 3 }, 7])).toEqual(["a", "b", "value"]);
    const out = html(<DataTable rows={Array.from({ length: 250 }, (_, i) => ({ i }))} empty="None." />);
    expect(out.match(/<tr>/g)).toHaveLength(101);
    expect(out).toContain("100 of 250 rows");
  });
  it("says so when there's nothing, or something that isn't rows", () => {
    expect(html(<DataTable rows={[]} empty="None." />)).toContain("None.");
    expect(html(<DataTable rows={{ a: 1 }} empty="None." />)).toContain("isn&#x27;t a list of rows");
  });
  it("shows a tag as text", () => expect(html(<DataTable rows={[{ a: "<img src=x>" }]} empty="" />)).not.toContain("<img"));
});

describe("a page of Markdown", () => {
  it("draws headings, lists and emphasis", () => {
    const out = html(<Markdown text={"# Hi\n\n- **one**\n- two"} empty="" />);
    expect(out).toMatch(/<h\d[^>]*>Hi/);
    expect(out).toContain("<strong>one</strong>");
    expect(out.match(/<li/g)).toHaveLength(2);
  });
  it("runs nothing it's given and follows nothing unsafe", () => {
    const out = html(<Markdown text={'<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![y](https://example.com/spy.png)'} empty="" />);
    expect(out).not.toMatch(/<script|href="javascript|<img/);
  });
});

describe("⌘K", () => {
  const all: Command[] = [
    { label: "Open Compose", group: "This app", words: "graph wires", run: () => 0 },
    { label: "Edit this app", group: "This app", run: () => 0 },
    { label: "Add Chart", group: "Add a block", quiet: true, run: () => 0 },
    { label: "Chartreuse", group: "Apps", run: () => 0 },
  ];
  const labels = (q: string) => narrow(all, q).map((c) => c.label);
  it("keeps the long lists quiet until something is typed", () => expect(labels(" ")).toEqual(["Open Compose", "Edit this app", "Chartreuse"]));
  it("puts a name's start first, and takes other words for it", () => {
    expect(labels("chart")).toEqual(["Chartreuse", "Add Chart"]);
    expect(labels("WIRES")).toEqual(["Open Compose"]);
    expect(labels("app edit")).toEqual(["Edit this app"]);
    expect(labels("zzz")).toEqual([]);
  });
});
