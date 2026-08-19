/**
 * SentinAI — Frontend Orchestration
 * Geolocation simulation, Leaflet controls, API communication, and interaction logic.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  sessionId: null,
  routeWaypoints: [],
  vehicleInfo: {},
  map: null,
  routePolyline: null,
  trajectoryPolyline: null,
  userMarker: null,
  breadcrumbs: [],
  simInterval: null,
  simIndex: 0,
  currentLat: 0,
  currentLng: 0,
  status: 'SETUP', // SETUP | ACTIVE | WARNING | ESCALATED
  anomalyShown: false,
  isRecording: false,
  stoppageStartTime: null,
};

// ---------------------------------------------------------------------------
// Presets (Indian cities)
// ---------------------------------------------------------------------------

const PRESETS = {
  airport: {
    originLat: 12.9941,
    originLng: 80.1709,
    destLat: 13.0827,
    destLng: 80.2707,
    label: 'Chennai Airport → City Center',
  },
  hostel: {
    originLat: 13.0100,
    originLng: 80.2354,
    destLat: 13.0067,
    destLng: 80.2206,
    label: 'Hostel → Main Gate',
  },
};

// ---------------------------------------------------------------------------
// Initialize Map
// ---------------------------------------------------------------------------

function initMap() {
  state.map = L.map('map', {
    center: [13.0827, 80.2707],
    zoom: 13,
    zoomControl: true,
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap',
    maxZoom: 19,
  }).addTo(state.map);
}

// ---------------------------------------------------------------------------
// Custom Pulsing Marker
// ---------------------------------------------------------------------------

function createPulseIcon(className) {
  return L.divIcon({
    className: '',
    html: `<div class="user-marker-pulse ${className || ''}"></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

// ---------------------------------------------------------------------------
// UI Helpers
// ---------------------------------------------------------------------------

function showToast(message, type = 'success') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

function setStatus(status, text) {
  state.status = status;
  const bar = document.getElementById('statusBar');
  const statusText = document.getElementById('statusText');
  const radar = document.getElementById('radarSweep');

  statusText.textContent = text;
  bar.className = 'status-bar visible';
  radar.className = 'radar-sweep active';

  if (status === 'WARNING') {
    bar.classList.add('warning');
    radar.classList.add('warning');
  } else if (status === 'ESCALATED') {
    bar.classList.add('danger');
    radar.classList.add('danger');
  }

  // Update marker appearance
  if (state.userMarker) {
    const cls = status === 'WARNING' ? 'warning' : status === 'ESCALATED' ? 'danger' : '';
    state.userMarker.setIcon(createPulseIcon(cls));
  }
}

function transitionToMonitor() {
  document.getElementById('setupPanel').classList.add('hidden');
  document.getElementById('statusBar').classList.add('visible');
  document.getElementById('simControls').classList.add('visible');
  document.getElementById('vehicleCard').classList.add('visible');
  document.getElementById('micBtn').classList.add('visible');
  document.getElementById('sosBtn').classList.add('visible');

  // Show vehicle info
  const vi = state.vehicleInfo;
  document.getElementById('vehiclePlate').textContent = vi.license_plate || '—';
  document.getElementById('vehicleType').textContent =
    `${vi.vehicle_type || '—'} • ${vi.driver_name || '—'}`;

  setStatus('ACTIVE', 'Protected & En Route');

  // Fit map to route
  if (state.routeWaypoints.length > 0) {
    const bounds = L.latLngBounds(state.routeWaypoints);
    state.map.fitBounds(bounds, { padding: [60, 60] });
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

async function registerRide(formData) {
  const btn = document.getElementById('startBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Registering...';

  try {
    const resp = await fetch('/api/ride/register', {
      method: 'POST',
      body: formData,
    });

    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || 'Registration failed');
    }

    const data = await resp.json();
    state.sessionId = data.session_id;
    state.vehicleInfo = data.vehicle_info;
    state.routeWaypoints = data.route_waypoints;

    // Draw route on map
    if (state.routePolyline) state.map.removeLayer(state.routePolyline);
    state.routePolyline = L.polyline(state.routeWaypoints, {
      color: '#3b82f6',
      weight: 4,
      opacity: 0.7,
      dashArray: '8 6',
    }).addTo(state.map);

    // Place user marker at origin
    const origin = state.routeWaypoints[0];
    state.currentLat = origin[0];
    state.currentLng = origin[1];

    if (state.userMarker) state.map.removeLayer(state.userMarker);
    state.userMarker = L.marker([state.currentLat, state.currentLng], {
      icon: createPulseIcon(),
      zIndexOffset: 1000,
    }).addTo(state.map);

    // Initialize trajectory polyline
    state.trajectoryPolyline = L.polyline([], {
      color: '#10b981',
      weight: 3,
      opacity: 0.9,
    }).addTo(state.map);

    transitionToMonitor();
    showToast('Ride registered — monitoring active');

  } catch (err) {
    showToast(err.message, 'error');
    btn.disabled = false;
    btn.textContent = 'Start Monitoring';
  }
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

async function sendTelemetry(lat, lng, speedKmh) {
  if (!state.sessionId) return null;

  try {
    const resp = await fetch('/api/ride/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: state.sessionId,
        lat,
        lng,
        timestamp: Date.now() / 1000,
        speed_kmh: speedKmh,
      }),
    });

    if (!resp.ok) return null;
    const data = await resp.json();

    // Handle anomaly
    if (data.anomaly_detected && !state.anomalyShown) {
      state.anomalyShown = true;
      setStatus('WARNING', data.anomaly_reason === 'UNEXPECTED_ROUTE_DEVIATION'
        ? 'Route Deviation Detected'
        : 'Unscheduled Stop Detected');
      showDuressModal();
    }

    return data;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Move marker & update trajectory
// ---------------------------------------------------------------------------

function moveMarker(lat, lng) {
  state.currentLat = lat;
  state.currentLng = lng;

  if (state.userMarker) {
    state.userMarker.setLatLng([lat, lng]);
  }

  // Update trajectory
  if (state.trajectoryPolyline) {
    state.trajectoryPolyline.addLatLng([lat, lng]);
  }

  // Pan map smoothly
  state.map.panTo([lat, lng], { animate: true, duration: 0.5 });
}

// ---------------------------------------------------------------------------
// Simulations
// ---------------------------------------------------------------------------

function stopSimulation() {
  if (state.simInterval) {
    clearInterval(state.simInterval);
    state.simInterval = null;
  }
  state.simIndex = 0;
  state.anomalyShown = false;
  state.stoppageStartTime = null;

  // Reset button states
  document.querySelectorAll('.sim-btn').forEach(b => b.classList.remove('active'));
}

function simulateNormalRide() {
  stopSimulation();
  document.getElementById('simNormal').classList.add('active');

  state.simIndex = 0;
  const waypoints = state.routeWaypoints;

  state.simInterval = setInterval(() => {
    if (state.simIndex >= waypoints.length) {
      stopSimulation();
      setStatus('ACTIVE', 'Destination Reached');
      showToast('Ride completed safely');
      return;
    }

    const [lat, lng] = waypoints[state.simIndex];
    moveMarker(lat, lng);

    // Calculate approximate speed (30-50 km/h for normal ride)
    const speed = 30 + Math.random() * 20;
    sendTelemetry(lat, lng, speed);

    state.simIndex++;
  }, 500);
}

function simulateOffRoute() {
  stopSimulation();
  document.getElementById('simOffRoute').classList.add('active');

  const waypoints = state.routeWaypoints;
  const divergeAt = Math.min(Math.floor(waypoints.length * 0.3), waypoints.length - 1);

  state.simIndex = 0;

  state.simInterval = setInterval(() => {
    let lat, lng, speed;

    if (state.simIndex < divergeAt) {
      // Normal route portion
      [lat, lng] = waypoints[state.simIndex];
      speed = 30 + Math.random() * 15;
    } else {
      // Deviate ~500m perpendicular to route
      const base = waypoints[divergeAt];
      const offsetIndex = state.simIndex - divergeAt;
      const deviationDeg = 0.005; // ~500m

      lat = base[0] + deviationDeg * Math.sin(offsetIndex * 0.3);
      lng = base[1] + deviationDeg * Math.cos(offsetIndex * 0.3);
      speed = 20 + Math.random() * 10;

      if (offsetIndex > 20) {
        stopSimulation();
        return;
      }
    }

    moveMarker(lat, lng);
    sendTelemetry(lat, lng, speed);
    state.simIndex++;
  }, 500);
}

function simulateStoppage() {
  stopSimulation();
  document.getElementById('simStoppage').classList.add('active');

  const waypoints = state.routeWaypoints;
  // Pick an isolated point roughly 40% along route
  const stopAt = Math.min(Math.floor(waypoints.length * 0.4), waypoints.length - 1);
  const [stopLat, stopLng] = waypoints[stopAt];

  // Move to the stop location first
  state.simIndex = 0;
  state.stoppageStartTime = null;

  state.simInterval = setInterval(() => {
    if (state.simIndex < stopAt) {
      // Travel to stop point
      const [lat, lng] = waypoints[state.simIndex];
      moveMarker(lat, lng);
      sendTelemetry(lat, lng, 30);
      state.simIndex++;
    } else {
      // Freeze at this location — speed = 0
      moveMarker(stopLat, stopLng);

      // Use accelerated timestamps to trigger 3-minute detection
      if (!state.stoppageStartTime) {
        state.stoppageStartTime = Date.now() / 1000;
      }
      // Each tick advances time by 30 seconds for demo
      const elapsedTicks = state.simIndex - stopAt;
      const simTimestamp = state.stoppageStartTime + (elapsedTicks * 30);

      fetch('/api/ride/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: state.sessionId,
          lat: stopLat,
          lng: stopLng,
          timestamp: simTimestamp,
          speed_kmh: 0,
        }),
      })
        .then(r => r.json())
        .then(data => {
          if (data.anomaly_detected && !state.anomalyShown) {
            state.anomalyShown = true;
            setStatus('WARNING', 'Unscheduled Stop Detected');
            showDuressModal();
          }
        })
        .catch(() => {});

      state.simIndex++;

      // Stop after simulating ~5 minutes
      if (elapsedTicks > 12) {
        stopSimulation();
      }
    }
  }, 500);
}

// ---------------------------------------------------------------------------
// Duress Modal
// ---------------------------------------------------------------------------

function showDuressModal() {
  document.getElementById('duressModal').classList.add('visible');
  document.getElementById('modalPin').value = '';
  document.getElementById('modalTranscript').value = '';
  document.getElementById('modalPin').focus();
}

function hideDuressModal() {
  document.getElementById('duressModal').classList.remove('visible');
}

async function submitDuressVerification() {
  const pinInput = document.getElementById('modalPin');
  const pin = pinInput.value.trim();
  const transcript = document.getElementById('modalTranscript').value.trim();

  if (!pin && !transcript) {
    showToast('Please enter your PIN (Safe PIN or Distress PIN)', 'warning');
    pinInput.focus();
    return;
  }

  const submitBtn = document.getElementById('modalSubmit');
  submitBtn.disabled = true;
  submitBtn.innerHTML = '<span class="spinner"></span> Verifying...';

  try {
    const resp = await fetch('/api/ride/verify-duress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: state.sessionId,
        entered_pin: pin || null,
        voice_transcript: transcript || null,
      }),
    });

    const data = await resp.json();

    if (data.trigger_sos) {
      // Coercion / Duress PIN matched or voice emergency detected
      hideDuressModal();
      setStatus('ESCALATED', 'EMERGENCY SOS DISPATCHED');
      showToast('Distress PIN verified — Silent SOS Dispatched', 'error');
      triggerEscalation('Distress PIN verified: ' + (data.distress_level || 'CRITICAL'));
    } else if (data.safe && data.pin_status === 'SAFE_CONFIRMED') {
      // Safe PIN verified
      hideDuressModal();
      setStatus('ACTIVE', 'Protected & En Route');
      state.anomalyShown = false;
      showToast('Safe PIN verified: You are confirmed safe 🟢', 'success');
    } else if (data.pin_status === 'INVALID_PIN') {
      // Incorrect PIN entered
      showToast('❌ Incorrect PIN. Enter valid Safe PIN or Distress PIN.', 'error');
      pinInput.value = '';
      pinInput.focus();
      pinInput.style.borderColor = 'var(--danger)';
      setTimeout(() => { pinInput.style.borderColor = 'var(--border)'; }, 1500);
    } else if (!data.safe) {
      hideDuressModal();
      setStatus('WARNING', 'Status: Under Review');
      showToast('Safety concern noted — monitoring closely', 'warning');
    } else {
      hideDuressModal();
      setStatus('ACTIVE', 'Protected & En Route');
      showToast('Status confirmed — you are safe');
      state.anomalyShown = false;
    }
  } catch {
    showToast('Verification failed', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Verify Status';
  }
}

// ---------------------------------------------------------------------------
// Microphone Recording
// ---------------------------------------------------------------------------

function startMicRecording() {
  // Try Web Speech API first (Chrome)
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (SpeechRecognition) {
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    recognition.interimResults = false;

    const micBtn = document.getElementById('micBtn');
    micBtn.classList.add('recording');
    state.isRecording = true;

    let transcript = '';

    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript + ' ';
      }
    };

    recognition.onerror = () => {
      micBtn.classList.remove('recording');
      state.isRecording = false;
      showToast('Voice capture failed — use text input', 'warning');
      showDuressModal();
    };

    recognition.onend = () => {
      micBtn.classList.remove('recording');
      state.isRecording = false;

      if (transcript.trim()) {
        // Send transcript for analysis
        fetch('/api/ride/verify-duress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: state.sessionId,
            voice_transcript: transcript.trim(),
            entered_pin: null,
          }),
        })
          .then(r => r.json())
          .then(data => {
            if (data.trigger_sos) {
              setStatus('ESCALATED', 'DISTRESS DETECTED — Escalating');
              showToast('Distress detected in voice — triggering SOS', 'error');
              triggerEscalation('Voice distress detected: ' + data.distress_level);
            } else if (!data.safe) {
              setStatus('WARNING', 'Analyzing voice...');
              showToast('Voice analysis: possible concern', 'warning');
            } else {
              showToast('Voice check: no distress detected');
            }
          })
          .catch(() => showToast('Analysis failed', 'error'));
      } else {
        showToast('No speech detected', 'warning');
      }
    };

    recognition.start();

    // Stop after 5 seconds
    setTimeout(() => {
      if (state.isRecording) {
        recognition.stop();
      }
    }, 5000);

  } else {
    // Fallback: show modal with text input
    showToast('Speech not supported — use text input', 'warning');
    showDuressModal();
  }
}

// ---------------------------------------------------------------------------
// Escalation
// ---------------------------------------------------------------------------

async function triggerEscalation(reason) {
  if (!state.sessionId) return;

  try {
    const resp = await fetch('/api/ride/escalate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: state.sessionId,
        reason: reason || 'Manual SOS activation',
      }),
    });

    const data = await resp.json();
    setStatus('ESCALATED', 'ESCALATED — Help is on the way');

    if (data.public_monitor_url) {
      showToast('Monitor link: ' + data.public_monitor_url, 'error');
    }
  } catch {
    showToast('Escalation failed — call emergency services', 'error');
  }
}

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', () => {
  initMap();

  // File upload visual feedback
  const fileInput = document.getElementById('fileInput');
  const uploadArea = document.getElementById('uploadArea');

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      uploadArea.classList.add('has-file');
      document.getElementById('uploadFilename').textContent = fileInput.files[0].name;
    }
  });

  // Presets
  document.getElementById('presetAirport').addEventListener('click', () => {
    const p = PRESETS.airport;
    document.getElementById('originLat').value = p.originLat;
    document.getElementById('originLng').value = p.originLng;
    document.getElementById('destLat').value = p.destLat;
    document.getElementById('destLng').value = p.destLng;
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
    document.getElementById('presetAirport').classList.add('active');
    showToast(p.label);
  });

  document.getElementById('presetHostel').addEventListener('click', () => {
    const p = PRESETS.hostel;
    document.getElementById('originLat').value = p.originLat;
    document.getElementById('originLng').value = p.originLng;
    document.getElementById('destLat').value = p.destLat;
    document.getElementById('destLng').value = p.destLng;
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
    document.getElementById('presetHostel').classList.add('active');
    showToast(p.label);
  });

  // Form submission
  document.getElementById('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();

    const formData = new FormData();

    const file = fileInput.files[0];
    if (!file) {
      showToast('Please upload a vehicle or booking image', 'warning');
      return;
    }

    formData.append('file', file);
    formData.append('origin_lat', document.getElementById('originLat').value);
    formData.append('origin_lng', document.getElementById('originLng').value);
    formData.append('dest_lat', document.getElementById('destLat').value);
    formData.append('dest_lng', document.getElementById('destLng').value);
    formData.append('emergency_contacts', document.getElementById('emergencyContacts').value);
    formData.append('safe_pin', document.getElementById('safePin').value || '1234');
    formData.append('duress_pin', document.getElementById('duressPin').value || '9999');

    const keyword = document.getElementById('duressKeyword').value;
    if (keyword) formData.append('duress_keyword', keyword);

    await registerRide(formData);
  });

  // Simulation buttons
  document.getElementById('simNormal').addEventListener('click', simulateNormalRide);
  document.getElementById('simOffRoute').addEventListener('click', simulateOffRoute);
  document.getElementById('simStoppage').addEventListener('click', simulateStoppage);
  document.getElementById('simStop').addEventListener('click', () => {
    stopSimulation();
    showToast('Simulation stopped');
  });

  // Microphone
  document.getElementById('micBtn').addEventListener('click', () => {
    if (!state.isRecording) {
      startMicRecording();
    }
  });

  // SOS
  document.getElementById('sosBtn').addEventListener('click', () => {
    triggerEscalation('Manual SOS activation by passenger');
  });

  // Duress modal
  document.getElementById('modalSubmit').addEventListener('click', submitDuressVerification);
  document.getElementById('modalCancel').addEventListener('click', () => {
    hideDuressModal();
    showToast('Check-in dismissed. Route monitoring active.', 'warning');
  });

  // Enter key in modal PIN field
  document.getElementById('modalPin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitDuressVerification();
    }
  });
});
