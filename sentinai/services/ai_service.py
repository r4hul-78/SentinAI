"""
SentinAI AI Service
Gemini Vision, distress transcript analysis, and emergency dossier generation.
"""

import os
import json
from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv()

def get_client():
    api_key = os.getenv("GEMINI_API_KEY")
    return genai.Client(api_key=api_key)

# Primary model with fallback for environment compatibility
CANDIDATE_MODELS = ["gemini-2.5-flash", "gemini-3.6-flash", "gemini-2.0-flash"]


def _generate_with_fallback(contents, config=None):
    """
    Tries candidate models in order to ensure seamless execution
    across different Gemini API tiers and version releases.
    """
    client = get_client()
    last_error = None
    for model_name in CANDIDATE_MODELS:
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=config,
            )
            return response
        except Exception as e:
            last_error = e
            continue
    raise last_error or RuntimeError("Failed to generate content with available Gemini models.")


def extract_ride_details(image_bytes: bytes, mime_type: str = "image/jpeg") -> dict:
    """
    Use Gemini multi-modal vision to extract ride details from an uploaded image.
    The image may be a license plate photo, auto rear, or booking screenshot.
    Returns structured JSON with license_plate, vehicle_type, driver_name, confidence_score,
    as well as enriched fields for the Intelligence Dashboard.
    """
    prompt = """Analyze this transit/rideshare image carefully. It may contain:
- A vehicle license plate / registration number (e.g. Indian or international format)
- The rear or side of an auto-rickshaw, cab, taxi, or bus
- A booking screenshot from a rideshare app (Uber, Ola, Rapido, Lyft, etc.)

Extract all visible transit intelligence and return ONLY valid JSON matching this schema:
{
  "license_plate": "extracted registration number or UNKNOWN if not visible",
  "vehicle_type": "Cab / Auto / Bus / Sedan / SUV / Bike / Unknown",
  "driver_name": "extracted driver name or UNKNOWN if not visible",
  "confidence_score": 0.0 to 1.0 based on clarity of extraction,
  "state_jurisdiction": "State or region code/name derived from registration plate (e.g. MH/Maharashtra, DL/Delhi, KA/Karnataka, TN/Tamil Nadu) or UNKNOWN",
  "vehicle_color_model": "Color and model of vehicle if identifiable (e.g. White Maruti Dzire, Yellow Bajaj Compact) or UNKNOWN",
  "raw_text_detected": ["list of other salient text fragments detected in the image, e.g. booking ID, app brand, phone, stickers"]
}

Rules:
- For license plates, format clearly (e.g., "KA 01 AB 1234" or "MH 02 CZ 9876")
- For booking screenshots, extract driver name, car type, plate number, and trip info
- Set confidence_score accurately (0.9+ for clear plates, 0.4-0.7 for partial/blurred, 0.1 for unrelated)
- Return ONLY the JSON object, no additional text"""

    image_part = types.Part.from_bytes(data=image_bytes, mime_type=mime_type)

    try:
        response = _generate_with_fallback(
            contents=[prompt, image_part],
            config=types.GenerateContentConfig(
                response_mime_type="application/json"
            ),
        )
        result = json.loads(response.text)
        # Ensure mandatory keys exist for strict contract compliance
        result.setdefault("license_plate", "UNKNOWN")
        result.setdefault("vehicle_type", "Unknown")
        result.setdefault("driver_name", "UNKNOWN")
        result.setdefault("confidence_score", 0.0)
    except Exception as e:
        result = {
            "license_plate": "UNKNOWN",
            "vehicle_type": "Unknown",
            "driver_name": "UNKNOWN",
            "confidence_score": 0.0,
            "state_jurisdiction": "UNKNOWN",
            "vehicle_color_model": "UNKNOWN",
            "raw_text_detected": [],
            "error_note": str(e),
        }

    return result


def analyze_distress_transcript(transcript: str, duress_keyword: str = None) -> dict:
    """
    Use Gemini to analyze a voice transcript for signs of distress, duress,
    hostility, panic, coercion, or covert danger signaling.
    Returns structured JSON with is_distress, distress_score, detected_signals,
    and recommended_action.
    """
    keyword_instruction = ""
    if duress_keyword:
        keyword_instruction = f"""
CRITICAL: The user has configured a secret duress keyword: "{duress_keyword}"
If this keyword appears naturally in the transcript, it is a STRONG covert distress signal.
The speaker may be trying to alert someone without the captor knowing.
Weight this heavily in your analysis."""

    prompt = f"""You are a safety AI analyzing a voice transcript from a rideshare passenger.
Evaluate whether the speaker is:
- Under duress or being threatened
- Experiencing hostility from the driver or others
- In a state of panic or extreme anxiety
- Being coerced or controlled
- Covertly signaling danger (using coded language, unusual phrasing)
- Attempting to communicate distress while appearing calm
{keyword_instruction}

Transcript: "{transcript}"

Analyze the transcript and return ONLY valid JSON:
{{
  "is_distress": true or false,
  "distress_score": 0.0 to 1.0 (0 = completely safe, 1 = extreme danger),
  "detected_signals": ["brief description of each distress clue detected"],
  "recommended_action": "MONITOR or CHALLENGE or ESCALATE_IMMEDIATELY"
}}

Action guidelines:
- MONITOR: No clear distress signals, continue passive monitoring
- CHALLENGE: Some concerning signals, prompt user for verification
- ESCALATE_IMMEDIATELY: Clear distress, duress keyword used, or high danger indicators"""

    try:
        response = _generate_with_fallback(
            contents=[prompt],
            config=types.GenerateContentConfig(
                response_mime_type="application/json"
            ),
        )
        result = json.loads(response.text)
        result.setdefault("is_distress", False)
        result.setdefault("distress_score", 0.0)
        result.setdefault("detected_signals", [])
        result.setdefault("recommended_action", "MONITOR")
    except Exception:
        result = {
            "is_distress": False,
            "distress_score": 0.0,
            "detected_signals": [],
            "recommended_action": "MONITOR",
        }

    return result


def generate_incident_dossier(session: dict) -> dict:
    """
    Use Gemini to generate a structured emergency incident dossier
    based on actual session telemetry and safety incident data.
    """
    # Build context from session data
    vehicle_info = session.get("vehicle_info", {})
    telemetry_history = session.get("telemetry_history", [])
    anomalies = session.get("anomalies", [])
    latest_location = session.get("latest_location", {})
    emergency_contacts = session.get("emergency_contacts", "")
    escalation_reason = session.get("escalation_reason", "Unknown")

    # Build timeline from telemetry
    timeline_entries = []
    for entry in telemetry_history[-20:]:  # Last 20 entries for context
        timeline_entries.append({
            "timestamp": entry.get("timestamp", 0),
            "lat": entry.get("lat", 0),
            "lng": entry.get("lng", 0),
            "speed_kmh": entry.get("speed_kmh", 0),
        })

    session_context = f"""Generate an emergency incident dossier for a rideshare safety incident.

Vehicle Information:
- License Plate: {vehicle_info.get('license_plate', 'UNKNOWN')}
- Vehicle Type: {vehicle_info.get('vehicle_type', 'Unknown')}
- Driver Name: {vehicle_info.get('driver_name', 'UNKNOWN')}
- Vehicle Details: {vehicle_info.get('vehicle_color_model', 'Unknown')}
- State/Jurisdiction: {vehicle_info.get('state_jurisdiction', 'Unknown')}

Last Known Location:
- Latitude: {latest_location.get('lat', 'Unknown')}
- Longitude: {latest_location.get('lng', 'Unknown')}

Escalation Reason: {escalation_reason}

Detected Anomalies: {json.dumps(anomalies)}

Recent Telemetry (last {len(timeline_entries)} points): {json.dumps(timeline_entries)}

Emergency Contacts: {emergency_contacts}

Generate a structured JSON dossier for police and emergency contacts:
{{
  "incident_level": "RED / CRITICAL",
  "brief_summary": "1-2 sentence executive emergency brief for police/contacts",
  "vehicle_summary": "Vehicle type and plate number with model/color if known",
  "last_known_location_description": "Coordinates with context about the area and any anomaly notes",
  "timeline_summary": ["HH:MM - Action description for each significant event"],
  "recommended_responder_action": "Specific immediate dispatch and response advice"
}}

Base the dossier strictly on the provided telemetry and incident data.
Make the summary urgent and actionable for first responders."""

    try:
        response = _generate_with_fallback(
            contents=[session_context],
            config=types.GenerateContentConfig(
                response_mime_type="application/json"
            ),
        )
        result = json.loads(response.text)
    except Exception:
        result = {
            "incident_level": "RED / CRITICAL",
            "brief_summary": "Rideshare safety incident requiring immediate response.",
            "vehicle_summary": f"{vehicle_info.get('vehicle_type', 'Unknown')} - {vehicle_info.get('license_plate', 'UNKNOWN')}",
            "last_known_location_description": f"Lat: {latest_location.get('lat')}, Lng: {latest_location.get('lng')}",
            "timeline_summary": ["Incident escalated - details unavailable"],
            "recommended_responder_action": "Dispatch emergency services to last known coordinates immediately.",
        }

    return result
