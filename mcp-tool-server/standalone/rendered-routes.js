import { pageContentBounds } from "./diagram-region.js";

export const MAX_RENDERED_ROUTES = 1000;
export const MAX_RENDERED_POINTS = 20000;

export function renderedRoutes(metadata)
{
  const geometry = metadata?.routeGeometry;
  if (geometry === undefined) return null;
  if (metadata.renderer !== "firefox" || geometry?.coordinateSpace !== "page" ||
      !Number.isSafeInteger(metadata.page?.index) || !Array.isArray(geometry.routes) ||
      geometry.routes.length > MAX_RENDERED_ROUTES)
  {
    throw new Error("Use route geometry returned by get_diagram_image with includeRoutes.");
  }
  const byId = new Map();
  let total = 0;
  for (const route of geometry.routes)
  {
    if (typeof route?.id !== "string" || byId.has(route.id) || !Array.isArray(route.points) ||
        route.points.length < 2 || (total += route.points.length) > MAX_RENDERED_POINTS ||
        !route.points.every(function(point) { return Number.isFinite(point?.x) && Number.isFinite(point?.y); }))
    {
      throw new Error("Invalid rendered route geometry.");
    }
    byId.set(route.id, route);
  }
  return { page: metadata.page, byId };
}

export function applyRenderedRoutes(page, routes)
{
  if (!routes || routes.page.index !== page.index || routes.page.id !== page.id) return;
  for (const edge of page.edges)
  {
    const route = routes.byId.get(edge.id);
    if (!route || edge.syntheticId) continue;
    const points = route.points.map(function({ x, y }) { return { x, y }; });
    const { reason, ...path } = edge.path;
    edge.path = { ...path, basis: "drawio", points,
      ...(route.curved === true ? { curved: true } : {}),
      ...(route.rounded === true ? { rounded: true } : {}),
      ...(typeof route.jumpStyle === "string" ? { jumpStyle: route.jumpStyle } : {}) };
    edge.source = { ...edge.source, point: points[0],
      ...(typeof route.visibleSourceId === "string" ? { visibleCellId: route.visibleSourceId } : {}) };
    edge.target = { ...edge.target, point: points.at(-1),
      ...(typeof route.visibleTargetId === "string" ? { visibleCellId: route.visibleTargetId } : {}) };
  }
  page.contentBounds = pageContentBounds(page);
}
