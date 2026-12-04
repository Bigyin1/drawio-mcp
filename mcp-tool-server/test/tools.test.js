import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pngChunks } from "../src/png-chunks.js";

// Runs the real server over stdio and checks what a client sees in tools/list
// and get_drawio_reference.

// Clients index tool descriptions: VS Code Copilot embeds them in batches for
// its tool search, and one description over the embedding limit fails the
// whole batch, other servers' tools included (jgraph/drawio-mcp#76). The
// references used to be appended to two descriptions (~35k / 14k characters);
// they are served by get_drawio_reference now, and this keeps them out.
const MAX_DESCRIPTION_LENGTH = 2048;

const server = fileURLToPath(new URL("../src/index.js", import.meta.url));

function readShared(name)
{
  return readFileSync(new URL("../../shared/" + name, import.meta.url), "utf-8");
}

let client;

before(async function()
{
  client = new Client({ name: "tools-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport(
  {
    command: process.execPath,
    args: [server],
    stderr: "ignore",
  }));
});

after(async function()
{
  await client.close();
});

test("every tool description stays short", async function()
{
  const { tools } = await client.listTools();

  assert.ok(tools.length > 0);

  for (const tool of tools)
  {
    assert.ok(tool.description.length <= MAX_DESCRIPTION_LENGTH,
      tool.name + " description is " + tool.description.length +
      " characters (max " + MAX_DESCRIPTION_LENGTH + ")");
  }
});

test("the diagram tools point at get_drawio_reference", async function()
{
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map(function(tool) { return [tool.name, tool]; }));

  assert.deepEqual(byName.get_drawio_reference.inputSchema.properties.format.enum,
    ["xml", "mermaid"]);
  assert.match(byName.open_drawio_xml.description, /get_drawio_reference with format "xml"/);
  assert.match(byName.open_drawio_mermaid.description, /get_drawio_reference with format "mermaid"/);
});

test("open_drawio_xml inlines the XML essentials", async function()
{
  const { tools } = await client.listTools();
  const xmlTool = tools.find(function(tool) { return tool.name === "open_drawio_xml"; });

  const essentials = readShared("xml-essentials.md").trim();

  // Without the label gap, which fitEdgeLabels adds to every edge
  assert.ok(essentials.includes("defaultLabelBackgroundColor=page;"));
  assert.ok(xmlTool.description.includes(essentials.replace("defaultLabelBackgroundColor=page;", "")));
  assert.ok(!xmlTool.description.includes("defaultLabelBackgroundColor"));
});

test("get_drawio_reference returns the shared references", async function()
{
  const xml = await client.callTool({ name: "get_drawio_reference", arguments: { format: "xml" } });
  const mermaid = await client.callTool({ name: "get_drawio_reference", arguments: { format: "mermaid" } });

  assert.equal(xml.isError, undefined);
  assert.deepEqual(xml.content, [{ type: "text", text: readShared("xml-reference.md") }]);
  assert.equal(mermaid.isError, undefined);
  assert.deepEqual(mermaid.content, [{ type: "text", text: readShared("mermaid-reference.md") }]);
});

test("get_drawio_reference rejects an unknown format", async function()
{
  for (const args of [{ format: "csv" }, { format: "toString" }, {}])
  {
    const result = await client.callTool({ name: "get_drawio_reference", arguments: args });

    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, /format must be "xml" or "mermaid"/);
  }
});

test("saved diagrams reach the client as an image block with the original bytes", async function(t)
{
  const dir = mkdtempSync(join(tmpdir(), "drawio-image-"));
  t.after(function() { rmSync(dir, { recursive: true, force: true }); });
  const svg = Buffer.from('<?xml version="1.0"?><!-- export --><svg xmlns="http://www.w3.org/2000/svg"><text>Сигнал</text></svg>');
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ8Kn4DwADOAHc6MgbcAAAAABJRU5ErkJggg==", "base64");
  for (const [file, bytes, mimeType] of [["full.SVG", svg, "image/svg+xml"], ["pipeline.png", png, "image/png"]])
  {
    const path = join(dir, file);
    writeFileSync(path, bytes);
    const result = await client.callTool({ name: "get_diagram_image", arguments: { path } });
    assert.ok(!result.isError);
    assert.deepEqual(result.content, [{ type: "image", mimeType, data: bytes.toString("base64") }]);
    const format = mimeType === "image/png" ? "png" : "svg";
    assert.deepEqual(await client.callTool({ name: "get_diagram_image", arguments: { path, format } }), result);
  }

  const brokenPng = Buffer.from(png);
  brokenPng[48] ^= 1;
  for (const [file, bytes, message] of [
    ["source.drawio", "<mxGraphModel/>", /saved PNG or SVG/],
    ["renamed.svg", "<mxfile/>", /Expected an SVG/],
    ["bad.svg", "<svg", /root element/i],
    ["bad.png", svg, /PNG header/],
    ["corrupt.png", brokenPng, /checksum/],
    ["cut.png", png.subarray(0, -4), /truncated/],
    ["large.png", png, /8 MiB/],
  ])
  {
    const path = join(dir, file);
    writeFileSync(path, bytes);
    if (file === "large.png") truncateSync(path, 8 * 1024 * 1024 + 1);
    const result = await client.callTool({ name: "get_diagram_image", arguments: { path } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
  }
});

test("get_diagram_image rasterizes saved draw.io SVG with adaptive paints and label fallbacks", async function(t)
{
  const dir = mkdtempSync(join(tmpdir(), "drawio-raster-"));
  t.after(function() { rmSync(dir, { recursive: true, force: true }); });
  const root = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const feature = 'requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility"';
  const rect = '<rect width="128" height="32" fill="#000000" style="fill:light-dark(rgb(218,232,252),rgb(29,41,59));"/>';
  const label = `<switch><foreignObject width="128" height="32" ${feature}>` +
    '<div xmlns="http://www.w3.org/1999/xhtml">Сервер</div></foreignObject>' +
    '<text x="64" y="21" font-family="Helvetica" text-anchor="middle" style="fill:var(--ge-adaptive-fg,#112233);">Сервер</text></switch>';
  const notice = `<switch><g ${feature}/><a xlink:href="https://www.drawio.com/doc/faq/svg-export-text-problems">` +
    '<text x="0" y="28">Text is not SVG - cannot display</text></a></switch>';
  const drawio = root + ' width="128" height="32" content="&lt;mxfile/&gt;">';

  async function raster(name, svg)
  {
    const path = join(dir, name);
    writeFileSync(path, svg);
    const result = await client.callTool({ name: "get_diagram_image", arguments: { path, format: "png" } });
    assert.ok(!result.isError, result.content[0]?.text);
    assert.equal(result.content[0].type, "image");
    assert.equal(result.content[0].mimeType, "image/png");
    assert.equal(readFileSync(path, "utf8"), svg);
    return Buffer.from(result.content[0].data, "base64");
  }

  const previews = await Promise.all([
    raster("diagram.drawio.svg", drawio + rect + label + notice + "</svg>"),
    raster("no-notice.svg", drawio + rect + label + "</svg>"),
    raster("no-label.svg", drawio + rect + "</svg>"),
    raster("wide.svg", root + ' width="8192" height="64"><rect width="8192" height="64" fill="blue"/></svg>'),
  ]);
  const [png, withoutNotice, withoutLabel, wide] = previews;
  assert.deepEqual(png, withoutNotice);
  assert.notDeepEqual(png, withoutLabel);
  assert.equal(png.readUInt32BE(16), 128);
  assert.equal(png.readUInt32BE(20), 32);
  const idat = [...pngChunks(png)].filter(function(chunk) { return chunk.type === "IDAT"; });
  const raw = inflateSync(Buffer.concat(idat.map(function(chunk) { return chunk.data; })));
  // The first pixel has no filter predictors, regardless of filter type.
  assert.deepEqual(raw.subarray(1, 5), Buffer.from([218, 232, 252, 255]));
  assert.equal(wide.readUInt32BE(16), 4096);
  assert.equal(wide.readUInt32BE(20), 32);

  const badFormat = await client.callTool({ name: "get_diagram_image", arguments: { path: join(dir, "diagram.drawio.svg"), format: "pdf" } });
  assert.equal(badFormat.isError, true);
  assert.match(badFormat.content[0].text, /format must be/);
});
