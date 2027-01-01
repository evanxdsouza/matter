// A component kept as readable files: component.json, with {"$file": "main.js"} where its code goes.
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Manifest } from "@matter/protocol";

export const loadComponent = (dir: string): Manifest => {
  const root = resolve(dir);
  return JSON.parse(readFileSync(resolve(root, "component.json"), "utf8"), (_key, value: unknown) => {
    if (typeof value !== "object" || value === null || !("$file" in value) || typeof value.$file !== "string") return value;
    const file = resolve(root, value.$file);
    if (!file.startsWith(root + sep)) throw new Error(`${value.$file} is outside ${dir}`);
    return readFileSync(file, "utf8");
  }) as Manifest; // whoever loads it validates it
};
