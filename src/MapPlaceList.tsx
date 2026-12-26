import { useState, type ReactNode } from "react";
import { bearing, nearestFirst, spot, type MapPlace, type Point } from "./tellus-map-places";
import { worldThingVehicleMode } from "./tellus-world-object-profile";

type Props = {
  places: MapPlace[];
  origin?: Point;
  atSpot: string | null;
  clearSpot: () => void;
  tracked: string | null;
  track: (key: string | null) => void;
  go: (place: MapPlace) => void;
  select: (id: string) => void;
  children: ReactNode;
};

export function MapPlaceList({ places, origin, atSpot, clearSpot, tracked, track, go, select, children }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const needle = query.trim().toLowerCase();
  const matches = places.filter(place => {
    const { item } = place;
    if (atSpot !== null && spot(place.position) !== atSpot) return false;
    if (filter === "Doors" && item) return false;
    if (filter === "Animals" && item?.kind !== "animal") return false;
    if (filter === "Rides" && !(item && worldThingVehicleMode(item))) return false;
    return !needle || [place.name, item?.kind || "portal", item?.id].some(value => value?.toLowerCase().includes(needle));
  });
  return (
    <div className="place-guide">
      <div className="place-filters">
        {atSpot !== null && <button type="button" onClick={clearSpot}>← All places</button>}
        <input
          type="search" aria-label="Find a place" placeholder="Find a place or item"
          value={query} onChange={event => setQuery(event.target.value)}
        />
        <div>
          {["All", "Doors", "Animals", "Rides"].map(label => (
            <button key={label} type="button" aria-pressed={filter === label} onClick={() => setFilter(label)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="place-results">
        {!matches.length && <p>No matching places.</p>}
        {nearestFirst(origin, matches).map(place => {
          const { key, name, position, item } = place;
          const ride = item && worldThingVehicleMode(item);
          return (
            <div key={key} className="place-entry" role="group" aria-label={name}>
              <strong>{name}</strong>
              <div className="place-bearing">
                <span>{item ? ride ? `${ride} ride` : item.kind : "Portal"}</span>
                {origin && <b>{bearing(origin, position)}</b>}
                <span>({Math.round(position.x)}, {Math.round(position.z)})</span>
                {item?.generationStatus === "failed" && <span>Failed</span>}
              </div>
              <div className="place-actions">
                <button type="button" aria-pressed={tracked === key} onClick={() => track(tracked === key ? null : key)}>
                  {tracked === key ? "Stop tracking" : "Track"}
                </button>
                <button type="button" onClick={() => go(place)}>Go to</button>
                {item && <button type="button" onClick={() => select(item.id)}>Select</button>}
              </div>
            </div>
          );
        })}
        {atSpot === null && !needle && filter === "All" && children}
      </div>
    </div>
  );
}
