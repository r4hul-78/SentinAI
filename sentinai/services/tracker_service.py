"""
SentinAI Tracker Service
OSRM routing, GPS interpolation, and Haversine route-deviation mathematics.
"""

import math
import requests

OSRM_BASE = "https://router.project-osrm.org/route/v1/driving/"
EARTH_RADIUS_M = 6_371_000  # Earth radius in meters


def get_osrm_route(origin_lat: float, origin_lng: float, dest_lat: float, dest_lng: float) -> list:
    """
    Fetch the driving route from OSRM between origin and destination.
    Returns a list of [lat, lng] waypoints for Leaflet polyline rendering.
    """
    # OSRM uses lng,lat order
    url = f"{OSRM_BASE}{origin_lng},{origin_lat};{dest_lng},{dest_lat}"
    params = {
        "overview": "full",
        "geometries": "geojson",
    }

    try:
        resp = requests.get(url, params=params, timeout=10)
        resp.raise_for_status()
        data = resp.json()

        if data.get("code") != "Ok" or not data.get("routes"):
            return _fallback_route(origin_lat, origin_lng, dest_lat, dest_lng)

        # GeoJSON coordinates are [lng, lat] — convert to [lat, lng] for Leaflet
        coords = data["routes"][0]["geometry"]["coordinates"]
        waypoints = [[coord[1], coord[0]] for coord in coords]

        # Ensure route starts at origin and ends at destination
        # (OSRM snaps to nearest road which can be far from specified points)
        if waypoints and haversine_distance(origin_lat, origin_lng, waypoints[0][0], waypoints[0][1]) > 50:
            waypoints.insert(0, [origin_lat, origin_lng])
        if waypoints and haversine_distance(dest_lat, dest_lng, waypoints[-1][0], waypoints[-1][1]) > 50:
            waypoints.append([dest_lat, dest_lng])

        return waypoints

    except (requests.RequestException, KeyError, IndexError):
        return _fallback_route(origin_lat, origin_lng, dest_lat, dest_lng)


def _fallback_route(origin_lat, origin_lng, dest_lat, dest_lng):
    """Generate a simple straight-line route as fallback if OSRM fails."""
    steps = 20
    waypoints = []
    for i in range(steps + 1):
        t = i / steps
        lat = origin_lat + t * (dest_lat - origin_lat)
        lng = origin_lng + t * (dest_lng - origin_lng)
        waypoints.append([round(lat, 6), round(lng, 6)])
    return waypoints


# ---------------------------------------------------------------------------
# Haversine mathematics for route deviation detection
# ---------------------------------------------------------------------------

def haversine_distance(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """
    Calculate the Haversine distance in meters between two geographic points.
    """
    lat1_r, lat2_r = math.radians(lat1), math.radians(lat2)
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)

    a = (math.sin(dlat / 2) ** 2 +
         math.cos(lat1_r) * math.cos(lat2_r) * math.sin(dlng / 2) ** 2)
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))

    return EARTH_RADIUS_M * c


def _to_radians(lat, lng):
    return math.radians(lat), math.radians(lng)


def cross_track_distance(point_lat: float, point_lng: float,
                          seg_start_lat: float, seg_start_lng: float,
                          seg_end_lat: float, seg_end_lng: float) -> float:
    """
    Calculate the perpendicular (cross-track) distance in meters from a point
    to the great-circle path defined by a route segment.
    Uses the spherical cross-track distance formula.
    """
    # Angular distances
    d_start_point = haversine_distance(seg_start_lat, seg_start_lng, point_lat, point_lng) / EARTH_RADIUS_M
    bearing_start_point = _bearing(seg_start_lat, seg_start_lng, point_lat, point_lng)
    bearing_start_end = _bearing(seg_start_lat, seg_start_lng, seg_end_lat, seg_end_lng)

    # Cross-track distance
    xt = math.asin(math.sin(d_start_point) * math.sin(bearing_start_point - bearing_start_end))

    # Along-track distance to check if point projects onto the segment
    at = math.acos(math.cos(d_start_point) / max(math.cos(xt), 1e-10))
    d_start_end = haversine_distance(seg_start_lat, seg_start_lng, seg_end_lat, seg_end_lng) / EARTH_RADIUS_M

    # If the projection falls outside the segment, use distance to nearest endpoint
    if at > d_start_end or at < 0:
        d_to_start = haversine_distance(point_lat, point_lng, seg_start_lat, seg_start_lng)
        d_to_end = haversine_distance(point_lat, point_lng, seg_end_lat, seg_end_lng)
        return min(d_to_start, d_to_end)

    return abs(xt) * EARTH_RADIUS_M


def _bearing(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate initial bearing from point 1 to point 2 in radians."""
    lat1_r, lng1_r = math.radians(lat1), math.radians(lng1)
    lat2_r, lng2_r = math.radians(lat2), math.radians(lng2)
    dlng = lng2_r - lng1_r

    x = math.sin(dlng) * math.cos(lat2_r)
    y = (math.cos(lat1_r) * math.sin(lat2_r) -
         math.sin(lat1_r) * math.cos(lat2_r) * math.cos(dlng))

    return math.atan2(x, y)


def min_distance_to_route(lat: float, lng: float, route_waypoints: list) -> float:
    """
    Calculate the minimum distance in meters from a point to any segment
    of the route polyline.
    """
    if not route_waypoints or len(route_waypoints) < 2:
        return 0.0

    min_dist = float("inf")

    for i in range(len(route_waypoints) - 1):
        seg_start = route_waypoints[i]
        seg_end = route_waypoints[i + 1]

        dist = cross_track_distance(
            lat, lng,
            seg_start[0], seg_start[1],
            seg_end[0], seg_end[1],
        )
        min_dist = min(min_dist, dist)

    return min_dist


def check_route_deviation(lat: float, lng: float, route_waypoints: list, threshold: float = 300.0) -> bool:
    """
    Return True if the point deviates more than `threshold` meters from the route.
    Default threshold: 300 meters.
    """
    distance = min_distance_to_route(lat, lng, route_waypoints)
    return distance > threshold


def check_prolonged_stop(session: dict) -> bool:
    """
    Detect if the vehicle has been stationary (speed < 2 km/h) for more than
    3 minutes (180 seconds) in a non-destination zone.
    """
    telemetry_history = session.get("telemetry_history", [])
    if len(telemetry_history) < 2:
        return False

    route_waypoints = session.get("route_waypoints", [])
    if not route_waypoints:
        return False

    destination = route_waypoints[-1]
    dest_lat, dest_lng = destination[0], destination[1]

    # Check if near destination (within 200m)
    latest = telemetry_history[-1]
    dist_to_dest = haversine_distance(latest["lat"], latest["lng"], dest_lat, dest_lng)
    if dist_to_dest < 200:
        return False

    # Find how long speed has been below 2 km/h
    slow_start_time = None
    for entry in reversed(telemetry_history):
        if entry.get("speed_kmh", 0) < 2.0:
            slow_start_time = entry.get("timestamp", 0)
        else:
            break

    if slow_start_time is None:
        return False

    latest_time = telemetry_history[-1].get("timestamp", 0)
    duration = latest_time - slow_start_time

    return duration > 180  # 3 minutes in seconds
