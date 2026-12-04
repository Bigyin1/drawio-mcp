import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { deflateRaw, deflate } from "pako";
import { escapeXml } from "../../shared/semantic/xml-writer.js";
import { pngChunks } from "../src/png-chunks.js";

const binary = process.argv[2];
const image = process.argv[3];
if (binary == null) throw new Error("Usage: node standalone/smoke.js BINARY [CENTOS_IMAGE]");

const root = realpathSync(mkdtempSync(join(tmpdir(), "drawio-mcp-smoke-")));
const workspace = join(root, "project");
const executable = join(root, "drawio-mcp");
mkdirSync(workspace);
copyFileSync(binary, executable);
chmodSync(executable, 0o755);

const transport = new StdioClientTransport(image == null
  ? {
      command: executable,
      args: ["--workspace", workspace],
      cwd: root,
      env: { HOME: root, XDG_CACHE_HOME: join(root, "cache"),
        ...(process.env.DRAWIO_FIREFOX ? { DRAWIO_FIREFOX: process.env.DRAWIO_FIREFOX } : {}) },
      stderr: "inherit",
    }
  : {
      command: "docker",
      args: ["run", "--rm", "-i", "--network=none", "--read-only", "--platform=linux/amd64",
        "--user", process.getuid() + ":" + process.getgid(), "--mount", `type=bind,src=${root},dst=/smoke`,
        "-e", "HOME=/smoke", "-e", "XDG_CACHE_HOME=/smoke/cache", image,
        "/smoke/drawio-mcp", "--workspace", "/smoke/project"],
      stderr: "inherit",
    });

const client = new Client({ name: "standalone-smoke", version: "1.0.0" });
const protocolErrors = [];
client.onerror = function(error) { protocolErrors.push(error); };

async function call(name, args, error = false)
{
  const result = await client.callTool({ name, arguments: args });
  const output = result.content.map(function(block) { return block.text; }).join("\n");
  assert.equal(Boolean(result.isError), error, name + " returned " + output);
  return output;
}

function create(path, content, options = {})
{
  return call("create_drawio_file", { path, content, format: "xml", ...options });
}

const technical = `<mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="group" value="Система" style="swimlane;startSize=26;" vertex="1" parent="1">
    <mxGeometry x="10" y="10" width="360" height="180" as="geometry"/>
  </mxCell>
  <mxCell id="a" value="Вход" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="group">
    <mxGeometry x="20" y="60" width="100" height="50" as="geometry"/>
  </mxCell>
  <mxCell id="b" value="Выход" style="ellipse;whiteSpace=wrap;html=1;" vertex="1" parent="group">
    <mxGeometry x="230" y="60" width="100" height="50" as="geometry"/>
  </mxCell>
  <mxCell id="o" value="Таблица" style="shape=table;startSize=24;container=1;" vertex="1" parent="group">
    <mxGeometry x="140" y="51" width="70" height="68" as="geometry"/>
  </mxCell>
  <mxCell id="e" edge="1" source="a" target="b" parent="group" style="endArrow=block;">
    <mxGeometry relative="1" as="geometry"/>
  </mxCell>
</root></mxGraphModel>`;
const second = technical.replace("Вход", "Вторая страница");
const compressed = Buffer.from(deflateRaw(encodeURIComponent(second))).toString("base64");
const multi = `<mxfile><diagram id="first" name="First">${technical}</diagram>` +
  `<diagram id="second" name="Second">${compressed}</diagram></mxfile>`;

const manualModel = `<mxGraphModel><root>
  <mxCell id="0"/>
  <mxCell id="background" parent="0" value="Background"/>
  <mxCell id="sheet" parent="background" vertex="1" style="fillColor=#eeeeee;strokeColor=none;">
    <mxGeometry x="-50" y="-30" width="370" height="180" as="geometry"/>
  </mxCell>
  <mxCell id="blocks" parent="0" value="Blocks"><mxGeometry x="25" y="-5" as="geometry"/></mxCell>
  <mxCell id="gate" parent="blocks" vertex="1" style="fillColor=#d5e8d4;strokeColor=#46823d;">
    <mxGeometry x="0" y="20" width="60" height="40" as="geometry"/>
  </mxCell>
  <mxCell id="gate-label" value="&lt;b style=&quot;color:#b50000&quot;&gt;Logic gate&lt;/b&gt;" parent="gate" vertex="1" style="text;html=1;">
    <mxGeometry x="2" y="10" width="56" height="20" as="geometry"/>
  </mxCell>
  <mxCell id="sink" parent="blocks" vertex="1">
    <mxGeometry x="205" y="20" width="50" height="40" as="geometry"/>
  </mxCell>
  <mxCell id="port-1" parent="sink" vertex="1" style="ellipse;port=1;">
    <mxGeometry relative="1" x="0" y="0.8" width="4" height="4" as="geometry"/>
  </mxCell>
  <mxCell id="port-2" parent="sink" vertex="1" style="ellipse;port=1;">
    <mxGeometry relative="1" x="0" y="0.83" width="4" height="4" as="geometry"/>
  </mxCell>
  <mxCell id="wires" parent="0" value="Wires"/>
  <mxCell id="first-part" parent="wires" source="gate" edge="1" style="edgeStyle=none;endArrow=none;exitX=1;exitY=0.5;exitPerimeter=0;">
    <mxGeometry relative="1" as="geometry"><mxPoint x="150" y="35" as="targetPoint"/></mxGeometry>
  </mxCell>
  <mxCell parent="wires" edge="1" style="edgeStyle=none;endArrow=block;">
    <mxGeometry relative="1" as="geometry"><mxPoint x="150" y="35" as="sourcePoint"/><mxPoint x="230" y="35" as="targetPoint"/></mxGeometry>
  </mxCell>
  <mxCell id="crossing" parent="wires" edge="1" style="edgeStyle=none;endArrow=none;">
    <mxGeometry relative="1" as="geometry"><mxPoint x="110" y="0" as="sourcePoint"/><mxPoint x="110" y="60" as="targetPoint"/></mxGeometry>
  </mxCell>
  <mxCell id="tee" parent="wires" edge="1" style="edgeStyle=none;endArrow=none;">
    <mxGeometry relative="1" as="geometry"><mxPoint x="188" y="85" as="sourcePoint"/><mxPoint x="188" y="35" as="targetPoint"/></mxGeometry>
  </mxCell>
</root></mxGraphModel>`;

function pngWithMetadata(type, data)
{
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ8Kn4DwADOAHc6MgbcAAAAABJRU5ErkJggg==", "base64");
  const ihdrEnd = 8 + png.readUInt32BE(8) + 12;
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)]);
}

try
{
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some(function(tool) { return tool.name === "create_drawio_file"; }));
  assert.ok(tools.some(function(tool) { return tool.name === "check_diagram"; }));
  assert.ok(tools.some(function(tool) { return tool.name === "describe_diagram"; }));
  assert.ok(tools.some(function(tool) { return tool.name === "edit_diagram_edge"; }));
  const query = tools.find(function(tool) { return tool.name === "query_diagram"; });
  assert.equal(query.annotations.readOnlyHint, true);
  assert.deepEqual(query.inputSchema.properties.mode.enum, ["search", "get", "neighbors", "contents"]);
  assert.equal(query.inputSchema.properties.includeVisualCandidates.default, false);
  assert.ok(tools.every(function(tool) { return tool.description.length <= 2048; }));
  for (const format of ["xml", "mermaid"])
  {
    assert.ok((await call("get_drawio_reference", { format })).length > 1000);
  }
  assert.ok(JSON.parse(await call("search_shapes", { query: "aws lambda" })).length > 0);

  const path = "docs/technical.drawio";
  assert.match(await create("docs/technical", multi), /docs\/technical\.drawio\./);
  await call("set_page", { path, page: "0", content: technical.replace("Вход", "Обновление") });
  const edited = readFileSync(join(workspace, path));
  const graphCall = await client.callTool({ name: "describe_diagram", arguments: { path } });
  const graph = graphCall.structuredContent;
  assert.deepEqual(graph, JSON.parse(graphCall.content[0].text));
  assert.deepEqual(graph.pages.map(function(page) { return page.id; }), ["first", "second"]);
  const [firstGraph, secondGraph] = graph.pages;
  const input = firstGraph.nodes.find(function(node) { return node.id === "a"; });
  assert.equal(input.parentId, "group");
  assert.equal(input.layerId, "1");
  assert.equal(input.label, "Обновление");
  assert.deepEqual(input.bounds, { x: 30, y: 70, width: 100, height: 50 });
  assert.equal(firstGraph.edges[0].source.cellId, "a");
  assert.equal(firstGraph.edges[0].target.cellId, "b");
  assert.deepEqual(readFileSync(join(workspace, path)), edited);
  const overlapPath = "overlapping-boxes.drawio";
  await create(overlapPath, technical.replace('x="230" y="60"', 'x="70" y="60"'));
  const [overlapPage] = JSON.parse(await call("describe_diagram", { path: overlapPath })).pages;
  const overlap = overlapPage.overlaps.find(function(entry) { return entry.topId === "b" && entry.bottomId === "a"; });
  assert.deepEqual(overlap, {
    topId: "b", bottomId: "a", region: { x: 80, y: 70, width: 50, height: 50 }, bottomFraction: 0.5,
  });
  const [back, front] = ["a", "b"].map(function(id)
  {
    return overlapPage.nodes.find(function(node) { return node.id === id; });
  });
  assert.ok(front.zOrder > back.zOrder);
  assert.match(await call("get_page", { path, page: "0" }), /Обновление/);
  assert.equal(await call("get_page", { path, page: "second" }), second);
  await call("set_page", { path, page: "0", content: "<mxGraphModel><bad></mxGraphModel>" }, true);
  await call("create_drawio_file", { path, format: "xml", content: technical }, true);
  assert.deepEqual(readFileSync(join(workspace, path)), edited);

  const svg = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32" content="' + escapeXml(multi) + '">' +
    '<rect width="120" height="32" fill="#dae8fc"/><text x="10" y="21" font-family="Helvetica">Сигнал</text></svg>';
  const png = pngWithMetadata("tEXt", Buffer.from("mxfile\0" + encodeURIComponent(multi)));
  for (const [imagePath, image] of [["diagram.drawio.svg", svg], ["diagram.drawio.png", png]])
  {
    const absolute = join(workspace, imagePath);
    writeFileSync(absolute, image);
    const preview = await client.callTool({ name: "get_diagram_image", arguments: { path: imagePath } });
    const mimeType = imagePath.endsWith(".svg") ? "image/svg+xml" : "image/png";
    assert.deepEqual(preview.content, [{ type: "image", mimeType, data: Buffer.from(image).toString("base64") }]);
    const raster = (await client.callTool({ name: "get_diagram_image", arguments: { path: imagePath, format: "png" } })).content[0];
    assert.equal(raster.type, "image");
    assert.equal(raster.mimeType, "image/png");
    const pixels = Buffer.from(raster.data, "base64");
    if (mimeType === "image/svg+xml")
    {
      assert.equal(pixels.readUInt32BE(16), 120);
      assert.equal(pixels.readUInt32BE(20), 32);
      writeFileSync(join(workspace, "without-text.svg"), svg.replace(/<text\b[^>]*>[^<]*<\/text>/, ""));
      const bare = await client.callTool({ name: "get_diagram_image", arguments: { path: "without-text.svg", format: "png" } });
      assert.equal(bare.content[0].mimeType, "image/png");
      assert.notEqual(raster.data, bare.content[0].data);
    }
    else assert.deepEqual(pixels, png);
    const pages = JSON.parse(await call("list_pages", { path: imagePath }));
    assert.deepEqual(pages.map(function(page) { return page.id; }), ["first", "second"]);
    assert.equal(await call("get_page", { path: imagePath, page: "second" }), second);
    assert.deepEqual(JSON.parse(await call("describe_diagram", { path: imagePath, page: "second" })).pages, [secondGraph]);
    const search = await client.callTool({ name: "query_diagram", arguments: { path: imagePath, mode: "search", text: "вторая страница" } });
    assert.equal(Boolean(search.isError), false);
    assert.deepEqual(search.structuredContent, JSON.parse(search.content[0].text));
    assert.deepEqual(search.structuredContent, {
      matches: [{ page: { index: 1, id: "second", name: "Second" }, id: "a", kind: "block", label: "Вторая страница" }],
      nextOffset: null,
    });
    assert.match(await call("query_diagram", { path: imagePath, mode: "get", id: "a" }, true), /multiple pages.*first.*second/);
    const get = JSON.parse(await call("query_diagram", { path: imagePath, page: "second", mode: "get", id: "a" }));
    assert.deepEqual(get.entity, secondGraph.nodes.find(function(node) { return node.id === "a"; }));
    const neighbors = JSON.parse(await call("query_diagram",
      { path: imagePath, page: "second", mode: "neighbors", id: "a", direction: "out" }));
    assert.deepEqual(neighbors.nodes.map(function(node) { return node.id; }), ["a", "b"]);
    assert.deepEqual(neighbors.edges, secondGraph.edges);
    const contents = JSON.parse(await call("query_diagram", { path: imagePath, page: "second", mode: "contents", id: "group" }));
    assert.deepEqual(contents.nodes, secondGraph.nodes);
    assert.deepEqual(contents.edges, secondGraph.edges);
    assert.deepEqual(contents.boundaryEdges, []);
    assert.equal(contents.truncated, false);
    const report = JSON.parse(await call("check_diagram", { path: imagePath, page: "second" }));
    assert.equal(report.pages[0].index, 1);
    assert.equal(report.pages[0].coverage.analyzedEdges, 1);
    assert.match(await call("set_page", { path: imagePath, page: "0", content: technical }, true), /Export To/);
    assert.deepEqual(readFileSync(absolute), Buffer.from(image));
  }

  const legacyData = Buffer.concat([Buffer.from("mxGraphModel\0\0"), deflate(encodeURIComponent(technical))]);
  writeFileSync(join(workspace, "legacy.drawio.png"), pngWithMetadata("zTXt", legacyData));
  assert.equal(await call("get_page", { path: "legacy.drawio.png", page: "0" }), technical);

  const manualPath = "manual.drawio";
  writeFileSync(join(workspace, manualPath), manualModel);
  const manualSearch = JSON.parse(await call("query_diagram", { path: manualPath, mode: "search", text: "Logic gate", kind: "block" }));
  assert.equal(manualSearch.matches[0].id, "gate");
  const trace = JSON.parse(await call("query_diagram", {
    path: manualPath, mode: "neighbors", id: "first-part", depth: 3, trace: "visual",
  }));
  assert.ok(trace.trace.transitions.some(function(item) { return item.basis === "inferred"; }));
  assert.ok(!trace.edges.some(function(edge) { return edge.id === "crossing"; }));
  const region = { space: "page", x: 20, y: 10, width: 75, height: 50 };
  const preview = await client.callTool({ name: "get_diagram_image", arguments: {
    path: manualPath, region, scale: 2, delivery: "file", outputPath: "detail.png",
  } });
  assert.equal(Boolean(preview.isError), false, JSON.stringify(preview.content));
  const detail = preview.structuredContent;
  assert.deepEqual(detail, JSON.parse(preview.content[0].text));
  assert.deepEqual([detail.width, detail.height], [150, 100]);
  assert.deepEqual(detail.pageToImage, { scaleX: 2, scaleY: 2, offsetX: -40, offsetY: -20 });
  const detailBytes = readFileSync(join(workspace, "detail.png"));
  assert.equal(detailBytes.readUInt32BE(16), 150);
  const filtered = JSON.parse(await call("describe_diagram", {
    path: manualPath, region: { space: "image", x: 0, y: 0, width: 150, height: 100 },
    imageMetadata: detail, layers: ["Blocks", "Wires"],
  }));
  assert.ok(filtered.pages[0].nodes.some(function(node) { return node.id === "gate" && node.bounds.x === 25; }));
  assert.ok(!filtered.pages[0].nodes.some(function(node) { return node.id === "sink" || node.id === "sheet"; }));
  const pixels = JSON.parse(await call("get_diagram_image", {
    path: "detail.png", region: { space: "image", x: 8, y: 8, width: 24, height: 20 },
    scale: 2, delivery: "base64",
  }));
  assert.deepEqual([pixels.width, pixels.height], [48, 40]);
  const editPath = "edge-edit.drawio";
  writeFileSync(join(workspace, editPath), manualModel);
  const edgePreview = await client.callTool({ name: "edit_diagram_edge", arguments: {
    path: editPath, edgeId: "first-part", preserveConnections: true,
    waypoints: [{ x: 120, y: 35 }, { x: 120, y: 55 }], target: { point: { x: 150, y: 55 } }, preview: {},
  } });
  assert.equal(Boolean(edgePreview.isError), false, JSON.stringify(edgePreview.content));
  assert.equal(edgePreview.content[1].mimeType, "image/png");
  assert.equal(edgePreview.structuredContent.applied, false);
  assert.equal(edgePreview.structuredContent.after.target.status, "free");
  assert.equal(readFileSync(join(workspace, editPath), "utf8"), manualModel);
  const applied = JSON.parse(await call("edit_diagram_edge", {
    path: editPath, edgeId: "first-part", apply: true, snapshotId: edgePreview.structuredContent.snapshotId,
    target: { cellId: "sink", createPort: { point: { x: 230, y: 35 }, id: "wire-port" } },
  }));
  assert.equal(applied.after.target.portId, "wire-port");
  assert.equal(applied.after.target.blockId, "sink");
  if (process.env.DRAWIO_FIREFOX && image == null)
  {
    const accurate = await client.callTool({ name: "get_diagram_image", arguments: {
      path: manualPath, region, scale: 2, renderer: "firefox", delivery: "file", outputPath: "firefox.png",
    } });
    assert.equal(Boolean(accurate.isError), false, JSON.stringify(accurate.content));
    assert.ok(accurate.structuredContent.coverage.htmlLabels > 0);
    assert.deepEqual(accurate.structuredContent.pageToImage, detail.pageToImage);
    const sample = JSON.parse(await call("get_diagram_image", {
      path: "firefox.png", region: { space: "image", x: 18, y: 16, width: 1, height: 1 }, delivery: "base64",
    }));
    const chunks = [];
    for (const chunk of pngChunks(Buffer.from(sample.data, "base64")))
    {
      if (chunk.type === "IDAT") chunks.push(chunk.data);
    }
    assert.deepEqual([...inflateSync(Buffer.concat(chunks)).subarray(1, 4)], [213, 232, 212]);

    for (const imagePath of ["diagram.drawio.svg", "diagram.drawio.png"])
    {
      await call("edit_diagram_edge", {
        path: imagePath, page: "second", edgeId: "e", apply: true,
        source: { point: { x: 125, y: 110 } },
        target: { cellId: "b", createPort: { point: { x: 240, y: 115 }, id: "near-side" } },
        waypoints: [{ x: 185, y: 110 }, { x: 185, y: 115 }],
      });
      assert.match(await call("get_page", { path: imagePath, page: "first" }), /Вход/);
      const metadata = JSON.parse(await call("get_diagram_image", {
        path: imagePath, page: "second", includeRoutes: true, delivery: "file", outputPath: imagePath + "-routes.png",
      }));
      const route = metadata.routeGeometry.routes.find(function(item) { return item.id === "e"; });
      assert.deepEqual(route.points, [{ x: 125, y: 110 }, { x: 185, y: 110 }, { x: 185, y: 115 }, { x: 240, y: 115 }]);
      const rendered = JSON.parse(await call("query_diagram", {
        path: imagePath, page: "second", mode: "get", id: "e", imageMetadata: metadata,
      })).entity;
      assert.equal(rendered.source.status, "free");
      assert.equal(rendered.source.cellId, null);
      assert.equal(rendered.target.blockId, "b");
      assert.equal(rendered.path.basis, "drawio");
      assert.deepEqual(rendered.path.points, route.points);
      await call("describe_diagram", { path: imagePath, imageMetadata: { ...metadata, snapshotId: "old" } }, true);
    }
  }

  const configPath = join(workspace, ".drawio-drc.yaml");
  const looseModel = technical.replace('source="a" target="b" parent="group" style="endArrow=block;"',
    'source="a" parent="group" style="edgeStyle=none;endArrow=block;"')
    .replace('<mxGeometry relative="1" as="geometry"/>',
      '<mxGeometry relative="1" as="geometry"><mxPoint x="227" y="85" as="targetPoint"/></mxGeometry>');
  const looseXml = '<mxfile><diagram id="loose">' + looseModel + '</diagram></mxfile>';
  for (const [imagePath, image] of [
    ["loose.drawio.svg", svg.replace(escapeXml(multi), escapeXml(looseXml))],
    ["loose.drawio.png", pngWithMetadata("tEXt", Buffer.from("mxfile\0" + encodeURIComponent(looseXml)))],
  ])
  {
    const absolute = join(workspace, imagePath);
    writeFileSync(absolute, image);
    const args = { path: imagePath, mode: "neighbors", id: "b", direction: "in", includeVisualCandidates: true };
    const exact = JSON.parse(await call("query_diagram", args));
    assert.deepEqual(exact.visualCandidates.matches, []);
    assert.equal(exact.visualCandidates.tolerance, 2);
    writeFileSync(configPath, "rules:\n  apparent-junction: { tolerance: 4 }\n");
    const candidates = JSON.parse(await call("query_diagram", args));
    assert.equal(candidates.visualCandidates.tolerance, 4);
    assert.deepEqual(candidates.visualCandidates.matches, [{
      edgeId: "e", end: "target", point: { x: 237, y: 95 }, attachedTo: null,
      candidateId: "b", candidateKind: "block", distance: 3, candidatePoint: { x: 240, y: 95 },
      reason: "shape-outline",
    }]);
    assert.deepEqual(candidates.edges, []);
    assert.deepEqual(readFileSync(absolute), Buffer.from(image));
    rmSync(configPath);
  }

  writeFileSync(configPath, "onSave: true\nrules:\n  wire-through-shape: error\n");
  const withObstacle = multi.replace("shape=table;startSize=24;container=1;", "fillColor=#ffffff;");
  const created = await create("checks", withObstacle);
  const savedReports = JSON.parse(created.slice(created.indexOf("\n") + 1)).pages;
  assert.equal(savedReports.length, 2);
  const focused = await client.callTool({ name: "check_diagram", arguments: { path: "checks.drawio", page: "first", focus: 0 } });
  assert.ok(focused.structuredContent.pages[0].findings.some(function(f)
  {
    return f.rule === "wire-through-shape" && f.level === "error" && f.cells.includes("o");
  }));
  assert.match(focused.content[1].resource.text, /<svg/);
  const baseline = readFileSync(join(workspace, "checks.drawio"));
  const change = technical.replace('target="b"', 'target="o"');
  assert.match(await call("set_page", { path: "checks.drawio", page: "first", content: change, preserveConnections: true }, true), /Connectivity changed/);
  assert.deepEqual(readFileSync(join(workspace, "checks.drawio")), baseline);
  const cosmetic = await call("set_page", { path: "checks.drawio", page: "first", content: technical.replace("Вход", "Ввод"), preserveConnections: true });
  assert.match(cosmetic, /"findings"/);
  const updated = await call("set_page", { path: "checks.drawio", page: "first", content: change });
  assert.match(updated, /"connectivity-change"/);
  writeFileSync(configPath, "onSave: false\nrules:\n  wire-through-shape: off\n");
  assert.doesNotMatch(await create("silent", multi), /"findings"/);
  const manual = JSON.parse(await call("check_diagram", { path: "silent.drawio" }));
  assert.ok(manual.pages.every(function(p) { return p.findings.every(function(f) { return f.rule !== "wire-through-shape"; }); }));
  writeFileSync(configPath, "rules: [\n");
  assert.match(await call("create_drawio_file", { path: "bad-config", format: "xml", content: technical }, true), /\.drawio-drc\.yaml/);
  assert.throws(function() { readFileSync(join(workspace, "bad-config.drawio")); }, { code: "ENOENT" });
  rmSync(configPath);

  await create("flow.drawio", "flowchart LR\n A[Начало] --> B[Конец]", { format: "mermaid", postLayout: "elk" });
  const flow = await call("get_page", { path: "flow.drawio", page: "0" });
  assert.match(flow, /Начало/);

  const stacked = technical.replaceAll(/ x="\d+"/g, ' x="900"');
  await create("layout.drawio", stacked, { postLayout: "elk", direction: "horizontal" });
  const laidOut = await call("get_page", { path: "layout.drawio", page: "0" });
  assert.match(laidOut, /edgeStyle=orthogonalEdgeStyle/);
  assert.doesNotMatch(laidOut, /<mxCell id="b"[^>]*>\s*<mxGeometry x="900"/);

  await create("routed.drawio", technical, { routing: "libavoid" });
  const routed = await call("get_page", { path: "routed.drawio", page: "0" });
  assert.match(routed, /libavoidRouting=1/);
  assert.match(routed, /<Array as="points">/);
  await create("csv.drawio", "# label: %hostname%\nserver_id,hostname\n1,Сервер\n2,Клиент", { format: "csv" });
  assert.match(await call("get_page", { path: "csv.drawio", page: "0" }), /Сервер/);

  await call("create_drawio_file",
    { path: "unsupported.drawio", format: "mermaid", content: "classDiagram\nA <|-- B" }, true);
  assert.throws(function() { readFileSync(join(workspace, "unsupported.drawio")); }, { code: "ENOENT" });
  assert.deepEqual(protocolErrors, []);
  console.log("Standalone stdio, XML file edits, graph descriptions and queries, editable image reads, references, search, converters, ELK and libavoid passed");
}
finally
{
  await client.close();
  rmSync(root, { recursive: true, force: true });
}
