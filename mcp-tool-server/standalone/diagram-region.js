export { savedSvgViewport } from "./svg-viewport.js";

export function validateRegion(region)
{
  if (region === undefined) return;
  if (!region || ![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
      region.width <= 0 || region.height <= 0 || !Number.isFinite(region.x + region.width) ||
      !Number.isFinite(region.y + region.height) || !["page", "image"].includes(region.space ?? "page"))
  {
    throw new Error("region requires finite x, y, positive width and height, and space page or image.");
  }
  return { ...region, space: region.space ?? "page" };
}

function intersects(a, b)
{
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

// Clip the segment's parameter interval against each pair of rectangle sides.
function crosses(a, b, region)
{
  let lo = 0, hi = 1;
  for (const [axis, extent] of [["x", "width"], ["y", "height"]])
  {
    const delta = b[axis] - a[axis];
    const start = region[axis] - a[axis], end = start + region[extent];
    if (delta === 0)
    {
      if (start > 0 || end < 0) return false;
      continue;
    }
    const p = start / delta, q = end / delta;
    lo = Math.max(lo, Math.min(p, q));
    hi = Math.min(hi, Math.max(p, q));
    if (hi < lo) return false;
  }
  return true;
}

export function pageContentBounds(page)
{
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function add(p, width = 0, height = 0)
  {
    if (!p) return;
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x + width);
    bottom = Math.max(bottom, p.y + height);
  }
  for (const section of [page.nodes, page.labels])
  {
    for (const record of section)
    {
      if (record.visible && record.bounds) add(record.bounds, record.bounds.width, record.bounds.height);
    }
  }
  for (const edge of page.edges)
  {
    if (!edge.visible) continue;
    add(edge.source.point);
    add(edge.target.point);
    for (const point of edge.path.points ?? edge.path.waypoints ?? []) add(point);
    add(edge.labelPosition);
    if (edge.labelBounds) add(edge.labelBounds, edge.labelBounds.width, edge.labelBounds.height);
  }
  return left === Infinity ? null : { x: left, y: top, width: right - left, height: bottom - top };
}

function inPageSpace(page, region, viewport)
{
  if (region?.space !== "image") return region;
  if (viewport?.page?.index !== page.index || (viewport.page.id != null && viewport.page.id !== page.id))
  {
    throw new Error("Image metadata must refer to the selected diagram page.");
  }
  const { scaleX, scaleY, offsetX, offsetY } = viewport.pageToImage ?? {};
  if (![scaleX, scaleY, offsetX, offsetY].every(Number.isFinite) || scaleX <= 0 || scaleY <= 0)
  {
    throw new Error("A finite positive pageToImage scale and finite offsets are required.");
  }
  return validateRegion({ x: (region.x - offsetX) / scaleX, y: (region.y - offsetY) / scaleY,
    width: region.width / scaleX, height: region.height / scaleY, space: "page" });
}

export function filterGraphPage(page, options)
{
  const { layers, visible } = options;
  const region = inPageSpace(page, validateRegion(options.region), options.viewport);
  if (layers === undefined && visible === undefined && !region) return page;
  if (layers !== undefined && (!Array.isArray(layers) || !layers.every(function(id) { return typeof id === "string" && id.length; })))
  {
    throw new Error("layers must be an array of layer IDs or names.");
  }
  if (visible !== undefined && typeof visible !== "boolean") throw new Error("visible must be a boolean.");
  const allowed = new Set(page.layers.filter(function(layer)
  {
    return !layers || layers.includes(layer.id) || layers.includes(layer.name);
  }).map(function(layer) { return layer.id; }));
  const skipped = { nodes: 0, edges: 0, labels: 0 };
  function include(record)
  {
    return (!layers || allowed.has(record.layerId)) && (visible === undefined || visible === record.visible);
  }
  function shapes(section)
  {
    return page[section].filter(function(record)
    {
      if (!include(record)) return false;
      if (!region) return true;
      if (!record.bounds) { skipped[section]++; return false; }
      return intersects(region, record.bounds);
    });
  }
  const nodes = shapes("nodes"), labels = shapes("labels");
  const edges = page.edges.filter(function(edge)
  {
    if (!include(edge)) return false;
    if (!region) return true;
    const points = edge.path.points;
    if (!points)
    {
      skipped.edges++;
      return [edge.source.point, edge.target.point, edge.labelPosition, ...(edge.path.waypoints ?? [])].some(function(p)
      {
        return p && crosses(p, p, region);
      });
    }
    return points.some(function(p, i) { return i > 0 && crosses(points[i - 1], p, region); }) ||
      (edge.labelBounds ? intersects(edge.labelBounds, region) : edge.labelPosition && crosses(edge.labelPosition, edge.labelPosition, region));
  });
  const retainedLayers = new Set([...nodes, ...labels, ...edges].map(function(record) { return record.layerId; }));
  const retainedNodes = new Set(nodes.map(function(node) { return node.id; }));
  const indexed = new Map([...page.nodes, ...page.edges].map(function(record) { return [record.id, record]; }));
  const represented = new Set([...nodes, ...labels, ...edges].map(function(record) { return record.id; }));
  const context = new Set();
  for (const record of [...nodes, ...labels, ...edges])
  {
    let parent = indexed.get(record.parentId);
    while (parent && !represented.has(parent.id) && !context.has(parent.id))
    {
      context.add(parent.id);
      parent = indexed.get(parent.parentId);
    }
  }
  return { ...page, nodes, labels, edges,
    layers: page.layers.filter(function(layer)
    {
      return (region ? retainedLayers.has(layer.id) : allowed.has(layer.id)) &&
        (visible === undefined || layer.visible === visible || retainedLayers.has(layer.id));
    }),
    context: Array.from(context, function(id)
    {
      const { parentId, layerId, kind = "edge", label } = indexed.get(id);
      return { id, parentId, layerId, kind, label };
    }),
    overlaps: page.overlaps?.filter(function(hit)
    {
      return retainedNodes.has(hit.topId) && retainedNodes.has(hit.bottomId) && (!region || intersects(region, hit.region));
    }),
    ...(region ? { region, regionCoverage: { unresolved: skipped } } : {}) };
}
