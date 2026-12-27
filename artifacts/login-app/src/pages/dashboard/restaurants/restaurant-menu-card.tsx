import { useEffect, useState } from "react";

const defaultMenuImage = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><rect width="640" height="480" fill="#eef3f3"/><circle cx="320" cy="236" r="132" fill="#ffffff" stroke="#d5e0df" stroke-width="8"/><circle cx="320" cy="236" r="92" fill="none" stroke="#0f8f84" stroke-opacity="0.28" stroke-width="6"/></svg>`)}`;

export const MENU_ITEM_GRID_CLASS =
  "grid min-w-0 grid-cols-1 gap-3 md:grid-cols-[repeat(auto-fill,minmax(min(100%,16.5rem),1fr))]";

export function menuPublicationCardClass(included: boolean, selected = false): string {
  if (included) {
    return "border-emerald-500 ring-2 ring-emerald-400/70 shadow-[0_0_0_4px_rgba(16,185,129,0.14)]";
  }
  return selected
    ? "border-zinc-700 ring-1 ring-zinc-500/70"
    : "border-zinc-400/80 ring-1 ring-zinc-400/40";
}

export function MenuCardImage({
  src,
  alt = "",
  onError,
}: {
  src?: string | null;
  alt?: string;
  onError?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const imageSrc = src && !failed ? src : defaultMenuImage;

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <img
      src={imageSrc}
      alt={alt}
      className="absolute inset-0 size-full object-cover"
      onError={() => {
        setFailed(true);
        onError?.();
      }}
    />
  );
}
