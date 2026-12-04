// This script runs in the isolated Firefox document after the draw.io viewer loads.
let graph;
let background;

window.loadDiagram = async function(xml)
{
  const model = mxUtils.parseXml(xml).documentElement;
  const container = document.getElementById("diagram");
  graph = new Graph(container);
  graph.setEnabled(false);
  graph.setTooltips(false);
  graph.foldingEnabled = false;
  graph.setHtmlLabels(true);
  const editor = Object.create(Editor.prototype);
  editor.graph = graph;
  editor.setGraphXml(model);
  graph.view.scaleAndTranslate(1, 0, 0);
  await document.fonts.ready;
  graph.refresh();
  background = model.getAttribute("background");
  if (!background || background === "none") background = "#ffffff";

  const box = graph.getGraphBounds();
  return { x: Math.floor(box.x) - 1, y: Math.floor(box.y) - 1,
    width: Math.max(1, Math.ceil(box.x + box.width) - Math.floor(box.x) + 2),
    height: Math.max(1, Math.ceil(box.y + box.height) - Math.floor(box.y) + 2), space: "page" };
};

window.diagramRoutes = function(ids, region, maxRoutes, maxPoints)
{
  const routes = [];
  let pointCount = 0, notRendered = 0, outsideRegion = 0, truncated = false;
  for (const id of ids)
  {
    const state = graph.view.getState(graph.model.getCell(id));
    const box = state?.shape?.boundingBox;
    const points = state?.absolutePoints;
    if (!box || !points || points.length < 2 || state.style.strokeColor === "none" ||
        Number(state.style.strokeOpacity ?? 100) === 0 || Number(state.style.opacity ?? 100) === 0 ||
        !points.every(function(point) { return point && Number.isFinite(point.x) && Number.isFinite(point.y); }))
    {
      notRendered++;
      continue;
    }
    if (box.x > region.x + region.width || region.x > box.x + box.width ||
        box.y > region.y + region.height || region.y > box.y + box.height)
    {
      outsideRegion++;
      continue;
    }
    if (routes.length >= maxRoutes || pointCount + points.length > maxPoints)
    {
      truncated = true;
      continue;
    }
    pointCount += points.length;
    routes.push({
      id, points: points.map(function({ x, y }) { return { x, y }; }),
      visibleSourceId: state.getVisibleTerminalState(true)?.cell.id,
      visibleTargetId: state.getVisibleTerminalState(false)?.cell.id,
      curved: Number(state.style.curved) === 1 || undefined,
      rounded: Number(state.style.rounded) === 1 || undefined,
      jumpStyle: state.style.jumpStyle !== "none" ? state.style.jumpStyle : undefined,
    });
  }
  return JSON.stringify({ coordinateSpace: "page", routes, notRendered, outsideRegion, truncated });
};

async function inlineImages(svg)
{
  let omitted = 0;
  const urls = new Map();
  for (const element of svg.querySelectorAll("image, img"))
  {
    const attribute = element.hasAttribute("href") ? "href" :
      (element.hasAttribute("xlink:href") ? "xlink:href" : "src");
    const value = element.getAttribute(attribute);
    if (!value || value.startsWith("data:")) continue;
    const url = new URL(value, location.href);
    let data;
    if (url.origin === location.origin)
    {
      if (!urls.has(url.href))
      {
        urls.set(url.href, fetch(url).then(async function(response)
        {
          if (!response.ok) return null;
          const blob = await response.blob();
          return await new Promise(function(resolve, reject)
          {
            const reader = new FileReader();
            reader.onload = function() { resolve(reader.result); };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        }).catch(function() { return null; }));
      }
      data = await urls.get(url.href);
    }
    if (!data)
    {
      element.remove();
      omitted++;
    }
    else if (attribute === "xlink:href") element.setAttributeNS("http://www.w3.org/1999/xlink", attribute, data);
    else element.setAttribute(attribute, data);
  }
  return omitted;
}

window.exportDiagram = async function(region, scale, width, height, format)
{
  // The draw.io page export respects its supplied page bounds, including
  // when the page bounds are a small detail of a much larger diagram.
  graph.view.getBackgroundPageBounds = function()
  {
    return new mxRectangle(region.x, region.y, region.width, region.height);
  };
  const svg = graph.getSvg(background, scale, 0, null, null, true,
    null, null, null, false, false, "light", "page", null, false, true);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", "0 0 " + width + " " + height);
  const diagram = document.getElementById("diagram");
  const omittedImages = await inlineImages(svg);
  const htmlLabels = svg.querySelectorAll("foreignObject").length;
  if (format === "png")
  {
    // Firefox ESR 115 can capture an iframe, whose inner size we control.
    const frame = document.createElement("iframe");
    frame.style.cssText = "border:0;display:block;width:" + width + "px;height:" + height + "px";
    const loaded = new Promise(function(resolve) { frame.addEventListener("load", resolve, { once: true }); });
    frame.src = "/frame";
    diagram.replaceWith(frame);
    await loaded;
    const frameDocument = frame.contentDocument;
    svg.style.display = "block";
    frameDocument.body.appendChild(svg);
    await frameDocument.fonts.ready;
    await new Promise(function(resolve)
    {
      frame.contentWindow.requestAnimationFrame(function() { frame.contentWindow.requestAnimationFrame(resolve); });
    });
  }
  else diagram.replaceWith(svg);
  await new Promise(function(resolve) { requestAnimationFrame(function() { requestAnimationFrame(resolve); }); });
  return JSON.stringify({
    svg: format === "svg" ? new XMLSerializer().serializeToString(svg) : undefined,
    pageToImage: { scaleX: scale, scaleY: scale, offsetX: Math.floor(mxUtils.unscale(-region.x * scale, 1)),
      offsetY: Math.floor(mxUtils.unscale(-region.y * scale, 1)) },
    coverage: { omittedImages, htmlLabels },
  });
};
