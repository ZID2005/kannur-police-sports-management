import { ExternalLink, MapPin } from 'lucide-react';
import { Map, MapMarker, MarkerContent, MarkerPopup } from '@/components/ui/map';

const KANNUR_GROUND_COORDS: [number, number] = [75.3687, 11.8731];
const GOOGLE_MAPS_DIRECTIONS_URL =
  'https://www.google.com/maps/search/?api=1&query=Police+Parade+Ground+Kannur+Kerala';

/**
 * Interactive MapLibre GL map centered on Police Parade Ground, Kannur, Kerala.
 * Uses true CSS mask-image alpha feathering on the map canvas container so all
 * edges dissolve into the page gradient while markers and popups remain sharp.
 */
export function KannurGroundMap() {
  return (
    <div
      className="kcp-seamless-map relative w-full h-full min-h-[270px] lg:min-h-[290px]"
      aria-label="Interactive map of Kannur City Police Sports Complex at Police Parade Ground"
    >
      <Map
        center={KANNUR_GROUND_COORDS}
        zoom={14.5}
        scrollZoom={false}
        dragRotate={false}
        cooperativeGestures
        touchPitch={false}
        attributionControl={{ compact: true }}
        className="w-full h-full min-h-[270px] lg:min-h-[290px]"
      >
        <MapMarker longitude={KANNUR_GROUND_COORDS[0]} latitude={KANNUR_GROUND_COORDS[1]}>
          <MarkerContent>
            <button
              type="button"
              aria-label="Kannur City Police Sports Complex marker"
              className="relative flex items-center justify-center w-11 h-11 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FFF]"
            >
              <span className="animate-ping motion-reduce:animate-none absolute inline-flex h-7 w-7 rounded-full bg-[#1F6FFF]/40" />
              <span className="relative inline-flex h-4 w-4 rounded-full bg-[#165DF5] border-[2.5px] border-white shadow-[0_4px_12px_rgba(22,93,245,0.45)]" />
            </button>
          </MarkerContent>

          <MarkerPopup closeButton offset={10} maxWidth="252px">
            <div className="pr-8">
              <div className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-md bg-[#1F6FFF]/10 text-[#165DF5] flex items-center justify-center shrink-0 mt-0.5">
                  <MapPin className="w-3 h-3" />
                </span>
                <div>
                  <p className="font-display text-[13px] font-bold text-[#0F172A] leading-tight">
                    Kannur City Police Sports Complex
                  </p>
                  <p className="text-[11.5px] text-slate-600 leading-snug mt-1">
                    Police Parade Ground, Kannur, Kerala &bull; Open Daily 5:00 AM &ndash; 10:00 PM (Turf till 12:00 AM)
                  </p>
                </div>
              </div>

              <a
                href={GOOGLE_MAPS_DIRECTIONS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2.5 w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#165DF5] hover:bg-[#0F50DC] text-white text-[11.5px] font-semibold px-3 py-2 transition-colors shadow-sm"
              >
                <span>Get Directions</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </MarkerPopup>
        </MapMarker>
      </Map>
    </div>
  );
}

export default KannurGroundMap;
