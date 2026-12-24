let allReviews = [];
const draftStore = new Map();

async function fetchDashboard() {
  const res = await fetch('/api/dashboard');
  const data = await res.json();

  document.getElementById('statMonitors').textContent = data.stats.monitored_pages;
  document.getElementById('statReviews').textContent = data.stats.negative_reviews_caught;
  document.getElementById('statHighRisk').textContent = data.stats.high_removal_chance;
  document.getElementById('statMediumRisk').textContent = data.stats.medium_removal_chance || 0;
  document.getElementById('statAlerts').textContent = data.stats.alerts_sent;

  populatePageFilter(data.monitors);
  renderMonitors(data.monitors);
  allReviews = data.reviews;
  renderReviews();
}

function populatePageFilter(monitors) {
  const select = document.getElementById('pageFilter');
  const current = select.value;
  select.innerHTML =
    '<option value="ALL">All Pages</option><option value="DIRECT">Direct Link Checks</option>' +
    monitors.map((m) => `<option value="${m.id}">${escapeHtml(m.business_name)}</option>`).join('');
  if (Array.from(select.options).some((o) => o.value === current)) {
    select.value = current;
  }
}

function selectPageFeed(monitorId) {
  document.getElementById('pageFilter').value = monitorId;
  renderReviews();
  document.getElementById('reviewsTableWrap').scrollIntoView({ behavior: 'smooth' });
}

function renderMonitors(monitors) {
  const wrap = document.getElementById('monitorsList');
  if (!monitors.length) {
    wrap.innerHTML = '<p class="muted">No pages monitored yet. Add your Trustpilot business URL above.</p>';
    return;
  }

  wrap.innerHTML = monitors
    .map(
      (m) => `
      <div class="item-row">
        <div>
          <div style="display:flex;align-items:center;gap:8px;">
            <strong>${escapeHtml(m.business_name)}</strong>
            <span class="badge ${m.active ? 'badge-Low' : 'badge-Medium'}">${m.active ? 'Active 24/7' : 'Paused'}</span>
          </div>
          <div class="muted">${escapeHtml(m.business_url)}</div>
          <div class="muted">
            Stars: ${(m.alert_stars || [1, 2, 3]).length === 5 ? 'Any review (1–5 stars)' : (m.alert_stars || [1, 2, 3]).map((s) => (s === 1 ? '1 star' : `${s} stars`)).join(', ')}
            ${m.slack_webhook ? ' • Slack' : ''}
            ${m.alert_email ? ' • Email' : ''}
            ${m.telegram_chat_id ? ' • Telegram' : ''}
            ${m.whatsapp_number ? ' • WhatsApp' : ''}
            ${m.last_checked ? ` • Last check: ${new Date(m.last_checked).toLocaleTimeString()}` : ''}
          </div>
          ${m.last_error ? `<div style="color:#fca5a5;font-size:12px;">Note: ${escapeHtml(m.last_error)}</div>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn ${m.active ? 'btn-danger' : 'btn-primary'} btn-sm" onclick="toggleMonitor('${m.id}', ${!m.active})">${m.active ? 'Stop' : 'Start'}</button>
          <button class="btn btn-success btn-sm" onclick="selectPageFeed('${m.id}')">View Feed</button>
          <button class="btn btn-danger-light btn-sm" onclick="deleteMonitor('${m.id}')">Remove</button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderReviews() {
  const pageFilter = document.getElementById('pageFilter').value;
  const statusFilter = document.getElementById('statusFilter').value;
  const wrap = document.getElementById('reviewsTableWrap');

  const filtered = allReviews.filter((r) => {
    const matchesPage =
      pageFilter === 'ALL' ||
      (pageFilter === 'DIRECT' && !r.monitor_id) ||
      r.monitor_id === pageFilter;
    const matchesStatus = statusFilter === 'ALL' || r.status === statusFilter;
    return matchesPage && matchesStatus;
  });

  if (!filtered.length) {
    wrap.innerHTML = '<p class="muted">No 1–3★ reviews tracked yet.</p>';
    return;
  }

  wrap.innerHTML = filtered
    .map(
      (r) => `
      <div class="item-row" style="flex-direction:column;">
        <div style="display:flex;justify-content:space-between;width:100%;align-items:center;gap:10px;">
          <div>
            <strong>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</strong>
            <span> • ${escapeHtml(r.reviewer_name)}</span>
            <span class="muted"> (${escapeHtml(r.business_name)})</span>
            <span class="badge badge-${r.violation_likelihood}">${r.violation_likelihood} Removal Chance</span>
            <span class="muted"> • ${escapeHtml(r.policy_category)}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <select onchange="updateStatus('${r.id}', this.value)">
              ${['New', 'Flagged', 'Waiting on Proof', 'Removed', 'Replied']
                .map((s) => `<option value="${s}" ${r.status === s ? 'selected' : ''}>${s}</option>`)
                .join('')}
            </select>
            ${r.review_url ? `<a href="${escapeHtml(r.review_url)}" target="_blank" class="btn btn-secondary btn-sm" style="text-decoration:none;">Open</a>` : ''}
          </div>
        </div>
        <div style="font-size:14px;">"${escapeHtml(r.review_text)}"</div>
        <div class="muted">${escapeHtml(r.reasoning)}</div>
        ${
          r.dispute_draft
            ? `<div class="draft-box">
                <strong>Dispute Note:</strong> ${escapeHtml(r.dispute_draft)}
                <button type="button" class="btn btn-secondary btn-sm" style="margin-left:8px;" data-copy="${escapeHtml(r.dispute_draft)}">Copy</button>
              </div>`
            : ''
        }
        <div class="draft-box">
          <strong>Suggested Public Reply:</strong> ${escapeHtml(r.reply_draft)}
          <button type="button" class="btn btn-secondary btn-sm" style="margin-left:8px;" data-copy="${escapeHtml(r.reply_draft)}">Copy</button>
        </div>
      </div>
    `
    )
    .join('');
}

document.getElementById('linkCheckForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('analyzeBtn');
  const resultBox = document.getElementById('linkResult');
  btn.disabled = true;
  btn.textContent = 'Analyzing...';

  const payload = {
    review_url: document.getElementById('reviewUrlInput').value,
    manual_text: document.getElementById('manualText').value,
    manual_rating: document.getElementById('manualRating').value,
    manual_reviewer: document.getElementById('manualReviewer').value,
    save_to_tracker: document.getElementById('saveToTracker').checked
  };

  try {
    const res = await fetch('/api/analyze-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (!res.ok) {
      if (data.needs_manual_fallback) {
        document.getElementById('manualFallbackBox').open = true;
      }
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = `<div style="color:#fca5a5;">${escapeHtml(data.error)}</div>`;
    } else {
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>${'★'.repeat(data.rating)}${'☆'.repeat(5 - data.rating)} — ${escapeHtml(data.reviewer_name)}</strong>
          <span class="badge badge-${data.violation_likelihood}">${data.violation_likelihood} Removal Chance (${escapeHtml(data.policy_category)})</span>
        </div>
        <p style="font-size:13px;margin:0 0 8px;">${escapeHtml(data.reasoning)}</p>
        ${
          data.dispute_draft
            ? `<div class="draft-box"><strong>Dispute Note:</strong> ${escapeHtml(data.dispute_draft)} <button class="btn btn-secondary btn-sm" onclick="copyText(${JSON.stringify(data.dispute_draft)})">Copy</button></div>`
            : ''
        }
        <div class="draft-box"><strong>Suggested Reply:</strong> ${escapeHtml(data.reply_draft)} <button class="btn btn-secondary btn-sm" onclick="copyText(${JSON.stringify(data.reply_draft)})">Copy</button></div>
      `;
      fetchDashboard();
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze Review with AI';
  }
});

document.getElementById('monitorForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const allStars = document.getElementById('alertAllStars').checked;
  const alert_stars = allStars
    ? [1, 2, 3, 4, 5]
    : Array.from(document.querySelectorAll('.star-cb:checked')).map((cb) => Number(cb.value));

  await fetch('/api/monitors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      business_name: document.getElementById('bizName').value,
      business_url: document.getElementById('bizUrl').value,
      alert_email: document.getElementById('alertEmail').value,
      slack_webhook: document.getElementById('slackWebhook').value,
      telegram_chat_id: document.getElementById('telegramChatId').value,
      whatsapp_number: document.getElementById('whatsappNumber').value,
      alert_stars
    })
  });

  e.target.reset();
  document.querySelectorAll('.star-cb').forEach((cb) => (cb.checked = true));
  fetchDashboard();
});

document.getElementById('runMonitorBtn').addEventListener('click', async () => {
  const btn = document.getElementById('runMonitorBtn');
  btn.disabled = true;
  btn.textContent = 'Checking...';
  await fetch('/api/monitor/run', { method: 'POST' });
  await fetchDashboard();
  btn.disabled = false;
  btn.textContent = '⚡ Run 24/7 Check Now';
});

document.getElementById('pageFilter').addEventListener('change', renderReviews);
document.getElementById('statusFilter').addEventListener('change', renderReviews);

async function toggleMonitor(id, active) {
  await fetch(`/api/monitors/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active })
  });
  fetchDashboard();
}

async function deleteMonitor(id) {
  await fetch(`/api/monitors/${id}`, { method: 'DELETE' });
  fetchDashboard();
}

async function updateStatus(id, status) {
  await fetch(`/api/reviews/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  fetchDashboard();
}

async function copyDraft(key, btn) {
  const text = draftStore.get(key) || '';
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
  const orig = btn.textContent;
  btn.textContent = 'Copied!';
  setTimeout(() => {
    btn.textContent = orig;
  }, 1500);
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-copy]');
  if (btn) {
    copyFromBtn(btn);
  }
});

async function copyFromBtn(btn) {
  const text = btn.dataset.copy || '';
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
  const orig = btn.textContent;
  btn.textContent = 'Copied!';
  setTimeout(() => {
    btn.textContent = orig;
  }, 1500);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

fetchDashboard();
