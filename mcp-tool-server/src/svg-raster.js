import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { SaxesParser } from "saxes";
import { standalone } from "./runtime.js";

const MAX_PNG_SIDE = 4096;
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

function prepareSvg(svg, { attributes })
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
    if (depth === 3 && rootSwitch && tag.name === "a" &&
        SVG_EXPORT_NOTICE.test(tag.attributes["xlink:href"] ?? tag.attributes.href ?? ""))
    {
      noticeDepth = depth;
    }
    if (noticeDepth) return;
    const attrs = [];
    for (const [name, value] of Object.entries(tag.attributes))
    {
      if (depth === 1 && name === "content") continue; // Editable model metadata is not paint.
      const resolved = PAINT_ATTRIBUTES.has(name) ? resolveColors(value, dark) : value;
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

export async function svgToPng(svg, root)
{
  const prepared = prepareSvg(svg, root);
  const { Resvg, font } = await loadRenderer();
  const options = { font, background: prepared.background };
  let engine = new Resvg(prepared.svg, options);
  try
  {
    const longest = Math.max(engine.width, engine.height);
    if (longest > MAX_PNG_SIDE)
    {
      const resize = engine.width >= engine.height ? "width" : "height";
      const scaled = new Resvg(prepared.svg, { ...options, fitTo: { mode: resize, value: MAX_PNG_SIDE } });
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
