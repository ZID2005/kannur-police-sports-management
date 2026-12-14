import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  Popup as MapLibrePopup,
  setWorkerUrl,
  type AttributionControlOptions,
  type MapOptions,
  type Offset,
  type PointLike,
  type PositionAnchor,
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './map.css';

if (typeof window !== 'undefined') {
  setWorkerUrl(maplibreWorkerUrl);
}

const DEFAULT_LIGHT_STYLE =
  'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';

function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

interface MapContextValue {
  map: MapLibreMap | null;
  isLoaded: boolean;
}

const MapContext = createContext<MapContextValue>({
  map: null,
  isLoaded: false,
});

export function useMap(): MapContextValue {
  return useContext(MapContext);
}

export interface MapProps {
  /** Initial / controlled center `[longitude, latitude]`. */
  center?: [number, number];
  /** Initial / controlled zoom level. */
  zoom?: number;
  /** Optional style presets matching composable map APIs. */
  styles?: {
    light?: MapOptions['style'];
    dark?: MapOptions['style'];
  };
  /** Explicit MapLibre style URL or StyleSpecification object. */
  mapStyle?: MapOptions['style'];
  /** Disable scroll-wheel zoom by default so page scrolling does not trap inside embedded maps. */
  scrollZoom?: boolean;
  dragPan?: boolean;
  dragRotate?: boolean;
  doubleClickZoom?: boolean;
  touchZoomRotate?: boolean;
  cooperativeGestures?: boolean;
  touchPitch?: boolean;
  attributionControl?: false | AttributionControlOptions;
  className?: string;
  children?: ReactNode;
}

/**
 * Reusable MapLibre GL map container configured for crisp light Carto Positron tiles
 * with zero API keys and responsive resize tracking.
 */
export function Map({
  center = [75.3687, 11.8731],
  zoom = 14.5,
  styles,
  mapStyle,
  scrollZoom = false,
  dragPan = true,
  dragRotate = false,
  doubleClickZoom = true,
  touchZoomRotate = true,
  cooperativeGestures = false,
  touchPitch = true,
  attributionControl = { compact: true },
  className,
  children,
}: MapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapInstance, setMapInstance] = useState<MapLibreMap | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);

  const initialCenterRef = useRef(center);
  const initialZoomRef = useRef(zoom);
  const resolvedStyle = mapStyle ?? styles?.light ?? DEFAULT_LIGHT_STYLE;
  const initialStyleRef = useRef(resolvedStyle);
  const initialAttributionRef = useRef(attributionControl);
  const prevViewRef = useRef<{ lng: number; lat: number; zoom: number }>({
    lng: center[0],
    lat: center[1],
    zoom,
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let map: MapLibreMap | null = null;
    try {
      map = new MapLibreMap({
        container,
        style: initialStyleRef.current,
        center: initialCenterRef.current,
        zoom: initialZoomRef.current,
        scrollZoom,
        dragPan,
        dragRotate,
        doubleClickZoom,
        touchZoomRotate,
        cooperativeGestures,
        touchPitch,
        pitchWithRotate: false,
        attributionControl: initialAttributionRef.current,
      });
    } catch {
      return;
    }

    const handleLoad = () => setIsLoaded(true);
    map.on('load', handleLoad);
    map.on('error', () => {
      // Suppress transient tile/network warnings so the UI remains unaffected offline.
    });

    setMapInstance(map);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map?.resize();
          })
        : null;
    observer?.observe(container);

    return () => {
      observer?.disconnect();
      map?.off('load', handleLoad);
      map?.remove();
      setMapInstance(null);
      setIsLoaded(false);
    };
  }, [scrollZoom, dragPan, dragRotate, doubleClickZoom, touchZoomRotate, cooperativeGestures, touchPitch]);

  const lng = center[0];
  const lat = center[1];
  useEffect(() => {
    if (!mapInstance) return;
    const prev = prevViewRef.current;
    if (prev.lng === lng && prev.lat === lat && prev.zoom === zoom) return;
    prevViewRef.current = { lng, lat, zoom };
    mapInstance.jumpTo({ center: [lng, lat], zoom });
  }, [mapInstance, lng, lat, zoom]);

  const contextValue = useMemo(
    () => ({ map: mapInstance, isLoaded }),
    [mapInstance, isLoaded],
  );

  return (
    <MapContext.Provider value={contextValue}>
      <div className={cn('relative w-full h-full', className)}>
        <div ref={containerRef} className="w-full h-full" />
        {children}
      </div>
    </MapContext.Provider>
  );
}

interface MarkerContextValue {
  marker: MapLibreMarker | null;
  markerEl: HTMLDivElement;
}

const MarkerContext = createContext<MarkerContextValue | null>(null);

function useMarkerContext(): MarkerContextValue {
  const ctx = useContext(MarkerContext);
  if (!ctx) {
    throw new Error('MarkerContent and MarkerPopup must be used inside a <MapMarker>.');
  }
  return ctx;
}

export interface MapMarkerProps {
  longitude: number;
  latitude: number;
  anchor?: PositionAnchor;
  offset?: PointLike;
  onClick?: (e: MouseEvent) => void;
  children?: ReactNode;
}

/**
 * Places an interactive MapLibre marker at `[longitude, latitude]` and provides
 * context for `<MarkerContent>` and `<MarkerPopup>` portals.
 */
export function MapMarker({
  longitude,
  latitude,
  anchor = 'center',
  offset,
  onClick,
  children,
}: MapMarkerProps) {
  const { map } = useMap();
  const [marker, setMarker] = useState<MapLibreMarker | null>(null);

  const markerEl = useMemo(() => {
    const el = document.createElement('div');
    el.className = 'kcp-map-marker';
    return el;
  }, []);

  useEffect(() => {
    if (!map) return;

    const instance = new MapLibreMarker({
      element: markerEl,
      anchor,
      offset,
    })
      .setLngLat([longitude, latitude])
      .addTo(map);

    setMarker(instance);

    return () => {
      instance.remove();
      setMarker(null);
    };
  }, [map, markerEl, anchor, offset]);

  useEffect(() => {
    marker?.setLngLat([longitude, latitude]);
  }, [marker, longitude, latitude]);

  useEffect(() => {
    if (!onClick) return;
    markerEl.addEventListener('click', onClick);
    return () => markerEl.removeEventListener('click', onClick);
  }, [markerEl, onClick]);

  const contextValue = useMemo(
    () => ({ marker, markerEl }),
    [marker, markerEl],
  );

  return (
    <MarkerContext.Provider value={contextValue}>
      {children}
    </MarkerContext.Provider>
  );
}

export interface MarkerContentProps {
  children: ReactNode;
  className?: string;
}

/** Renders custom React content inside the MapLibre marker element. */
export function MarkerContent({ children, className }: MarkerContentProps) {
  const { markerEl } = useMarkerContext();
  return createPortal(
    <div className={className}>{children}</div>,
    markerEl,
  );
}

export interface MarkerPopupProps {
  children: ReactNode;
  className?: string;
  closeButton?: boolean;
  closeOnClick?: boolean;
  offset?: Offset;
  maxWidth?: string;
}

/**
 * Attaches an interactive MapLibre Popup to the parent `<MapMarker>`, opening cleanly
 * on marker click and styling above map fade overlays.
 */
export function MarkerPopup({
  children,
  className,
  closeButton = false,
  closeOnClick = true,
  offset = 14,
  maxWidth = '280px',
}: MarkerPopupProps) {
  const { map } = useMap();
  const { marker } = useMarkerContext();

  const popupEl = useMemo(() => document.createElement('div'), []);

  useEffect(() => {
    if (!marker) return;

    const popup = new MapLibrePopup({
      closeButton,
      closeOnClick,
      offset,
      maxWidth,
      className: cn('kcp-map-popup', className),
    }).setDOMContent(popupEl);

    const handleOpen = () => {
      if (!map) return;
      window.requestAnimationFrame(() => {
        const popupNode = popup.getElement();
        const containerNode = map.getContainer();
        if (!popupNode || !containerNode) return;
        const pr = popupNode.getBoundingClientRect();
        const cr = containerNode.getBoundingClientRect();
        const pad = 12;
        let dx = 0;
        let dy = 0;
        if (pr.left < cr.left + pad) dx = pr.left - (cr.left + pad);
        else if (pr.right > cr.right - pad) dx = pr.right - (cr.right - pad);
        if (pr.top < cr.top + pad) dy = pr.top - (cr.top + pad);
        else if (pr.bottom > cr.bottom - pad) dy = pr.bottom - (cr.bottom - pad);
        if (dx !== 0 || dy !== 0) {
          map.panBy([dx, dy], { duration: 220 });
        }
      });
    };

    popup.on('open', handleOpen);
    marker.setPopup(popup);

    return () => {
      popup.off('open', handleOpen);
      if (marker.getPopup() === popup) {
        marker.setPopup(null);
      }
      popup.remove();
    };
  }, [map, marker, popupEl, closeButton, closeOnClick, offset, maxWidth, className]);

  return createPortal(children, popupEl);
}
