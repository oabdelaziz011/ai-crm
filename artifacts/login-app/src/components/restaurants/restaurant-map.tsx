import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RestaurantCoverage, RestaurantLatLng } from "@/lib/restaurants/restaurant-geo";

const TILE = 256;

function restaurantTileSrc(zoom: number, x: number, y: number): string {
  const api = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
  return `${api}/api/maps/osm/${zoom}/${x}/${y}`;
}

const TILE_FETCH_LIMIT = 4;
let tileFetches = 0;
const tileWaiters: Array<() => void> = [];

function acquireTileSlot(): Promise<void> {
  if (tileFetches < TILE_FETCH_LIMIT) {
    tileFetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    tileWaiters.push(() => {
      tileFetches += 1;
      resolve();
    });
  });
}

function releaseTileSlot(): void {
  tileFetches = Math.max(0, tileFetches - 1);
  tileWaiters.shift()?.();
}

function MapTile({
  src,
  left,
  top,
  width,
  height,
  onLoad,
  onError,
}: {
  src: string;
  left: string;
  top: string;
  width: string;
  height: string;
  onLoad: () => void;
  onError: () => void;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let created = "";
    void acquireTileSlot()
      .then(() => fetch(src, { signal: AbortSignal.timeout(8000) }))
      .then((response) => {
        if (!response.ok) throw new Error("tile_unavailable");
        return response.blob();
      })
      .then((blob) => {
        created = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(created);
          return;
        }
        setObjectUrl(created);
      })
      .catch(() => {
        if (!cancelled) onError();
      })
      .finally(() => releaseTileSlot());
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [src]);
  if (!objectUrl) return null;
  return (
    <img
      alt=""
      src={objectUrl}
      draggable={false}
      className="pointer-events-none absolute max-w-none"
      style={{ left, top, width, height }}
      onLoad={onLoad}
      onError={onError}
    />
  );
}

function project(point: RestaurantLatLng, zoom: number) {
  const scale = TILE * 2 ** zoom;
  const sin = Math.sin((point.lat * Math.PI) / 180);
  return {
    x: ((point.lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

function unproject(x: number, y: number, zoom: number): RestaurantLatLng {
  const scale = TILE * 2 ** zoom;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return { lat, lng };
}

export type RestaurantMapZone = {
  id: string;
  name: string;
  coverage: RestaurantCoverage | null;
};

export function RestaurantMap({
  center,
  marker,
  zones = [],
  draftPoints = [],
  draftCircle = null,
  onPick,
  onMoveMarker,
  heightClass = "h-[28rem]",
  zoom: zoomProp,
}: {
  center: RestaurantLatLng;
  marker?: RestaurantLatLng | null;
  zones?: RestaurantMapZone[];
  draftPoints?: RestaurantLatLng[];
  draftCircle?: { center: RestaurantLatLng; radius_m: number } | null;
  onPick?: (point: RestaurantLatLng) => void;
  onMoveMarker?: (point: RestaurantLatLng) => void;
  heightClass?: string;
  zoom?: number;
}) {
  const { t } = useTranslation("common");
  const [zoom, setZoom] = useState(zoomProp ?? (marker ? 14 : 3));
  const [view, setView] = useState(center);
  const [failedTiles, setFailedTiles] = useState(0);
  const [loadedTiles, setLoadedTiles] = useState(0);
  useEffect(() => {
    setView(center);
    setZoom(zoomProp ?? (marker ? 14 : 3));
  }, [center.lat, center.lng, marker?.lat, marker?.lng, zoomProp]);
  const drag = useRef<{ x: number; y: number; view: RestaurantLatLng } | null>(null);
  const markerDrag = useRef(false);
  const width = 960;
  const height = 520;
  const origin = project(view, zoom);
  const topLeft = { x: origin.x - width / 2, y: origin.y - height / 2 };

  const tiles = useMemo(() => {
    const startX = Math.floor(topLeft.x / TILE);
    const startY = Math.floor(topLeft.y / TILE);
    const endX = Math.floor((topLeft.x + width) / TILE);
    const endY = Math.floor((topLeft.y + height) / TILE);
    const items: Array<{ key: string; left: number; top: number; src: string }> = [];
    const limit = 2 ** zoom;
    for (let x = startX; x <= endX; x += 1) {
      for (let y = startY; y <= endY; y += 1) {
        if (y < 0 || y >= limit) continue;
        const wrapped = ((x % limit) + limit) % limit;
        items.push({
          key: `${zoom}-${wrapped}-${y}`,
          left: x * TILE - topLeft.x,
          top: y * TILE - topLeft.y,
          src: restaurantTileSrc(zoom, wrapped, y),
        });
      }
    }
    return items;
  }, [topLeft.x, topLeft.y, zoom]);

  useEffect(() => {
    setFailedTiles(0);
    setLoadedTiles(0);
  }, [tiles]);

  const toScreen = (point: RestaurantLatLng) => {
    const projected = project(point, zoom);
    return { x: projected.x - topLeft.x, y: projected.y - topLeft.y };
  };

  const polygonPath = (points: RestaurantLatLng[]) =>
    points.map((point, index) => {
      const screen = toScreen(point);
      return `${index === 0 ? "M" : "L"}${screen.x} ${screen.y}`;
    }).join(" ") + " Z";

  const mapFailed = tiles.length > 0 && failedTiles >= tiles.length && loadedTiles === 0;

  return (
    <div className={`relative overflow-hidden rounded-2xl border border-border/60 bg-[#dbe7d3] ${heightClass}`}>
      <div
        className="absolute inset-0 cursor-crosshair touch-none"
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, y: event.clientY, view };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const dx = event.clientX - drag.current.x;
          const dy = event.clientY - drag.current.y;
          if (Math.hypot(dx, dy) < 4) return;
          const start = project(drag.current.view, zoom);
          setView(unproject(start.x - dx, start.y - dy, zoom));
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          drag.current = null;
          if (!start || !onPick) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const x = topLeft.x + ((event.clientX - rect.left) / rect.width) * width;
          const y = topLeft.y + ((event.clientY - rect.top) / rect.height) * height;
          onPick(unproject(x, y, zoom));
        }}
      >
        {tiles.map((tile) => (
          <MapTile
            key={tile.key}
            src={tile.src}
            left={`${(tile.left / width) * 100}%`}
            top={`${(tile.top / height) * 100}%`}
            width={`${(TILE / width) * 100}%`}
            height={`${(TILE / height) * 100}%`}
            onLoad={() => setLoadedTiles((count) => count + 1)}
            onError={() => setFailedTiles((count) => count + 1)}
          />
        ))}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          {zones.map((zone) => {
            if (!zone.coverage) return null;
            if (zone.coverage.kind === "circle") {
              const screen = toScreen({ lat: zone.coverage.lat, lng: zone.coverage.lng });
              const edge = toScreen({ lat: zone.coverage.lat, lng: zone.coverage.lng + zone.coverage.radius_m / (111320 * Math.cos((zone.coverage.lat * Math.PI) / 180) || 1) });
              return <circle key={zone.id} cx={screen.x} cy={screen.y} r={Math.max(4, Math.abs(edge.x - screen.x))} fill="rgba(37,99,235,0.18)" stroke="#2563eb" strokeWidth="2" />;
            }
            return <path key={zone.id} d={polygonPath(zone.coverage.points)} fill="rgba(37,99,235,0.18)" stroke="#2563eb" strokeWidth="2" />;
          })}
          {draftCircle ? (() => {
            const screen = toScreen(draftCircle.center);
            const edge = toScreen({ lat: draftCircle.center.lat, lng: draftCircle.center.lng + draftCircle.radius_m / (111320 * Math.cos((draftCircle.center.lat * Math.PI) / 180) || 1) });
            return <circle cx={screen.x} cy={screen.y} r={Math.max(4, Math.abs(edge.x - screen.x))} fill="rgba(234,88,12,0.16)" stroke="#ea580c" strokeWidth="2" />;
          })() : null}
          {draftPoints.length > 0 ? <path d={polygonPath(draftPoints)} fill="rgba(234,88,12,0.16)" stroke="#ea580c" strokeWidth="2" /> : null}
        </svg>
        {marker ? (() => {
          const screen = toScreen(marker);
          return (
            <button
              type="button"
              aria-label={t("restaurantBranch.moveMarker")}
              className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-orange-600 shadow"
              style={{ left: `${(screen.x / width) * 100}%`, top: `${(screen.y / height) * 100}%` }}
              onPointerDown={(event) => {
                if (!onMoveMarker) return;
                markerDrag.current = true;
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (!markerDrag.current || !onMoveMarker) return;
                const rect = event.currentTarget.parentElement?.getBoundingClientRect();
                if (!rect) return;
                const x = topLeft.x + ((event.clientX - rect.left) / rect.width) * width;
                const y = topLeft.y + ((event.clientY - rect.top) / rect.height) * height;
                onMoveMarker(unproject(x, y, zoom));
              }}
              onPointerUp={(event) => {
                markerDrag.current = false;
                event.stopPropagation();
              }}
            />
          );
        })() : null}
      </div>
      {mapFailed ? (
        <p className="absolute inset-x-3 top-3 rounded-lg bg-background/95 px-3 py-2 text-sm text-destructive shadow">
          {t("restaurantBranch.mapFailed")}
        </p>
      ) : null}
      <div className="absolute end-3 top-3 flex flex-col gap-1">
        <button type="button" className="h-8 w-8 rounded-md bg-background text-sm shadow" onClick={() => setZoom((value) => Math.min(18, value + 1))}>+</button>
        <button type="button" className="h-8 w-8 rounded-md bg-background text-sm shadow" onClick={() => setZoom((value) => Math.max(2, value - 1))}>−</button>
      </div>
      <p className="absolute bottom-1 start-2 rounded bg-background/80 px-1 text-[10px] text-muted-foreground">© OpenStreetMap</p>
    </div>
  );
}
