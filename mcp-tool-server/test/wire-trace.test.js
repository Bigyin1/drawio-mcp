import assert from "node:assert/strict";
import test from "node:test";
import { queryGraph } from "../standalone/diagram-query.js";
import { checkPage } from "../standalone/drc.js";
import { configure } from "../standalone/drc-config.js";

function box(id, x, y, parent = "blocks")
{
  return `<mxCell id="${id}" parent="${parent}" vertex="1"><mxGeometry x="${x}" y="${y}" width="20" height="20" as="geometry"/></mxCell>`;
}

function wire(id, from, to, options = {})
{
  const { parent = "wires", arrow = "block", source, target } = options;
  return `<mxCell id="${id}" parent="${parent}" edge="1" style="edgeStyle=none;endArrow=${arrow};"` +
    (source ? ` source="${source}"` : "") + (target ? ` target="${target}"` : "") + '><mxGeometry relative="1" as="geometry">' +
    `<mxPoint x="${from[0]}" y="${from[1]}" as="sourcePoint"/><mxPoint x="${to[0]}" y="${to[1]}" as="targetPoint"/>` +
    '</mxGeometry></mxCell>';
}

function model(cells)
{
  return '<mxGraphModel><root><mxCell id="0"/><mxCell id="blocks" parent="0" value="Blocks"/>' +
    '<mxCell id="wires" parent="0" value="Wires"/><mxCell id="bg" parent="0" value="Background"/>' + cells + '</root></mxGraphModel>';
}

function query(cells, options, excludedLayers)
{
  const xml = '<mxfile><diagram id="p">' + model(cells) + '</diagram></mxfile>';
  return queryGraph(xml, { mode: "neighbors", trace: "visual", id: "A", ...options }, undefined, excludedLayers);
}

function hits(cells, overrides)
{
  return checkPage(model(cells), { id: "p" }, configure(overrides)).findings.filter(function(f) { return f.rule === "apparent-junction"; });
}

const chain = box("A", 0, 0) + box("B", 80, 0) + wire("l", [21, 10], [50, 10]) + wire("r", [51, 10], [79, 10]);

test("visual neighbors traverses a unique cross-layer chain and preserves raw terminals", function()
{
  const one = query(chain, { depth: 1, direction: "out" });
  assert.deepEqual(one.edges.map(function(e) { return e.id; }), ["l"]);
  const result = query(chain, { depth: 2, direction: "out" });
  assert.deepEqual(result.nodes.map(function(n) { return n.id; }), ["A", "B"]);
  assert.deepEqual(result.edges.map(function(e) { return e.id; }), ["l", "r"]);
  assert.deepEqual(result.trace.transitions.map(function(t) { return [t.basis, t.distance]; }),
    [["inferred", 1], ["inferred", 1], ["inferred", 1]]);
  assert.equal(result.edges[0].target.cellId, null);
  assert.deepEqual(result.trace.ambiguous, []);
  assert.deepEqual(query(chain, { id: "B", depth: 2, direction: "in" }).nodes.map(function(n) { return n.id; }), ["B", "A"]);
  assert.deepEqual(query(chain, { id: "B", depth: 2, direction: "out" }).edges, []);
  assert.equal(query(chain, { id: "A", trace: "saved" }).nodes.length, 1);
});

test("wire seeds distinguish saved, inferred, and ambiguous contacts including T junctions", function()
{
  const l = wire("l", [0, 10], [40, 10]), trunk = wire("trunk", [40, -20], [40, 30]);
  const tee = query(l + trunk, { id: "l" });
  assert.ok(tee.trace.transitions.some(function(t) { return t.candidateId === "trunk" && t.candidateEnd === "segment"; }));
  assert.ok(!query(wire("l", [0, 10], [80, 10]) + trunk, { id: "l" }).trace.transitions.length);
  const many = query(l + trunk + box("b", 40, 0), { id: "l" });
  assert.equal(many.trace.transitions.length, 0);
  assert.deepEqual(many.trace.ambiguous[0].candidates.map(function(c) { return c.candidateId; }).sort(), ["b", "trunk"]);
  const bound = box("a", 0, 0) + box("b", 60, 0) + wire("e", [20,10], [60,10], { source: "a", target: "b" });
  const saved = query(bound, { id: "e", trace: "saved" });
  assert.deepEqual(saved.nodes.map(function(n) { return n.id; }), ["a", "b"]);
  assert.ok(saved.trace.transitions.every(function(t) { return t.basis === "saved"; }));
  assert.deepEqual(query(bound, { id: "e", trace: "saved", direction: "in" }).nodes.map(function(n) { return n.id; }), ["a"]);
});

test("saved neighbors follow label ports and explicit junctions within one block hop", function()
{
  const label = box("out", 10, 4, "A").replace('vertex="1"', 'vertex="1" style="text;" value="Output"');
  const joint = box("joint", 42, 0).replace('vertex="1"', 'vertex="1" style="shape=waypoint;"');
  const cells = box("A", 0, 0) + label + joint + box("B", 80, 0) +
    wire("l", [20,10], [50,10], { source: "out", target: "joint" }) +
    wire("r", [50,10], [80,10], { source: "joint", target: "B" });
  for (const trace of ["saved", "visual"])
  {
    const graph = query(cells, { trace, direction: "out" });
    assert.ok(graph.nodes.some(function(node) { return node.id === "B"; }));
    const [edge] = graph.edges;
    assert.equal(edge.source.cellId, "out");
    assert.equal(edge.source.portId, "out");
    assert.equal(edge.source.blockId, "A");
    assert.equal(graph.nodes.find(function(node) { return node.id === "out"; }).blockId, "A");
  }
});

test("opt-in candidates give the contact without binding a pointing arrow", function()
{
  const cells = box("A", 0, 0) + box("B", 80, 0) +
    wire("pointer", [20,10], [79,10], { source: "A" });
  const result = query(cells, { mode: "get", id: "pointer", includeVisualCandidates: true });
  assert.equal(result.entity.target.status, "free");
  assert.deepEqual(result.visualCandidates.matches, [{ edgeId: "pointer", end: "target", point: { x: 79, y: 10 },
    attachedTo: null, candidateId: "B", candidateKind: "block", distance: 1,
    candidatePoint: { x: 80, y: 10 }, reason: "shape-outline" }]);
  assert.equal(query(cells, { trace: "saved" }).boundaryEdges[0].target.cellId, null);
});

test("saved attachments to a wire continue through the trunk in the requested direction", function()
{
  const cells = box("A", 0, -30) + box("B", 80, 0) + box("C", -80, 0) +
    wire("branch", [20,-20], [20,10], { source: "A", target: "trunk" }) +
    wire("trunk", [-60,10], [80,10], { source: "C", target: "B" });
  const graph = query(cells, { trace: "saved", direction: "out" });
  assert.deepEqual(graph.nodes.map(function(node) { return node.id; }), ["A", "B"]);
  assert.deepEqual(graph.edges.map(function(edge) { return edge.id; }), ["branch", "trunk"]);
  assert.ok(graph.trace.transitions.every(function(step) { return step.basis === "saved"; }));
});

test("manual connectors without XML IDs can be found, queried and traced alongside saved attachments", function()
{
  const cells = box("A", 0, 0) + box("B", 80, 0) + wire("anon", [20,10], [50,10], { source: "A" }).replace(' id="anon"', '') +
    wire("R", [50,10], [80,10], { target: "B" });
  const chain = query(cells, { depth: 2, direction: "out" });
  const anonymous = chain.edges.find(function(e) { return e.syntheticId === true; });
  assert.ok(anonymous);
  assert.deepEqual(chain.trace.transitions.map(function(t) { return t.basis; }), ["saved", "inferred", "saved"]);
  const upstream = query(cells, { id: anonymous.id, trace: "saved", direction: "in" });
  assert.deepEqual(upstream.nodes.map(function(n) { return n.id; }), ["A"]);
  assert.equal(upstream.boundaryEdges[0].target.cellId, null);
});

test("directed traces order T branches along a polyline", function()
{
  const cells = wire("in", [75,-20], [75,0]) + wire("trunk", [0,0], [100,0]) +
    wire("upstream", [25,0], [25,20]) + wire("downstream", [85,0], [85,20]);
  const graph = query(cells, { id: "in", direction: "out", depth: 3 });
  assert.deepEqual(graph.boundaryEdges.map(function(e) { return e.id; }), ["in", "trunk", "downstream"]);
  const offsets = graph.trace.transitions.map(function(step) { return step.candidateOffset; });
  assert.deepEqual(offsets, [75, 85]);
});

test("visual shape contacts use the outline of ellipses and flag stencil bounds", function()
{
  const shape = box("A", 0, 0), ellipse = shape.replace('vertex="1"', 'vertex="1" style="ellipse;"');
  const corner = wire("e", [20,-20], [20,0]), side = wire("e", [40,10], [20,10]);
  assert.deepEqual(query(ellipse + corner, {}).trace.transitions, []);
  assert.equal(query(ellipse + side, {}).trace.transitions[0].candidateId, "A");
  const stencil = shape.replace('vertex="1"', 'vertex="1" style="shape=mxgraph.flowchart.document;"');
  const result = query(stencil + side, {});
  assert.deepEqual(result.trace.transitions, []);
  assert.equal(result.trace.ambiguous[0].candidates[0].geometry, "bounding-box");
});

test("symmetric inference, unknown arrows and excluded background layers", function()
{
  const three = wire("a", [-40,0], [0,0]) + wire("b", [2,0], [2,60]) + wire("c", [4,0], [60,0]);
  const ambiguous = query(three, { id: "a" });
  assert.deepEqual(ambiguous.boundaryEdges.map(function(e) { return e.id; }), ["a"]);
  assert.ok(ambiguous.trace.ambiguous.some(function(stop) { return stop.candidates.length > 1; }));
  const unoriented = chain.replaceAll("endArrow=block;", "endArrow=none;");
  const directed = query(unoriented, { direction: "out", depth: 5 });
  assert.deepEqual(directed.trace.unknownDirection, ["l"]);
  assert.deepEqual(directed.nodes.map(function(n) { return n.id; }), ["A"]);
  assert.deepEqual(query(unoriented, { depth: 2 }).trace.unknownDirection, ["l", "r"]);
  const masked = query(chain + box("art", 80, 0, "bg"), { depth: 2 }, ["Background"]);
  assert.ok(masked.nodes.some(function(n) { return n.id === "B"; }));
  assert.deepEqual(masked.trace.ambiguous, []);
});

test("manual DRC groups coincident wire ends, lowers clear joins to info and keeps competing branches visible", function()
{
  const lines = wire("a", [0,0], [40,0]) + wire("b", [40,0], [80,0]);
  const common = hits(lines, { profile: "manual" });
  assert.equal(common.length, 1);
  assert.equal(common[0].level, "info");
  assert.equal(common[0].contacts.length, 2);
  assert.equal(hits(lines, {})[0].level, "warning");
  const multi = hits(lines + wire("spur", [40,0], [40,20]), { profile: "manual" });
  assert.deepEqual(multi.map(function(f) { return f.level; }), ["warning"]);
  const second = wire("x", [120,0], [140,0]) + wire("y", [140,0], [160,0]) + wire("z", [140,0], [140,20]);
  assert.deepEqual(hits(lines + second, { profile: "manual" }).map(function(f) { return f.level; }), ["warning", "info"]);
  assert.deepEqual(hits(lines + box("art", 40, 0, "bg"), { profile: "manual", excludeLayers: ["bg"] }), common);
  assert.deepEqual(hits(lines + box("art", 40, 0, "bg"), { profile: "manual", excludeLayers: ["Background"] }), common);
  assert.throws(function() { configure({ profile: "typo" }); }, /profile/);
  assert.throws(function() { configure({ excludeLayers: [123] }); }, /excludeLayers/);
});
