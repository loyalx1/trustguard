const cheerio = require('cheerio');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function fetchHtml(url) {
  const scrapingBeeKey = process.env.SCRAPINGBEE_API_KEY;
  const zenRowsKey = process.env.ZENROWS_API_KEY;

  if (scrapingBeeKey) {
    const apiUrl = `https://app.scrapingbee.com/api/v1/?api_key=${encodeURIComponent(scrapingBeeKey)}&url=${encodeURIComponent(url)}&render_js=false`;
    const res = await fetch(apiUrl);
    if (!res.ok) throw new Error(`ScrapingBee error (HTTP ${res.status})`);
    return await res.text();
  }

  if (zenRowsKey) {
    const apiUrl = `https://api.zenrows.com/v1/?apikey=${encodeURIComponent(zenRowsKey)}&url=${encodeURIComponent(url)}&js_render=true&premium_proxy=true`;
    const res = await fetch(apiUrl);
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`ZenRows error (HTTP ${res.status}): ${errBody.slice(0, 200)}`);
    }
    return await res.text();
  }

  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Failed to fetch page (HTTP ${res.status}). Add SCRAPINGBEE_API_KEY or ZENROWS_API_KEY in .env to bypass Trustpilot bot protection.`);
  }
  return await res.text();
}

/**
 * Fetch a single Trustpilot review from its direct URL (e.g. https://www.trustpilot.com/reviews/...)
 */
async function fetchSingleReview(reviewUrl) {
  const html = await fetchHtml(reviewUrl);
  const $ = cheerio.load(html);

  // Try Next.js __NEXT_DATA__ first (most reliable on Trustpilot)
  const nextDataRaw = $('#__NEXT_DATA__').html();
  if (nextDataRaw) {
    try {
      const nextData = JSON.parse(nextDataRaw);
      const review = nextData?.props?.pageProps?.review;
      if (review) {
        return {
          review_id: review.id,
          reviewer_name: review.consumer?.displayName || 'Anonymous',
          rating: review.rating,
          title: review.title || '',
          review_text: `${review.title ? review.title + '. ' : ''}${review.text || ''}`.trim(),
          review_date: review.dates?.publishedDate || new Date().toISOString(),
          review_url: reviewUrl
        };
      }
    } catch (_) {}
  }

  // Fallback HTML parsing
  const title = $('h1, [data-service-review-title-typography]').first().text().trim();
  const body = $('[data-service-review-text-typography]').first().text().trim();
  const reviewer_name = $('[data-consumer-name-typography]').first().text().trim() || 'Anonymous';
  const ratingAlt = $('[data-service-review-rating]').attr('data-service-review-rating');
  const rating = ratingAlt ? parseInt(ratingAlt, 10) : 1;

  if (!body && !title) {
    throw new Error('Could not extract review content from this URL. Trustpilot may have blocked the request or the URL is invalid.');
  }

  const idMatch = reviewUrl.match(/reviews\/([a-zA-Z0-9]+)/);
  return {
    review_id: idMatch ? idMatch[1] : `rev_${Date.now()}`,
    reviewer_name,
    rating,
    title,
    review_text: `${title ? title + '. ' : ''}${body}`.trim(),
    review_date: new Date().toISOString(),
    review_url: reviewUrl
  };
}

/**
 * Fetch recent 1-3 star reviews from a Trustpilot business page (e.g. https://www.trustpilot.com/review/example.com)
 */
async function fetchBusinessNegativeReviews(businessUrl, alertStars = [1, 2, 3]) {
  const includeAll = alertStars.includes(4) || alertStars.includes(5);
  const url = includeAll
    ? businessUrl
    : businessUrl.includes('?')
      ? `${businessUrl}&stars=1&stars=2&stars=3`
      : `${businessUrl}?stars=1&stars=2&stars=3`;

  const html = await fetchHtml(url);
  const $ = cheerio.load(html);

  const nextDataRaw = $('#__NEXT_DATA__').html();
  if (nextDataRaw) {
    try {
      const nextData = JSON.parse(nextDataRaw);
      const reviews = nextData?.props?.pageProps?.reviews || [];
      return reviews
        .filter((r) => alertStars.includes(r.rating))
        .map((r) => ({
          review_id: r.id,
          reviewer_name: r.consumer?.displayName || 'Anonymous',
          rating: r.rating,
          title: r.title || '',
          review_text: `${r.title ? r.title + '. ' : ''}${r.text || ''}`.trim(),
          review_date: r.dates?.publishedDate || new Date().toISOString(),
          review_url: `https://www.trustpilot.com/reviews/${r.id}`
        }));
    } catch (_) {}
  }

  return [];
}

module.exports = { fetchSingleReview, fetchBusinessNegativeReviews };
