import { createHash, randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { inspectXml } from "../src/inspect-xml.js";
import { assertPagePath, decompressDiagram, findPage, getPageXml, parseDiagrams, replacePageXml } from "../src/pages.js";
import { readPngDiagram, embedPngDiagram } from "./png.js";
import { workspaceConfig } from "./drc-config.js";
import { changedConnections, checkPage, focusSvg } from "./drc.js";
import { describeGraph, readGraphPages } from "./diagram-graph.js";
import { filterGraphPage, savedSvgViewport, validateRegion } from "./diagram-region.js";
import { queryDiagramSchema, queryGraph } from "./diagram-query.js";
import { renderedRoutes } from "./rendered-routes.js";
import { edgeEditSchema, editEdgeModel } from "./edge-edit.js";
import { escapeXml } from "../../shared/semantic/xml-writer.js";
import { validateViewportOptions } from "../src/image-viewport.js";

export { edgeEditSchema, queryDiagramSchema };

function imageFormat(path)
{
  return /\.drawio\.(svg|png)$/i.exec(path)?.[1].toLowerCase();
}

export function assertPath(path)
{
  if (typeof path !== "string" || path.trim() === "") throw new Error("path must be a non-empty string");
  if (imageFormat(path) == null) assertPagePath(path);
}

function asMxfile(xml)
{
  const { root, hasPage } = inspectXml(xml);

  if (root.name === "mxGraphModel")
  {
    const model = xml.trim().replace(/^<\?xml\s[^?]*\?>\s*/i, "");
    return '<mxfile><diagram id="page-1" name="Page-1">' + model + "</diagram></mxfile>";
  }

  if (root.name !== "mxfile" || !hasPage)
  {
    throw new Error("Expected draw.io XML with an mxGraphModel or an mxfile containing pages");
  }

  return xml;
}

function readSvgDiagram(svg)
{
  const { root } = inspectXml(svg, true);
  const content = root.name.split(":").at(-1) === "svg" ? root.attributes.content?.trim() : null;

  if (!content) throw new Error("SVG has no embedded draw.io diagram");
  if (content.startsWith("<")) return content;

  const value = content.startsWith("%") ? content : Buffer.from(content, "base64").toString("utf8");
  return value.startsWith("%") ? decodeURIComponent(value) : value;
}

export function read(path, bytes = readFileSync(path))
{
  switch (imageFormat(path))
  {
    case "svg": return asMxfile(readSvgDiagram(bytes.toString("utf8")));
    case "png": return asMxfile(readPngDiagram(bytes));
    default: return asMxfile(bytes.toString("utf8"));
  }
}

function writeAtomic(path, data, original)
{
  const temp = join(dirname(path), ".drawio-mcp-" + randomUUID() + ".tmp");
  const mode = original == null ? 0o666 : statSync(path).mode & 0o777;
  const fd = openSync(temp, "wx", mode);

  try
  {
    try { writeFileSync(fd, data); }
    finally { closeSync(fd); }

    if (original == null)
    {
      // Publishing with a hard link rejects a destination created concurrently.
      linkSync(temp, path);
    }
    else
    {
      if (!readFileSync(path).equals(original))
      {
        throw new Error("The file changed during the edit. Read the updated page and retry.");
      }

      renameSync(temp, path);
    }
  }
  finally
  {
    try { unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

export function getPage(path, page)
{
  return getPageXml(read(path), page);
}

function snapshot(bytes, imageMetadata)
{
  const id = createHash("sha256").update(bytes).digest("hex");
  if (imageMetadata !== undefined && imageMetadata?.snapshotId !== id)
  {
    throw new Error("Image metadata belongs to a different file snapshot. Request a fresh image.");
  }
  return id;
}

export function describe(path, page, options = {})
{
  assertPath(path);
  const bytes = readFileSync(path);
  const xml = read(path, bytes);
  const region = validateRegion(options.region);
  const { imageMetadata } = options;
  const snapshotId = snapshot(bytes, imageMetadata);
  let viewport = imageMetadata ? { page: imageMetadata.page, pageToImage: imageMetadata.pageToImage, basis: "image-metadata" } : null;
  const graph = describeGraph(xml, page, { routes: renderedRoutes(imageMetadata) });
  if (!imageMetadata && imageFormat(path) === "svg")
  {
    // A saved SVG pictures one page of a possibly multi-page document. Checking
    // all pages avoids mistaking reused cell IDs for an anchor on a selected page.
    const candidates = page == null ? graph.pages : Array.from(readGraphPages(xml, undefined, { includeOverlaps: false }), function(entry) { return entry.page; });
    viewport = savedSvgViewport(bytes.toString("utf8"), candidates);
  }
  let pages = graph.pages;
  if (region?.space === "image")
  {
    if (!viewport?.pageToImage || !Number.isInteger(viewport.page?.index)) throw new Error("Image-to-page mapping unavailable for this image. Supply imageMetadata from get_diagram_image or use page space.");
    if (page == null) pages = pages.filter(function(p) { return p.index === viewport.page.index; });
    if (!pages.length) throw new Error("Image metadata refers to an unknown page.");
  }
  return { coordinateSpace: "page", snapshotId, imageViewport: viewport, pages: pages.map(function(p)
  {
    return filterGraphPage(p, { ...options, viewport });
  }) };
}

export function query(path, options)
{
  assertPath(path);
  const bytes = readFileSync(path);
  const { imageMetadata } = options;
  if (imageMetadata !== undefined) snapshot(bytes, imageMetadata);
  const config = options.trace === "visual" || options.includeVisualCandidates === true
    ? workspaceConfig() : undefined;
  return queryGraph(read(path, bytes), options, config?.rules["apparent-junction"].tolerance, config?.excludeLayers, renderedRoutes(imageMetadata));
}

function pageReport(checked, offset)
{
  return { ...checked.page, coverage: checked.coverage, count: checked.findings.length,
    offset, findings: checked.findings.slice(offset, offset + 40) };
}

function inspectPages(xml, config, options = {})
{
  const { page, offset = 0, focus } = options;
  for (const n of [offset, focus])
  {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) throw new Error("offset and focus must be nonnegative integers");
  }
  if (focus !== undefined && page == null) throw new Error("Select a page to focus a finding");
  const diagrams = parseDiagrams(xml);
  const selected = page == null ? diagrams : [findPage(diagrams, page)];
  const pages = [];
  let resource;
  for (const diagram of selected)
  {
    const meta = { index: diagram.index, id: diagram.attrs.id ?? null, name: diagram.attrs.name ?? null };
    const checked = checkPage(decompressDiagram(diagram.body), meta, config);
    pages.push(pageReport(checked, offset));
    if (focus !== undefined)
    {
      if (focus >= checked.findings.length) throw new Error("Finding index out of range");
      resource = { type: "resource", resource: { uri: `drawio-drc://focus/${meta.index}/${focus}.svg`,
        mimeType: "image/svg+xml", text: focusSvg(checked.scene, checked.findings[focus]) } };
    }
  }
  return { pages, resource };
}

export function check(path, options)
{
  assertPath(path);
  return inspectPages(read(path), workspaceConfig(), options);
}

export function create(path, content)
{
  if (typeof path !== "string" || path.trim() === "" || /[\\/]$/.test(path))
  {
    throw new Error("path must name a diagram file");
  }

  if (extname(basename(path)) === "") path += ".drawio";
  if (!/\.drawio$/i.test(path))
  {
    throw new Error("Use a .drawio path. For SVG or PNG, open it in VS Code and use Draw.io: Convert To…");
  }

  const target = resolve(path);
  const xml = asMxfile(content);
  const config = workspaceConfig();
  const drc = config.onSave ? inspectPages(xml, config).pages : null;
  mkdirSync(dirname(target), { recursive: true });

  try
  {
    writeAtomic(target, xml);
  }
  catch (error)
  {
    if (error.code === "EEXIST") throw new Error(`Diagram already exists: ${path}`);
    throw error;
  }

  return { path: relative(process.cwd(), target) || target, drc };
}

export function setPage(path, page, content, preserveConnections = false)
{
  if (imageFormat(path) != null)
  {
    throw new Error("Use Draw.io: Export To… in VS Code to save a .drawio copy before editing it with MCP.");
  }

  if (typeof content !== "string" || inspectXml(content).root.name !== "mxGraphModel")
  {
    throw new Error("set_page content must be a single mxGraphModel element");
  }

  const target = realpathSync(path);
  const original = readFileSync(target);
  const oldXml = asMxfile(original.toString("utf8"));
  const { text, ...result } = replacePageXml(oldXml, page, content.trim());
  const config = workspaceConfig();
  if (config.onSave || preserveConnections)
  {
    const { xml, ...meta } = getPageXml(oldXml, page);
    const checked = checkPage(content, meta, config, xml);
    if (preserveConnections && checked.changes.length)
    {
      throw new Error("Page not written. Connectivity changed: " + JSON.stringify(checked.changes.slice(0, 40)));
    }
    result.drc = [pageReport(checked, 0)];
  }
  writeAtomic(target, text, original);
  return result;
}

function routeRegion(page, edge)
{
  const points = [edge.source.point, edge.target.point, ...(edge.path.points ?? edge.path.waypoints ?? [])];
  for (const end of [edge.source, edge.target])
  {
    const box = page.nodes.find(function(node) { return node.id === (end.portId ?? end.cellId); })?.bounds;
    if (box) points.push(box, { x: box.x + box.width, y: box.y + box.height });
  }
  const valid = points.filter(Boolean);
  if (!valid.length) return;
  const xs = valid.map(function(p) { return p.x; }), ys = valid.map(function(p) { return p.y; });
  const x = Math.min(...xs) - 24, y = Math.min(...ys) - 24;
  return { x, y, width: Math.max(...xs) - x + 24, height: Math.max(...ys) - y + 24, space: "page" };
}

function edgeState(edge)
{
  return { source: edge.source, target: edge.target, waypoints: edge.path.waypoints, routing: edge.routing };
}

export async function editEdge(path, options, imageHooks = {})
{
  assertPath(path);
  const { edgeId, page = "0", snapshotId, apply = false, preserveConnections = false, preview } = options;
  if (typeof page !== "string" || !page.trim()) throw new Error("page must be a non-empty string.");
  if (typeof apply !== "boolean" || typeof preserveConnections !== "boolean")
  {
    throw new Error("apply and preserveConnections must be booleans.");
  }
  if (snapshotId !== undefined && typeof snapshotId !== "string") throw new Error("snapshotId must be a string.");
  if (preview !== undefined && (!preview || typeof preview !== "object" || Array.isArray(preview) ||
      !["native", "firefox"].includes(preview.renderer ?? "native")))
  {
    throw new Error("preview requires an object with an optional native or firefox renderer.");
  }
  const destination = realpathSync(path);
  const original = readFileSync(destination);
  const sourceSnapshotId = snapshot(original);
  if (snapshotId !== undefined && snapshotId !== sourceSnapshotId)
  {
    throw new Error("The file changed since the preview. Read the updated diagram and retry.");
  }
  const oldXml = read(path, original);
  const { page: before, scene } = readGraphPages(oldXml, page, { includeOverlaps: false }).next().value;
  const originalPage = getPageXml(oldXml, String(before.index)).xml;
  const { xml, createdPorts } = editEdgeModel(originalPage, options, scene);
  const { text } = replacePageXml(oldXml, String(before.index), xml);
  const { page: after, scene: edited } = readGraphPages(text, String(before.index), { includeOverlaps: false }).next().value;
  const connectivityChanges = changedConnections(scene.pins, edited.pins);
  if (preserveConnections && connectivityChanges.length)
  {
    throw new Error("Edit changes a saved terminal, port or anchor. Clear preserveConnections to reconnect it.");
  }
  const oldEdge = before.edges.find(function(edge) { return edge.id === edgeId; });
  const newEdge = after.edges.find(function(edge) { return edge.id === edgeId; });
  const meta = { index: before.index, id: before.id, name: before.name };
  const result = { edgeId, page: meta, coordinateSpace: "page", snapshotId: sourceSnapshotId, applied: false,
    before: edgeState(oldEdge), after: edgeState(newEdge), connectivityChanged: connectivityChanges.length > 0, createdPorts };
  const model = Buffer.from(text);
  const pageOptions = { page: String(before.index) };
  let attachment;
  if (preview)
  {
    const renderer = preview.renderer === "firefox" ? imageHooks.renderDiagram : imageHooks.renderModelPreview;
    if (!renderer) throw new Error("Preview renderer unavailable.");
    const region = preview.region === undefined ? routeRegion(after, newEdge) : validateRegion({ ...preview.region, space: "page" });
    const scale = preview.scale !== undefined ? preview.scale :
      (region ? Math.min(1, 1200 / Math.max(region.width, region.height)) : undefined);
    validateViewportOptions({ region, scale });
    const { bytes, ...metadata } = await renderer("preview.drawio", "png", { ...pageOptions, region, scale }, model);
    if (bytes.length > 8 * 1024 * 1024) throw new Error("Preview exceeds 8 MiB. Select a smaller region or scale.");
    result.preview = metadata;
    attachment = { type: "image", mimeType: "image/png", data: bytes.toString("base64") };
  }
  if (apply && xml !== originalPage)
  {
    const format = imageFormat(path);
    let data = model;
    if (format)
    {
      if (!imageHooks.renderDiagram) throw new Error("Saving an editable image requires the Firefox renderer.");
      const { bytes, coverage } = await imageHooks.renderDiagram("preview.drawio", format, pageOptions, model);
      if (coverage?.omittedImages) throw new Error("Firefox omitted linked images. Embed those images before saving the diagram as an editable image.");
      data = format === "png" ? embedPngDiagram(bytes, text) : embedSvgDiagram(bytes, text);
      if (data.length > 64 * 1024 * 1024) throw new Error("The edited image exceeds 64 MiB.");
    }
    const config = workspaceConfig();
    if (config.onSave) result.drc = [pageReport(checkPage(xml, meta, config, originalPage), 0)];
    writeAtomic(destination, data, original);
    result.applied = true;
    result.snapshotId = snapshot(data);
  }
  return { result, attachment };
}

function embedSvgDiagram(bytes, xml)
{
  // Attribute whitespace must round-trip through the editor's XML parser.
  const content = escapeXml(xml).replace(/\r/g, "&#13;").replace(/\t/g, "&#9;");
  const svg = bytes.toString("utf8").replace(/^<svg(?=\s|>)/, function() { return '<svg content="' + content + '"'; });
  if (!svg.startsWith("<svg content=")) throw new Error("Firefox did not return an SVG document.");
  return Buffer.from(svg);
}
