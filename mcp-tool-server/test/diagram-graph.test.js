import test from "node:test";
import assert from "node:assert/strict";
import { describeGraph } from "../standalone/diagram-graph.js";
import { queryGraph } from "../standalone/diagram-query.js";

const page = `<mxGraphModel pageWidth="827" pageHeight="1169" pageScale="2" backgroundPage="second" background="#ffffff">
<root>
  <mxCell id="0"/>
  <mxCell id="data" parent="0" value="Data"/>
  <mxCell id="hidden" parent="0" value="Design notes" visible="0"/>
  <mxCell id="group" vertex="1" parent="data" style="swimlane;" value="Group">
    <mxGeometry x="-20" y="100" width="300" height="180" as="geometry"/>
  </mxCell>
  <UserObject id="a" label="&lt;b&gt;АЛУ&lt;/b&gt;&lt;br/&gt;A &amp;rarr; B" link="data:page/id,second">
    <mxCell vertex="1" parent="group" style="html=1;fillColor=#dae8fc;strokeColor=inherit;fontColor=#17365d;gradientColor=#ffffff;">
      <mxGeometry x="30" y="15" width="80" height="40" as="geometry"/>
    </mxCell>
  </UserObject>
  <mxCell id="port" parent="a" vertex="1" value="out">
    <mxGeometry relative="1" x="1" y="0.5" width="4" height="4" as="geometry">
      <mxPoint x="-2" y="-2" as="offset"/>
    </mxGeometry>
  </mxCell>
  <mxCell id="b" vertex="1" parent="hidden" value="Storage">
    <mxGeometry x="200" y="110" width="40" height="40" as="geometry"/>
  </mxCell>
  <mxCell id="wire" edge="1" parent="group" source="a" target="b" value="Data bus"
    style="edgeStyle=none;sourcePort=port;exitX=0.5;exitY=0.5;exitPerimeter=0;entryX=0;entryY=0.5;entryPerimeter=0;strokeColor=#008844;labelBackgroundColor=none;">
    <mxGeometry x="0" y="5" relative="1" as="geometry">
      <Array as="points"><mxPoint x="150" y="35"/><mxPoint x="220" y="35"/></Array>
    </mxGeometry>
  </mxCell>
  <mxCell id="other" edge="1" parent="data" source="port" target="b" style="edgeStyle=orthogonalEdgeStyle;">
    <mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="160" y="180"/></Array></mxGeometry>
  </mxCell>
  <mxCell id="note" vertex="1" parent="hidden" style="text;fontColor=#cc2222;labelBorderColor=#000000;" value="Review">
    <mxGeometry x="250" y="110" width="120" height="20" as="geometry"/>
  </mxCell>
  <mxCell id="wire-label" vertex="1" parent="wire" style="edgeLabel;" value="32-bit">
    <mxGeometry relative="1" x="0" y="12" as="geometry"/>
  </mxCell>
</root></mxGraphModel>`;

const xml = '<mxfile><diagram id="first" name="Main &amp; debug" group="Specs">' + page +
  '</diagram><diagram id="second" name="Overview"/></mxfile>';

test("graph keeps layers, groups, cross-layer edges, labels and page identity", function()
{
  const result = describeGraph(xml);
  assert.equal(result.coordinateSpace, "page");
  assert.deepEqual(result.pages.map(function(p) { return p.id; }), ["first", "second"]);
  assert.deepEqual(result.pages[1].nodes, []);
  const [main] = result.pages;
  assert.equal(main.name, "Main & debug");
  assert.equal(main.group, "Specs");
  assert.equal(main.backgroundPageId, "second");
  assert.equal(main.backgroundColor, "#ffffff");
  assert.deepEqual(main.size, { width: 827, height: 1169, scale: 2 });
  assert.deepEqual(main.layers, [{ id: "data", name: "Data", visible: true }, { id: "hidden", name: "Design notes", visible: false }]);
  assert.deepEqual(main.nodes.map(function(node) { return [node.id, node.kind, node.layerId, node.visible]; }),
    [["group", "group", "data", true], ["a", "block", "data", true], ["port", "port", "data", true], ["b", "block", "hidden", false]]);
  assert.deepEqual(main.nodes[1].bounds, { x: 10, y: 115, width: 80, height: 40 });
  assert.equal(main.nodes[1].label, "АЛУ\nA → B");
  assert.equal(main.nodes[1].link, "data:page/id,second");
  assert.deepEqual(main.nodes[1].colors, { fill: "#dae8fc", stroke: "inherit", text: "#17365d", gradient: "#ffffff" });
  assert.deepEqual(main.nodes[2].bounds, { x: 88, y: 133, width: 4, height: 4 });
  assert.equal(main.nodes[2].colors, undefined);
  assert.deepEqual(main.labels[0].bounds, { x: 250, y: 110, width: 120, height: 20 });
  assert.deepEqual(main.labels[0].colors, { text: "#cc2222", labelBorder: "#000000" });
  assert.equal(main.labels[1].ownerId, "wire");
  assert.deepEqual(main.labels[1].position, { x: 147.5, y: 123 });
  assert.deepEqual(describeGraph(xml, "Main & debug").pages, [main]);
  assert.deepEqual(describeGraph(xml, "second").pages, [result.pages[1]]);
  assert.throws(function() { describeGraph(xml, "absent"); }, /No page/);
});

test("paths distinguish authored geometry from routes the editor calculates", function()
{
  const [wire, auto] = describeGraph(xml, "0").pages[0].edges;
  assert.equal(wire.source.cellId, "a");
  assert.equal(wire.source.portId, "port");
  assert.equal(wire.source.blockId, "a");
  assert.deepEqual(wire.source.point, { x: 90, y: 135 });
  assert.equal(wire.target.cellId, "b");
  assert.deepEqual(wire.colors, { stroke: "#008844", labelBackground: "none" });
  assert.deepEqual(wire.path, { basis: "model", points: [{ x: 90, y: 135 }, { x: 200, y: 135 }, { x: 200, y: 130 }],
    waypoints: [{ x: 130, y: 135 }, { x: 200, y: 135 }] }, "explicit points preserve every bend");
  assert.equal(auto.source.cellId, "port");
  assert.equal(auto.source.blockId, "a");
  assert.equal(auto.path.basis, "editor");
  assert.equal(auto.path.points, undefined);
  assert.deepEqual(auto.path.waypoints, [{ x: 160, y: 180 }]);
});

test("transformed and disconnected elements retain model metadata", function()
{
  const changed = xml.replace('style="swimlane;"', 'style="swimlane;rotation=90;"')
    .replace('id="note" vertex="1" parent="hidden"', 'id="note" vertex="1" parent="missing"');
  const [main] = describeGraph(changed).pages;
  assert.equal(main.nodes[0].rotation, 90);
  assert.deepEqual(main.nodes[0].bounds, { x: 40, y: 40, width: 180, height: 300 });
  assert.equal(main.nodes[2].boundsBasis, "model");
  assert.deepEqual(main.nodes[2].bounds, { x: 88, y: 133, width: 4, height: 4 });
  assert.equal(main.edges[0].path.basis, "model");
  assert.equal(main.labels[0].boundsBasis, "unresolved");
  assert.equal(main.labels[0].geometry.x, 250);
  assert.ok(!main.overlapCoverage.skippedCells.includes("port"));
});

function box(id, parent, x, y, width, height, style = "")
{
  return `<mxCell id="${id}" parent="${parent}" vertex="1" style="${style}"><mxGeometry x="${x}" y="${y}" width="${width}" height="${height}" as="geometry"/></mxCell>`;
}

function model(cells)
{
  return `<mxGraphModel><root><mxCell id="0"/><mxCell id="back" parent="0"/><mxCell id="front" parent="0"/>${cells}</root></mxGraphModel>`;
}

function graphOf(cells)
{
  return describeGraph('<mxfile><diagram id="p">' + model(cells) + '</diagram></mxfile>').pages[0];
}

test("overlaps follow layer and group paint order even when XML or x order differs", function()
{
  const graph = graphOf(
    '<mxCell id="hidden" parent="0" visible="0"/>' +
    box("top", "front", 5, 15, 25, 30, "fillColor=#ff0000;opacity=80;fillOpacity=50;") +
    box("base", "back", 20, 10, 40, 40) +
    box("hidden-shape", "hidden", 20, 10, 40, 40) +
    box("touching", "back", 60, 10, 40, 40) +
    box("group", "back", 200, 200, 100, 100, "group;") +
    box("child-back", "group", 10, 10, 30, 30) +
    box("child-front", "group", 25, 10, 30, 30) +
    box("group-cover", "back", 210, 220, 30, 10) +
    box("label", "front", 20, 10, 40, 40, "text;")
  );
  const byId = new Map(graph.nodes.map(function(node) { return [node.id, node]; }));
  assert.ok(byId.get("top").zOrder > byId.get("base").zOrder);
  assert.ok(byId.get("group-cover").zOrder > byId.get("child-front").zOrder);
  assert.deepEqual(graph.overlapCoverage, { skippedCells: [], truncated: false });
  assert.deepEqual(graph.overlaps.map(function(hit) { return [hit.topId, hit.bottomId]; }),
    [["top", "base"], ["group-cover", "child-back"], ["child-front", "child-back"], ["group-cover", "child-front"]]);
  assert.deepEqual(graph.overlaps[0], {
    topId: "top", bottomId: "base", region: { x: 20, y: 15, width: 10, height: 30 },
    bottomFraction: 0.1875, topFillOpacity: 0.4,
  });
  assert.deepEqual(graph.overlaps[2].region, { x: 225, y: 210, width: 15, height: 30 });
});

test("rotated bounds and unfilled outlines are reported as geometric overlaps", function()
{
  const graph = graphOf(box("base", "back", 0, 0, 100, 100) +
    box("outline", "front", 100, 20, 20, 80, "rotation=90;fillColor=none;strokeColor=#000000;"));
  const [hit] = graph.overlaps;
  assert.equal(hit.topId, "outline");
  assert.equal(hit.topFillOpacity, 0);
  for (const [key, expected] of Object.entries({ x: 70, y: 50, width: 30, height: 20 }))
  {
    assert.ok(Math.abs(hit.region[key] - expected) < 1e-8);
  }
  assert.ok(Math.abs(hit.bottomFraction - 0.06) < 1e-8);
});

test("overlaps are page-local and reports disclose truncation for dense pages", function()
{
  const sparse = model(box("same-id", "back", 0, 0, 10, 10));
  const dense = model(Array.from({ length: 46 }, function(_, i)
  {
    return box("shape-" + i, "back", 0, 0, 10, 10);
  }).join(""));
  const pages = describeGraph('<mxfile><diagram id="a">' + sparse + '</diagram>' +
    '<diagram id="b">' + dense + '</diagram><diagram id="c">' + sparse + '</diagram></mxfile>').pages;
  assert.deepEqual(pages.map(function(p) { return p.overlaps.length; }), [0, 1000, 0]);
  assert.deepEqual(pages.map(function(p) { return p.overlapCoverage.truncated; }), [false, true, false]);
});

test("query search returns paginated page-local IDs and get returns the full record", function()
{
  const first = { index: 0, id: "first", name: "Main & debug" };
  const second = { index: 1, id: "second", name: "Overview" };
  const duplicate = xml.replace('<diagram id="second" name="Overview"/>',
    '<diagram id="second" name="Overview">' + page + '</diagram>');

  const found = queryGraph(duplicate, { mode: "search", text: " алУ   a ", limit: 1 });
  assert.deepEqual(found, { matches: [{ page: first, id: "a", kind: "block", label: "АЛУ\nA → B" }], nextOffset: 1 });
  assert.deepEqual(queryGraph(duplicate, { mode: "search", text: "АЛУ", offset: found.nextOffset }),
    { matches: [{ page: second, id: "a", kind: "block", label: "АЛУ\nA → B" }], nextOffset: null });
  assert.deepEqual(queryGraph(duplicate, { mode: "search", page: "Main & debug", text: "design NOTES" }),
    { matches: [{ page: first, id: "hidden", kind: "layer", label: "Design notes" }], nextOffset: null });
  assert.deepEqual(queryGraph(xml, { mode: "search", text: "absent" }), { matches: [], nextOffset: null });

  assert.throws(function() { queryGraph(duplicate, { mode: "get", id: "a" }); }, /multiple pages.*first.*second/);
  const graph = describeGraph(xml, "0").pages[0];
  for (const [kind, entity] of [["block", graph.nodes[1]], ["group", graph.nodes[0]], ["port", graph.nodes[2]],
    ["layer", graph.layers[1]], ["edge", graph.edges[0]], ["label", graph.labels[1]]])
  {
    assert.deepEqual(queryGraph(duplicate, { mode: "get", page: "first", id: entity.id }),
      { coordinateSpace: "page", page: first, kind, entity });
  }
});

function ids(records)
{
  return records.map(function(record) { return record.id; }).sort();
}

test("neighbors follows saved directions and port aliases without treating crossings as junctions", function()
{
  const diagram = xml.replace("</root>", [
    '<mxCell id="side-port" vertex="1" parent="a"><mxGeometry relative="1" as="geometry"/></mxCell>',
    box("c", "data", 10, 10, 10, 10),
    box("d", "data", 10, 10, 10, 10),
    '<mxCell id="tail" edge="1" parent="hidden" source="b" target="c"/>',
    '<mxCell id="cycle" edge="1" parent="group" source="c" target="b"/>',
    '<mxCell id="branch" edge="1" parent="data" source="side-port" target="d"/>',
    '<mxCell id="dangling" edge="1" parent="hidden" source="b"/>',
    '</root>',
  ].join(""));
  const outgoing = queryGraph(diagram, { mode: "neighbors", id: "a", direction: "out" });
  assert.deepEqual(ids(outgoing.edges), ["branch", "other", "wire"]);
  assert.deepEqual(ids(outgoing.nodes), ["a", "b", "d", "port", "side-port"]);
  assert.deepEqual(ids(outgoing.labels), ["wire-label"]);
  assert.equal(outgoing.layers.find(function(layer) { return layer.id === "hidden"; }).visible, false);
  assert.deepEqual(outgoing.boundaryEdges, []);
  assert.equal(outgoing.truncated, false);
  assert.equal(outgoing.overlaps, undefined);

  const port = queryGraph(diagram, { mode: "neighbors", id: "port", depth: 5 });
  assert.deepEqual(ids(port.nodes), ["a", "b", "c", "port"]);
  assert.deepEqual(ids(port.edges), ["cycle", "other", "tail", "wire"]);
  assert.deepEqual(ids(port.boundaryEdges), ["dangling"]);
  assert.deepEqual(queryGraph(diagram, { mode: "neighbors", id: "port", direction: "in" }).edges, []);

  const incoming = queryGraph(diagram, { mode: "neighbors", id: "c", direction: "in", depth: 2 });
  assert.deepEqual(ids(incoming.edges), ["cycle", "other", "tail", "wire"]);
  assert.deepEqual(ids(incoming.nodes), ["a", "b", "c", "port"]);
});

test("contents keeps hidden hierarchy and classifies wires by their saved endpoints", function()
{
  const diagram = xml.replace('id="group" vertex="1"', 'id="group" collapsed="1" vertex="1"').replace("</root>", [
    box("nested", "group", 120, 10, 50, 50, "group;"),
    box("child", "nested", 10, 10, 20, 20),
    '<mxCell id="internal" edge="1" parent="hidden" source="port" target="child"/>',
    '<mxCell id="free" edge="1" parent="nested"/>',
    '</root>',
  ].join(""));
  const contents = queryGraph(diagram, { mode: "contents", id: "group" });
  assert.deepEqual(ids(contents.nodes), ["a", "child", "group", "nested", "port"]);
  assert.deepEqual(ids(contents.edges), ["free", "internal"]);
  assert.deepEqual(ids(contents.boundaryEdges), ["other", "wire"]);
  assert.deepEqual(ids(contents.labels), ["wire-label"]);
  assert.equal(contents.nodes[0].collapsed, true);
  assert.equal(contents.nodes.find(function(node) { return node.id === "child"; }).visible, false);
  assert.equal(contents.truncated, false);

  const hidden = queryGraph(diagram, { mode: "contents", id: "hidden" });
  assert.deepEqual(ids(hidden.nodes), ["b"]);
  assert.deepEqual(ids(hidden.labels), ["note", "wire-label"]);
  assert.deepEqual(ids(hidden.boundaryEdges), ["other", "wire"]);
  assert.equal(hidden.nodes[0].visible, false);
});

test("queries reject invalid modes, arguments, or entity kinds", function()
{
  for (const [options, error] of [
    [{}, /mode must be/],
    [{ mode: "search", text: " " }, /non-empty text/],
    [{ mode: "search", text: "A", limit: 101 }, /limit/],
    [{ mode: "search", text: "A", offset: -1 }, /offset/],
    [{ mode: "get", page: "wrong", id: "a" }, /No page/],
    [{ mode: "get", page: "", id: "a" }, /non-empty string/],
    [{ mode: "get", id: "A" }, /No entity/],
    [{ mode: "get" }, /exact entity ID/],
    [{ mode: "neighbors", id: "a", depth: 6 }, /depth/],
    [{ mode: "neighbors", id: "a", direction: "input" }, /direction/],
    [{ mode: "neighbors", id: "a", includeVisualCandidates: "yes" }, /includeVisualCandidates/],
    [{ mode: "neighbors", id: "note" }, /block, group or port/],
    [{ mode: "contents", id: "a" }, /group or layer/],
  ])
  {
    assert.throws(function() { queryGraph(xml, options); }, error);
  }
});

test("visual candidates expose loose ends at a block or wire and preserve the saved graph", function()
{
  const cells = box("a", "back", 0, 10, 30, 30) + box("b", "back", 60, 10, 40, 30) +
    '<mxCell id="port" parent="b" vertex="1"><mxGeometry relative="1" x="0" y="0.5" width="4" height="4" as="geometry"/></mxCell>' +
    box("locked", "back", 59, 10, 30, 30).replace('vertex="1"', 'vertex="1" connectable="0"') +
    box("hidden", "front", 59, 10, 30, 30).replace('vertex="1"', 'vertex="1" visible="0"') +
    '<mxCell id="loose" edge="1" parent="back" source="a" style="edgeStyle=orthogonalEdgeStyle;exitX=1;exitY=0.5;exitPerimeter=0;">' +
    '<mxGeometry relative="1" as="geometry"><mxPoint x="59" y="25" as="targetPoint"/></mxGeometry></mxCell>' +
    [59, 45].map(function(x)
    {
      return '<mxCell id="wire-' + x + '" edge="1" parent="back" style="edgeStyle=none;">' +
        '<mxGeometry relative="1" as="geometry"><mxPoint x="' + x + '" y="-50" as="sourcePoint"/>' +
        '<mxPoint x="' + x + '" y="100" as="targetPoint"/></mxGeometry></mxCell>';
    }).join("");
  const diagram = '<mxfile><diagram id="p">' + model(cells) + '</diagram></mxfile>';
  const args = { mode: "neighbors", id: "b", direction: "in" };
  const plain = queryGraph(diagram, args);
  assert.equal(plain.visualCandidates, undefined);
  assert.deepEqual(plain.edges, []);
  const { visualCandidates, ...graph } = queryGraph(diagram, { ...args, includeVisualCandidates: true });
  assert.deepEqual(graph, plain);
  assert.equal(visualCandidates.tolerance, 2);
  assert.equal(visualCandidates.truncated, false);
  assert.deepEqual(visualCandidates.matches.map(function(match)
  {
    const { candidateId, candidateKind, distance, edgeId, end, attachedTo, point } = match;
    assert.deepEqual({ edgeId, end, attachedTo, point }, {
      edgeId: "loose", end: "target", attachedTo: null, point: { x: 59, y: 25 },
    });
    return [candidateId, candidateKind, distance];
  }), [["wire-59", "edge", 0], ["b", "block", 1], ["port", "port", 1]]);
  assert.deepEqual(queryGraph(diagram, { ...args, direction: "out", includeVisualCandidates: true }).visualCandidates.matches, []);
  assert.deepEqual(queryGraph(diagram, { ...args, includeVisualCandidates: true }, 0.5).visualCandidates.matches, []);

  const outgoing = queryGraph(diagram, { ...args, id: "a", direction: "out", includeVisualCandidates: true });
  assert.deepEqual(ids(outgoing.boundaryEdges), ["loose"]);
  assert.deepEqual(ids(outgoing.nodes), ["a"]);
  assert.deepEqual(outgoing.visualCandidates.matches, visualCandidates.matches);
});

test("visual candidates show an alternate port without replacing the saved attachment", function()
{
  const diagram = xml.replace("</root>", '<mxCell id="alternate" parent="a" vertex="1">' +
    '<mxGeometry relative="1" x="1" y="0.5" width="4" height="4" as="geometry"/></mxCell></root>');
  const result = queryGraph(diagram, { mode: "neighbors", id: "a", direction: "out", includeVisualCandidates: true });
  const candidate = result.visualCandidates.matches.find(function(match)
  {
    return match.edgeId === "wire" && match.candidateId === "alternate";
  });
  assert.deepEqual(candidate, { edgeId: "wire", end: "source", point: { x: 90, y: 135 }, attachedTo: "port",
    candidateId: "alternate", candidateKind: "port", distance: 0 });
  assert.equal(result.edges.find(function(edge) { return edge.id === "wire"; }).source.portId, "port");
  assert.ok(result.visualCandidates.unresolvedEndpoints > 0);
});

test("visual candidate limits keep the closest matches", function()
{
  const cells = box("a", "back", 0, 10, 30, 30) +
    '<mxCell id="loose" edge="1" parent="back" source="a" style="edgeStyle=none;">' +
    '<mxGeometry relative="1" as="geometry"><mxPoint x="60" y="25" as="targetPoint"/></mxGeometry></mxCell>' +
    Array.from({ length: 205 }, function(_, i)
    {
      return box("b" + i, "back", i === 204 ? 60 : 62, 10, 30, 30);
    }).join("");
  const diagram = '<mxfile><diagram id="p">' + model(cells) + '</diagram></mxfile>';
  const graph = queryGraph(diagram, { mode: "neighbors", id: "a", includeVisualCandidates: true });
  assert.equal(graph.truncated, false);
  assert.equal(graph.visualCandidates.truncated, true);
  assert.equal(graph.visualCandidates.matches.length, 100);
  assert.equal(graph.visualCandidates.matches[0].candidateId, "b204");
});

test("subgraphs disclose limits on entities and on combined internal and boundary edges", function()
{
  const nodes = Array.from({ length: 102 }, function(_, i)
  {
    return box("n" + i, "back", 0, i * 10, 10, 10);
  }).join("");
  const wires = Array.from({ length: 201 }, function(_, i)
  {
    return '<mxCell id="e' + i + '" edge="1" parent="back" source="n0"' +
      (i % 2 === 0 ? ' target="n101"' : "") + '/>';
  }).join("");
  const diagram = '<mxfile><diagram id="p">' + model(nodes + wires) + '</diagram></mxfile>';
  const group = queryGraph(diagram, { mode: "contents", id: "back" });
  assert.equal(group.nodes.length + group.layers.length + group.labels.length, 100);
  assert.equal(group.edges.length, 200);
  assert.equal(group.truncated, true);
  const neighbors = queryGraph(diagram, { mode: "neighbors", id: "n0" });
  assert.equal(neighbors.edges.length, 100);
  assert.equal(neighbors.boundaryEdges.length, 100);
  assert.equal(neighbors.truncated, true);
});
