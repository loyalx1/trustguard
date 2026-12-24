/**
 * AI Policy Analysis Engine
 * Evaluates 1-3 star Trustpilot reviews against Trustpilot's official guidelines.
 * Uses OpenAI API if OPENAI_API_KEY is set, otherwise uses a deterministic rule-based fallback.
 */

const SYSTEM_PROMPT = `You are a Trustpilot Policy & Reputation Specialist.
Analyze the given customer review (1-3 stars) against Trustpilot's official guidelines for removal:
1. "No genuine experience": Reviewer was never a customer, competitor attack, or no verifiable transaction.
2. "Spam or promotional": Contains ads, promo links, gibberish, or bot-like text.
3. "Harmful or illegal": Hate speech, threats, harassment, or defamatory accusations without basis.
4. "Personal information": Exposes full names of non-public staff, phone numbers, emails, or addresses.
5. "Wrong company": Review is clearly meant for a different business.

Return ONLY valid JSON with these exact keys:
{
  "violation_likelihood": "High" | "Medium" | "Low",
  "policy_category": "No genuine experience" | "Spam or promotional" | "Harmful or illegal" | "Personal information" | "Wrong company" | "None",
  "reasoning": "1-2 sentence explanation",
  "dispute_draft": "Factual, polite, policy-compliant note ready to paste into Trustpilot's flag form (or empty string if Low/None)",
  "reply_draft": "Calm, professional, brand-safe public reply to the customer"
}`;

async function analyzeWithOpenAI(reviewText, rating, reviewerName) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Rating: ${rating} stars\nReviewer: ${reviewerName || 'Anonymous'}\nReview Text:\n"""${reviewText}"""`
        }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(`OpenAI API error: ${response.status}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  return JSON.parse(content);
}

async function analyzeWithGemini(reviewText, rating, reviewerName) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const models = ['gemini-3.8-flash', 'gemini-2.5-flash'];
  let lastError = '';

  for (const model of models) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Rating: ${rating} stars\nReviewer: ${reviewerName || 'Anonymous'}\nReview Text:\n"""${reviewText}"""`
                }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json'
          }
        })
      }
    );

    if (response.ok) {
      const data = await response.json();
      const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
      return JSON.parse(content);
    }

    const errText = await response.text().catch(() => '');
    lastError = `${response.status} (${model}): ${errText.slice(0, 180)}`;
    if (response.status !== 404) break;
  }

  throw new Error(`Gemini API error: ${lastError}`);
}

function analyzeWithRules(reviewText, rating, reviewerName) {
  const text = (reviewText || '').toLowerCase();

  let violation_likelihood = 'Low';
  let policy_category = 'None';
  let reasoning = 'This appears to be a genuine customer complaint about their experience. It likely does not qualify for removal.';
  let dispute_draft = '';

  if (/http:\/\/|https:\/\/|www\.|buy now|promo code|discount code|whatsapp me|telegram/i.test(text)) {
    violation_likelihood = 'High';
    policy_category = 'Spam or promotional';
    reasoning = 'The review contains external links or promotional/spam content, which violates Trustpilot guidelines.';
    dispute_draft = 'Under Trustpilot’s Guidelines for Reviewers (Spam & Promotional Content), reviews must reflect a genuine service experience and may not include external URLs, advertisements, or solicitation. This post contains promotional/spam links unrelated to a real transaction. We request immediate removal.';
  } else if (/\b(\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) {
    violation_likelihood = 'High';
    policy_category = 'Personal information';
    reasoning = 'The review appears to expose private contact details (phone number or email), which violates Trustpilot privacy rules.';
    dispute_draft = 'Under Trustpilot’s Privacy & Personal Information policy, reviewers are prohibited from publishing private contact details (such as phone numbers or email addresses). This review exposes personal data and poses a privacy risk. We request removal or redaction of the personal information.';
  } else if (/scam|fraud|thief|criminals|idiot|stupid|fake company|money laundering/i.test(text)) {
    violation_likelihood = 'Medium';
    policy_category = 'Harmful or illegal';
    reasoning = 'The review uses defamatory accusations or abusive language rather than describing a factual service experience.';
    dispute_draft = 'Under Trustpilot’s Harmful, Illegal, or Defamatory Content guidelines, reviews may not contain unsubstantiated criminal accusations, hate speech, or personal abuse. This review uses defamatory/abusive language without factual transaction details. Please escalate to Content Integrity for review.';
  } else if (/never bought|never ordered|wrong company|not this store|competitor/i.test(text) || text.length < 20) {
    violation_likelihood = 'Medium';
    policy_category = 'No genuine experience';
    reasoning = 'The review lacks specific transaction details or indicates the reviewer may not have had a genuine experience with your business.';
    dispute_draft = 'Under Trustpilot’s Genuine Experience requirement, a reviewer must have had a verifiable interaction with our business. We have checked our order and support records and found no matching customer or transaction. We request that Trustpilot initiate "Find Reviewer" verification and remove the review if no proof of experience is provided.';
  }

  const name = reviewerName || 'there';
  let reply_draft = '';

  if (violation_likelihood === 'High') {
    reply_draft = `Hi ${name}, we take feedback seriously, but we could not locate any order or interaction matching this review. Please contact our support team with your order number so we can look into this.`;
  } else if (/ship|deliver|late|delay|arrive|tracking|package|courier/i.test(text)) {
    reply_draft = `Hi ${name}, we’re sorry to hear about the shipping delay and the frustration it caused. We’d like to check your tracking details right away—please reach out to our support team with your order number so we can resolve this for you.`;
  } else if (/refund|money back|charge|billing|cancel|subscription|overcharg/i.test(text)) {
    reply_draft = `Hi ${name}, we apologize for the trouble with your billing or refund request. We want to get this sorted out quickly—please contact our support team with your order or account details so we can review the transaction.`;
  } else if (/broken|defect|quality|damage|cheap|doesn't work|not working|poor quality/i.test(text)) {
    reply_draft = `Hi ${name}, we’re sorry the product didn’t arrive in the condition or quality you expected. Please send our support team your order number (and a quick photo if possible) so we can arrange a replacement or resolution.`;
  } else if (/support|service|rude|no reply|ignored|response|staff|agent/i.test(text)) {
    reply_draft = `Hi ${name}, thank you for bringing this to our attention. We’re sorry your experience with our support team fell short of our standards. Please reach out again with your ticket or order number so a senior team member can assist you directly.`;
  } else if (/login|account|app|website|bug|error|crash/i.test(text)) {
    reply_draft = `Hi ${name}, we’re sorry you ran into technical issues with your account or our platform. Please contact our support team with the email on your account so we can troubleshoot and get this working for you.`;
  } else {
    reply_draft = `Hi ${name}, thank you for sharing your honest feedback. We’re sorry your experience didn’t meet expectations, and we’d appreciate the chance to look into what went wrong. Please reach out to our support team with your order details.`;
  }

  return {
    violation_likelihood,
    policy_category,
    reasoning,
    dispute_draft,
    reply_draft
  };
}

async function analyzeReview({ reviewText, rating, reviewerName }) {
  try {
    const geminiResult = await analyzeWithGemini(reviewText, rating, reviewerName);
    if (geminiResult) return { ...geminiResult, engine: 'gemini' };
  } catch (err) {
    console.warn('Gemini fallback triggered:', err.message);
  }
  try {
    const aiResult = await analyzeWithOpenAI(reviewText, rating, reviewerName);
    if (aiResult) return { ...aiResult, engine: 'openai' };
  } catch (err) {
    console.warn('OpenAI fallback triggered:', err.message);
  }
  return { ...analyzeWithRules(reviewText, rating, reviewerName), engine: 'rule-engine' };
}

module.exports = { analyzeReview };
