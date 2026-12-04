import { read } from "./files.js";
import { readGraphPages } from "./diagram-graph.js";
import { savedSvgViewport } from "./diagram-region.js";
import { inverseMatrix, mapRect, viewport } from "../src/image-viewport.js";
import { svgToPng } from "../src/svg-raster.js";

function escape(value)
{
  return String(value).replace(/[&<>"']/g, function(c)
  {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c];
  });
}

function paint(value, fallback)
{
  return /^(?:#[0-9a-f]{3,8}|[a-z]+)$/i.test(value ?? "") && value !== "inherit" ? value : fallback;
}

function numeric(raw, fallback)
{
  const value = Number(raw);
  return raw != null && Number.isFinite(value) ? value : fallback;
}

function opacity(percent)
{
  return Math.max(0, Math.min(1, numeric(percent, 100) / 100));
}

function label(text, point, style, color)
{
  if (!text || !point) return "";
  const lines = text.split("\n");
  const size = Math.max(1, numeric(style.fontSize, 12)), step = size * 1.15;
  const anchor = style.align === "left" ? "start" : style.align === "right" ? "end" : "middle";
  const bold = numeric(style.fontStyle, 0) & 1 ? ' font-weight="bold"' : "";
  const first = point.y + size * 0.32 - (lines.length - 1) * step / 2;
  const spans = lines.map(function(line, i)
  {
    return '<tspan x="' + point.x + '" y="' + (first + i * step) + '">' + escape(line) + '</tspan>';
  });
  return '<text text-anchor="' + anchor + '" font-family="Liberation Sans" font-size="' + size +
    '" fill="' + paint(color, "#222222") + '"' + bold + '>' + spans.join("") + '</text>';
}

function vertex(node, style, coverage)
{
  const box = node.unrotatedBounds ?? node.bounds;
  if (!box || node.boundsBasis === "unresolved" || node.boundsBasis === "untransformed")
  {
    if (node.kind === "label" && node.position) return label(node.label, node.position, style, node.colors?.text);
    coverage.skippedCells++;
    return "";
  }
  const { x, y, width, height } = box;
  const cx = x + width / 2, cy = y + height / 2;
  let shape = "";
  const group = node.shape === "group";
  const textOnly = node.kind === "label" || style.text === "1" || style.shape === "text" || style.edgeLabel === "1";
  if (!textOnly && !(group && !node.colors?.fill && !node.colors?.stroke))
  {
    const attrs = ' fill="' + paint(node.colors?.fill, group ? "none" : "#ffffff") + '" fill-opacity="' + opacity(style.fillOpacity) +
      '" stroke="' + paint(node.colors?.stroke, group ? "none" : "#222222") + '" stroke-opacity="' + opacity(style.strokeOpacity) +
      '" stroke-width="' + Math.max(0, numeric(style.strokeWidth, 1)) + '"' + (style.dashed === "1" ? ' stroke-dasharray="4 3"' : '');
    if (node.shape === "ellipse" || node.shape === "doubleEllipse")
    {
      shape = '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + width / 2 + '" ry="' + height / 2 + '"' + attrs + '/>';
    }
    else if (node.shape === "rhombus")
    {
      shape = '<polygon points="' + cx + ',' + y + ' ' + (x + width) + ',' + cy + ' ' + cx + ',' + (y + height) +
        ' ' + x + ',' + cy + '"' + attrs + '/>';
    }
    else if (node.shape === "line")
    {
      const vertical = style.direction === "north" || style.direction === "south" || (width === 0 && height > 0);
      shape = vertical ? '<line x1="' + cx + '" y1="' + y + '" x2="' + cx + '" y2="' + (y + height) + '"' + attrs + '/>' :
        '<line x1="' + x + '" y1="' + cy + '" x2="' + (x + width) + '" y2="' + cy + '"' + attrs + '/>';
    }
    else
    {
      if (node.shape && !["rectangle", "group", "swimlane"].includes(node.shape)) coverage.approximatedShapes++;
      const radius = style.rounded === "1" ? Math.min(width, height) * 0.1 : 0;
      shape = '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height + '" rx="' + radius + '"' + attrs + '/>';
    }
  }
  const pos = node.position ?? { x: style.align === "left" ? x + 2 : style.align === "right" ? x + width - 2 : cx, y: cy };
  const transform = node.rotation ? ' transform="rotate(' + node.rotation + ' ' + cx + ' ' + cy + ')"' : "";
  return '<g' + transform + '>' + shape + label(node.label, pos, style, node.colors?.text) + '</g>';
}

function arrowhead(tip, from, size, color)
{
  const length = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (!length) return "";
  const dx = (tip.x - from.x) * size / length, dy = (tip.y - from.y) * size / length;
  const baseX = tip.x - dx, baseY = tip.y - dy;
  return '<polygon fill="' + color + '" points="' + tip.x + ',' + tip.y + ' ' + (baseX - dy / 2) + ',' +
    (baseY + dx / 2) + ' ' + (baseX + dy / 2) + ',' + (baseY - dx / 2) + '"/>';
}

function edgeDrawing(edge, style, nodes, coverage)
{
  let points = edge.path.points;
  if (!points)
  {
    const endpoint = function(terminal)
    {
      if (terminal.point) return terminal.point;
      const box = nodes.get(terminal.portId ?? terminal.cellId)?.bounds;
      if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const source = endpoint(edge.source), target = endpoint(edge.target);
    if (!source || !target)
    {
      coverage.skippedCells++;
      return "";
    }
    points = [source, ...(edge.path.waypoints ?? []), target];
    coverage.approximatedRoutes++;
  }
  else if (edge.path.basis !== "model") coverage.approximatedRoutes++;
  const color = paint(edge.colors?.stroke, "#222222");
  const caption = label(edge.label, edge.labelPosition ?? points[Math.floor(points.length / 2)], style, edge.colors?.text);
  if (color === "none" || style.strokeOpacity === "0") return caption;
  const dash = style.dashed === "1" ? ' stroke-dasharray="4 3"' : "";
  const coords = points.map(function(p) { return p.x + "," + p.y; }).join(" ");
  const line = '<polyline points="' + coords + '" fill="none" stroke="' + color +
    '" stroke-width="' + Math.max(0, numeric(style.strokeWidth, 1)) + '"' + dash + '/>';
  const start = edge.startArrow !== "none" ? arrowhead(points[0], points[1], numeric(style.startSize, 6), color) : "";
  const end = edge.endArrow !== "none" ? arrowhead(points.at(-1), points.at(-2), numeric(style.endSize, 6), color) : "";
  return '<g opacity="' + opacity(style.strokeOpacity) + '">' + line + start + end + '</g>' + caption;
}

export function savedImageViewport(path, sourceBytes)
{
  const svg = sourceBytes.toString("utf8");
  try
  {
    function* pages()
    {
      for (const { page } of readGraphPages(read(path, sourceBytes), undefined, { includeOverlaps: false })) yield page;
    }
    return savedSvgViewport(svg, pages());
  }
  catch
  {
    // A readable SVG can have absent or obsolete editable metadata.
    return null;
  }
}

export async function renderModelPreview(path, format, options, sourceBytes)
{
  const { page, scene } = readGraphPages(read(path, sourceBytes), options.page ?? "0", { includeOverlaps: false }).next().value;
  const content = page.contentBounds ?? { x: 0, y: 0, width: 1, height: 1 };
  const full = { x: content.x - 4, y: content.y - 4, width: content.width + 8, height: content.height + 8, space: "page" };
  let region = options.region ?? full;
  if (region.space === "image") region = mapRect(region, inverseMatrix(viewport(full, 1, true).matrix), "page");
  const { width, height, matrix } = viewport(region, options.scale, options.scale === undefined && options.region === undefined);
  const nodes = new Map(page.nodes.map(function(node) { return [node.id, node]; }));
  const coverage = { geometry: "approximate", approximatedShapes: 0, approximatedRoutes: 0, skippedCells: 0, labels: "plain-text" };
  const entries = [...page.nodes, ...page.labels, ...page.edges].filter(function(entry) { return entry.visible === true; });
  entries.sort(function(a, b) { return scene.cells.get(a.id).order - scene.cells.get(b.id).order; });
  const body = entries.map(function(entry)
  {
    const { style } = scene.cells.get(entry.id);
    const markup = entry.path ? edgeDrawing(entry, style, nodes, coverage) : vertex(entry, style, coverage);
    return '<g data-cell-id="' + escape(entry.id) + '" opacity="' + opacity(style.opacity) + '">' + markup + '</g>';
  }).join("");
  const attributes = { width: String(width), height: String(height), xmlns: "http://www.w3.org/2000/svg" };
  const box = [region.x, region.y, region.width, region.height].join(" ");
  const svg = '<svg xmlns="' + attributes.xmlns + '" width="' + width + '" height="' + height +
    '" viewBox="' + box + '" preserveAspectRatio="none">' +
    '<rect x="' + region.x + '" y="' + region.y + '" width="' + region.width + '" height="' + region.height +
    '" fill="' + paint(page.backgroundColor, "#ffffff") + '"/>' + body + '</svg>';
  const bytes = format === "svg" ? Buffer.from(svg) : (await svgToPng(svg, { attributes })).bytes;
  return { bytes, width, height, renderer: "native", mimeType: format === "png" ? "image/png" : "image/svg+xml",
    page: { index: page.index, id: page.id, name: page.name }, pageToImage: matrix, mappingBasis: "model", region, coverage };
}
