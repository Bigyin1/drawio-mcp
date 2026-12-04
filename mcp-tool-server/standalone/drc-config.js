import { readFileSync } from "node:fs";

const filename = ".drawio-drc.yaml";
export const DEFAULT_JUNCTION_TOLERANCE = 2;
const thresholds =
{
  "wire-clearance": { minGap: 8, minRun: 24 },
  "shared-trace": { minRun: 24 },
  "label-clearance": { minGap: 3 },
  "ambiguous-label": { radius: 14, maxDifference: 3 },
  "apparent-junction": { tolerance: DEFAULT_JUNCTION_TOLERANCE },
  "wire-through-shape": {},
  "hidden-arrow": {},
  "text-overflow": {},
  "connectivity-change": {},
};

function mapping(value, keys, location)
{
  if (value == null || typeof value !== "object" || Array.isArray(value))
  {
    throw new Error(location + " must be a mapping");
  }
  for (const key of Object.keys(value))
  {
    if (!keys.includes(key)) throw new Error("Unknown key " + location + "." + key);
  }
  return value;
}

export function configure(input = {}, onSave = false)
{
  mapping(input, ["onSave", "rules", "ignore", "profile", "excludeLayers"], "config");
  const { profile = "strict", excludeLayers = [] } = input;
  if (!["strict", "manual"].includes(profile)) throw new Error('profile must be "strict" or "manual"');
  if (!Array.isArray(excludeLayers) || !excludeLayers.every(function(id) { return typeof id === "string" && id.trim(); }))
  {
    throw new Error("excludeLayers must be a list of layer IDs or names");
  }
  if (Object.hasOwn(input, "onSave") && typeof input.onSave !== "boolean")
  {
    throw new Error("onSave must be a boolean");
  }
  const names = Object.keys(thresholds);
  const levels = ["off", "info", "warning", "error"];
  const rules = {};
  const overrides = mapping(input.rules === undefined ? {} : input.rules, names, "rules");
  for (const [name, defaults] of Object.entries(thresholds))
  {
    let entry = Object.hasOwn(overrides, name) ? overrides[name] : {};
    if (typeof entry === "string") entry = { level: entry };
    mapping(entry, ["level", ...Object.keys(defaults)], name);
    const rule = { level: "warning", ...defaults, ...entry };
    if (!levels.includes(rule.level)) throw new Error("Invalid level for " + name);
    for (const key of Object.keys(defaults))
    {
      if (!Number.isFinite(rule[key]) || rule[key] < 0) throw new Error(name + "." + key + " must be a nonnegative number");
    }
    rules[name] = rule;
  }
  const ignore = input.ignore === undefined ? [] : input.ignore;
  if (!Array.isArray(ignore)) throw new Error("ignore must be a list");
  for (const entry of ignore)
  {
    mapping(entry, ["rule", "cells", "page"], "ignore");
    if (!names.includes(entry.rule) || !Array.isArray(entry.cells) || !entry.cells.length ||
        !entry.cells.every(function(id) { return typeof id === "string" && id.length > 0; }) ||
        (entry.page !== undefined && typeof entry.page !== "string"))
    {
      throw new Error("Each ignore entry needs a rule, cell IDs as strings and optionally a page ID");
    }
  }
  return { onSave: input.onSave ?? onSave, rules, ignore, profile, excludeLayers };
}

export function workspaceConfig()
{
  let yaml;
  try { yaml = readFileSync(filename, "utf8"); }
  catch (error)
  {
    if (error.code === "ENOENT") return configure();
    throw error;
  }
  try { return configure(Bun.YAML.parse(yaml) ?? {}, true); }
  catch (error) { throw new Error(filename + ": " + error.message); }
}
