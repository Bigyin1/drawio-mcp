import { constants, openSync, fstatSync, readSync, closeSync, linkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, extname, join, resolve } from "node:path";
import { inspectXml } from "./inspect-xml.js";
import { pngChunks } from "./png-chunks.js";
import { frameSvg, svgDimensions, svgToPng } from "./svg-raster.js";

import { composeMatrices, inverseMatrix, mapRect, validateViewportOptions, viewport } from "./image-viewport.js";

// MCP image content carries a second, base64-encoded copy of the input.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function readImage(path, limit = MAX_IMAGE_BYTES)
{
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try
  {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Expected a regular image file");
    const { size, mtimeMs } = stat;
    if (size > limit) throw new Error("Input exceeds " + limit / 1048576 + " MiB.");
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;)
    {
      const n = readSync(fd, bytes, offset, size - offset, offset);
      if (!n) throw new Error("Image changed while reading. Retry after saving.");
      offset += n;
    }
    const after = fstatSync(fd);
    if (after.size !== size || after.mtimeMs !== mtimeMs) throw new Error("Image changed while reading. Retry after saving.");
    return bytes;
  }
  finally
  {
    closeSync(fd);
  }
}

function validatePng(bytes)
{
  let hasPixels = false;
  for (const { type, data, offset, end } of pngChunks(bytes))
  {
    if (offset === 8 && (data.length !== 13 || !data.readUInt32BE(0) || !data.readUInt32BE(4)))
    {
      throw new Error("Invalid PNG image dimensions or header");
    }
    if (type === "IDAT" && data.length) hasPixels = true;
    if (type === "IEND" && (!hasPixels || data.length || end !== bytes.length))
    {
      throw new Error("Invalid PNG image data or end chunk");
    }
  }
}

function readSvg(bytes)
{
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const svg = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  const { root } = inspectXml(svg, true);
  const colon = root.name.indexOf(":");
  const namespace = colon < 0 ? "xmlns" : "xmlns:" + root.name.slice(0, colon);
  if (root.name.slice(colon + 1) !== "svg" || root.attributes[namespace] !== "http://www.w3.org/2000/svg")
  {
    throw new Error("Expected an SVG image in the SVG namespace");
  }
  return { svg, root };
}

function saveNewFile(path, bytes)
{
  const destination = resolve(path);
  const temporary = join(dirname(destination), ".drawio-preview-" + randomUUID() + ".tmp");
  const fd = openSync(temporary, "wx", 0o600);
  try
  {
    try { writeFileSync(fd, bytes); }
    finally { closeSync(fd); }
    linkSync(temporary, destination);
    return destination;
  }
  catch (error)
  {
    if (error.code === "EEXIST") throw new Error("Output already exists: " + destination);
    throw error;
  }
  finally { unlinkSync(temporary); }
}

function cropPng(bytes, sourceSize, region, outputSize, transparent = true)
{
  const { width, height } = sourceSize;
  if (width * height > 32 * 1024 * 1024) throw new Error("PNG exceeds the pixel limit for cropping.");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' +
    width + '" height="' + height + '"><image width="' + width + '" height="' + height +
    '" image-rendering="pixelated" xlink:href="data:image/png;base64,' + bytes.toString("base64") + '"/></svg>';
  return svgToPng(svg, { attributes: {} }, { sourceSize, region, outputSize, transparent });
}

async function savedPreview(path, sourceBytes, source, format, options, hooks)
{
  const { scale, region } = options;
  let svgData, width, height, coverage, missingImages = 0;
  let bytes = sourceBytes;
  if (source === "png")
  {
    validatePng(bytes);
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
    if (format === "svg") throw new Error("SVG output requires a saved SVG or a diagram renderer.");
  }
  else
  {
    svgData = readSvg(bytes);
    ({ width, height } = svgDimensions(svgData.root));
  }

  const editableSvg = /\.drawio\.svg$/i.test(path);
  const mapping = editableSvg && hooks.savedImageViewport ? await hooks.savedImageViewport(path, sourceBytes) : null;
  let pageToImage = mapping?.pageToImage ?? null;
  if (region?.space === "page" && !pageToImage)
  {
    throw new Error("Page coordinates are unavailable for this saved image. Use image space or render its embedded model.");
  }

  const requested = region?.space === "page" ? mapRect(region, pageToImage, "image") : region;
  const full = { x: 0, y: 0, width, height, space: "image" };
  const used = requested ?? full;
  const reframed = region !== undefined || scale !== undefined;
  let renderer = "saved";
  if (reframed)
  {
    if (!(width > 0 && height > 0)) throw new Error("The saved image has no intrinsic dimensions for an image-space region.");
    if (used.x >= width || used.y >= height || used.x + used.width <= 0 || used.y + used.height <= 0)
    {
      throw new Error("Region does not intersect the saved image.");
    }
    const outputSize = viewport(used, scale);
    const sourceSize = { width, height };
    if (source === "png")
    {
      ({ bytes } = await cropPng(bytes, sourceSize, used, outputSize));
      renderer = "raster";
    }
    else if (format === "png")
    {
      // resvg 2.6 can trap on an SVG clip/marker that lies entirely outside
      // the raster viewport. Paint such exports at the zoomed resolution first.
      if (region && /<(?:[\w.-]+:)?(?:clipPath|marker|mask)\b/.test(svgData.svg))
      {
        const whole = viewport(full, Math.max(outputSize.matrix.scaleX, outputSize.matrix.scaleY), true);
        ({ bytes, missingImages } = await svgToPng(svgData.svg, svgData.root, { sourceSize, region: full, outputSize: whole }));
        const sampled = mapRect(used, whole.matrix, "image");
        ({ bytes } = await cropPng(bytes, { width: whole.width, height: whole.height }, sampled, outputSize, false));
        coverage = { rasterIntermediate: { width: whole.width, height: whole.height } };
      }
      else
      {
        ({ bytes, missingImages } = await svgToPng(svgData.svg, svgData.root, { sourceSize, region: used, outputSize }));
      }
      renderer = "resvg";
    }
    else
    {
      bytes = Buffer.from(frameSvg(svgData.svg, svgData.root, sourceSize, used, outputSize).svg);
    }
    ({ width, height } = outputSize);
    if (pageToImage) pageToImage = composeMatrices(pageToImage, outputSize.matrix);
  }
  else if (format !== source)
  {
    ({ bytes, missingImages } = await svgToPng(svgData.svg, svgData.root));
    renderer = "resvg";
    const pixels = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (pageToImage && width && height)
    {
      pageToImage = composeMatrices(pageToImage, { scaleX: pixels.width / width, scaleY: pixels.height / height, offsetX: 0, offsetY: 0 });
    }
    ({ width, height } = pixels);
  }
  if (renderer === "resvg" && /<(?:[\w.-]+:)?foreignObject\b/.test(svgData.svg))
  {
    coverage = { ...coverage, htmlLabels: "svg-fallback-only" };
  }
  return { bytes, width, height, mimeType: format === "svg" ? "image/svg+xml" : "image/png", renderer,
    page: mapping?.page ?? null, pageToImage, mappingBasis: mapping?.basis ?? null,
    region: region ?? (used.width && used.height ? used : null), missingImages, ...(coverage ? { coverage } : {}) };
}

export async function getDiagramImage(path, format, options = {}, hooks = {})
{
  const source = typeof path === "string" ? extname(path).toLowerCase().slice(1) : "";
  const rawModel = source === "xml" || source === "drawio";
  const editable = rawModel || /\.drawio\.(png|svg)$/i.test(path);
  if (!rawModel && source !== "png" && source !== "svg") throw new Error("Pass a diagram or saved PNG or SVG image path.");
  if (options.includeRoutes !== undefined && typeof options.includeRoutes !== "boolean")
  {
    throw new Error("includeRoutes must be a boolean.");
  }
  if (options.includeRoutes)
  {
    if (options.renderer !== undefined && options.renderer !== "firefox")
    {
      throw new Error('includeRoutes requires renderer: "firefox".');
    }
    options = { ...options, renderer: "firefox" };
  }
  const useModel = rawModel || options.renderer !== undefined || options.page !== undefined;
  format ??= useModel ? "png" : source;
  if (format !== "png" && format !== "svg") throw new Error('format must be "png" or "svg"');
  if (options.region && options.region.space === undefined)
  {
    options = { ...options, region: { ...options.region, space: useModel ? "page" : "image" } };
  }
  validateViewportOptions(options);
  const { renderer, delivery = "image", outputPath } = options;
  if (renderer !== undefined && !["native", "firefox"].includes(renderer)) throw new Error('renderer must be "native" or "firefox"');
  if (!["image", "file", "base64"].includes(delivery)) throw new Error('delivery must be "image", "file" or "base64"');
  if (delivery === "file")
  {
    if (typeof outputPath !== "string" || !outputPath.trim() || extname(outputPath).toLowerCase() !== "." + format)
    {
      throw new Error("File delivery requires an outputPath with a matching image extension.");
    }
    if (resolve(outputPath) === resolve(path)) throw new Error("Choose an output path distinct from the source.");
  }
  else if (outputPath !== undefined) throw new Error("Use file delivery with outputPath.");
  if (options.page !== undefined && (typeof options.page !== "string" || !options.page.trim())) throw new Error("page must be a non-empty string.");

  if (useModel && !editable) throw new Error("Page selection and model rendering require an editable diagram.");
  const passthrough = !useModel && format === source && options.region === undefined && options.scale === undefined;
  const sourceBytes = readImage(path, passthrough && delivery !== "file" ? MAX_IMAGE_BYTES : 64 * 1024 * 1024);
  const snapshotId = createHash("sha256").update(sourceBytes).digest("hex");
  let result;
  if (useModel)
  {
    const render = renderer === "firefox" ? hooks.renderDiagram : hooks.renderModelPreview;
    if (!render) throw new Error("This renderer requires the standalone server. Pass a saved PNG or SVG for image inspection.");
    if (options.region?.space === "image" && (!rawModel || renderer === "firefox"))
    {
      const mapping = source === "svg" && hooks.savedImageViewport ? await hooks.savedImageViewport(path, sourceBytes) : null;
      if (!mapping?.pageToImage) throw new Error("Image-to-page mapping unavailable for this source. Use page space for a model render.");
      if (options.page !== undefined && (/^\d+$/.test(options.page)
        ? Number(options.page) !== mapping.page.index : options.page !== mapping.page.id && options.page !== mapping.page.name))
      {
        throw new Error("Image coordinates refer to a different diagram page.");
      }
      const region = mapRect(options.region, inverseMatrix(mapping.pageToImage), "page");
      const page = options.page ?? String(mapping.page.index);
      result = await render(path, format, { ...options, region, page }, sourceBytes);
      if (result.page.index !== mapping.page.index || result.page.id !== mapping.page.id)
      {
        throw new Error("Image coordinates refer to a different diagram page.");
      }
    }
    else result = await render(path, format, options, sourceBytes);
  }
  else result = await savedPreview(path, sourceBytes, source, format, options, hooks);

  const { bytes, missingImages, ...details } = result;
  const byteLimit = delivery === "file" ? 64 * 1024 * 1024 : MAX_IMAGE_BYTES;
  if (bytes.length > byteLimit) throw new Error("The output exceeds " + byteLimit / 1048576 + " MiB. Select a smaller region or scale.");
  const metadata = { ...details, snapshotId, byteLength: bytes.length };
  if (missingImages) metadata.missingImages = missingImages;
  if (delivery === "file") metadata.outputPath = saveNewFile(outputPath, bytes);
  if (delivery === "base64") metadata.data = bytes.toString("base64");
  const content = delivery === "image" ? [{ type: "image", mimeType: metadata.mimeType, data: bytes.toString("base64") }]
    : [{ type: "text", text: JSON.stringify(metadata) }];
  if (missingImages && delivery === "image")
  {
    content.push({ type: "text", text: "The PNG preview omits linked images. Embed the images in the SVG for offline rendering." });
  }
  return { content, structuredContent: metadata };
}
