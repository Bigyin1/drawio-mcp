import { SaxesParser } from "saxes";

const IDENTITY = [1, 0, 0, 1, 0, 0];
const numberPattern = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/g;

function numbers(value)
{
  if (typeof value !== "string" || value.replace(numberPattern, "").replace(/[\s,]/g, "")) return [];
  return (value.match(numberPattern) ?? []).map(Number);
}

function multiply([a, b, c, d, x, y], [e, f, g, h, u, v])
{
  return [a*e+c*f, b*e+d*f, a*g+c*h, b*g+d*h, a*u+c*v+x, b*u+d*v+y];
}

function transformed(matrix, transform)
{
  if (!transform || !matrix) return matrix;
  let rest = transform.trim();
  while (rest)
  {
    const match = /^(matrix|translate|scale|rotate)\s*\(([^()]*)\)[\s,]*/.exec(rest);
    if (!match) return;
    const args = numbers(match[2]);
    const [a, b, c] = args;
    let local;
    if (match[1] === "matrix" && args.length === 6) local = args;
    if (match[1] === "translate" && [1, 2].includes(args.length)) local = [1, 0, 0, 1, a, b ?? 0];
    if (match[1] === "scale" && [1, 2].includes(args.length)) local = [a, 0, 0, b ?? a, 0, 0];
    if (match[1] === "rotate" && [1, 3].includes(args.length))
    {
      const cos = Math.cos(a * Math.PI / 180), sin = Math.sin(a * Math.PI / 180), x = b ?? 0, y = c ?? 0;
      local = [cos, sin, -sin, cos, x - cos*x + sin*y, y - sin*x - cos*y];
    }
    if (!local?.every(Number.isFinite)) return;
    matrix = multiply(matrix, local);
    rest = rest.slice(match[0].length);
  }
  return matrix;
}

function length(value)
{
  if (typeof value !== "string" || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:px)?$/.test(value)) return NaN;
  return parseFloat(value);
}

function rootMatrix(attrs)
{
  const v = numbers(attrs.viewBox);
  if (!v.length) return attrs.viewBox ? undefined : IDENTITY;
  if (v.length !== 4 || !(v[2] > 0 && v[3] > 0)) return;
  let sx = (attrs.width == null ? v[2] : length(attrs.width)) / v[2];
  let sy = (attrs.height == null ? v[3] : length(attrs.height)) / v[3];
  if (!(sx > 0 && sy > 0)) return;
  let tx = 0, ty = 0;
  const [align, fit] = (attrs.preserveAspectRatio ?? "xMidYMid meet").trim().split(/\s+/);
  if (align !== "none")
  {
    if (!/^x(Min|Mid|Max)Y(Min|Mid|Max)$/.test(align) || (fit && !["meet","slice"].includes(fit))) return;
    const scale = fit === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
    tx = (sx - scale) * v[2] * (align.includes("xMid") ? 0.5 : align.includes("xMax") ? 1 : 0);
    ty = (sy - scale) * v[3] * (align.includes("YMid") ? 0.5 : align.includes("YMax") ? 1 : 0);
    sx = sy = scale;
  }
  return [sx, 0, 0, sy, tx - v[0]*sx, ty - v[1]*sy];
}

function rectBounds(tag, attrs, [a,b,c,d,tx,ty])
{
  let x, y, w, h;
  if (tag === "ellipse")
  {
    x = length(attrs.cx ?? "0"); y = length(attrs.cy ?? "0");
    w = 2 * length(attrs.rx); h = 2 * length(attrs.ry);
  }
  else
  {
    w = length(attrs.width); h = length(attrs.height);
    x = length(attrs.x ?? "0") + w/2; y = length(attrs.y ?? "0") + h/2;
  }
  if (![x, y, w, h].every(Number.isFinite) || !(w > 0 && h > 0)) return;
  const width = tag === "ellipse" ? Math.hypot(a*w,c*h) : Math.abs(a*w) + Math.abs(c*h);
  const height = tag === "ellipse" ? Math.hypot(b*w,d*h) : Math.abs(b*w) + Math.abs(d*h);
  return { x: a*x+c*y+tx-width/2, y: b*x+d*y+ty-height/2, width, height };
}

function svgAnchors(svg)
{
  const anchors = new Map(), stack = [];
  const parser = new SaxesParser();
  parser.on("opentag", function({ name, attributes: attrs })
  {
    const tag = name.split(":").at(-1), parent = stack.at(-1), id = attrs["data-cell-id"] ?? parent?.id;
    let matrix = parent ? parent.matrix : rootMatrix(attrs);
    if ((parent && tag === "svg") || ["foreignObject","defs","symbol","clipPath","mask"].includes(tag) ||
        /(?:^|;)\s*transform\s*:/.test(attrs.style ?? "")) matrix = undefined;
    matrix = transformed(matrix, attrs.transform);
    stack.push({ matrix, id });
    if (!matrix || !id || (tag !== "rect" && tag !== "ellipse")) return;
    // The exported transform is axis-aligned. A rotated, mirrored or skewed
    // primitive cannot establish which side corresponds to a model coordinate.
    if (matrix[0] <= 0 || matrix[3] <= 0 || Math.abs(matrix[1]) > 1e-8 || Math.abs(matrix[2]) > 1e-8) return;
    const bounds = rectBounds(tag, attrs, matrix);
    if (bounds) anchors.set(id, anchors.has(id) ? null : { tag, bounds });
  });
  parser.on("closetag", function() { stack.pop(); });
  parser.write(svg).close();
  return anchors;
}

// Fit each axis using the farthest pair of rectangle sides to reduce export rounding.
function fit(pairs)
{
  let min = pairs[0], max = pairs[0];
  for (const p of pairs)
  {
    if (p[0] < min[0]) min = p;
    if (p[0] > max[0]) max = p;
  }
  const scale = (max[1] - min[1]) / (max[0] - min[0]);
  const offset = min[1] - min[0] * scale;
  if (!(scale > 0) || !Number.isFinite(offset)) return;
  if (pairs.some(function([model,pixel]) { return Math.abs(model*scale + offset - pixel) > 1.5; })) return;
  return { scale, offset };
}

export function savedSvgViewport(svg, pages)
{
  let anchors;
  try { anchors = svgAnchors(svg); }
  catch { return null; }
  const valid = [];
  for (const page of pages)
  {
    const x = [], y = [];
    for (const node of page.nodes)
    {
      const anchor = anchors.get(node.id), bounds = node.bounds;
      if (!anchor || !bounds || node.kind !== "block" || !node.visible || node.rotation ||
          (node.shape && !["rectangle","ellipse"].includes(node.shape))) continue;
      if ((node.shape === "ellipse") !== (anchor.tag === "ellipse")) continue;
      const rect = anchor.bounds;
      x.push([bounds.x, rect.x], [bounds.x + bounds.width, rect.x + rect.width]);
      y.push([bounds.y, rect.y], [bounds.y + bounds.height, rect.y + rect.height]);
    }
    if (!x.length) continue;
    const fx = fit(x), fy = fit(y);
    if (!fx || !fy) continue;
    valid.push({ page: { index: page.index, id: page.id, name: page.name }, basis: "svg-anchors",
      pageToImage: { scaleX: fx.scale, scaleY: fy.scale, offsetX: fx.offset, offsetY: fy.offset } });
  }
  return valid.length === 1 ? valid[0] : null;
}
