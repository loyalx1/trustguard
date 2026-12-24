const { v4: uuidv4 } = require('uuid');
const { loadDb, saveDb } = require('./db');
const { fetchBusinessNegativeReviews } = require('./trustpilotFetcher');
const { analyzeReview } = require('./aiEngine');

async function sendSlackAlert(webhookUrl, monitor, review) {
  if (!webhookUrl) return false;
  const stars = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
  const payload = {
    text: `🚨 *New ${review.rating}-Star Review Alert* for *${monitor.business_name}*`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*🚨 New ${review.rating}-Star Review (${stars})*\n*Business:* ${monitor.business_name}\n*Reviewer:* ${review.reviewer_name}\n*Removal Likelihood:* \`${review.violation_likelihood}\` (${review.policy_category})`
        }
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Review:*\n>${review.review_text}`
        }
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Suggested Public Reply:*\n\`\`\`${review.reply_draft}\`\`\``
        }
      }
    ]
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return res.ok;
  } catch (err) {
    console.error('Slack alert failed:', err.message);
    return false;
  }
}

async function sendEmailAlert(toEmail, monitor, review) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!toEmail) return { ok: false, reason: 'No alert_email configured' };
  if (!apiKey) {
    console.warn('[Email Alert Skipped] RESEND_API_KEY is not set in .env');
    return { ok: false, reason: 'RESEND_API_KEY not set in .env' };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        from: process.env.ALERT_FROM_EMAIL || 'onboarding@resend.dev',
        to: [toEmail],
        subject: `[TrustGuard] New ${review.rating}-Star Review on ${monitor.business_name}`,
        html: `
          <h2>New ${review.rating}-Star Review Detected</h2>
          <p><strong>Business:</strong> ${monitor.business_name}</p>
          <p><strong>Reviewer:</strong> ${review.reviewer_name}</p>
          <p><strong>Review:</strong> ${review.review_text}</p>
          <p><strong>AI Removal Likelihood:</strong> ${review.violation_likelihood} (${review.policy_category})</p>
          ${review.dispute_draft ? `<p><strong>Dispute Draft:</strong><br/>${review.dispute_draft}</p>` : ''}
          <p><strong>Suggested Reply:</strong><br/>${review.reply_draft}</p>
          <p><a href="${review.review_url}">View on Trustpilot</a></p>
        `
      })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('Email alert failed:', res.status, errText);
      return { ok: false, reason: `Resend HTTP ${res.status}: ${errText}` };
    }
    return { ok: true };
  } catch (err) {
    console.error('Email alert failed:', err.message);
    return { ok: false, reason: err.message };
  }
}

async function sendTelegramAlert(chatId, monitor, review) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return false;

  const stars = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
  const text =
    `🚨 *New ${review.rating}-Star Review (${stars})*\n` +
    `*Business:* ${monitor.business_name}\n` +
    `*Reviewer:* ${review.reviewer_name}\n` +
    `*Removal Likelihood:* ${review.violation_likelihood} (${review.policy_category})\n\n` +
    `*Review:*\n${review.review_text}\n\n` +
    (review.dispute_draft ? `*Dispute Note:*\n${review.dispute_draft}\n\n` : '') +
    `*Suggested Reply:*\n${review.reply_draft}`;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'Markdown'
      })
    });
    return res.ok;
  } catch (err) {
    console.error('Telegram alert failed:', err.message);
    return false;
  }
}

async function sendWhatsAppAlert(toNumber, monitor, review) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886';
  if (!sid || !auth || !toNumber) return false;

  const to = toNumber.startsWith('whatsapp:') ? toNumber : `whatsapp:${toNumber}`;
  const body =
    `🚨 New ${review.rating}-Star Review on ${monitor.business_name}\n` +
    `Reviewer: ${review.reviewer_name}\n` +
    `Removal Chance: ${review.violation_likelihood} (${review.policy_category})\n\n` +
    `Review: "${review.review_text}"\n\n` +
    `Suggested Reply: ${review.reply_draft}`;

  try {
    const params = new URLSearchParams({ From: from, To: to, Body: body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${sid}:${auth}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });
    return res.ok;
  } catch (err) {
    console.error('WhatsApp alert failed:', err.message);
    return false;
  }
}

async function runMonitorCycle() {
  const db = loadDb();
  let newAlertsCount = 0;

  for (const monitor of db.monitors) {
    if (!monitor.active) continue;

    try {
      const allowedStars = monitor.alert_stars || [1, 2, 3];
      const fetchedReviews = await fetchBusinessNegativeReviews(monitor.business_url, allowedStars);
      monitor.last_checked = new Date().toISOString();
      monitor.last_error = null;

      for (const rev of fetchedReviews) {
        // Filter only 1-3 stars (or user-configured stars)
        const allowedStars = monitor.alert_stars || [1, 2, 3];
        if (!allowedStars.includes(rev.rating)) continue;

        const alreadyExists = db.reviews.some(
          (r) => r.review_id === rev.review_id && r.monitor_id === monitor.id
        );
        if (alreadyExists) continue;

        const analysis = await analyzeReview({
          reviewText: rev.review_text,
          rating: rev.rating,
          reviewerName: rev.reviewer_name
        });

        const newReview = {
          id: uuidv4(),
          monitor_id: monitor.id,
          business_name: monitor.business_name,
          ...rev,
          ...analysis,
          status: 'New',
          created_at: new Date().toISOString()
        };

        db.reviews.unshift(newReview);

        // Dispatch alerts
        const slackSent = await sendSlackAlert(monitor.slack_webhook, monitor, newReview);
        const emailResult = await sendEmailAlert(monitor.alert_email, monitor, newReview);
        const telegramSent = await sendTelegramAlert(monitor.telegram_chat_id, monitor, newReview);
        const whatsappSent = await sendWhatsAppAlert(monitor.whatsapp_number, monitor, newReview);

        db.alerts.unshift({
          id: uuidv4(),
          monitor_id: monitor.id,
          review_id: newReview.id,
          business_name: monitor.business_name,
          rating: newReview.rating,
          channels: [
            slackSent ? 'slack' : null,
            emailResult.ok ? 'email' : null,
            telegramSent ? 'telegram' : null,
            whatsappSent ? 'whatsapp' : null,
            'dashboard'
          ].filter(Boolean),
          email_error: emailResult.ok ? null : emailResult.reason,
          sent_at: new Date().toISOString()
        });

        newAlertsCount++;
      }
    } catch (err) {
      monitor.last_checked = new Date().toISOString();
      monitor.last_error = err.message;
    }
  }

  saveDb(db);
  return { checked: db.monitors.length, newAlerts: newAlertsCount };
}

module.exports = { runMonitorCycle };
