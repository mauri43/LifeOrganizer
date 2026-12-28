const crypto = require('node:crypto');
const net = require('node:net');

const isHost = (hostname, domain) => hostname === domain || hostname.endsWith(`.${domain}`);
const isTikTok = (url) => isHost(new URL(url).hostname, 'tiktok.com');
const isInstagram = (url) => {
  const { hostname } = new URL(url);
  return isHost(hostname, 'instagram.com') || isHost(hostname, 'instagr.am');
};

// Returns a clean https link, or null if it isn't a public web address.
// Tracking parameters are dropped so the same post always gives the same link.
function normalizeUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim().replace(/^http:/i, 'https:'));
  } catch (err) {
    return null;
  }

  const { hostname } = url;
  if (
    url.protocol !== 'https:' || url.port || url.username || url.password ||
    !hostname.includes('.') || net.isIP(hostname) || hostname.startsWith('[')
  ) {
    return null;
  }

  url.hash = '';
  if (isTikTok(url.href) || isInstagram(url.href)) {
    url.search = '';
  } else {
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|igsh)/i.test(key)) url.searchParams.delete(key);
    }
  }
  return url.href;
}

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const recipeIdFor = (url) => sha256(url).slice(0, 24);

module.exports = { isTikTok, isInstagram, normalizeUrl, recipeIdFor, sha256 };
