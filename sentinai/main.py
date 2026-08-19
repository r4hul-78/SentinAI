"""
SentinAI — Main Application
FastAPI entry point, static-file serving, REST endpoints, and session state handling.
"""

import os
import uuid
import time
import json
import base64
import threading
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from typing import Optional, List, Dict, Any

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


def _get_all_sessions() -> list:
    with sessions_lock:
        return list(sessions.values())


def _update_session(session_id: str, updates: dict):
    with sessions_lock:
        if session_id in sessions:
            sessions[session_id].update(updates)


# ---------------------------------------------------------------------------
# Frontend Page Routes
# ---------------------------------------------------------------------------

@app.get("/")
async def root():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/monitor.html")
async def monitor_page():
    return FileResponse(str(STATIC_DIR / "monitor.html"))


@app.get("/dashboard")
@app.get("/dashboard.html")
async def dashboard_page():
    return FileResponse(str(STATIC_DIR / "dashboard.html"))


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
    safe_pin: str = Form("1234"),
    duress_pin: str = Form("9999"),
    duress_keyword: Optional[str] = Form(None),
):
    # 1. Read uploaded image
    image_bytes = await file.read()
    mime_type = file.content_type or "image/jpeg"
    image_b64 = f"data:{mime_type};base64,{base64.b64encode(image_bytes).decode('utf-8')}"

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
        "safe_pin": safe_pin,
        "duress_pin": duress_pin,
        "duress_keyword": duress_keyword,
        "latest_location": {"lat": origin_lat, "lng": origin_lng},
        "telemetry_history": [],
        "anomalies": [],
        "voice_analyses": [],
        "escalation_reason": None,
        "dossier": None,
        "created_at": time.time(),
        "trajectory": [[origin_lat, origin_lng]],  # actual path taken
        "image_data": image_b64,
        "image_filename": file.filename or "capture.jpg",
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

    safe_pin = session.get("safe_pin", "1234")
    duress_pin = session.get("duress_pin", "9999")
    entered_pin = payload.entered_pin

    pin_status = None
    distress_level = "LOW"
    trigger_sos = False
    safe = False

    # 1. Dual-PIN Security Verification
    if entered_pin is not None and entered_pin != "":
        if entered_pin == duress_pin:
            # Under coercion: Distress PIN acts as stealth emergency SOS
            pin_status = "DURESS_MATCH"
            safe = False
            distress_level = "CRITICAL"
            trigger_sos = True
        elif entered_pin == safe_pin:
            # Genuine passenger confirmation: Safe PIN verifies safety
            pin_status = "SAFE_CONFIRMED"
            safe = True
            distress_level = "LOW"
            trigger_sos = False
        else:
            # Incorrect PIN entered
            pin_status = "INVALID_PIN"
            safe = False
            distress_level = "MEDIUM"
            trigger_sos = False
    else:
        pin_status = "NO_PIN_PROVIDED"

    # 2. Multi-modal Voice Transcript Analysis via Gemini
    ai_result = None
    if payload.voice_transcript:
        duress_keyword = session.get("duress_keyword")
        ai_result = ai_service.analyze_distress_transcript(
            payload.voice_transcript, duress_keyword
        )

        with sessions_lock:
            session.setdefault("voice_analyses", []).append({
                "timestamp": time.time(),
                "transcript": payload.voice_transcript,
                "result": ai_result,
            })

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
        elif pin_status == "NO_PIN_PROVIDED":
            # If no PIN check was requested and voice is clean
            safe = True

    # 3. Distress PIN match always overrides to CRITICAL SOS
    if pin_status == "DURESS_MATCH":
        distress_level = "CRITICAL"
        trigger_sos = True
        safe = False

    # 4. Update session status
    if trigger_sos:
        with sessions_lock:
            session["status"] = "WARNING"
    elif safe and pin_status == "SAFE_CONFIRMED":
        with sessions_lock:
            if session["status"] == "WARNING":
                session["status"] = "ACTIVE"

    return {
        "safe": safe,
        "distress_level": distress_level,
        "trigger_sos": trigger_sos,
        "pin_status": pin_status,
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
# DASHBOARD & EXTRACTION API ENDPOINTS
# ---------------------------------------------------------------------------

@app.get("/api/dashboard/data")
async def get_dashboard_data():
    """
    Returns aggregated metrics, active sessions, and multi-modal extraction details
    for the Intelligence Dashboard.
    """
    all_sessions = _get_all_sessions()

    total_sessions = len(all_sessions)
    active_count = sum(1 for s in all_sessions if s.get("status") in ["ACTIVE", "NORMAL"])
    warning_count = sum(1 for s in all_sessions if s.get("status") == "WARNING")
    escalated_count = sum(1 for s in all_sessions if s.get("status") == "ESCALATED")

    confidences = [
        s.get("vehicle_info", {}).get("confidence_score", 0.0)
        for s in all_sessions
        if s.get("vehicle_info", {}).get("confidence_score") is not None
    ]
    avg_confidence = round(sum(confidences) / len(confidences), 2) if confidences else 0.0

    # Sort sessions by created_at descending
    sorted_sessions = sorted(
        all_sessions, key=lambda s: s.get("created_at", 0), reverse=True
    )

    return {
        "metrics": {
            "total_monitored_rides": total_sessions,
            "active_rides": active_count,
            "warning_deviations": warning_count,
            "escalated_sos": escalated_count,
            "avg_extraction_confidence": avg_confidence,
        },
        "sessions": sorted_sessions,
    }


@app.post("/api/ai/extract-plate")
async def standalone_extract_plate(file: UploadFile = File(...)):
    """
    Direct endpoint for testing Gemini vision extraction on any plate image or booking screen.
    """
    image_bytes = await file.read()
    mime_type = file.content_type or "image/jpeg"
    image_b64 = f"data:{mime_type};base64,{base64.b64encode(image_bytes).decode('utf-8')}"

    result = ai_service.extract_ride_details(image_bytes, mime_type)

    return {
        "filename": file.filename or "upload.jpg",
        "image_preview": image_b64,
        "extracted_details": result,
    }


class DistressTestPayload(BaseModel):
    transcript: str
    duress_keyword: Optional[str] = None


@app.post("/api/ai/test-distress")
async def standalone_test_distress(payload: DistressTestPayload):
    """
    Direct endpoint for testing Gemini distress transcript analysis.
    """
    result = ai_service.analyze_distress_transcript(
        payload.transcript, payload.duress_keyword
    )
    return {
        "transcript": payload.transcript,
        "duress_keyword": payload.duress_keyword,
        "analysis": result,
    }


@app.post("/api/dashboard/seed-demo")
async def seed_demo_data():
    """
    Seeds realistic demo rides if the user wants to populate the dashboard with
    sample extractions, warnings, and emergency dossiers.
    """
    now = time.time()

    demo_rides = [
        {
            "session_id": "demo-ride-01-delhi",
            "status": "ACTIVE",
            "vehicle_info": {
                "license_plate": "DL 01 AB 4321",
                "vehicle_type": "Cab (Sedan)",
                "driver_name": "Rajesh Sharma",
                "confidence_score": 0.96,
                "state_jurisdiction": "Delhi (DL)",
                "vehicle_color_model": "White Maruti Suzuki Dzire",
                "raw_text_detected": ["UberGo", "Driver 4.9★", "OTP: 4821", "DL01AB4321"],
            },
            "route_waypoints": [[28.5562, 77.1000], [28.6139, 77.2090]],
            "origin": {"lat": 28.5562, "lng": 77.1000},
            "destination": {"lat": 28.6139, "lng": 77.2090},
            "emergency_contacts": "Dad: +919811002233",
            "duress_pin": "9999",
            "duress_keyword": "Uncle Rajesh",
            "latest_location": {"lat": 28.5840, "lng": 77.1550},
            "telemetry_history": [
                {"lat": 28.5562, "lng": 77.1000, "timestamp": now - 300, "speed_kmh": 35.0},
                {"lat": 28.5840, "lng": 77.1550, "timestamp": now - 10, "speed_kmh": 42.5},
            ],
            "anomalies": [],
            "voice_analyses": [],
            "escalation_reason": None,
            "dossier": None,
            "created_at": now - 300,
            "trajectory": [[28.5562, 77.1000], [28.5840, 77.1550]],
            "image_filename": "delhi_cab_booking.jpg",
        },
        {
            "session_id": "demo-ride-02-bangalore",
            "status": "WARNING",
            "vehicle_info": {
                "license_plate": "KA 05 MN 9999",
                "vehicle_type": "Auto Rickshaw",
                "driver_name": "Manjunath K",
                "confidence_score": 0.91,
                "state_jurisdiction": "Karnataka (KA)",
                "vehicle_color_model": "Yellow-Green Bajaj RE 4S",
                "raw_text_detected": ["Namma Yatri", "Auto Stand South", "KA-05-MN-9999"],
            },
            "route_waypoints": [[12.9716, 77.5946], [12.9279, 77.6271]],
            "origin": {"lat": 12.9716, "lng": 77.5946},
            "destination": {"lat": 12.9279, "lng": 77.6271},
            "emergency_contacts": "Pooja: +919900112233",
            "duress_pin": "9999",
            "duress_keyword": "Blue Umbrella",
            "latest_location": {"lat": 12.9450, "lng": 77.6500},
            "telemetry_history": [
                {"lat": 12.9716, "lng": 77.5946, "timestamp": now - 600, "speed_kmh": 28.0},
                {"lat": 12.9450, "lng": 77.6500, "timestamp": now - 20, "speed_kmh": 18.0},
            ],
            "anomalies": [
                {
                    "reason": "UNEXPECTED_ROUTE_DEVIATION",
                    "lat": 12.9450,
                    "lng": 77.6500,
                    "timestamp": now - 45,
                }
            ],
            "voice_analyses": [],
            "escalation_reason": None,
            "dossier": None,
            "created_at": now - 600,
            "trajectory": [[12.9716, 77.5946], [12.9450, 77.6500]],
            "image_filename": "bangalore_auto_rear.jpg",
        },
        {
            "session_id": "demo-ride-03-mumbai-sos",
            "status": "ESCALATED",
            "vehicle_info": {
                "license_plate": "MH 02 CZ 1234",
                "vehicle_type": "Cab (Prime SUV)",
                "driver_name": "Imran Khan",
                "confidence_score": 0.98,
                "state_jurisdiction": "Maharashtra (MH)",
                "vehicle_color_model": "Silver Toyota Innova Crysta",
                "raw_text_detected": ["Ola Prime SUV", "MH 02 CZ 1234", "Toll Permit West"],
            },
            "route_waypoints": [[19.0760, 72.8777], [18.9220, 72.8347]],
            "origin": {"lat": 19.0760, "lng": 72.8777},
            "destination": {"lat": 18.9220, "lng": 72.8347},
            "emergency_contacts": "Mother: +919820098200, Police: 112",
            "duress_pin": "9999",
            "duress_keyword": "Uncle Rajesh",
            "latest_location": {"lat": 19.0200, "lng": 72.9100},
            "telemetry_history": [
                {"lat": 19.0760, "lng": 72.8777, "timestamp": now - 900, "speed_kmh": 45.0},
                {"lat": 19.0200, "lng": 72.9100, "timestamp": now - 30, "speed_kmh": 0.0},
            ],
            "anomalies": [
                {"reason": "UNEXPECTED_ROUTE_DEVIATION", "lat": 19.0400, "lng": 72.9000, "timestamp": now - 300},
                {"reason": "UNSCHEDULED_PROLONGED_STOP", "lat": 19.0200, "lng": 72.9100, "timestamp": now - 60},
            ],
            "voice_analyses": [
                {
                    "timestamp": now - 70,
                    "transcript": "Yes I told Uncle Rajesh I will reach home shortly please don't take this dark road.",
                    "result": {
                        "is_distress": True,
                        "distress_score": 0.95,
                        "detected_signals": ["Covert duress keyword 'Uncle Rajesh' spoken", "Direct objection to route 'dark road'"],
                        "recommended_action": "ESCALATE_IMMEDIATELY",
                    },
                }
            ],
            "escalation_reason": "Severe route deviation + Prolonged stationary stop + Duress keyword detected",
            "dossier": {
                "incident_level": "RED / CRITICAL",
                "brief_summary": "High-priority emergency: Passenger veered 1.8km off coastal expressway into industrial warehouse area and stopped with covert duress signal.",
                "vehicle_summary": "Silver Toyota Innova Crysta • MH 02 CZ 1234 • Driver: Imran Khan",
                "last_known_location_description": "Lat 19.020000, Lng 72.910000 (Near Dockside bypass, 1.8km east of planned Western corridor)",
                "timeline_summary": [
                    "22:15 - Journey originated from Bandra Kurla Complex",
                    "22:24 - Off-route anomaly detected (>850m deviation)",
                    "22:28 - Prolonged stoppage (<2 km/h for >4 minutes)",
                    "22:29 - Passenger covert voice duress keyword validated",
                    "22:30 - Emergency Situation Report Dispatched to Local Response Units",
                ],
                "recommended_responder_action": "Dispatch PCR Van to Dockside bypass coordinates immediately. Intercept vehicle MH 02 CZ 1234.",
            },
            "created_at": now - 900,
            "trajectory": [[19.0760, 72.8777], [19.0500, 72.8900], [19.0200, 72.9100]],
            "image_filename": "mumbai_innova_plate.jpg",
        },
    ]

    for ride in demo_rides:
        _set_session(ride["session_id"], ride)

    return {"status": "success", "seeded_count": len(demo_rides)}


# ---------------------------------------------------------------------------
# Run with uvicorn
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn

    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host=host, port=port, reload=True)
