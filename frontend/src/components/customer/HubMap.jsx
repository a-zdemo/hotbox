import { useEffect } from 'react';
import L from 'leaflet';
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet';
import { ArrowRight } from 'lucide-react';
import { formatDistance } from './ui';
import 'leaflet/dist/leaflet.css';
import iconUrl from 'leaflet/dist/images/marker-icon.png';
import iconRetinaUrl from 'leaflet/dist/images/marker-icon-2x.png';
import shadowUrl from 'leaflet/dist/images/marker-shadow.png';

const hubIcon = new L.Icon({ iconUrl, iconRetinaUrl, shadowUrl, iconSize:[25,41], iconAnchor:[12,41] });
function MapRecenter({ lat, lng }) {
  const map = useMap();
  useEffect(() => {
    if (lat && lng) map.setView([lat, lng], 13);
  }, [lat, lng, map]);
  return null;
}

export default function HubMap({ discovery }) {
  const { coords, hasMapCoords, hubs, setSelectedHub, handleBookWithHub, activeLocation, hubSearchMode } = discovery;
  return (
  <MapContainer center={[coords.lat, coords.lng]} zoom={13} style={{ height: '100%', width: '100%' }}>
    <TileLayer
      url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"
      attribution="&copy; <a href='https://www.esri.com/'>Esri</a> &mdash; StreetMap"
      maxZoom={19}
    />
    <MapRecenter lat={coords.lat} lng={coords.lng} />
    {hasMapCoords && hubs.map(h => (
      <Marker
        key={h.id} icon={hubIcon}
        position={[parseFloat(h.lat), parseFloat(h.lng)]}
        eventHandlers={{
          click: () => {
            setSelectedHub(h);
          }
        }}
      >
        <Popup>
          <div className="text-xs p-1 space-y-1.5 max-w-[220px]">
            <div className="flex items-center gap-1">
              <strong className="block font-bold text-slate-900 truncate">{h.business_name}</strong>
              <span className="text-[9px] bg-emerald-100 text-emerald-800 px-1 rounded font-bold">✓ Verified</span>
            </div>
            <span className="text-slate-600 text-[11px] block">{h.address_text}</span>
            <div className="text-emerald-700 font-mono font-bold text-[10px]">
              Postcode: {h.postcode} • {formatDistance(h.distanceKm)}
            </div>
            <div className="text-slate-500 text-[10px] flex items-center justify-between">
              <span>Available Bays: <strong className="text-slate-800">{Math.max(0, (h.capacity || 50) - (h.current_load || 0))}</strong></span>
              <span className="text-amber-700 font-bold">⭐ {h.rating || '4.90'}</span>
            </div>
            <button
              type="button"
              onClick={() => handleBookWithHub(h)}
              className="mt-1.5 w-full py-1.5 bg-[#062419] hover:bg-[#0a3323] text-white font-bold rounded-lg text-xs transition flex items-center justify-center gap-1 cursor-pointer"
            >
              <span>Select &amp; Book Dispatch</span>
              <ArrowRight className="w-3 h-3 text-emerald-400" />
            </button>
          </div>
        </Popup>
      </Marker>
    ))}
    {hasMapCoords && activeLocation.coords && (
      <Marker
        position={[parseFloat(activeLocation.coords.lat), parseFloat(activeLocation.coords.lng)]}
        icon={L.divIcon({
          className: 'custom-user-marker',
          html: `<div style="background-color: #062419; color: white; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 15px; border: 2.5px solid white; box-shadow: 0 3px 8px rgba(0,0,0,0.35);">📍</div>`,
          iconSize: [30, 30],
          iconAnchor: [15, 30]
        })}
      >
        <Popup>
          <div className="text-xs p-1 space-y-1">
            <strong className="block font-bold text-slate-900">
              {hubSearchMode === 'sender' ? 'Your Origin Address' : 'Recipient Delivery Address'}
            </strong>
            <div className="text-slate-600 text-[11px]">{activeLocation.address || activeLocation.postcode}</div>
            {activeLocation.postcode && (
              <div className="text-emerald-700 font-mono text-[10px] font-bold">NDAPS: {activeLocation.postcode}</div>
            )}
          </div>
        </Popup>
      </Marker>
    )}
  </MapContainer>
  );
}
