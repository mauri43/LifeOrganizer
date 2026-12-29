const PRICE_LEVELS = ['', '$', '$$', '$$$', '$$$$'];

const simplify = (name) =>
  (name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/^the /, '')
    .trim();

// "Joe's Pizza" matches "Joe's Pizza - Carmine St", but not "Pizza Hut"
export const isSamePlace = (a, b) => {
  const [first, second] = [simplify(a), simplify(b)];
  if (!first || !second) return a.trim() === b.trim();
  return ` ${first} `.includes(` ${second} `) || ` ${second} `.includes(` ${first} `);
};

/**
 * Find a shared restaurant on Google Places.
 * Returns the fields to save, or null when no result has the same name.
 * Throws when the search itself failed, so it can be tried again later.
 */
export const findRestaurant = async ({ title, addressHint, location, cuisine, priceRange }, apiKey) => {
  const params = { query: `${title} ${addressHint || ''}`.trim(), key: apiKey };
  if (location) {
    params.location = `${location.latitude},${location.longitude}`;
    params.radius = '300';
  }
  const search = Object.entries(params)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  const response = await fetch(`https://maps.googleapis.com/maps/api/place/textsearch/json?${search}`);
  const { status, results = [] } = await response.json();
  if (status !== 'OK' && status !== 'ZERO_RESULTS') {
    throw new Error(`Google Places returned ${status}`);
  }

  const place = results.find((result) => isSamePlace(result.name, title));
  if (!place) return null;
  return {
    placeId: place.place_id,
    location: {
      address: place.formatted_address,
      latitude: place.geometry.location.lat,
      longitude: place.geometry.location.lng,
    },
    cuisine: cuisine || '',
    priceRange: priceRange || PRICE_LEVELS[place.price_level] || '',
    rating: place.rating || null,
  };
};
