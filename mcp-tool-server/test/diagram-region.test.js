import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeGraph } from "../standalone/diagram-graph.js";
import { queryGraph } from "../standalone/diagram-query.js";
import { savedSvgViewport } from "../standalone/diagram-region.js";
import { describe } from "../standalone/files.js";

function document(cells)
{
  return '<mxfile><diagram id="a" name="Main"><mxGraphModel><root><mxCell id="0"/>' + cells + '</root></mxGraphModel></diagram></mxfile>';
}

function vertex(id, parent, x, y, w, h, style = "", value = "")
{
  return '<mxCell id="' + id + '" vertex="1" parent="' + parent + '" style="' + style + '" value="' + value + '">' +
    '<mxGeometry as="geometry" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"/></mxCell>';
}

const layers = '<mxCell id="blocks" parent="0" value="Blocks"/><mxCell id="overlay" parent="0" value="Annotations"/>';

test("page bounds accumulate layer translations, keep local geometry and follow mxGraph relative vertex rotation", function()
{
  const xml = document('<mxCell id="layer" parent="0"><mxGeometry x="-100" y="50" as="geometry"/></mxCell>' +
    vertex("group", "layer", 10, 20, 80, 20, "group;rotation=90;") +
    vertex("absolute", "group", -4, 35, 10, 10) +
    '<mxCell id="port" parent="group" vertex="1"><mxGeometry x="1" y="0.5" width="4" height="4" relative="1" as="geometry">' +
      '<mxPoint x="-2" y="-2" as="offset"/></mxGeometry></mxCell>' +
    '<mxCell id="wire" edge="1" parent="layer"><mxGeometry relative="1" as="geometry">' +
      '<mxPoint x="-10" y="-50" as="sourcePoint"/><mxPoint x="100" y="50" as="targetPoint"/></mxGeometry></mxCell>');
  const page = describeGraph(xml).pages[0];
  const [group, absolute, port] = page.nodes;
  assert.deepEqual(group.unrotatedBounds, { x: -90, y: 70, width: 80, height: 20 });
  assert.deepEqual(group.bounds, { x: -60, y: 40, width: 20, height: 80 });
  assert.deepEqual(absolute.bounds, { x: -94, y: 105, width: 10, height: 10 });
  assert.equal(absolute.localGeometry.x, -4);
  assert.deepEqual(port.bounds, { x: -52, y: 118, width: 4, height: 4 });
  assert.deepEqual(port.localGeometry.offset, { x: -2, y: -2 });
  assert.deepEqual(page.edges[0].path.points, [{ x: -110, y: 0 }, { x: 0, y: 100 }]);
  assert.deepEqual(page.contentBounds, { x: -110, y: 0, width: 110, height: 122 });
});

test("region uses segment intersection, includes off-region ancestors as context and discloses unknown routes", function()
{
  const xml = document(layers + vertex("group", "blocks", 0, 0, 30, 30, "group;") +
    vertex("outside", "group", 55, 55, 12, 12) + vertex("hidden", "overlay", 53, 54, 6, 8).replace('vertex="1"', 'visible="0" vertex="1"') +
    '<mxCell id="crossing" edge="1" parent="overlay"><mxGeometry as="geometry">' +
    '<mxPoint as="sourcePoint"/><mxPoint x="100" y="100" as="targetPoint"/></mxGeometry></mxCell>' +
    '<mxCell id="unknown" edge="1" parent="overlay" source="missing"/>');
  const region = { x: 55, y: 55, width: 5, height: 4, space: "page" };
  const page = describeGraph(xml, "0", { region, visible: true }).pages[0];
  assert.deepEqual(page.nodes.map(function(n) { return n.id; }), ["outside"]);
  assert.deepEqual(page.edges.map(function(e) { return e.id; }), ["crossing"]);
  assert.deepEqual(page.context.map(function(n) { return n.id; }), ["group"]);
  assert.equal(page.regionCoverage.unresolved.edges, 1);
  assert.equal(describeGraph(xml, "0", { region: { ...region, x: 75 } }).pages[0].edges.length, 0);
  const hidden = describeGraph(xml, "0", { region, layers: ["Annotations"], visible: false }).pages[0];
  assert.deepEqual(hidden.nodes.map(function(n) { return n.id; }), ["hidden"]);
  assert.throws(function() { describeGraph(xml, "0", { region: { ...region, width: 0 } }); }, /positive/);
});

test("absolute text offsets and relative label frames use their displayed page positions", function()
{
  const xml = document(layers + '<mxCell id="wire" edge="1" parent="blocks"><mxGeometry as="geometry">' +
    '<mxPoint as="sourcePoint" x="30" y="30"/><mxPoint as="targetPoint" x="130" y="30"/></mxGeometry></mxCell>' +
    '<mxCell id="relative" parent="wire" vertex="1" value="bits" style="edgeLabel;">' +
    '<mxGeometry relative="1" x="0" y="5" width="30" height="10" as="geometry"><mxPoint as="offset" x="-4" y="6"/></mxGeometry></mxCell>' +
    '<mxCell id="absolute" parent="wire" vertex="1" value="above" style="edgeLabel;">' +
    '<mxGeometry x="-10" y="20" width="20" height="14" as="geometry"><mxPoint as="offset" x="40" y="-2"/></mxGeometry></mxCell>' +
    '<mxCell id="annotation" parent="overlay" vertex="1" value="free" style="text;">' +
    '<mxGeometry x="-5" y="-15" width="30" height="14" as="geometry"><mxPoint as="offset" x="7" y="8"/></mxGeometry></mxCell>');
  const [relative, absolute, annotation] = describeGraph(xml).pages[0].labels;
  assert.deepEqual(relative.bounds, { x: 76, y: 31, width: 30, height: 10 });
  assert.equal(relative.boundsBasis, "estimate");
  assert.deepEqual(absolute.bounds, { x: 30, y: 18, width: 20, height: 14 });
  assert.deepEqual(annotation.bounds, { x: 2, y: -7, width: 30, height: 14 });
});

test("anonymous wire IDs are deterministic, avoid saved IDs and dangling references and support exact lookup", function()
{
  const xml = document(layers + vertex("@anonymous:1", "blocks", 0, 0, 10, 10) +
    '<mxCell edge="1" parent="overlay"><mxGeometry as="geometry"><mxPoint as="sourcePoint"/><mxPoint as="targetPoint" x="30"/></mxGeometry></mxCell>' +
    '<mxCell id="broken" edge="1" parent="overlay" source="@anonymous:2"/>');
  const [wire, broken] = describeGraph(xml).pages[0].edges;
  assert.equal(wire.id, "@anonymous:3");
  assert.equal(wire.syntheticId, true);
  assert.equal(wire.source.status, "free");
  assert.equal(wire.path.basis, "model");
  assert.deepEqual(queryGraph(xml, { mode: "get", id: wire.id }).entity, wire);
  assert.equal(broken.source.status, "missing");
  assert.equal(broken.path.reason, "missing-source-reference");
});

test("search identifies named blocks, saved child labels and geometric candidates across layers", function()
{
  const xml = document(layers + vertex("frame", "blocks", 0, 0, 300, 200) +
    vertex("decoder", "blocks", 20, 20, 100, 40) + vertex("copy", "blocks", 20, 20, 100, 40) +
    vertex("overlay-label", "overlay", 40, 25, 30, 12, "text;", "Decode stage") +
    vertex("nested", "decoder", 15, 5, 50, 20, "text;", "Instruction select") +
    '<UserObject id="named" name="L1 instruction cache"><mxCell vertex="1" parent="blocks"><mxGeometry as="geometry"/></mxCell></UserObject>');
  const search = function(options) { return queryGraph(xml, { mode: "search", ...options }).matches; };
  assert.deepEqual(search({ text: "DECODE stage", kind: "block", layer: "Blocks" }).map(function(m)
  {
    return [m.id, m.matchBasis, m.matchedLabelId];
  }), [["decoder", "geometry", "overlay-label"], ["copy", "geometry", "overlay-label"]]);
  assert.deepEqual(search({ text: "instruction select" }).map(function(m) { return [m.id, m.matchBasis ?? m.ownerId]; }),
    [["decoder", "parent"], ["nested", "decoder"]]);
  assert.equal(search({ text: "L1 instruction", kind: "block" })[0].id, "named");
  assert.equal(search({ id: "decoder", kind: "block" })[0].id, "decoder");
  assert.equal(search({ id: "decoder", layer: "overlay" }).length, 0);
  assert.equal(search({ kind: "block" }).length, 4);
});

test("SVG viewport and cropped image metadata map image regions to the exact source snapshot and page", function(t)
{
  const xml = document(layers + vertex("box", "blocks", -40, 70, 30, 20) + vertex("far", "blocks", 100, 80, 13, 12));
  const svg = '<svg width="200" height="100" viewBox="0 0 100 50" content="' +
    xml.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + '">' +
    '<g transform="translate(0.5 0.5)"><g data-cell-id="box"><rect x="4" y="6" width="30" height="20"/></g>' +
    '<g data-cell-id="far"><rect x="144" y="16" width="13" height="12"/></g></g></svg>';
  const dir = mkdtempSync(join(tmpdir(), "drawio-region-"));
  t.after(function() { rmSync(dir, { recursive: true, force: true }); });
  const path = join(dir, "page.drawio.svg");
  writeFileSync(path, svg);
  const original = describe(path);
  assert.equal(original.snapshotId, createHash("sha256").update(svg).digest("hex"));
  assert.deepEqual(original.imageViewport.pageToImage, { scaleX: 2, scaleY: 2, offsetX: 89, offsetY: -127 });
  const region = { x: 15, y: 20, width: 10, height: 5, space: "image" };
  const [selected] = describe(path, undefined, { region }).pages;
  assert.deepEqual(selected.nodes.map(function(n) { return n.id; }), ["box"]);
  assert.deepEqual(selected.region, { x: -37, y: 73.5, width: 5, height: 2.5, space: "page" });
  const imageMetadata = { snapshotId: original.snapshotId, page: original.imageViewport.page,
    pageToImage: { scaleX: 5, scaleY: 5, offsetX: 200, offsetY: -350 } };
  assert.deepEqual(describe(path, "a", { region, imageMetadata }).pages[0].region,
    { x: -37, y: 74, width: 2, height: 1, space: "page" });
  assert.throws(function() { describe(path, "a", { region, imageMetadata: { ...imageMetadata, page: { index: 1, id: "b" } } }); }, /selected diagram page/);
  assert.equal(savedSvgViewport(svg, [...original.pages, ...original.pages]), null, "same IDs on multiple pages are ambiguous");
  assert.equal(savedSvgViewport(svg.replace('x="144"', 'x="44"'), original.pages), null, "inconsistent anchors invalidate an inferred mapping");
  writeFileSync(path, svg + "\n");
  assert.throws(function() { describe(path, undefined, { region, imageMetadata }); }, /different file snapshot/);
});
