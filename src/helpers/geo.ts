const EARTH_RADIUS_KM = 6371

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180
}

/**
 * Computes great-circle distance in kilometers between two lat/lng coordinates.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1)
  const dLng = toRadians(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100
}

/**
 * Estimates hyperlocal bike-runner ETA in minutes within MIDC/MIHAN.
 * Includes a 15-minute gate/storekeeper handoff buffer + ~25 km/h average industrial road speed.
 */
export function estimateMidcRunnerEtaMinutes(distanceKm: number, isFabrication = false): number {
  const travelMinutes = Math.ceil((distanceKm / 25) * 60)
  const handoffBuffer = 15
  const fabricationBuffer = isFabrication ? 180 : 0
  return Math.max(20, travelMinutes + handoffBuffer + fabricationBuffer)
}
