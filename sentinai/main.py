"""
SentinAI — Main Application
FastAPI entry point, static-file serving, REST endpoints, and session state handling.
"""

import os
import uuid
import time
import json
import threading
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel
from typing import Optional

# Load environment variables before importing services
load_dotenv()

from services import ai_service, tracker_service

# ---------------------------------------------------------------------------
# Application
# ---------------------------------------------------------------------------

app = FastAPI(title="SentinAI", description="Autonomous transit safety monitor")

# Static files
STATIC_DIR = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# ---------------------------------------------------------------------------
# Thread-safe in-memory session store
# ---------------------------------------------------------------------------

sessions: dict = {}
sessions_lock = threading.Lock()


def _set_session(session_id: str, data: dict):
    with sessions_lock:
        sessions[session_id] = data


def _get_session(session_id: str) -> dict | None:
    with sessions_lock:
        return sessions.get(session_id)


def _update_session(session_id: str, updates: dict):
    with sessions_lock:
        if session_id in sessions:
            sessions[session_id].update(updates)


# ---------------------------------------------------------------------------
# Root — serve passenger page
# ---------------------------------------------------------------------------

@app.get("/")
async def root():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/monitor.html")
async def monitor_page():
    return FileResponse(str(STATIC_DIR / "monitor.html"))


# ---------------------------------------------------------------------------
# POST /api/ride/register
# ---------------------------------------------------------------------------

@app.post("/api/ride/register")
async def register_ride(
    file: UploadFile = File(...),
    origin_lat: float = Form(...),
    origin_lng: float = Form(...),
    dest_lat: float = Form(...),
    dest_lng: float = Form(...),
    emergency_contacts: str = Form(""),
    duress_pin: str = Form("9999"),
    duress_keyword: Optional[str] = Form(None),
):
    # 1. Read uploaded image
    image_bytes = await file.read()
    mime_type = file.content_type or "image/jpeg"

    # 2. Gemini Vision extraction
    vehicle_info = ai_service.extract_ride_details(image_bytes, mime_type)

    # 3. OSRM route
    route_waypoints = tracker_service.get_osrm_route(
        origin_lat, origin_lng, dest_lat, dest_lng
    )

    # 4. Create session
    session_id = str(uuid.uuid4())

    session_data = {
        "session_id": session_id,
        "status": "ACTIVE",
        "vehicle_info": vehicle_info,
        "route_waypoints": route_waypoints,
        "origin": {"lat": origin_lat, "lng": origin_lng},
        "destination": {"lat": dest_lat, "lng": dest_lng},
        "emergency_contacts": emergency_contacts,
        "duress_pin": duress_pin,
        "duress_keyword": duress_keyword,
        "latest_location": {"lat": origin_lat, "lng": origin_lng},
        "telemetry_history": [],
        "anomalies": [],
        "escalation_reason": None,
        "dossier": None,
        "created_at": time.time(),
        "trajectory": [],  # actual path taken (breadcrumbs)
    }

    _set_session(session_id, session_data)

    return {
        "session_id": session_id,
        "status": "ACTIVE",
        "vehicle_info": vehicle_info,
        "route_waypoints": route_waypoints,
    }


# ---------------------------------------------------------------------------
# POST /api/ride/telemetry
# ---------------------------------------------------------------------------

class TelemetryPayload(BaseModel):
    session_id: str
    lat: float
    lng: float
    timestamp: float
    speed_kmh: float


@app.post("/api/ride/telemetry")
async def telemetry(payload: TelemetryPayload):
    session = _get_session(payload.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    # Update latest location & trajectory
    telemetry_entry = {
        "lat": payload.lat,
        "lng": payload.lng,
        "timestamp": payload.timestamp,
        "speed_kmh": payload.speed_kmh,
    }

    with sessions_lock:
        session["latest_location"] = {"lat": payload.lat, "lng": payload.lng}
        session["telemetry_history"].append(telemetry_entry)
        session["trajectory"].append([payload.lat, payload.lng])

    # If already escalated, keep that status
    if session["status"] == "ESCALATED":
        return {
            "session_id": payload.session_id,
            "anomaly_detected": True,
            "anomaly_reason": "ESCALATED",
            "status": "ESCALATED",
        }

    # Check route deviation
    route_waypoints = session.get("route_waypoints", [])
    deviation = tracker_service.check_route_deviation(
        payload.lat, payload.lng, route_waypoints, threshold=300.0
    )

    # Check prolonged stop
    prolonged_stop = tracker_service.check_prolonged_stop(session)

    anomaly_detected = False
    anomaly_reason = None
    status = "NORMAL"

    if deviation:
        anomaly_detected = True
        anomaly_reason = "UNEXPECTED_ROUTE_DEVIATION"
        status = "WARNING"
    elif prolonged_stop:
        anomaly_detected = True
        anomaly_reason = "UNSCHEDULED_PROLONGED_STOP"
        status = "WARNING"

    # Record anomaly
    if anomaly_detected:
        with sessions_lock:
            session["status"] = status
            session["anomalies"].append({
                "reason": anomaly_reason,
                "lat": payload.lat,
                "lng": payload.lng,
                "timestamp": payload.timestamp,
            })

    return {
        "session_id": payload.session_id,
        "anomaly_detected": anomaly_detected,
        "anomaly_reason": anomaly_reason,
        "status": status,
    }


# ---------------------------------------------------------------------------
# POST /api/ride/verify-duress
# ---------------------------------------------------------------------------

class DuressPayload(BaseModel):
    session_id: str
    voice_transcript: Optional[str] = None
    entered_pin: Optional[str] = None


@app.post("/api/ride/verify-duress")
async def verify_duress(payload: DuressPayload):
    session = _get_session(payload.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    pin_match = False
    distress_level = "LOW"
    trigger_sos = False
    safe = True

    # PIN check — matching the duress PIN is a stealth distress flag
    if payload.entered_pin and payload.entered_pin == session.get("duress_pin"):
        pin_match = True
        distress_level = "CRITICAL"
        trigger_sos = True
        safe = False

    # Transcript analysis via Gemini
    ai_result = None
    if payload.voice_transcript:
        duress_keyword = session.get("duress_keyword")
        ai_result = ai_service.analyze_distress_transcript(
            payload.voice_transcript, duress_keyword
        )

        if ai_result.get("is_distress"):
            safe = False
            score = ai_result.get("distress_score", 0)
            action = ai_result.get("recommended_action", "MONITOR")

            if action == "ESCALATE_IMMEDIATELY" or score >= 0.7:
                distress_level = "CRITICAL"
                trigger_sos = True
            elif action == "CHALLENGE" or score >= 0.4:
                distress_level = "MEDIUM"
            else:
                distress_level = "LOW"

    # PIN match always overrides to CRITICAL
    if pin_match:
        distress_level = "CRITICAL"
        trigger_sos = True
        safe = False

    # Update session
    if trigger_sos:
        with sessions_lock:
            session["status"] = "WARNING"

    return {
        "safe": safe,
        "distress_level": distress_level,
        "trigger_sos": trigger_sos,
    }


# ---------------------------------------------------------------------------
# POST /api/ride/escalate
# ---------------------------------------------------------------------------

class EscalatePayload(BaseModel):
    session_id: str
    reason: str


@app.post("/api/ride/escalate")
async def escalate(payload: EscalatePayload):
    session = _get_session(payload.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    # Store escalation reason
    with sessions_lock:
        session["escalation_reason"] = payload.reason

    # Generate incident dossier via Gemini
    dossier = ai_service.generate_incident_dossier(session)

    # Mark session as ESCALATED
    with sessions_lock:
        session["status"] = "ESCALATED"
        session["dossier"] = dossier

    return {
        "status": "DISPATCHED",
        "public_monitor_url": f"/monitor.html?session_id={payload.session_id}",
        "dossier": dossier,
    }


# ---------------------------------------------------------------------------
# GET /api/ride/session/{session_id}
# ---------------------------------------------------------------------------

@app.get("/api/ride/session/{session_id}")
async def get_session(session_id: str):
    session = _get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


# ---------------------------------------------------------------------------
# Run with uvicorn
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn

    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host=host, port=port, reload=True)
