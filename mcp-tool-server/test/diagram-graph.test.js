import test from "node:test";
import assert from "node:assert/strict";
import { describeGraph } from "../standalone/diagram-graph.js";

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
  assert.equal(main.nodes[2].boundsBasis, "untransformed");
  assert.equal(main.edges[0].path.basis, "unresolved");
  assert.equal(main.labels[0].boundsBasis, "unresolved");
  assert.equal(main.labels[0].geometry.x, 250);
});
