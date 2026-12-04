import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRaw } from "pako";
import { escapeXml } from "../../shared/semantic/xml-writer.js";
import { describe, editEdge, getPage } from "../standalone/files.js";

const page = `<mxGraphModel><root><mxCell id="0"/><mxCell id="layer" parent="0"/>
  <mxCell id="group" vertex="1" parent="layer" style="group">
    <mxGeometry x="-50" y="20" width="300" height="100" as="geometry"/>
  </mxCell>
  <mxCell id="block" vertex="1" parent="group" style="rotation=90;">
    <mxGeometry x="20" y="10" width="40" height="20" as="geometry"/>
  </mxCell>
  <UserObject id="wire" label="signal $&amp;">
    <mxCell edge='1' parent="group" style=";edgeStyle=orthogonalEdgeStyle;endArrow=block;exitX=1;exitY=0.5;">
      <mxGeometry relative="1" x="0.4" y="-2" as="geometry"><mxPoint x="10" y="20" as="sourcePoint"/>
        <mxPoint x="110" y="40" as="targetPoint"/><mxPoint x="3" y="1" as="offset"/>
      </mxGeometry>
    </mxCell>
  </UserObject>
</root></mxGraphModel>`;

function fixture(t, name, bytes)
{
  const dir = mkdtempSync(join(tmpdir(), "drawio-edit-edge-"));
  const cwd = process.cwd();
  process.chdir(dir);
  t.after(function()
  {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

test("one edge edit uses page coordinates, preserves the wrapper and permits a free end", async function(t)
{
  const compressed = Buffer.from(deflateRaw(encodeURIComponent(page))).toString("base64");
  const other = '<diagram id="other" name="Other">' + compressed + '</diagram>';
  const xml = '<mxfile><diagram id="main" name="Main">' + compressed + '</diagram>' + other + '</mxfile>';
  const path = fixture(t, "diagram.drawio", xml);
  const change = { edgeId: "wire", page: "main", preserveConnections: true, waypoints: [{ x: 40, y: 45 }],
    source: { point: { x: -40, y: 45 } } };
  const { result } = await editEdge(path, change);
  assert.equal(result.applied, false);
  assert.equal(result.connectivityChanged, false);
  assert.equal(result.after.source.status, "free");
  assert.deepEqual(result.after.source.point, { x: -40, y: 45 });
  assert.deepEqual(result.after.waypoints, [{ x: 40, y: 45 }]);
  assert.equal(readFileSync(path, "utf8"), xml);

  await editEdge(path, { ...change, snapshotId: result.snapshotId, apply: true });
  const updated = getPage(path, "main").xml;
  assert.match(updated, /<UserObject id="wire" label="signal \$&amp;">/);
  assert.ok(updated.includes('<mxPoint x="3" y="1" as="offset"/>'));
  assert.ok(updated.includes('<mxPoint x="90" y="25"/>'));
  assert.ok(updated.includes('style=";edgeStyle=orthogonalEdgeStyle;'));
  assert.ok(readFileSync(path, "utf8").includes(other));
  await assert.rejects(editEdge(path, { ...change, snapshotId: result.snapshotId, apply: true }), /changed since the preview/);
});

test("creating a named port on a rotated block binds only the selected end", async function(t)
{
  const path = fixture(t, "diagram.xml", page);
  const options = { edgeId: "wire",
    source: { cellId: "block", createPort: { id: "output", name: '$&"out', point: { x: -20, y: 43 } } } };
  await assert.rejects(editEdge(path, { ...options, preserveConnections: true, apply: true }), /changes a saved terminal/);
  assert.equal(readFileSync(path, "utf8"), page);
  assert.equal((await editEdge(path, { ...options, apply: true })).result.createdPorts[0].id, "output");
  const [graph] = describe(path).pages;
  const port = graph.nodes.find(function(node) { return node.id === "output"; });
  assert.equal(port.blockId, "block");
  assert.equal(port.name, '$&"out');
  assert.deepEqual(port.bounds, { x: -20, y: 43, width: 0, height: 0 });
  assert.equal(graph.edges[0].source.portId, "output");
  assert.equal(graph.edges[0].target.status, "free");
  const retry = await editEdge(path, { ...options, apply: true });
  assert.deepEqual(retry.result.createdPorts, []);
  assert.equal(retry.result.applied, false);

  const detached = await editEdge(path, { edgeId: "wire", source: { point: { x: -20, y: 43 } }, apply: true });
  assert.equal(detached.result.connectivityChanged, true);
  assert.equal(detached.result.after.source.cellId, null);
});

test("editable SVG writes fresh pixels and embeds the full updated model atomically", async function(t)
{
  const original = '<svg xmlns="http://www.w3.org/2000/svg" content="' + escapeXml(page) + '"><rect/></svg>';
  const path = fixture(t, "diagram.drawio.svg", original);
  let graphModel;
  const hooks = { async renderDiagram(modelPath, format, options, bytes)
  {
    assert.equal(format, "svg");
    graphModel = bytes.toString("utf8");
    return { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 10 5"/></svg>') };
  } };
  await editEdge(path, { edgeId: "wire", apply: true, waypoints: [] }, hooks);
  assert.ok(graphModel.includes("noEdgeStyle=1"));
  assert.match(readFileSync(path, "utf8"), /<path d="M 0 0 L 10 5"/);
  assert.match(getPage(path, "0").xml, /label="signal \$&amp;"/);
  const edited = readFileSync(path);
  await assert.rejects(editEdge(path, { edgeId: "wire", apply: true, waypoints: [{ x: 30, y: 45 }] }, {
    async renderDiagram()
    {
      writeFileSync(path, original);
      return { bytes: edited };
    },
  }), /file changed during the edit/);
  assert.equal(readFileSync(path, "utf8"), original);
});
