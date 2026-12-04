import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { SaxesParser } from "saxes";
import { standalone } from "./runtime.js";
import { MAX_IMAGE_SIDE } from "./image-viewport.js";

const COLOR = /(?:rgba?\([^()]*\)|hsla?\([^()]*\)|#[\da-f]{3,8}|[a-z]+(?:-[a-z]+)*)/.source;
const LIGHT_DARK = new RegExp(`\\blight-dark\\(\\s*(${COLOR})\\s*,\\s*(${COLOR})\\s*\\)`, "gi");
const COLOR_FALLBACK = new RegExp(`\\bvar\\(\\s*--[\\w-]+\\s*,\\s*(${COLOR})\\s*\\)`, "gi");
const SIMPLE_COLOR = new RegExp(`^${COLOR}$`, "i");
const PAINT_ATTRIBUTES = new Set(["style", "fill", "stroke", "color", "stop-color", "flood-color", "lighting-color"]);
const XML_ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const SVG_EXPORT_NOTICE = /^https:\/\/(?:www\.)?drawio\.com\/doc\/faq\/svg-export-text-problems(?:[#?].*)?$/;

let renderer;

function loadRenderer()
{
  renderer ??= (async function()
  {
    const require = createRequire(import.meta.url);
    const wasm = standalone?.svgAssets?.wasm ?? require.resolve("@resvg/resvg-wasm/index_bg.wasm");
    const fontFiles = standalone?.svgAssets?.fonts ?? ["Regular", "Bold", "Italic", "BoldItalic"].map(function(face)
    {
      return new URL(`../vendor/liberation-sans/LiberationSans-${face}.ttf`, import.meta.url);
    });
    const [{ Resvg, initWasm }, wasmBytes, fontBuffers] = await Promise.all([
      import("@resvg/resvg-wasm"), readFile(wasm), Promise.all(fontFiles.map(function(file) { return readFile(file); })),
    ]);
    await initWasm(wasmBytes);
    return { Resvg, font: { fontBuffers, defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans" } };
  })();
  return renderer;
}

function resolveColors(value, dark)
{
  return value.replace(LIGHT_DARK, function(match, lightColor, darkColor)
  {
    return dark ? darkColor : lightColor;
  }).replace(COLOR_FALLBACK, "$1");
}

function escapeXml(value)
{
  return value.replace(/[&<">]/g, function(character) { return XML_ENTITIES[character]; });
}

export function svgDimensions({ attributes })
{
  const length = function(raw)
  {
    const match = /^([+\d.eE-]+)(px|in|cm|mm|pt|pc|q)?$/i.exec((raw ?? "").trim());
    if (!match) return null;
    const units = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, q: 96 / 101.6 };
    const n = Number(match[1]) * units[(match[2] ?? "px").toLowerCase()];
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  let width = length(attributes.width), height = length(attributes.height);
  const box = (attributes.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)
  {
    width ??= height ? height * box[2] / box[3] : box[2];
    height ??= width * box[3] / box[2];
  }
  return { width, height };
}

function prepareSvg(svg, { attributes }, { rasterize = true, sourceSize } = {})
{
  const rootStyle = attributes.style ?? "";
  const scheme = /(?:^|;)\s*color-scheme\s*:\s*([^;]+)/i.exec(rootStyle)?.[1].trim() ?? attributes["color-scheme"];
  const dark = scheme === "dark" || scheme === "only dark";
  const bgStyle = resolveColors(rootStyle, dark);
  const defaultBackground = dark ? "#121212" : "#ffffff";
  let background = defaultBackground;
  for (const match of bgStyle.matchAll(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/gi))
  {
    const color = match[1].trim();
    if (/^(?:transparent|none)$/i.test(color)) background = defaultBackground;
    else if (SIMPLE_COLOR.test(color)) background = color;
  }

  // Draw.io writes SVG paint fallbacks alongside CSS for adaptive colors.
  // Resolve the inline colors and keep the SVG's own label fallback branch.
  const parser = new SaxesParser();
  const parts = [];
  let depth = 0;
  let rootSwitch = false;
  let noticeDepth = 0;
  parser.on("opentag", function(tag)
  {
    depth++;
    if (depth === 2) rootSwitch = tag.name === "switch";
    // The SVG already carries the actual fallback labels. Omit the editor's
    // separate help link for browsers that lack HTML-in-SVG support.
    if (rasterize && depth === 3 && rootSwitch && tag.name === "a" &&
        SVG_EXPORT_NOTICE.test(tag.attributes["xlink:href"] ?? tag.attributes.href ?? ""))
    {
      noticeDepth = depth;
    }
    if (noticeDepth) return;
    const attrs = [];
    const tagAttributes = depth === 1 && sourceSize ? { ...tag.attributes, ...sourceSize, x: 0, y: 0 } : tag.attributes;
    for (const [name, value] of Object.entries(tagAttributes))
    {
      if (depth === 1 && name === "content") continue; // Editable model metadata is not paint.
      const resolved = rasterize && PAINT_ATTRIBUTES.has(name) ? resolveColors(value, dark) : String(value);
      attrs.push(` ${name}="${escapeXml(resolved).replace(/[\r\n\t]/g, function(c) { return "&#" + c.charCodeAt(0) + ";"; })}"`);
    }
    parts.push(`<${tag.name}${attrs.join("")}${tag.isSelfClosing ? "/>" : ">"}`);
  });
  parser.on("closetag", function(tag)
  {
    if (!noticeDepth && !tag.isSelfClosing) parts.push(`</${tag.name}>`);
    if (depth === noticeDepth) noticeDepth = 0;
    depth--;
  });
  function writeText(value)
  {
    if (!noticeDepth) parts.push(escapeXml(value));
  }
  parser.on("text", writeText);
  parser.on("cdata", writeText);
  parser.write(svg).close();
  return { svg: parts.join(""), background };
}

export function frameSvg(svg, root, sourceSize, region, outputSize, rasterize = false)
{
  const prepared = prepareSvg(svg, root, { rasterize, sourceSize });
  const background = rasterize ? prepared.background : null;
  const { x, y, width, height } = region;
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${outputSize.width}" height="${outputSize.height}"` +
    ` viewBox="${x} ${y} ${width} ${height}" preserveAspectRatio="none">${prepared.svg}</svg>`;
  return { svg: markup, background };
}

export async function svgToPng(svg, root, frame)
{
  const prepared = frame ? frameSvg(svg, root, frame.sourceSize, frame.region, frame.outputSize, true) : prepareSvg(svg, root);
  const { Resvg, font } = await loadRenderer();
  const options = { font, background: frame?.transparent ? undefined : prepared.background };
  let engine = new Resvg(prepared.svg, options);
  try
  {
    const longest = Math.max(engine.width, engine.height);
    if (longest > MAX_IMAGE_SIDE)
    {
      const resize = engine.width >= engine.height ? "width" : "height";
      const scaled = new Resvg(prepared.svg, { ...options, fitTo: { mode: resize, value: MAX_IMAGE_SIDE } });
      engine.free();
      engine = scaled;
    }
    const image = engine.render();
    try
    {
      return { bytes: Buffer.from(image.asPng()), missingImages: engine.imagesToResolve().length };
    }
    finally
    {
      image.free();
    }
  }
  finally
  {
    engine.free();
  }
}
