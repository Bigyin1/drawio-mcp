import { escapeXml } from "../../shared/semantic/xml-writer.js";
import { plainText, pointDistance, readScene, samePin } from "./drc-model.js";

const round = function(n) { return Math.round(n * 100) / 100; };
const bounds = function(a, b)
{
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
};
const midpoint = function(box) { return { x: box.x + box.w / 2, y: box.y + box.h / 2 }; };

// Clip a segment to an axis-aligned rectangle in page coordinates.
function clip(seg, box)
{
  let lo = 0, hi = 1;
  for (const [key, extent] of [["x", "w"], ["y", "h"]])
  {
    const start = seg.a[key], delta = seg.b[key] - start;
    const min = box[key], max = min + box[extent];
    if (delta === 0)
    {
      if (start < min || start > max) return null;
      continue;
    }
    const a = (min - start) / delta, b = (max - start) / delta;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    if (hi < lo) return null;
  }
  const at = function(t)
  {
    return { x: seg.a.x + t * (seg.b.x - seg.a.x), y: seg.a.y + t * (seg.b.y - seg.a.y) };
  };
  return bounds(at(lo), at(hi));
}

function boxDistance(seg, box)
{
  if (clip(seg, box)) return 0;
  let d = Infinity;
  for (const p of [seg.a, seg.b])
  {
    d = Math.min(d, Math.hypot(Math.max(box.x - p.x, p.x - box.x - box.w, 0),
      Math.max(box.y - p.y, p.y - box.y - box.h, 0)));
  }
  for (const x of [box.x, box.x + box.w])
  {
    for (const y of [box.y, box.y + box.h]) d = Math.min(d, pointDistance({ x, y }, seg));
  }
  return d;
}

function parallel(a, b)
{
  const dx = (a.b.x - a.a.x) / a.length, dy = (a.b.y - a.a.y) / a.length;
  const bx = b.b.x - b.a.x, by = b.b.y - b.a.y;
  // XML often rounds fractional connection positions. Allow 0.1 unit
  // drift over a segment, independently of its length.
  if (Math.abs(dx * by - dy * bx) > 0.1) return;
  const x = b.a.x - a.a.x, y = b.a.y - a.a.y;
  const start = x * dx + y * dy, end = start + bx * dx + by * dy;
  const lo = Math.max(0, Math.min(start, end)), hi = Math.min(a.length, Math.max(start, end));
  if (hi <= lo) return;
  const offset = y * dx - x * dy;
  const p = { x: a.a.x + lo * dx, y: a.a.y + lo * dy };
  const q = { x: a.a.x + hi * dx, y: a.a.y + hi * dy };
  const region = bounds(p, q);
  const other = bounds({ x: p.x - dy * offset, y: p.y + dx * offset }, { x: q.x - dy * offset, y: q.y + dx * offset });
  const minX = Math.min(region.x, other.x), minY = Math.min(region.y, other.y);
  return { run: hi - lo, separation: Math.abs(offset), at: midpoint(region),
    region: { x: minX, y: minY, w: Math.max(region.x + region.w, other.x + other.w) - minX,
      h: Math.max(region.y + region.h, other.y + other.h) - minY } };
}

function endPoint(edge, side)
{
  return side === "source" ? edge.segments[0].a : edge.segments.at(-1).b;
}

function hasArrow(edge, side)
{
  return (edge.cell.style[side === "source" ? "startArrow" : "endArrow"] ??
    (side === "source" ? "none" : "classic")) !== "none";
}

function contains(box, p)
{
  return p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h;
}

// Follow a shared pin only up to the first fork. Coincidences after two
// wires have separated are independent findings.
function commonTrunks(a, b)
{
  const trunks = [];
  if (samePin(a.ends.source, b.ends.source) && samePin(a.ends.target, b.ends.target)) return trunks;
  for (const side of ["source", "target"])
  {
    if (!samePin(a.ends[side], b.ends[side])) continue;
    const reverse = side === "target";
    const path = function(edge)
    {
      return reverse ? edge.segments.map(function(s) { return s.a; }).reverse() : edge.segments.map(function(s) { return s.b; });
    };
    let p = endPoint(a, side);
    const q = endPoint(b, side);
    if (Math.hypot(p.x - q.x, p.y - q.y) > 0.1) continue;
    const A = path(a), B = path(b);
    let i = 0, j = 0;
    while (i < A.length && j < B.length)
    {
      const da = Math.hypot(A[i].x - p.x, A[i].y - p.y), db = Math.hypot(B[j].x - p.x, B[j].y - p.y);
      const near = da <= db ? A[i] : B[j], far = da <= db ? B[j] : A[i];
      if (pointDistance(near, { a: p, b: far, length: Math.max(da, db) }) > 0.1) break;
      if (Math.min(da, db) > 0) trunks.push({ a: p, b: near, length: Math.min(da, db) });
      p = near;
      if (da <= db + 0.01) i++;
      if (db <= da + 0.01) j++;
    }
  }
  return trunks;
}

function related(scene, shape, edge)
{
  for (const side of ["source", "target"])
  {
    const pin = edge.ends[side];
    let cell = scene.cells.get(pin.port ?? pin.cell);
    while (cell)
    {
      if (cell === shape) return true;
      cell = scene.cells.get(cell.a.parent);
    }
  }
  return false;
}

export function changedConnections(before, after)
{
  const changes = [];
  for (const id of new Set([...before.keys(), ...after.keys()]))
  {
    const oldPins = before.get(id) ?? null, newPins = after.get(id) ?? null;
    if (JSON.stringify(oldPins) !== JSON.stringify(newPins)) changes.push({ id, before: oldPins, after: newPins });
  }
  return changes;
}

export function checkPage(xml, page, config, previous)
{
  const scene = readScene(xml);
  const { rules } = config;
  const excluded = new Set();
  for (const cell of scene.cells.values())
  {
    if (cell.id === cell.layerId && (config.excludeLayers.includes(cell.id) ||
        config.excludeLayers.includes(plainText(cell.value, cell.style.html === "1")))) excluded.add(cell.id);
  }
  if (excluded.size)
  {
    const included = function(record) { return !excluded.has(scene.cells.get(record.id)?.layerId); };
    scene.edges = scene.edges.filter(included);
    scene.shapes = scene.shapes.filter(included);
    scene.labels = scene.labels.filter(included);
    scene.skipped = scene.skipped.filter(function(id) { return included({ id }); });
  }
  const findings = [], seen = new Set();
  const junctions = new Map();
  const changes = previous === undefined ? [] : changedConnections(readScene(previous).pins, scene.pins);
  function add(rule, cells, region, basis, details)
  {
    const level = rules[rule].level;
    if (level === "off" || config.ignore.some(function(e)
    {
      return e.rule === rule && (e.page == null || e.page === page.id) && e.cells.every(function(id) { return cells.includes(id); });
    })) return;
    const location = region && { x: round(region.x), y: round(region.y), w: round(region.w), h: round(region.h) };
    if (rule === "apparent-junction")
    {
      // Both free wire ends can report the same contact. Group contacts that
      // share an entity within tolerance; keep the individual evidence.
      const tolerance = rules[rule].tolerance;
      const [edgeId, candidateId] = cells;
      const existing = cells.flatMap(function(id) { return junctions.get(id) ?? []; }).find(function(hit)
      {
        return Math.hypot(hit.region.x - location.x, hit.region.y - location.y) <= tolerance;
      });
      const hit = existing ?? { rule, level, cells: [], region: location, basis, ...details, contacts: [] };
      if (!existing) findings.push(hit);
      if (basis === "estimate") hit.basis = basis;
      if (hit.contacts.length < 100)
      {
        hit.contacts.push({ edgeId, end: details.end, candidateId, attachedTo: details.attachedTo ?? null });
      }
      else hit.truncated = true;
      for (const id of cells)
      {
        if (hit.cells.includes(id)) continue;
        hit.cells.push(id);
        const list = junctions.get(id) ?? [];
        list.push(hit);
        junctions.set(id, list);
      }
      if (config.profile === "manual" && level !== "error")
      {
        const simple = hit.cells.length === 2 && hit.contacts.every(function(contact) { return contact.attachedTo == null; });
        hit.level = simple ? "info" : level;
      }
      return;
    }
    const key = JSON.stringify([rule, cells, location]);
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ rule, level, cells, region: location, basis, ...details });
  }
  for (const { id, before, after } of changes)
  {
    const route = scene.cells.get(id)?.route;
    add("connectivity-change", [id], route ? bounds(endPoint(route, "source"), endPoint(route, "target")) : null,
      "model", { before, after });
  }
  let comparisons = 0;
  const limit = {};
  function tick()
  {
    if (++comparisons > 2000000 || findings.length >= 1000) throw limit;
  }
  function checkWires()
  {
    for (const [i, edge] of scene.edges.entries())
    {
      for (let j = i + 1; j < scene.edges.length; j++)
      {
        const other = scene.edges[j];
        const ids = [edge.id, other.id];
        const trunks = commonTrunks(edge, other);
        const basis = edge.approximate || other.approximate ? "estimate" : "model";
        for (const a of edge.segments)
        {
          for (const b of other.segments)
          {
            tick();
            const p = parallel(a, b);
            if (!p) continue;
            const gap = Math.max(0, p.separation - (edge.width + other.width) / 2);
            if (p.separation <= 0.1 && trunks.some(function(t) { return pointDistance(p.at, t) <= 0.1; })) continue;
            const rule = p.separation <= 0.1 ? "shared-trace" : "wire-clearance";
            if (p.run >= rules[rule].minRun && (rule === "shared-trace" || gap < rules[rule].minGap))
            {
              add(rule, ids, p.region, basis, { gap: round(gap), run: round(p.run) });
            }
          }
        }
        // An endpoint hitting an unrelated wire looks like a connected tee.
        for (const [loose, wire] of [[edge, other], [other, edge]])
        {
          for (const side of ["source", "target"])
          {
            const p = endPoint(loose, side), tolerance = rules["apparent-junction"].tolerance;
            if (loose.ends[side].cell === wire.id || ["source", "target"].some(function(end)
            {
              const q = endPoint(wire, end);
              return samePin(loose.ends[side], wire.ends[end]) && Math.hypot(p.x - q.x, p.y - q.y) <= tolerance;
            })) continue;
            if (wire.segments.some(function(seg)
            {
              tick();
              return pointDistance(p, seg) <= tolerance;
            }))
            {
              add("apparent-junction", [loose.id, wire.id], bounds(p, p), basis,
                { end: side, attachedTo: loose.ends[side].port ?? loose.ends[side].cell });
            }
          }
        }
        for (const side of ["source", "target"])
        {
          if (!hasArrow(edge, side)) continue;
          const p = endPoint(edge, side);
          for (const end of ["source", "target"])
          {
            if (!hasArrow(other, end) || samePin(edge.ends[side], other.ends[end])) continue;
            const q = endPoint(other, end);
            if (Math.hypot(p.x - q.x, p.y - q.y) < (edge.width + other.width) / 2)
            {
              add("hidden-arrow", ids, bounds(p, q), "estimate", { ends: [side, end] });
            }
          }
        }
      }
      for (const shape of scene.shapes)
      {
        tick();
        if (related(scene, shape, edge)) continue;
        const { box, style } = shape;
        const inset = Math.min(1, box.w / 4, box.h / 4);
        const inside = { x: box.x + inset, y: box.y + inset, w: box.w - 2 * inset, h: box.h - 2 * inset };
        for (const seg of edge.segments)
        {
          tick();
          const hit = clip(seg, inside);
          if (hit && Math.hypot(hit.w, hit.h) > 1)
          {
            add("wire-through-shape", [edge.id, shape.id], hit, "estimate", {});
          }
        }
        for (const side of ["source", "target"])
        {
          const p = endPoint(edge, side);
          if (shape.order > edge.cell.order && hasArrow(edge, side) && style.fillColor !== "none" &&
              isOpaque(style.fillOpacity) && isOpaque(style.opacity) &&
              contains(inside, p))
          {
            add("hidden-arrow", [edge.id, shape.id], bounds(p, p), "estimate", { end: side });
          }
          const pin = edge.ends[side];
          const alternatePort = shape.g?.relative === "1" && (pin.cell === shape.a.parent ||
            scene.cells.get(pin.port ?? pin.cell)?.a.parent === shape.a.parent);
          if ((pin.cell == null || alternatePort) && (shape.a.connectable ?? style.connectable) !== "0")
          {
            const tol = rules["apparent-junction"].tolerance;
            const border = Math.min(Math.abs(p.x - box.x), Math.abs(p.x - box.x - box.w),
              Math.abs(p.y - box.y), Math.abs(p.y - box.y - box.h));
            if ((border <= tol || alternatePort && contains(box, p)) &&
                p.x >= box.x - tol && p.x <= box.x + box.w + tol && p.y >= box.y - tol && p.y <= box.y + box.h + tol)
            {
              add("apparent-junction", [edge.id, shape.id], bounds(p, p), "estimate", { end: side, attachedTo: pin.port ?? pin.cell });
            }
          }
        }
      }
    }
  }
  function checkLabels()
  {
    const ambiguity = rules["ambiguous-label"];
    for (const label of scene.labels)
    {
      tick();
      const { id, owner, box } = label;
      const cell = scene.cells.get(id);
      const background = cell.style.labelBackgroundColor ?? (label.free ? cell.style.fillColor : null);
      if (label.clipped) add("text-overflow", [id], box, "estimate", { text: label.text, frame: label.frame });
      const nearby = [];
      for (const edge of scene.edges)
      {
        if (edge !== owner && cell.order > edge.cell.order && background && background !== "none" && isOpaque(cell.style.opacity))
        {
          for (const side of ["source", "target"])
          {
            const p = endPoint(edge, side);
            if (hasArrow(edge, side) && contains(box, p))
            {
              add("hidden-arrow", [edge.id, id], bounds(p, p), "estimate", { end: side });
            }
          }
        }
        if (!owner && !label.free && related(scene, scene.cells.get(id), edge)) continue;
        let distance = Infinity;
        for (const seg of edge.segments)
        {
          tick();
          distance = Math.min(distance, Math.max(0, boxDistance(seg, box) - edge.width / 2));
        }
        if (edge !== owner && distance < rules["label-clearance"].minGap)
        {
          add("label-clearance", [id, edge.id], box, "estimate", { gap: round(distance), text: label.text });
        }
        if (edge === owner || distance <= ambiguity.radius) nearby.push({ edge, distance });
      }
      if ((!label.free && !owner) || nearby.length < 2) continue;
      nearby.sort(function(a, b) { return a.distance - b.distance; });
      const first = owner ? nearby.find(function(e) { return e.edge === owner; }) : nearby[0];
      const next = nearby.find(function(e)
      {
        if (e === first || !first) return false;
        const distance = Math.min(e.distance + e.edge.width / 2, first.distance + first.edge.width / 2);
        return !commonTrunks(first.edge, e.edge).some(function(trunk)
        {
          return boxDistance(trunk, box) <= distance + 0.1;
        });
      });
      if (first && next && next.distance <= ambiguity.radius && next.distance <= first.distance + ambiguity.maxDifference)
      {
        const ids = [...new Set([id, first.edge.id, next.edge.id])];
        add("ambiguous-label", ids, box, "estimate", { text: label.text, owner: owner?.id ?? null,
          candidates: [first, next].map(function(e) { return { id: e.edge.id, gap: round(e.distance) }; }) });
      }
    }
  }
  let truncated = false;
  const enabled = function(...names) { return names.some(function(name) { return rules[name].level !== "off"; }); };
  try
  {
    if (enabled("wire-clearance", "shared-trace", "apparent-junction", "wire-through-shape", "hidden-arrow")) checkWires();
    if (enabled("label-clearance", "ambiguous-label", "text-overflow", "hidden-arrow")) checkLabels();
  }
  catch (error)
  {
    if (error !== limit) throw error;
    truncated = true;
  }
  if (config.profile === "manual")
  {
    const rank = { error: 0, warning: 1, info: 2 };
    findings.sort(function(a, b) { return rank[a.level] - rank[b.level]; });
  }
  return { page, findings, changes, scene, coverage: { analyzedEdges: scene.edges.length,
    skippedCells: scene.skipped, excludedLayers: [...excluded], truncated } };
}

function isOpaque(value)
{
  return value == null || Number(value) === 100;
}

export function focusSvg(scene, finding)
{
  if (!finding.region) throw new Error("This finding has no visible region");
  const { x, y, w, h } = finding.region;
  const view = { x: x - 30, y: y - 30, w: w + 60, h: h + 60 };
  const ids = new Set(finding.cells);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="${view.x} ${view.y} ${view.w} ${view.h}">`,
    '<rect x="0" y="0" width="100%" height="100%" fill="white" transform="translate(' + view.x + ' ' + view.y + ')"/>'];
  for (const shape of scene.shapes)
  {
    const b = shape.box;
    if (b.x + b.w < view.x || b.x > view.x + view.w || b.y + b.h < view.y || b.y > view.y + view.h) continue;
    const color = ids.has(shape.id) ? "#c13a24" : "#b7bfca";
    out.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="${color}"/>`);
  }
  for (const edge of scene.edges)
  {
    const color = ids.has(edge.id) ? (edge.id === finding.cells[0] ? "#b83332" : "#164ba6") : "#aaa";
    for (const seg of edge.segments)
    {
      if (clip(seg, view)) out.push(`<path d="M${seg.a.x} ${seg.a.y}L${seg.b.x} ${seg.b.y}" stroke="${color}" stroke-width="${edge.width}"/>`);
    }
  }
  for (const label of scene.labels)
  {
    const b = label.box;
    if (b.x > view.x + view.w || b.x + b.w < view.x || b.y > view.y + view.h || b.y + b.h < view.y) continue;
    out.push(`<text x="${b.x}" y="${b.y + Math.min(12, b.h)}" font-size="11" fill="${ids.has(label.id) ? "#96271b" : "#465260"}">${escapeXml(label.text)}</text>`);
  }
  out.push(`<rect x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" fill="none" stroke="#dc8210" stroke-dasharray="3 2"/></svg>`);
  return out.join("");
}
