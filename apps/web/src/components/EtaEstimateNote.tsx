export const ETA_CITY_CENTRE_NOTE =
  "ETA is estimated from the city centre. Add your location in Profile for a better estimate.";

export function EtaEstimateNote({ className = "" }: { className?: string }) {
  return (
    <p className={`text-[11px] leading-snug text-gray-500 ${className}`}>
      {ETA_CITY_CENTRE_NOTE}
    </p>
  );
}
