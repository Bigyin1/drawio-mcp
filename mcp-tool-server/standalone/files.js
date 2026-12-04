import { createHash, randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { inspectXml } from "../src/inspect-xml.js";
import { assertPagePath, decompressDiagram, findPage, getPageXml, parseDiagrams, replacePageXml } from "../src/pages.js";
import { readPngDiagram } from "./png.js";
import { workspaceConfig } from "./drc-config.js";
import { checkPage, focusSvg } from "./drc.js";
import { describeGraph, readGraphPages } from "./diagram-graph.js";
import { filterGraphPage, savedSvgViewport, validateRegion } from "./diagram-region.js";
import { queryDiagramSchema, queryGraph } from "./diagram-query.js";

export { queryDiagramSchema };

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

export function describe(path, page, options = {})
{
  assertPath(path);
  const bytes = readFileSync(path);
  const xml = read(path, bytes);
  const region = validateRegion(options.region);
  const { imageMetadata } = options;
  const snapshotId = createHash("sha256").update(bytes).digest("hex");
  if (imageMetadata !== undefined && imageMetadata?.snapshotId !== snapshotId)
  {
    throw new Error("Image metadata belongs to a different file snapshot. Request a fresh image.");
  }
  let viewport = imageMetadata ? { page: imageMetadata.page, pageToImage: imageMetadata.pageToImage, basis: "image-metadata" } : null;
  const graph = describeGraph(xml, page);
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
  const xml = read(path);
  const config = options.mode === "neighbors" && (options.trace === "visual" || options.includeVisualCandidates === true)
    ? workspaceConfig() : undefined;
  return queryGraph(xml, options, config?.rules["apparent-junction"].tolerance, config?.excludeLayers);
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
