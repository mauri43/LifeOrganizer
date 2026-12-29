const cheerio = require('cheerio');
const logger = require('firebase-functions/logger');
const { fetchPage } = require('./fetchPage');
const { isTikTok, isInstagram, isGoogleMaps, isAppleMaps, normalizeUrl } = require('./links');

const WEBSITE_TEXT_LIMIT = 20000;

const longest = (values) =>
  values.filter((value) => typeof value === 'string' && value.trim())
    .sort((a, b) => b.length - a.length)[0]?.trim() || '';

const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

// Decodes entities and drops markup
const plainText = (value) => cheerio.load(`<div>${value ?? ''}</div>`)('div').text().replace(/\s+/g, ' ').trim();

const meta = ($, name) =>
  $(`meta[property="${name}"], meta[name="${name}"]`).first().attr('content') || '';

// A source that can't be read is normal (blocked, private, removed), so carry on without it.
async function attempt(label, work) {
  try {
    return await work();
  } catch (err) {
    logger.warn(`Could not read ${label}`, { reason: err.message });
    return null;
  }
}

const loadPage = (url) =>
  attempt('page', async () => {
    const { data, finalUrl } = await fetchPage(url);
    return { $: cheerio.load(data), finalUrl: normalizeUrl(finalUrl) || url };
  });

function tiktokPostFromPage($) {
  try {
    const data = JSON.parse($('#__UNIVERSAL_DATA_FOR_REHYDRATION__').text());
    const item = data.__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct;
    return {
      caption: longest([item.desc, asArray(item.contents).map((part) => part.desc).join('\n')]),
      author: item.author?.nickname || item.author?.uniqueId || '',
      image: item.video?.cover || '',
    };
  } catch (err) {
    return null;
  }
}

async function readTikTok(url) {
  const isFullLink = (link) => /\/(video|photo)\/\d+/.test(link);
  const page = await loadPage(url);
  // Short links (vm.tiktok.com) only become a video address after redirecting
  const videoUrl = isFullLink(url) ? url : page?.finalUrl || url;

  const post = page && tiktokPostFromPage(page.$);
  // oEmbed often leaves the caption out, so it is only the backup
  const oembed = post?.caption ? null : await attempt('TikTok oEmbed', async () => {
    const { data } = await fetchPage(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(videoUrl)}`,
      { responseType: 'json' }
    );
    return data;
  });

  const author = post?.author || oembed?.author_name;
  return {
    text: post?.caption || oembed?.title || '',
    sourceUrl: videoUrl,
    sourceName: author ? `${author} on TikTok` : 'TikTok',
    thumbnail: post?.image || oembed?.thumbnail_url || (page ? meta(page.$, 'og:image') : ''),
  };
}

// og:description looks like: 1,234 likes, 5 comments - user on May 1, 2026: "caption".
function instagramCaptionFromMeta(value) {
  const match = value.match(/^[^"“]{0,200}:\s*["“]([\s\S]*?)["”]?\.?\s*$/);
  if (match) return match[1];
  return /likes?, .*comments?|See Instagram photos/i.test(value) ? '' : value;
}

const shortcodeOf = (link) => link.match(/\/(?:p|reels?|tv)\/([\w-]+)/)?.[1];

const readInstagramEmbed = (shortcode) =>
  attempt('Instagram embed', async () => {
    const { data } = await fetchPage(`https://www.instagram.com/p/${shortcode}/embed/captioned/`);
    const $ = cheerio.load(data);
    const caption = $('.Caption').first();
    caption.find('.CaptionUsername, .CaptionComments').remove();
    caption.find('br').replaceWith('\n');
    return {
      caption: caption.text().trim(),
      author: $('.UsernameText').first().text().trim(),
      image: $('img.EmbeddedMediaImage').first().attr('src') || '',
    };
  });

// Returns null when Instagram answers with its login page instead of the post
async function readInstagramPage(url) {
  const page = await loadPage(url);
  if (!page || !shortcodeOf(page.finalUrl) || /\/accounts\/login/.test(page.finalUrl)) return null;
  return {
    shortcode: shortcodeOf(page.finalUrl),
    caption: longest(['og:description', 'og:title'].map((name) => instagramCaptionFromMeta(meta(page.$, name)))),
    image: meta(page.$, 'og:image'),
  };
}

async function readInstagram(url) {
  let shortcode = shortcodeOf(url);
  let embed = shortcode && await readInstagramEmbed(shortcode);
  let page = null;

  // Embeds of reels usually have no caption, but the post's own page often does.
  // If Instagram asks for a login instead, leave it: the recipe is flagged for review.
  if (!embed?.caption) {
    page = await readInstagramPage(url);
    // Some links lead to a post with another code, whose embed can have the full caption
    if (page && page.shortcode !== shortcode) {
      shortcode = page.shortcode;
      embed = (await readInstagramEmbed(shortcode)) || embed;
    }
  }

  return {
    text: longest([embed?.caption, page?.caption]),
    sourceUrl: shortcode ? `https://www.instagram.com/p/${shortcode}/` : url,
    sourceName: embed?.author ? `${embed.author} on Instagram` : 'Instagram',
    thumbnail: embed?.image || page?.image || '',
  };
}

const RESTAURANT_TYPES = [
  'Restaurant', 'FoodEstablishment', 'FastFoodRestaurant', 'CafeOrCoffeeShop', 'BarOrPub', 'Bakery',
  'IceCreamShop', 'Brewery', 'Winery', 'Distillery',
];

function findJsonLd($, types) {
  const matches = (node) => asArray(node['@type']).some((type) => types.includes(type));
  const search = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (!Array.isArray(node) && matches(node)) return node;
    const children = Array.isArray(node) ? node : [node['@graph'], node.mainEntity];
    for (const child of children) {
      const found = search(child);
      if (found) return found;
    }
    return null;
  };

  for (const element of $('script[type="application/ld+json"]').toArray()) {
    try {
      const found = search(JSON.parse($(element).text()));
      if (found) return found;
    } catch (err) {
      // Broken metadata is common; try the next block
    }
  }
  return null;
}

function stepsFromJsonLd(value) {
  if (typeof value === 'string') return value.split(/\r?\n|<\/(?:p|li)>|<br\s*\/?>/i).map(plainText);
  return asArray(value).flatMap((step) =>
    typeof step === 'string'
      ? [plainText(step)]
      : step?.itemListElement
        ? stepsFromJsonLd(step.itemListElement)
        : [plainText(step?.text || step?.name)]
  );
}

// "PT1H30M" -> "1 hr 30 min"
function formatDuration(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(value || '');
  if (!match) return '';
  const minutes = Number(match[1] || 0) * 1440 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours} hr`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' ');
}

function coordinates(latitude, longitude) {
  const [lat, lng] = [latitude, longitude].map((value) => parseFloat(value));
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { latitude: lat, longitude: lng } : {};
}

// "Joe's Pizza, 7 Carmine St, New York" -> name and address
function splitPlace(value) {
  const [name, ...address] = (value || '').split(',').map((part) => part.trim()).filter(Boolean);
  return { name: name || '', address: address.join(', ') };
}

// A maps link holds the place in its address, so there is nothing to guess
function placeFromMapsUrl(url) {
  const { pathname, searchParams } = new URL(url);
  if (isAppleMaps(url)) {
    const place = splitPlace(searchParams.get('name') || searchParams.get('q'));
    const [lat, lng] = (searchParams.get('coordinate') || searchParams.get('ll') || '').split(',');
    return { ...place, address: searchParams.get('address') || place.address, ...coordinates(lat, lng) };
  }
  const slug = pathname.match(/\/maps\/place\/([^/@]+)/)?.[1];
  const place = splitPlace(slug ? decodeURIComponent(slug.replace(/\+/g, ' ')) : searchParams.get('q'));
  const pin = url.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/);
  return { ...place, ...coordinates(pin?.[1], pin?.[2]) };
}

async function readMapsLink(url) {
  let sourceUrl = url;
  let place = placeFromMapsUrl(url);
  if (!place.name) {
    // Short links only show the place after redirecting
    sourceUrl = (await loadPage(url))?.finalUrl || url;
    place = isGoogleMaps(sourceUrl) || isAppleMaps(sourceUrl) ? placeFromMapsUrl(sourceUrl) : {};
  }
  return {
    text: '',
    sourceUrl,
    sourceName: isAppleMaps(url) ? 'Apple Maps' : 'Google Maps',
    thumbnail: '',
    // A dropped pin has coordinates for a name
    restaurants: /[a-z]/i.test(place.name || '') && !/^\d+°/.test(place.name)
      ? [{ cuisine: '', priceRange: '', notes: '', ...place }]
      : [],
  };
}

const imageUrl = (value) => {
  const first = asArray(value)[0];
  return typeof first === 'string' ? first : first?.url || '';
};

async function readWebsite(url) {
  const page = await loadPage(url);
  if (!page) return { text: '', sourceUrl: url, sourceName: new URL(url).hostname, thumbnail: '' };

  const { $, finalUrl } = page;
  const jsonLd = findJsonLd($, ['Recipe']);
  const source = {
    sourceUrl: finalUrl,
    sourceName: meta($, 'og:site_name') || new URL(finalUrl).hostname.replace(/^www\./, ''),
    thumbnail: imageUrl(jsonLd?.image) || meta($, 'og:image'),
    pageTitle: meta($, 'og:title') || $('title').first().text(),
  };

  if (jsonLd) {
    source.recipe = {
      title: plainText(jsonLd.name),
      description: plainText(jsonLd.description),
      ingredients: asArray(jsonLd.recipeIngredient || jsonLd.ingredients).map(plainText).filter(Boolean),
      steps: stepsFromJsonLd(jsonLd.recipeInstructions).filter(Boolean),
      cookTime: formatDuration(jsonLd.totalTime || jsonLd.cookTime),
      servings: plainText(asArray(jsonLd.recipeYield)[0]).match(/\d+(?:\s*[-–]\s*\d+)?/)?.[0] || '',
    };
  }

  const place = !jsonLd && findJsonLd($, RESTAURANT_TYPES);
  if (place?.name) {
    const { address, geo } = place;
    source.restaurants = [{
      name: plainText(place.name),
      cuisine: plainText(asArray(place.servesCuisine)[0]),
      priceRange: plainText(place.priceRange),
      address: typeof address === 'string' ? plainText(address) : plainText(
        [address?.streetAddress, address?.addressLocality, address?.addressRegion].filter(Boolean).join(', ')
      ),
      notes: '',
      ...coordinates(geo?.latitude, geo?.longitude),
    }];
  }

  $('script, style, noscript, nav, header, footer, aside, form').remove();
  $('br').replaceWith('\n');
  $('p, li, h1, h2, h3, h4, div').append('\n');
  const main = $('article, main').first();
  source.text = (main.length ? main : $('body')).text()
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, WEBSITE_TEXT_LIMIT);
  return source;
}

function readSource(url) {
  if (isTikTok(url)) return readTikTok(url);
  if (isInstagram(url)) return readInstagram(url);
  if (isGoogleMaps(url) || isAppleMaps(url)) return readMapsLink(url);
  return readWebsite(url);
}

module.exports = { readSource };
