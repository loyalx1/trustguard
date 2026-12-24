require('dotenv').config();
const express = require('express');
const path = require('path');
const cron = require('node-cron');
const { v4: uuidv4 } = require('uuid');

const { loadDb, saveDb } = require('./db');
const { analyzeReview } = require('./aiEngine');
const { fetchSingleReview } = require('./trustpilotFetcher');
const { runMonitorCycle } = require('./monitorWorker');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'TrustGuard', timestamp: new Date().toISOString() });
});

// Get dashboard summary + monitors + reviews + alerts
app.get('/api/dashboard', (req, res) => {
  const db = loadDb();
  const highRiskCount = db.reviews.filter((r) => r.violation_likelihood === 'High').length;
  const mediumRiskCount = db.reviews.filter((r) => r.violation_likelihood === 'Medium').length;
  res.json({
    stats: {
      monitored_pages: db.monitors.filter((m) => m.active).length,
      negative_reviews_caught: db.reviews.length,
      high_removal_chance: highRiskCount,
      medium_removal_chance: mediumRiskCount,
      alerts_sent: db.alerts.length
    },
    monitors: db.monitors,
    reviews: db.reviews,
    alerts: db.alerts.slice(0, 20)
  });
});

// Add a Trustpilot page to 24/7 monitor
app.post('/api/monitors', (req, res) => {
  const { business_name, business_url, alert_email, slack_webhook, telegram_chat_id, whatsapp_number, alert_stars } = req.body;
  if (!business_name || !business_url) {
    return res.status(400).json({ error: 'business_name and business_url are required' });
  }

  const db = loadDb();
  const monitor = {
    id: uuidv4(),
    business_name: business_name.trim(),
    business_url: business_url.trim(),
    alert_email: (alert_email || '').trim(),
    slack_webhook: (slack_webhook || '').trim(),
    telegram_chat_id: (telegram_chat_id || '').trim(),
    whatsapp_number: (whatsapp_number || '').trim(),
    alert_stars: Array.isArray(alert_stars) && alert_stars.length ? alert_stars : [1, 2, 3],
    active: true,
    last_checked: null,
    last_error: null,
    created_at: new Date().toISOString()
  };

  db.monitors.unshift(monitor);
  saveDb(db);
  res.status(201).json(monitor);
});

// Toggle or update monitor active state
app.patch('/api/monitors/:id', (req, res) => {
  const db = loadDb();
  const monitor = db.monitors.find((m) => m.id === req.params.id);
  if (!monitor) return res.status(404).json({ error: 'Monitor not found' });

  if (typeof req.body.active === 'boolean') {
    monitor.active = req.body.active;
  } else {
    monitor.active = !monitor.active;
  }
  saveDb(db);
  res.json(monitor);
});

// Delete a monitor
app.delete('/api/monitors/:id', (req, res) => {
  const db = loadDb();
  db.monitors = db.monitors.filter((m) => m.id !== req.params.id);
  saveDb(db);
  res.json({ ok: true });
});

// Direct Review Link Checker (Client pastes a Trustpilot review URL OR manual text)
app.post('/api/analyze-link', async (req, res) => {
  const { review_url, manual_text, manual_rating, manual_reviewer, save_to_tracker } = req.body;

  try {
    let reviewData;
    if (review_url && review_url.trim()) {
      try {
        reviewData = await fetchSingleReview(review_url.trim());
      } catch (fetchErr) {
        if (!manual_text) {
          return res.status(422).json({
            error: fetchErr.message,
            needs_manual_fallback: true
          });
        }
      }
    }

    if (!reviewData) {
      if (!manual_text) {
        return res.status(400).json({ error: 'Provide a Trustpilot review URL or review text.' });
      }
      reviewData = {
        review_id: `manual_${Date.now()}`,
        reviewer_name: manual_reviewer || 'Customer',
        rating: Number(manual_rating) || 1,
        review_text: manual_text.trim(),
        review_date: new Date().toISOString(),
        review_url: review_url || ''
      };
    }

    const analysis = await analyzeReview({
      reviewText: reviewData.review_text,
      rating: reviewData.rating,
      reviewerName: reviewData.reviewer_name
    });

    const result = {
      id: uuidv4(),
      monitor_id: null,
      business_name: 'Direct Link Check',
      ...reviewData,
      ...analysis,
      status: 'New',
      created_at: new Date().toISOString()
    };

    if (save_to_tracker) {
      const db = loadDb();
      db.reviews.unshift(result);
      saveDb(db);
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Analysis failed' });
  }
});

// Update review status (New, Flagged, Waiting on Proof, Removed, Replied)
app.patch('/api/reviews/:id', (req, res) => {
  const { status } = req.body;
  const db = loadDb();
  const review = db.reviews.find((r) => r.id === req.params.id);
  if (!review) return res.status(404).json({ error: 'Review not found' });

  if (status) review.status = status;
  saveDb(db);
  res.json(review);
});

// Delete a tracked review
app.delete('/api/reviews/:id', (req, res) => {
  const db = loadDb();
  db.reviews = db.reviews.filter((r) => r.id !== req.params.id);
  saveDb(db);
  res.json({ ok: true });
});

// Manually trigger 24/7 monitor cycle
app.post('/api/monitor/run', async (req, res) => {
  try {
    const summary = await runMonitorCycle();
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Schedule 24/7 monitoring every 15 minutes
cron.schedule('*/15 * * * *', async () => {
  console.log('[TrustGuard 24/7 Monitor] Running scheduled check...');
  try {
    const result = await runMonitorCycle();
    console.log('[TrustGuard 24/7 Monitor] Done:', result);
  } catch (err) {
    console.error('[TrustGuard 24/7 Monitor] Error:', err.message);
  }
});

// Test email delivery directly
app.post('/api/test-email', async (req, res) => {
  const { to } = req.body;
  const apiKey = process.env.RESEND_API_KEY;
  if (!to) return res.status(400).json({ error: 'Recipient email (to) is required' });
  if (!apiKey) return res.status(400).json({ error: 'RESEND_API_KEY is not set in .env' });

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        from: process.env.ALERT_FROM_EMAIL || 'onboarding@resend.dev',
        to: [to],
        subject: '[TrustGuard] Test Email Alert',
        html: '<p>Your TrustGuard email alerts are working!</p>'
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(r.status).json({ ok: false, error: data });
    res.json({ ok: true, data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`TrustGuard running on http://localhost:${PORT}`);
});
