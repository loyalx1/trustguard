const cheerio = require('cheerio');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9'
};

/**
 * Fetch a single Trustpilot review from its direct URL (e.g. https://www.trustpilot.com/reviews/...)
 */
async function fetchSingleReview(reviewUrl) {
  const res = await fetch(reviewUrl, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Failed to fetch review page (HTTP ${res.status})`);
  }
  const html = await res.text();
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
async function fetchBusinessNegativeReviews(businessUrl) {
  const url = businessUrl.includes('?')
    ? `${businessUrl}&stars=1&stars=2&stars=3`
    : `${businessUrl}?stars=1&stars=2&stars=3`;

  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Failed to fetch business page (HTTP ${res.status})`);
  }
  const html = await res.text();
  const $ = cheerio.load(html);

  const nextDataRaw = $('#__NEXT_DATA__').html();
  if (nextDataRaw) {
    try {
      const nextData = JSON.parse(nextDataRaw);
      const reviews = nextData?.props?.pageProps?.reviews || [];
      return reviews
        .filter((r) => r.rating >= 1 && r.rating <= 3)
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
