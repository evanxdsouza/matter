// One icon set: 16px, one stroke weight, drawn on a 24 grid.
const PATHS = {
  workspace: "M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  compose: "M3 9h18v11H3zM6 9V5h4v4M14 9V5h4v4",
  history: "M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3 9M3 4v5h5M12 7.5V12l3 2",
  catalogue: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4.3 7.6L12 12l7.7-4.4M12 12v9",
  export: "M12 15V3M7.5 7.5L12 3l4.5 4.5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  backup: "M3 4h18v4H3zM5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4",
  back: "M19 12H5M11 6l-6 6 6 6",
  rename: "M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19zM14 7l3 3",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  tutorial: "M5 21V4M5 5h13l-3 4 3 4H5",
  close: "M6 6l12 12M18 6L6 18",
  previous: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  key: "M14.5 9.5L21 3M18 6l2.5 2.5M15.5 8.5l2 2M15 14.5a5 5 0 1 1-10 0 5 5 0 0 1 10 0z",
  plus: "M12 5v14M5 12h14",
  copy: "M8 8h12v12H8zM4 16V4h12",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  grip: "M9 5v.01M9 12v.01M9 19v.01M15 5v.01M15 12v.01M15 19v.01",
  search: "M20 20l-4.5-4.5M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z",
  check: "M5 12.5l4.5 4.5L19 7.5",
};

export const Glyph = ({ d }: { d: string }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden><path d={d} /></svg>;
export const Icon = ({ name }: { name: keyof typeof PATHS }) => <Glyph d={PATHS[name]} />;
