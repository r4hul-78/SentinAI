/**
 * SentinAI — Intelligence & Extraction Dashboard Logic
 * Powers live sessions table, HSRP plate badges, AI Vision playground, and voice duress classifier.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const dashboardState = {
  sessions: [],
  metrics: {},
  currentFilter: 'ALL',
  searchQuery: '',
  selectedImageFile: null,
  pollInterval: null,
};

// ---------------------------------------------------------------------------
// Helpers & Formatting
// ---------------------------------------------------------------------------

function formatHSRPBadge(plate, vehicleType) {
  if (!plate || plate === 'UNKNOWN') {
    return `<span class="tag-badge" style="color:var(--text-muted);">PLATE UNKNOWN</span>`;
  }

  const isCommercial = (vehicleType || '').toLowerCase().includes('auto') ||
                       (vehicleType || '').toLowerCase().includes('cab') ||
                       (vehicleType || '').toLowerCase().includes('taxi');

  const badgeClass = isCommercial ? 'plate-badge commercial' : 'plate-badge';

  return `
    <div class="${badgeClass}">
      <div class="ind-strip">
        <div class="ind-chakra"></div>
        <span>IND</span>
      </div>
      <span class="plate-num">${escapeHtml(plate.toUpperCase())}</span>
    </div>
  `;
}

function formatConfidenceBar(score) {
  const num = typeof score === 'number' ? score : 0.0;
  const pct = Math.round(num * 100);
  const cls = pct >= 80 ? 'high' : pct >= 50 ? 'medium' : 'low';

  return `
    <div class="confidence-meter" style="min-width: 120px;">
      <div class="confidence-bar">
        <div class="confidence-fill ${cls}" style="width: ${pct}%;"></div>
      </div>
      <span class="confidence-pill ${cls}">${pct}%</span>
    </div>
  `;
}

function formatStatusBadge(status) {
  if (status === 'ESCALATED') {
    return `<span class="tag-badge" style="background:var(--danger-glow); color:var(--danger); border-color:rgba(239,68,68,0.4); font-weight:700;">🚨 ESCALATED</span>`;
  }
  if (status === 'WARNING') {
    return `<span class="tag-badge" style="background:var(--warning-glow); color:var(--warning); border-color:rgba(245,158,11,0.4); font-weight:700;">⚠️ WARNING</span>`;
  }
  return `<span class="tag-badge" style="background:var(--success-glow); color:var(--success); border-color:rgba(16,185,129,0.4); font-weight:700;">🟢 ACTIVE</span>`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg, type = 'success') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

// ---------------------------------------------------------------------------
// Fetch Dashboard Data
// ---------------------------------------------------------------------------

async function fetchDashboardData() {
  const refreshIcon = document.getElementById('refreshIcon');
  if (refreshIcon) refreshIcon.style.transform = 'rotate(180deg)';

  try {
    const resp = await fetch('/api/dashboard/data');
    if (!resp.ok) throw new Error('Failed to load dashboard data');
    const data = await resp.json();

    dashboardState.metrics = data.metrics || {};
    dashboardState.sessions = data.sessions || [];

    updateMetricsView();
    renderSessionsTable();
  } catch (err) {
    console.error('Dashboard fetch error:', err);
  } finally {
    if (refreshIcon) {
      setTimeout(() => { refreshIcon.style.transform = 'none'; }, 300);
    }
  }
}

// ---------------------------------------------------------------------------
// Render Metrics
// ---------------------------------------------------------------------------

function updateMetricsView() {
  const m = dashboardState.metrics;
  document.getElementById('metricTotalRides').textContent = m.total_monitored_rides || 0;
  document.getElementById('metricActiveRides').textContent = m.active_rides || 0;
  document.getElementById('metricWarnings').textContent = m.warning_deviations || 0;
  document.getElementById('metricEscalated').textContent = m.escalated_sos || 0;

  const avgPct = Math.round((m.avg_extraction_confidence || 0) * 100);
  document.getElementById('metricAvgConfidence').textContent = `${avgPct}%`;
}

// ---------------------------------------------------------------------------
// Render Sessions Table
// ---------------------------------------------------------------------------

function renderSessionsTable() {
  const tbody = document.getElementById('sessionsTableBody');
  const sessions = dashboardState.sessions;

  // Filter
  const filtered = sessions.filter(s => {
    if (dashboardState.currentFilter !== 'ALL' && s.status !== dashboardState.currentFilter) {
      return false;
    }

    if (dashboardState.searchQuery) {
      const q = dashboardState.searchQuery.toLowerCase();
      const vi = s.vehicle_info || {};
      const matchPlate = (vi.license_plate || '').toLowerCase().includes(q);
      const matchDriver = (vi.driver_name || '').toLowerCase().includes(q);
      const matchType = (vi.vehicle_type || '').toLowerCase().includes(q);
      const matchState = (vi.state_jurisdiction || '').toLowerCase().includes(q);
      const matchId = (s.session_id || '').toLowerCase().includes(q);
      return matchPlate || matchDriver || matchType || matchState || matchId;
    }

    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 40px; color: var(--text-muted);">
          No rides matching filter criteria. Start a new ride or click "Seed Demo Data".
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map(s => {
    const vi = s.vehicle_info || {};
    const plate = vi.license_plate || 'UNKNOWN';
    const driver = vi.driver_name || 'Unknown Driver';
    const type = vi.vehicle_type || 'Unknown';
    const model = vi.vehicle_color_model || '';
    const stateJurisdiction = vi.state_jurisdiction || 'India';
    const confidence = vi.confidence_score || 0.0;
    const hasImage = !!s.image_data;
    const imgSrc = s.image_data || '';

    // Multi-modal signals
    const anomaliesCount = (s.anomalies || []).length;
    const voiceCount = (s.voice_analyses || []).length;
    const hasDossier = !!s.dossier;

    let flagsHtml = '';
    if (anomaliesCount > 0) flagsHtml += `<span class="tag-badge" style="color:var(--warning);">⚠️ ${anomaliesCount} Anomaly</span> `;
    if (voiceCount > 0) flagsHtml += `<span class="tag-badge" style="color:#a855f7;">🎙️ ${voiceCount} Voice</span> `;
    if (hasDossier) flagsHtml += `<span class="tag-badge" style="color:var(--danger);">🚨 Dossier</span> `;
    if (!flagsHtml) flagsHtml = `<span class="tag-badge" style="color:var(--text-muted);">Normal</span>`;

    const originText = s.origin ? `${s.origin.lat.toFixed(3)}, ${s.origin.lng.toFixed(3)}` : '—';
    const destText = s.destination ? `${s.destination.lat.toFixed(3)}, ${s.destination.lng.toFixed(3)}` : '—';

    return `
      <tr>
        <td>
          <div class="vehicle-cell">
            ${hasImage ? `
              <img src="${imgSrc}" class="vehicle-thumb" alt="Vehicle image" onclick="openZoomImage('${imgSrc}')" title="Click to enlarge image">
            ` : `
              <div class="vehicle-thumb" title="No image captured">📷</div>
            `}
            <div class="vehicle-meta">
              <div class="vehicle-name">${escapeHtml(type)}</div>
              <div class="vehicle-driver">👤 ${escapeHtml(driver)}</div>
              ${model ? `<div style="font-size:10px; color:var(--text-muted);">${escapeHtml(model)}</div>` : ''}
            </div>
          </div>
        </td>
        <td>
          ${formatHSRPBadge(plate, type)}
        </td>
        <td>
          <span style="font-size:12px; font-weight:500; color:var(--text-secondary);">${escapeHtml(stateJurisdiction)}</span>
        </td>
        <td>
          ${formatConfidenceBar(confidence)}
        </td>
        <td>
          ${formatStatusBadge(s.status)}
        </td>
        <td>
          <div style="font-size:11px; font-family:'JetBrains Mono',monospace; color:var(--text-secondary);">
            <div>📍 ${originText}</div>
            <div style="color:var(--text-muted);">↳ 🏁 ${destText}</div>
          </div>
        </td>
        <td>
          ${flagsHtml}
        </td>
        <td style="text-align: right;">
          <div style="display:inline-flex; gap:6px;">
            <button class="btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="openSessionModal('${s.session_id}')">
              🔍 Details
            </button>
            <a href="/monitor.html?session_id=${s.session_id}" class="btn-secondary" style="padding:4px 8px; font-size:11px; text-decoration:none;" target="_blank">
              📡 Monitor
            </a>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// ---------------------------------------------------------------------------
// Deep Dive Modal
// ---------------------------------------------------------------------------

function openSessionModal(sessionId) {
  const session = dashboardState.sessions.find(s => s.session_id === sessionId);
  if (!session) return;

  const modal = document.getElementById('sessionModal');
  const idEl = document.getElementById('modalSessionId');
  const contentEl = document.getElementById('modalContent');

  idEl.textContent = `Session ID: ${session.session_id}`;

  const vi = session.vehicle_info || {};
  const plate = vi.license_plate || 'UNKNOWN';
  const driver = vi.driver_name || 'UNKNOWN';
  const type = vi.vehicle_type || 'Unknown';
  const stateJuris = vi.state_jurisdiction || 'Unknown';
  const model = vi.vehicle_color_model || 'Unknown';
  const rawTexts = vi.raw_text_detected || [];

  contentEl.innerHTML = `
    <!-- Top Row: Plate & Image Preview -->
    <div style="display:grid; grid-template-columns: 1fr 140px; gap:16px; background:var(--surface); padding:16px; border-radius:var(--radius); border:1px solid var(--border);">
      <div>
        <div style="font-size:11px; color:var(--text-muted); text-transform:uppercase; margin-bottom:4px;">Extracted Registration</div>
        <div style="margin-bottom:8px;">${formatHSRPBadge(plate, type)}</div>
        <div style="font-size:13px; font-weight:600; color:var(--text-primary);">${escapeHtml(type)} • ${escapeHtml(model)}</div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">Driver: <b>${escapeHtml(driver)}</b></div>
        <div style="font-size:12px; color:var(--text-secondary);">State: <b>${escapeHtml(stateJuris)}</b></div>
      </div>
      <div style="text-align:center;">
        ${session.image_data ? `
          <img src="${session.image_data}" alt="Captured Plate" style="width:100%; height:90px; object-fit:cover; border-radius:var(--radius); border:1px solid var(--border); cursor:pointer;" onclick="openZoomImage('${session.image_data}')">
          <div style="font-size:10px; color:var(--text-muted); margin-top:4px;">Click to zoom</div>
        ` : `
          <div style="height:90px; background:var(--bg-card); display:flex; align-items:center; justify-content:center; border-radius:var(--radius); border:1px solid var(--border); font-size:24px;">📷</div>
          <div style="font-size:10px; color:var(--text-muted); margin-top:4px;">No image</div>
        `}
      </div>
    </div>

    <!-- Extraction Confidence & Raw OCR -->
    <div style="background:var(--surface); padding:16px; border-radius:var(--radius); border:1px solid var(--border);">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <span style="font-size:11px; font-weight:600; text-transform:uppercase; color:var(--text-muted);">AI Extraction Confidence</span>
        <div>${formatConfidenceBar(vi.confidence_score || 0.0)}</div>
      </div>

      ${rawTexts.length > 0 ? `
        <div style="margin-top:10px;">
          <div style="font-size:11px; color:var(--text-muted); text-transform:uppercase; margin-bottom:4px;">Visual Text Tokens Detected:</div>
          <div>${rawTexts.map(t => `<span class="tag-badge" style="background:var(--bg-primary);">${escapeHtml(t)}</span>`).join(' ')}</div>
        </div>
      ` : ''}
    </div>

    <!-- Security & Telemetry -->
    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px;">
      <div style="background:var(--surface); padding:12px 14px; border-radius:var(--radius); border:1px solid var(--border);">
        <div style="font-size:10px; color:var(--text-muted); text-transform:uppercase;">Dual-PIN Security Configuration</div>
        <div style="font-size:12px; color:var(--text-primary); margin-top:4px;">
          Safe PIN: <code>••••</code> (Verifies Safety)<br>
          Duress PIN: <code>••••</code> (Covert Silent SOS)<br>
          Safe-Word: <b>${escapeHtml(session.duress_keyword || 'None')}</b>
        </div>
      </div>
      <div style="background:var(--surface); padding:12px 14px; border-radius:var(--radius); border:1px solid var(--border);">
        <div style="font-size:10px; color:var(--text-muted); text-transform:uppercase;">Emergency Contacts</div>
        <div style="font-size:12px; color:var(--text-primary); margin-top:4px;">
          ${escapeHtml(session.emergency_contacts || 'None configured')}
        </div>
      </div>
    </div>

    <!-- Anomalies & Escalation Dossier -->
    ${session.dossier ? `
      <div style="background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.3); border-radius:var(--radius); padding:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
          <span style="font-size:12px; font-weight:700; color:var(--danger);">🚨 INCIDENT DOSSIER (${session.dossier.incident_level || 'CRITICAL'})</span>
          <span style="font-size:11px; color:var(--text-muted);">AI Generated</span>
        </div>
        <div style="font-size:13px; color:var(--text-primary); margin-bottom:8px;">${escapeHtml(session.dossier.brief_summary || '')}</div>
        <div style="font-size:12px; color:var(--warning);"><b>Responder Action:</b> ${escapeHtml(session.dossier.recommended_responder_action || '')}</div>
      </div>
    ` : ''}

    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:6px;">
      <a href="/monitor.html?session_id=${session.session_id}" class="btn-primary" style="text-decoration:none; width:auto;" target="_blank">
        <span>📡 Open Live Emergency Map</span>
      </a>
    </div>
  `;

  modal.classList.add('visible');
}

function openZoomImage(src) {
  const modal = document.getElementById('imageZoomModal');
  const img = document.getElementById('zoomedImage');
  img.src = src;
  modal.classList.add('visible');
}

// ---------------------------------------------------------------------------
// Standalone Vision Playground Logic
// ---------------------------------------------------------------------------

function setupPlayground() {
  const fileInput = document.getElementById('playgroundFileInput');
  const previewImg = document.getElementById('playgroundPreviewImg');
  const previewContainer = document.getElementById('previewContainer');
  const btnRun = document.getElementById('btnRunExtraction');

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      const file = fileInput.files[0];
      dashboardState.selectedImageFile = file;

      const reader = new FileReader();
      reader.onload = (e) => {
        previewImg.src = e.target.result;
        previewContainer.classList.remove('hidden');
        btnRun.disabled = false;
      };
      reader.readAsDataURL(file);
    }
  });

  btnRun.addEventListener('click', async () => {
    if (!dashboardState.selectedImageFile) return;

    btnRun.disabled = true;
    btnRun.innerHTML = `<span class="spinner"></span> Extracting with Gemini 2.5/3.6 Flash...`;

    const statusPill = document.getElementById('playgroundStatusPill');
    statusPill.classList.remove('hidden');
    statusPill.textContent = 'PROCESSING';
    statusPill.style.color = 'var(--warning)';

    const formData = new FormData();
    formData.append('file', dashboardState.selectedImageFile);

    try {
      const resp = await fetch('/api/ai/extract-plate', {
        method: 'POST',
        body: formData,
      });

      if (!resp.ok) throw new Error('Extraction failed');
      const data = await resp.json();

      renderPlaygroundResults(data.extracted_details, data.image_preview);
      statusPill.textContent = 'COMPLETED';
      statusPill.style.color = 'var(--success)';
      showToast('Plate extraction completed!');
    } catch (err) {
      showToast('Vision extraction error: ' + err.message, 'error');
      statusPill.textContent = 'FAILED';
      statusPill.style.color = 'var(--danger)';
    } finally {
      btnRun.disabled = false;
      btnRun.innerHTML = `<span>✨</span><span>Extract Details with Gemini Vision</span>`;
    }
  });

  // Presets
  document.getElementById('btnPresetCab').addEventListener('click', () => {
    createSimulatedPlateImage('DL 01 AB 4321', 'DELHI POLICE CAB');
  });

  document.getElementById('btnPresetAuto').addEventListener('click', () => {
    createSimulatedPlateImage('KA 05 MN 9999', 'BANGALORE AUTO RE');
  });

  document.getElementById('btnPresetOla').addEventListener('click', () => {
    createSimulatedBookingImage();
  });
}

function createSimulatedPlateImage(plateText, subText) {
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 140;
  const ctx = canvas.getContext('2d');

  // Background
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 400, 140);

  // Plate White Box
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(20, 20, 360, 100);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, 360, 100);

  // Blue IND Strip
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(20, 20, 45, 100);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 12px monospace';
  ctx.fillText('IND', 30, 80);

  // Plate Number
  ctx.fillStyle = '#111827';
  ctx.font = 'bold 30px "JetBrains Mono", monospace';
  ctx.fillText(plateText, 85, 75);

  ctx.font = '11px sans-serif';
  ctx.fillStyle = '#4b5563';
  ctx.fillText(subText, 85, 105);

  canvas.toBlob((blob) => {
    const file = new File([blob], 'simulated_plate.jpg', { type: 'image/jpeg' });
    dashboardState.selectedImageFile = file;

    const previewImg = document.getElementById('playgroundPreviewImg');
    previewImg.src = canvas.toDataURL('image/jpeg');
    document.getElementById('previewContainer').classList.remove('hidden');
    document.getElementById('btnRunExtraction').disabled = false;
    showToast(`Loaded ${plateText} sample`);
  }, 'image/jpeg');
}

function createSimulatedBookingImage() {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 240;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 360, 240);

  ctx.fillStyle = '#10b981';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillText('UberGo • Confirmed', 20, 40);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px "JetBrains Mono", monospace';
  ctx.fillText('MH 02 CZ 1234', 20, 80);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '14px sans-serif';
  ctx.fillText('Driver: Ramesh Kumar (4.9 ★)', 20, 120);
  ctx.fillText('White Maruti Dzire', 20, 150);
  ctx.fillText('PIN: 4892 • Trip to Mumbai Airport', 20, 180);

  canvas.toBlob((blob) => {
    const file = new File([blob], 'rideshare_booking.jpg', { type: 'image/jpeg' });
    dashboardState.selectedImageFile = file;

    const previewImg = document.getElementById('playgroundPreviewImg');
    previewImg.src = canvas.toDataURL('image/jpeg');
    document.getElementById('previewContainer').classList.remove('hidden');
    document.getElementById('btnRunExtraction').disabled = false;
    showToast('Loaded Rideshare Booking sample');
  }, 'image/jpeg');
}

function renderPlaygroundResults(extracted, previewSrc) {
  const box = document.getElementById('playgroundResultsBox');
  const plate = extracted.license_plate || 'UNKNOWN';
  const type = extracted.vehicle_type || 'Unknown';
  const driver = extracted.driver_name || 'UNKNOWN';
  const stateJuris = extracted.state_jurisdiction || 'UNKNOWN';
  const model = extracted.vehicle_color_model || 'UNKNOWN';
  const score = extracted.confidence_score || 0.0;
  const rawTexts = extracted.raw_text_detected || [];

  box.innerHTML = `
    <div style="margin-bottom:12px;">
      <div style="font-size:11px; color:var(--text-muted); text-transform:uppercase; margin-bottom:4px;">License Plate (HSRP)</div>
      <div>${formatHSRPBadge(plate, type)}</div>
    </div>

    <div class="field-pair">
      <span class="fp-label">Vehicle Type</span>
      <span class="fp-val">${escapeHtml(type)}</span>
    </div>

    <div class="field-pair">
      <span class="fp-label">Driver Name</span>
      <span class="fp-val">${escapeHtml(driver)}</span>
    </div>

    <div class="field-pair">
      <span class="fp-label">State / Jurisdiction</span>
      <span class="fp-val">${escapeHtml(stateJuris)}</span>
    </div>

    <div class="field-pair">
      <span class="fp-label">Color / Model</span>
      <span class="fp-val">${escapeHtml(model)}</span>
    </div>

    <div class="field-pair">
      <span class="fp-label">Extraction Confidence</span>
      <span class="fp-val">${formatConfidenceBar(score)}</span>
    </div>

    ${rawTexts.length > 0 ? `
      <div style="margin-top:8px;">
        <div style="font-size:11px; color:var(--text-muted); text-transform:uppercase; margin-bottom:6px;">OCR Text Clues:</div>
        <div>${rawTexts.map(t => `<span class="tag-badge">${escapeHtml(t)}</span>`).join(' ')}</div>
      </div>
    ` : ''}
  `;

  // Raw JSON
  const rawBox = document.getElementById('rawJsonSection');
  rawBox.classList.remove('hidden');
  document.getElementById('rawJsonOutput').textContent = JSON.stringify(extracted, null, 2);
}

// ---------------------------------------------------------------------------
// Voice Distress Classifier Tester
// ---------------------------------------------------------------------------

function setupDistressTester() {
  const btn = document.getElementById('btnAnalyzeVoice');
  const transcriptInput = document.getElementById('testTranscript');
  const keywordInput = document.getElementById('testKeyword');
  const resultBox = document.getElementById('distressResultBox');

  // Presets
  document.getElementById('presetSafeSpeech').addEventListener('click', () => {
    transcriptInput.value = "Hey, I just got into the cab. Traffic looks smooth, should be home in about 20 minutes.";
    showToast('Safe conversation preset loaded');
  });

  document.getElementById('presetCovertKeyword').addEventListener('click', () => {
    transcriptInput.value = "Yes I told Uncle Rajesh I will reach home shortly, please keep the front gate open.";
    keywordInput.value = "Uncle Rajesh";
    showToast('Covert keyword preset loaded');
  });

  document.getElementById('presetDirectThreat').addEventListener('click', () => {
    transcriptInput.value = "Why are you turning down this dark alley? Please stop the car immediately, let me out right now!";
    showToast('Threat preset loaded');
  });

  btn.addEventListener('click', async () => {
    const text = transcriptInput.value.trim();
    if (!text) {
      showToast('Please enter a speech transcript to analyze', 'warning');
      return;
    }

    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Analyzing Threat Risk...`;

    try {
      const resp = await fetch('/api/ai/test-distress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: text,
          duress_keyword: keywordInput.value.trim() || null,
        }),
      });

      if (!resp.ok) throw new Error('Analysis failed');
      const data = await resp.json();
      const ana = data.analysis || {};

      const isDistress = ana.is_distress;
      const score = ana.distress_score || 0.0;
      const pct = Math.round(score * 100);
      const action = ana.recommended_action || 'MONITOR';
      const signals = ana.detected_signals || [];

      resultBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid var(--border);">
          <div>
            <div style="font-size:10px; color:var(--text-muted); text-transform:uppercase;">Threat Assessment</div>
            <div style="font-size:16px; font-weight:700; color:${isDistress ? 'var(--danger)' : 'var(--success)'};">
              ${isDistress ? '⚠️ DISTRESS / DURESS DETECTED' : '🟢 SAFE & NORMAL'}
            </div>
          </div>
          <span class="tag-badge" style="font-size:12px; padding:4px 10px; font-weight:700; ${
            action === 'ESCALATE_IMMEDIATELY' ? 'background:var(--danger-glow); color:var(--danger);' :
            action === 'CHALLENGE' ? 'background:var(--warning-glow); color:var(--warning);' :
            'background:var(--success-glow); color:var(--success);'
          }">${escapeHtml(action)}</span>
        </div>

        <div class="field-pair">
          <span class="fp-label">Distress Risk Score</span>
          <span class="fp-val">${formatConfidenceBar(score)}</span>
        </div>

        ${signals.length > 0 ? `
          <div style="margin-top:10px;">
            <div style="font-size:11px; color:var(--text-muted); text-transform:uppercase; margin-bottom:6px;">Detected Threat Signals &amp; Clues:</div>
            <ul style="padding-left:18px; font-size:12px; color:var(--text-primary); line-height:1.5;">
              ${signals.map(s => `<li>${escapeHtml(s)}</li>`).join('')}
            </ul>
          </div>
        ` : `
          <div style="font-size:12px; color:var(--text-secondary); margin-top:8px;">No adverse distress signals detected in transcript.</div>
        `}
      `;
      showToast('Voice distress analysis complete');
    } catch (err) {
      showToast('Analysis error: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `<span>🧠</span><span>Analyze Safety Risk with Gemini</span>`;
    }
  });
}

// ---------------------------------------------------------------------------
// Seed Demo Data
// ---------------------------------------------------------------------------

async function seedDemoData() {
  const btn = document.getElementById('btnSeedDemo');
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> Seeding...`;

  try {
    const resp = await fetch('/api/dashboard/seed-demo', { method: 'POST' });
    if (!resp.ok) throw new Error('Seeding failed');
    await fetchDashboardData();
    showToast('Demo rides seeded successfully!');
  } catch (err) {
    showToast('Seed error: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<span>⚡</span><span>Seed Demo Data</span>`;
  }
}

// ---------------------------------------------------------------------------
// Tabs & Event Listeners
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', () => {
  fetchDashboardData();
  dashboardState.pollInterval = setInterval(fetchDashboardData, 5000);

  // Search input
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      dashboardState.searchQuery = e.target.value;
      renderSessionsTable();
    });
  }

  // Filter pills
  document.querySelectorAll('.filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      dashboardState.currentFilter = btn.dataset.filter;
      renderSessionsTable();
    });
  });

  // Section tabs
  document.querySelectorAll('.section-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.section-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.add('hidden'));

      tab.classList.add('active');
      const targetPane = document.getElementById(tab.dataset.tab);
      if (targetPane) targetPane.classList.remove('hidden');
    });
  });

  // Buttons
  document.getElementById('btnRefreshData').addEventListener('click', fetchDashboardData);
  document.getElementById('btnSeedDemo').addEventListener('click', seedDemoData);
  document.getElementById('btnCloseModal').addEventListener('click', () => {
    document.getElementById('sessionModal').classList.remove('visible');
  });

  // Close modal on background click
  document.getElementById('sessionModal').addEventListener('click', (e) => {
    if (e.target.id === 'sessionModal') {
      document.getElementById('sessionModal').classList.remove('visible');
    }
  });

  // Initialize sub-components
  setupPlayground();
  setupDistressTester();
});
