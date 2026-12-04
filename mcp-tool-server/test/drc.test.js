import test from "node:test";
import assert from "node:assert/strict";
import { configure } from "../standalone/drc-config.js";
import { checkPage, focusSvg } from "../standalone/drc.js";

function page(cells)
{
  return '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' + cells + '</root></mxGraphModel>';
}

function vertex(id, x, y, w, h, style = "", value = "", parent = "1", geo = "")
{
  return `<mxCell id="${id}" parent="${parent}" vertex="1" style="${style}" value="${value}">` +
    `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" ${geo} as="geometry"/></mxCell>`;
}

function wire(id, points, { terminals = "", style = "", value = "", parent = "1" } = {})
{
  const point = function([x, y], role = "")
  {
    return `<mxPoint x="${x}" y="${y}" ${role}/>`;
  };
  return `<mxCell id="${id}" parent="${parent}" edge="1" ${terminals} style="edgeStyle=none;${style}" value="${value}">` +
    '<mxGeometry relative="1" as="geometry">' + point(points[0], 'as="sourcePoint"') +
    point(points.at(-1), 'as="targetPoint"') + '<Array as="points">' +
    points.slice(1, -1).map(function(p) { return point(p); }).join("") + '</Array></mxGeometry></mxCell>';
}

function check(cells, config = {}, before)
{
  return checkPage(page(cells), { index: 0, id: "p", name: "Main" }, configure(config), before && page(before));
}

function forRule(result, rule)
{
  return result.findings.filter(function(f) { return f.rule === rule; });
}

const parallelWires = wire("pc", [[60, 701], [60, 425]], { style: "strokeWidth=1.7;" }) +
  wire("feedback", [[66, 199], [66, 478]], { style: "strokeWidth=1.7;" });

test("clearance is ink to ink over the overlapping run, independent of direction or zoom", function()
{
  const [f] = forRule(check(parallelWires), "wire-clearance");
  assert.deepEqual(f, { rule: "wire-clearance", level: "warning", cells: ["pc", "feedback"],
    region: { x: 60, y: 425, w: 6, h: 53 }, basis: "model", gap: 4.3, run: 53 });
  for (const config of [{ rules: { "wire-clearance": { minGap: 4 } } },
    { rules: { "wire-clearance": { minRun: 54 } } }, { rules: { "wire-clearance": "off" } },
    { ignore: [{ rule: "wire-clearance", cells: ["feedback", "pc"], page: "p" }] }])
  {
    assert.equal(forRule(check(parallelWires, config), "wire-clearance").length, 0);
  }
  assert.equal(forRule(check(parallelWires, { rules: { "wire-clearance": "error" } }), "wire-clearance")[0].level, "error");
  assert.equal(forRule(check(parallelWires, { ignore: [{ rule: "wire-clearance", cells: ["pc"], page: "other" }] }), "wire-clearance").length, 1);
});

test("sharing a pin exempts only the common trunk before the fork", function()
{
  const source = vertex("src", 0, 0, 10, 10);
  const fixed = { terminals: 'source="src"', style: "exitX=1;exitY=0.5;exitPerimeter=0;" };
  const shared = source + wire("a", [[10, 5], [60, 5], [60, 40], [120, 40]], fixed) +
    wire("b", [[10, 5], [40, 5], [60, 5], [60, 20], [80, 20], [80, 40], [140, 40]], fixed);
  assert.deepEqual(forRule(check(shared), "shared-trace").map(function(f) { return f.region; }),
    [{ x: 80, y: 40, w: 40, h: 0 }]);
  assert.equal(forRule(check(wire("a", [[0, 0], [100, 0]]) + wire("b", [[0, 0], [50, 0]])), "shared-trace").length, 1);
  const label = vertex("bus-label", 22, 6, 14, 8, "text;fontSize=6;", "BUS");
  assert.equal(forRule(check(shared + label), "ambiguous-label").length, 0);
});

test("junctions distinguish an unconnected T, a normal crossing and a free end at a shape", function()
{
  const bus = wire("bus", [[0, 0], [120, 0]]);
  assert.equal(forRule(check(bus + wire("branch", [[60, 50], [60, 0]])), "apparent-junction").length, 1);
  assert.equal(forRule(check(bus + wire("cross", [[60, -50], [60, 50]])), "apparent-junction").length, 0);
  const box = vertex("block", 60, 10, 30, 30);
  assert.equal(forRule(check(box + wire("loose", [[0, 25], [60, 25]])), "apparent-junction")[0].attachedTo, null);
});

test("relative port inside a group and an apparent connection to its sibling", function()
{
  const cells = vertex("device", 200, 80, 60, 100, "container=1;") +
    vertex("a", 0, 0.4, 6, 8, "", "", "device", 'relative="1"') +
    vertex("b", 0, 0.44, 6, 8, "", "", "device", 'relative="1"') +
    wire("wire", [[10, 125], [200, 125]], { terminals: 'target="device"', style: "targetPort=a;entryX=0;entryY=1;entryPerimeter=0;" });
  const result = check(cells);
  const f = forRule(result, "apparent-junction").find(function(f) { return f.cells.includes("b"); });
  assert.equal(f.attachedTo, "a");
  assert.deepEqual(f.region, { x: 200, y: 128, w: 0, h: 0 });
});

test("text estimates include detached, native and child wire labels", function()
{
  const a = wire("a", [[0, 10], [100, 10]], { value: "A" });
  const b = wire("b", [[0, 20], [100, 20]]);
  const label = vertex("floating", 40, 12, 12, 6, "text;fontSize=5;", "ID");
  const child = vertex("child", 0, -8, 0, 0, "edgeLabel;fontSize=5;", "RD", "a", 'relative="1"');
  const result = check(a + b + label + child);
  const ambiguous = forRule(result, "ambiguous-label");
  assert.ok(ambiguous.some(function(f) { return f.cells[0] === "floating" && !f.owner && f.candidates.length === 2; }));
  assert.ok(ambiguous.some(function(f) { return f.cells[0] === "child" && f.owner === "a" && f.candidates[1].id === "b"; }));
  assert.ok(forRule(result, "label-clearance").some(function(f) { return f.cells.join() === "child,b"; }));
  assert.ok(result.scene.labels.some(function(l) { return l.id === "a" && l.owner.id === "a"; }));
});

test("geometry respects hidden layers, frames and obstacles, and marks arrow occlusion by drawing order", function()
{
  const before = vertex("behind", 10, 0, 80, 30);
  const background = vertex("band", 0, 0, 160, 80, "pointerEvents=0;");
  const obstacle = vertex("cover", 60, 6, 30, 20, "fillColor=#fff;");
  const edge = wire("wire", [[0, 13], [80, 13]]);
  const hidden = '<mxCell id="h" parent="0" visible="0"/>' + vertex("hidden", 65, 0, 80, 30, "", "", "h");
  const result = check(before + background + edge + obstacle + hidden);
  assert.deepEqual(forRule(result, "hidden-arrow").map(function(f) { return f.cells; }), [["wire", "cover"]]);
  assert.deepEqual(forRule(result, "wire-through-shape").map(function(f) { return f.cells[1]; }), ["behind", "cover"]);
  assert.equal(forRule(check(obstacle + edge), "hidden-arrow").length, 0);
  const overflow = check(vertex("cut", 10, 10, 6, 6, "text;overflow=hidden;", "ForwardBE"));
  assert.equal(forRule(overflow, "text-overflow")[0].basis, "estimate");
});

test("topology comparison handles ports, numeric anchor normalization, new/deleted/detached edges and hidden edges", function()
{
  const make = function(id, terminal, style = "") { return wire(id, [[0, 0], [80, 0]], { terminals: terminal, style }); };
  const source = vertex("S", 0, 0, 10, 10), target = vertex("T", 60, 0, 10, 10);
  const parts = source + target;
  const terms = 'source="S" target="T"';
  const base = parts + make("e", terms, "entryX=0.50;entryY=0;targetPort=X;");
  assert.equal(check(base.replace("0.50", ".5").replace('x="60"', 'x="90"'), {}, base).changes.length, 0);
  for (const revised of [base.replace("targetPort=X", "targetPort=Y"), base.replace("entryY=0", "entryY=1"),
    base.replace('target="T"', ""), base.replace(target, ""), parts, base + make("extra", terms), base.replace('id="e"', 'id="another"')])
  {
    assert.ok(forRule(check(revised, {}, base), "connectivity-change").length);
  }
  assert.equal(check(base.replace("targetPort=X", "targetPort=Y"), { rules: { "connectivity-change": "off" } }, base).changes.length, 1);
});

test("skipped geometry is disclosed and focus is escaped SVG in page coordinates", function()
{
  const auto = wire("auto", [[5, 5], [100, 20]], { style: "edgeStyle=orthogonalEdgeStyle;" });
  const result = check(parallelWires + auto + vertex("label", 55, 440, 30, 20, "text;", "&lt;tag&gt;"));
  assert.deepEqual(result.coverage.skippedCells, ["auto"]);
  assert.equal(result.coverage.truncated, false);
  const svg = focusSvg(result.scene, result.findings[0]);
  assert.match(svg, /viewBox="30 395 66 113"/);
  assert.match(svg, /&lt;tag&gt;/);
  assert.doesNotMatch(svg, /<tag>/);
});

test("invalid settings fail with actionable field names", function()
{
  for (const [config, field] of [[{ onSave: 1 }, /onSave/], [{ rules: { mystery: "warning" } }, /mystery/],
    [{ rules: { "wire-clearance": { minGap: -1 } } }, /minGap/], [{ rules: { "wire-clearance": "typo" } }, /level/],
    [{ rules: { "wire-clearance": { gap: 10 } } }, /gap/], [{ ignore: [{}] }, /ignore/]])
  {
    assert.throws(function() { configure(config); }, field);
  }
});
