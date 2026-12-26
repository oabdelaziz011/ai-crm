import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { restaurantCountryCode, searchRestaurantPlaces, type RestaurantPlaceHit } from "@/lib/restaurants/restaurant-geo";

export function RestaurantPlaceSearch({
  country,
  city,
  language,
  placeholder,
  needsScopeLabel,
  loadingLabel,
  emptyLabel,
  failedLabel,
  disabled,
  onPick,
}: {
  country: string;
  city: string;
  language: string;
  placeholder: string;
  needsScopeLabel: string;
  loadingLabel: string;
  emptyLabel: string;
  failedLabel: string;
  disabled?: boolean;
  onPick: (hit: RestaurantPlaceHit) => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<RestaurantPlaceHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const requestId = useRef(0);
  const countryCode = restaurantCountryCode(country);
  const scoped = Boolean(countryCode && city.trim());

  useEffect(() => {
    const text = query.trim();
    if (!scoped || text.length < 2) {
      setHits([]);
      setLoading(false);
      setMessage(null);
      setOpen(Boolean(text) && !scoped);
      return;
    }
    const controller = new AbortController();
    const current = requestId.current + 1;
    requestId.current = current;
    setLoading(true);
    setOpen(true);
    const timer = window.setTimeout(() => {
      void searchRestaurantPlaces(text, language, { country: countryCode, city }, controller.signal)
        .then((rows) => {
          if (requestId.current !== current) return;
          setHits(rows);
          setActiveIndex(0);
          setMessage(rows.length === 0 ? emptyLabel : null);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted || requestId.current !== current) return;
          setHits([]);
          setMessage(failedLabel);
          setLoading(false);
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, countryCode, city, language, scoped, emptyLabel, failedLabel]);

  const pick = (hit: RestaurantPlaceHit) => {
    onPick(hit);
    setQuery(hit.label);
    setHits([]);
    setOpen(false);
    setMessage(null);
  };

  return (
    <div className="relative">
      <Input
        value={query}
        disabled={disabled}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => {
          if (query.trim()) setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            return;
          }
          if (!open || hits.length === 0) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((current) => (current + 1) % hits.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((current) => (current - 1 + hits.length) % hits.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const hit = hits[activeIndex];
            if (hit) pick(hit);
          }
        }}
      />
      {open ? (
        <div
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border bg-background shadow-md"
        >
          {!scoped ? <p className="px-3 py-2 text-sm text-muted-foreground">{needsScopeLabel}</p> : null}
          {scoped && loading ? <p className="px-3 py-2 text-sm text-muted-foreground">{loadingLabel}</p> : null}
          {scoped && !loading && message ? <p className="px-3 py-2 text-sm text-muted-foreground">{message}</p> : null}
          {scoped && !loading ? hits.map((hit, index) => (
            <button
              key={`${hit.lat}-${hit.lng}-${hit.label}`}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={`block w-full px-3 py-2 text-start text-sm ${index === activeIndex ? "bg-muted" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(hit)}
            >
              {hit.label}
            </button>
          )) : null}
        </div>
      ) : null}
    </div>
  );
}
