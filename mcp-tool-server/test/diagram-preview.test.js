import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { getDiagramImage } from "../src/diagram-image.js";
import { pngChunks } from "../src/png-chunks.js";
import { describe } from "../standalone/files.js";
import { renderModelPreview, savedImageViewport } from "../standalone/model-preview.js";

const hooks = { renderModelPreview, savedImageViewport };
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 200 100">' +
  '<rect width="100" height="100" fill="#ff0000"/><rect x="100" width="100" height="100" fill="#0000ff"/></svg>';
const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="layer" parent="0"/>' +
  '<mxCell id="n" parent="layer" vertex="1" value="Память" style="fillColor=#0000ff;">' +
  '<mxGeometry x="-60" y="5" width="90" height="30" as="geometry"/></mxCell>' +
  '<mxCell id="wire" parent="layer" edge="1"><mxGeometry relative="1" as="geometry">' +
  '<mxPoint x="-75" y="45" as="sourcePoint"/><mxPoint x="30" y="45" as="targetPoint"/>' +
  '</mxGeometry></mxCell></root></mxGraphModel>';
const xml = '<mxfile><diagram id="other" name="Empty"><mxGraphModel><root><mxCell id="0"/>' +
  '</root></mxGraphModel></diagram><diagram id="main" name="Main">' + model + '</diagram></mxfile>';
const editableSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="60" content="' +
  Buffer.from(xml).toString("base64") + '"><rect data-cell-id="n" width="180" height="60" fill="blue"/></svg>';

function fixture(t, name, data)
{
  const path = join(mkdtempSync(join(tmpdir(), "drawio-preview-")), name);
  writeFileSync(path, data);
  t.after(function() { rmSync(join(path, ".."), { recursive: true, force: true }); });
  return path;
}

function firstPixel(result)
{
  const bytes = Buffer.from(result.content[0].data, "base64");
  const chunks = [...pngChunks(bytes)].filter(function(chunk) { return chunk.type === "IDAT"; });
  return [...inflateSync(Buffer.concat(chunks.map(function(chunk) { return chunk.data; }))).subarray(1, 5)];
}

test("vector and saved PNG crops use source pixels and scale to the requested dimensions", async function(t)
{
  const path = fixture(t, "colors.svg", svg);
  const png = await getDiagramImage(path, "png");
  const pngPath = join(path, "..", "colors.png");
  writeFileSync(pngPath, Buffer.from(png.content[0].data, "base64"));
  for (const [source, renderer] of [[path, "resvg"], [pngPath, "raster"]])
  {
    const region = { space: "image", x: 52, y: 1, width: 10, height: 15 };
    const result = await getDiagramImage(source, "png", { region, scale: 3 });
    assert.deepEqual(firstPixel(result), [0, 0, 255, 255]);
    const meta = result.structuredContent;
    assert.equal(meta.width, 30);
    assert.equal(meta.height, 45);
    assert.equal(meta.renderer, renderer);
    assert.equal(meta.mimeType, "image/png");
    assert.equal(meta.snapshotId, createHash("sha256").update(readFileSync(source)).digest("hex"));
    assert.deepEqual(meta.region, region);
    assert.equal(meta.pageToImage, null);
    assert.equal(meta.byteLength, Buffer.from(result.content[0].data, "base64").length);
  }
  const rich = svg.replace("</svg>", '<foreignObject><p xmlns="http://www.w3.org/1999/xhtml">Hi</p></foreignObject></svg>');
  writeFileSync(path, rich);
  const result = await getDiagramImage(path, "svg", { region: { space: "image", x: 5, y: 6, width: 10, height: 15 } });
  assert.match(Buffer.from(result.content[0].data, "base64").toString(), /viewBox="5 6 10 15".*<foreignObject>/s);
});

test("code-mode deliveries preserve exact bytes and refuse to replace outputs", async function(t)
{
  const path = fixture(t, "colors.svg", svg);
  const outputPath = join(path, "..", "copy.svg");
  const result = await getDiagramImage(path, "svg", { delivery: "base64" });
  assert.equal(result.structuredContent.data, Buffer.from(svg).toString("base64"));
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const file = await getDiagramImage(path, "svg", { delivery: "file", outputPath });
  assert.equal(file.structuredContent.outputPath, outputPath);
  assert.equal(file.structuredContent.data, undefined);
  assert.equal(readFileSync(outputPath, "utf8"), svg);
  await assert.rejects(getDiagramImage(path, "svg", { delivery: "file", outputPath }), /already exists/);
  const alias = join(path, "..", "alias.svg");
  symlinkSync(path, alias);
  await assert.rejects(getDiagramImage(path, "svg", { delivery: "file", outputPath: alias }), /already exists/);
  await assert.rejects(getDiagramImage(path, "svg", { delivery: "file", outputPath: path }), /distinct/);
  assert.equal(readFileSync(path, "utf8"), svg);
});

test("a crop still renders when a clipped arrow marker is off screen", async function(t)
{
  const withMarker = svg.replace("</svg>", '<defs><marker id="arrow" markerWidth="7" markerHeight="7" ' +
    'refX="6" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z"/></marker></defs>' +
    '<polyline points="125,50 180,50" fill="none" stroke="red" marker-end="url(#arrow)"/></svg>');
  const path = fixture(t, "markers.svg", withMarker);
  const result = await getDiagramImage(path, "png", { region: { x: 10, y: 1, width: 10, height: 15 }, scale: 3 });
  assert.deepEqual(firstPixel(result), [255, 0, 0, 255]);
  assert.deepEqual(result.structuredContent.coverage.rasterIntermediate, { width: 300, height: 150 });
});

test("native model output has visible labels and wires and maps a zoomed crop back to the graph", async function(t)
{
  const path = fixture(t, "source.drawio", xml);
  const region = { space: "page", x: -57, y: 7, width: 20, height: 10 };
  const options = { page: "Main", region, scale: 2 };
  const result = await getDiagramImage(path, "png", options, hooks);
  assert.deepEqual(firstPixel(result), [0, 0, 255, 255]);
  const meta = result.structuredContent;
  assert.equal(meta.coverage.geometry, "approximate");
  assert.deepEqual(meta.page, { id: "main", index: 1, name: "Main" });
  assert.deepEqual(meta.pageToImage, { scaleX: 2, scaleY: 2, offsetX: 114, offsetY: -14 });
  const extracted = describe(path, "Main", { region: { space: "image", x: 0, y: 0, width: 40, height: 20 }, imageMetadata: meta });
  assert.deepEqual(extracted.pages[0].region, region);
  assert.deepEqual(extracted.pages[0].nodes.map(function(node) { return node.id; }), ["n"]);
  const full = await getDiagramImage(path, "svg", { page: "main" }, hooks);
  const preview = Buffer.from(full.content[0].data, "base64").toString();
  assert.match(preview, /Память/);
  assert.match(preview, /polyline points="-75,45 30,45"/);
  assert.ok(full.structuredContent.region.x < -75);
  await assert.rejects(getDiagramImage(path, "png", { page: "nowhere" }, hooks), /No page/);
});

test("embedded SVG anchors calibrate saved crops and normalize renderer image coordinates", async function(t)
{
  const path = fixture(t, "source.drawio.svg", editableSvg);
  const region = { space: "page", x: -55, y: 10, width: 10, height: 5 };
  const saved = await getDiagramImage(path, "png", { region, scale: 3 }, hooks);
  assert.deepEqual(firstPixel(saved), [0, 0, 255, 255]);
  assert.deepEqual(saved.structuredContent.pageToImage, { scaleX: 6, scaleY: 6, offsetX: 330, offsetY: -60 });
  assert.equal(saved.structuredContent.mappingBasis, "svg-anchors");
  const options = { renderer: "firefox", region: { space: "image", x: 10, y: 10, width: 20, height: 10 } };
  let calls = 0;
  const renderDiagram = async function(inputPath, format, normalized, bytes)
  {
    ++calls;
    assert.equal(inputPath, path);
    assert.equal(bytes.toString(), editableSvg);
    assert.deepEqual(normalized.region, region);
    const result = await renderModelPreview(inputPath, format, normalized, bytes);
    return { ...result, renderer: "firefox" };
  };
  const rendered = await getDiagramImage(path, "svg", options, { ...hooks, renderDiagram });
  assert.equal(rendered.structuredContent.renderer, "firefox");
  assert.equal(rendered.structuredContent.page.id, "main");
  await assert.rejects(getDiagramImage(path, "svg", { ...options, page: "0" }, { ...hooks, renderDiagram }), /different diagram page/);
  assert.equal(calls, 1);
});

test("invalid or uncalibrated regions and oversize output fail explicitly", async function(t)
{
  const path = fixture(t, "colors.svg", svg);
  const region = { space: "image", x: 1, y: 1, width: 20, height: 10 };
  for (const [options, error] of [
    [{ scale: Infinity }, /positive finite/], [{ region: { ...region, width: -1 } }, /positive/],
    [{ region: { ...region, x: 200 } }, /does not intersect/],
    [{ region: { ...region, space: "page" } }, /Page coordinates are unavailable/],
    [{ region, scale: 500 }, /4096/],
  ])
  {
    await assert.rejects(getDiagramImage(path, "png", options), error);
  }
  const hidden = fixture(t, "model.drawio.svg", svg);
  await assert.rejects(getDiagramImage(hidden, "png", { region, renderer: "native" }, hooks), /mapping unavailable/);
});
