const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_MODEL = 'test-model';
const { extractRecipe } = require('../index.js');

const REEL = 'https://www.instagram.com/reel/abc/';
const TIKTOK = 'https://www.tiktok.com/@chef/video/123';
const CAPTION = 'Best pasta\nIngredients:\n200g pasta\n1 egg\nInstructions:\nBoil pasta\nAdd egg';

const run = (url, auth = { uid: 'u1', token: {} }) => extractRecipe.run({ data: { url }, auth });
const embed = (caption) => `<img class="EmbeddedMediaImage" src="https://cdn.test/x.jpg"><a class="UsernameText">chef</a>
  <div class="Caption"><a class="CaptionUsername">chef</a>${caption.replace(/\n/g, '<br>')}<div class="CaptionComments">View all 9 comments</div></div>`;

let pages;
let openai;
let sent;
beforeEach(() => {
  pages = {};
  sent = null;
  openai = () => ({ status: 400, body: { error: { message: 'down' } } });
  // Unlisted pages fail, like a site that blocks us
  mock.method(axios, 'get', async (url) => {
    const page = pages[url];
    if (page === undefined) throw new Error(`blocked ${url}`);
    return { data: page.data ?? page, request: { res: { responseUrl: page.finalUrl || url } } };
  });
  mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(String(url), /api\.openai\.com\/v1\/responses$/);
    sent = JSON.parse(init.body);
    const { status, body } = openai();
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => mock.restoreAll());

const EMPTY = { kind: 'recipe', restaurants: [], title: '', description: '', notes: '', tags: [], ingredients: [], steps: [], missing: [] };
const reply = (recipe) => () => ({
  status: 200,
  body: {
    id: 'r', object: 'response', status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ ...EMPTY, ...recipe }), annotations: [] }] }],
  },
});
const oembedUrl = (url) => `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;

test('Instagram: reads the caption from the embed and flags what is missing', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed(CAPTION);
  openai = reply({
    title: 'Egg Pasta 🍝', ingredients: [{ name: 'pasta', quantity: '200', unit: 'g' }],
    steps: ['Boil pasta'], missing: ['Boiling time'],
  });
  const { recipe, reviewNotes } = await run(REEL);
  assert.equal(recipe.title, 'Egg Pasta');
  assert.deepEqual(recipe.ingredients, [{ name: 'pasta', quantity: '200', unit: 'g' }]);
  assert.equal(recipe.sourceName, 'chef on Instagram');
  assert.equal(recipe.thumbnail, 'https://cdn.test/x.jpg');
  assert.deepEqual(reviewNotes, ['Not in the post: Boiling time']);
  assert.equal(sent.model, 'test-model');
  assert.equal(sent.text.format.type, 'json_schema');
  assert.match(sent.input, /200g pasta\n1 egg/);
  assert.doesNotMatch(sent.input, /View all/);
});

test('Instagram: falls back to page metadata, without the likes prefix', async () => {
  pages[REEL] = `<meta property="og:description" content='5 likes, 2 comments - chef on May 1, 2026: "${CAPTION}". '>`;
  openai = reply({ title: 'Pasta', ingredients: [{ name: 'egg', quantity: '1', unit: '' }], steps: ['Mix'] });
  await run(REEL);
  assert.match(sent.input, /Text:\nBest pasta/);
});

test('Instagram: reels without a caption in the embed are read from the post page', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = '<a class="UsernameText">chef</a>';
  pages[REEL] = {
    data: `<meta property="og:title" content='Chef on Instagram: "${CAPTION}"'>`,
    finalUrl: 'https://www.instagram.com/p/xyz/',
  };
  openai = reply({ title: 'Pasta', ingredients: [{ name: 'egg', quantity: '1', unit: '' }], steps: ['Mix'] });
  const { recipe } = await run(REEL);
  assert.match(sent.input, /Text:\nBest pasta/);
  assert.equal(recipe.sourceUrl, 'https://www.instagram.com/p/xyz/');

  pages[REEL] = {
    data: '<meta property="og:title" content="Login • Instagram">',
    finalUrl: 'https://www.instagram.com/accounts/login/?next=%2Freel%2Fabc%2F',
  };
  const blocked = await run(REEL);
  assert.equal(blocked.manualEntryRequired, true);
  assert.equal(blocked.rawCaption, '');
});

test('Instagram: follows a recipe link in the caption', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed('Tasty stew! Recipe: https://food.test/stew.');
  pages['https://food.test/stew'] = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Recipe', name: 'Stew', recipeIngredient: ['1 onion'], recipeInstructions: 'Fry it',
  })}</script>`;
  openai = reply({ title: 'Tasty stew', missing: ['Everything'] });
  const { recipe, reviewNotes } = await run(REEL);
  assert.equal(recipe.title, 'Stew');
  assert.deepEqual(recipe.steps, ['Fry it']);
  assert.deepEqual(reviewNotes, []);
  assert.equal(recipe.sourceUrl, 'https://www.instagram.com/p/abc/');
});

test('TikTok: short links are resolved, then read through oEmbed', async () => {
  pages['https://vm.tiktok.com/ZM1/'] = { data: '<html></html>', finalUrl: `${TIKTOK}?_t=1` };
  pages[oembedUrl(TIKTOK)] = { data: { title: CAPTION, author_name: 'Chef', thumbnail_url: 'https://cdn.test/t.jpg' } };
  openai = reply({ title: 'Pasta', ingredients: [{ name: 'egg', quantity: '1', unit: '' }], steps: ['Mix'] });
  const { recipe, reviewNotes } = await run('https://vm.tiktok.com/ZM1/');
  assert.equal(recipe.sourceUrl, TIKTOK);
  assert.equal(recipe.sourceName, 'Chef on TikTok');
  assert.deepEqual(reviewNotes, []);
  assert.match(sent.input, /200g pasta/);
});

test('TikTok: reads the caption, author and cover from the page', async () => {
  const item = { desc: CAPTION, author: { nickname: 'Chef' }, video: { cover: 'https://cdn.test/c.jpg' } };
  pages[TIKTOK] = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: item } } },
  })}</script>`;
  openai = reply({ title: 'Pasta', ingredients: [{ name: 'egg', quantity: '1', unit: '' }], steps: ['Mix'] });
  const { recipe } = await run(TIKTOK);
  assert.match(sent.input, /200g pasta/);
  assert.equal(recipe.sourceName, 'Chef on TikTok');
  assert.equal(recipe.thumbnail, 'https://cdn.test/c.jpg');
});

test('website: uses structured recipe data without calling the AI', async () => {
  pages['https://food.test/soup'] = { data: `<script type="application/ld+json">${JSON.stringify({
    '@graph': [{ '@type': 'WebPage' }, {
      '@type': ['Recipe'], name: 'Mac &amp; Cheese', totalTime: 'PT1H30M', recipeYield: ['4', '4 servings'],
      image: [{ url: 'https://food.test/a.jpg' }], recipeIngredient: ['200 g pasta', 'Salt'],
      recipeInstructions: [{ '@type': 'HowToSection', itemListElement: [{ '@type': 'HowToStep', text: '<p>Boil.</p>' }] }, 'Serve.'],
    }],
  })}</script><body>Hi</body>` };
  const { recipe, reviewNotes } = await run('https://food.test/soup');
  assert.equal(sent, null);
  assert.equal(recipe.title, 'Mac & Cheese');
  assert.equal(recipe.cookTime, '1 hr 30 min');
  assert.equal(recipe.servings, '4');
  assert.deepEqual(recipe.ingredients.map((i) => i.name), ['200 g pasta', 'Salt']);
  assert.deepEqual(recipe.steps, ['Boil.', 'Serve.']);
  assert.deepEqual(reviewNotes, []);
});

test('website: sends the page text to the AI when there is no structured data', async () => {
  pages['https://food.test/b'] = '<nav>Menu</nav><article><h1>Stew</h1><p>1 onion</p><p>Fry it</p></article>';
  openai = reply({ title: 'Stew', ingredients: [{ name: 'onion', quantity: '1', unit: '' }], steps: ['Fry it'] });
  await run('https://food.test/b');
  assert.match(sent.input, /Stew\n1 onion\nFry it/);
  assert.doesNotMatch(sent.input, /Menu/);
});

test('uses the plain parser when OpenAI is down, and says so', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed(CAPTION);
  const { recipe, reviewNotes } = await run(REEL);
  assert.deepEqual(recipe.ingredients.map((i) => i.name), ['200g pasta', '1 egg']);
  assert.deepEqual(recipe.steps, ['Boil pasta', 'Add egg']);
  assert.match(reviewNotes[0], /without AI/);
});

test('asks for manual entry when there is no recipe or the post is blocked', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed('Just a nice sunset');
  openai = reply({});
  const result = await run(REEL);
  assert.equal(result.manualEntryRequired, true);
  assert.equal(result.rawCaption, 'Just a nice sunset');
  assert.equal((await run(TIKTOK)).manualEntryRequired, true);
});

test('requires sign-in and a public link', async () => {
  await assert.rejects(run(REEL, null), { code: 'unauthenticated' });
  await assert.rejects(run('http://169.254.169.254/x'), { code: 'invalid-argument' });
  assert.equal(axios.get.mock.callCount(), 0);
});

const place = (fields) => ({ name: '', cuisine: '', priceRange: '', address: '', notes: '', ...fields });

test('restaurant post: returns every place, and says which still need an address', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed('Best tacos in Austin: Veracruz, and Suerte');
  openai = reply({ kind: 'restaurant', restaurants: [
    place({ name: 'Veracruz 🌮', cuisine: 'Mexican', priceRange: '$', address: 'Austin, TX', notes: 'Get the migas' }),
    place({ name: 'Suerte', priceRange: 'cheap' }), place({ name: 'suerte' }), place({}),
  ] });
  const { restaurants, recipe } = await run(REEL);
  assert.equal(recipe, undefined);
  assert.deepEqual(restaurants.map((r) => [r.title, r.priceRange, r.placeLookup]),
    [['Veracruz', '$', 'pending'], ['Suerte', '', 'needs-address']]);
  assert.equal(restaurants[0].category, 'restaurants');
  assert.equal(restaurants[0].sourceUrl, 'https://www.instagram.com/p/abc/');
  assert.match(sent.input, /Posted by: chef on Instagram/);
});

test('restaurant post without a name is not guessed', async () => {
  pages['https://www.instagram.com/p/abc/embed/captioned/'] = embed('Best tacos ever!!');
  openai = reply({ kind: 'restaurant' });
  assert.equal((await run(REEL)).manualEntryRequired, true);
});

test('maps links are read without the AI', async () => {
  const google = "https://www.google.com/maps/place/Joe's+Pizza/@40.73,-74.0,17z/data=!3d40.7305!4d-74.0021";
  pages['https://maps.app.goo.gl/x1'] = { data: '', finalUrl: google };
  const cases = [
    ['https://maps.app.goo.gl/x1', ["Joe's Pizza", '', 40.7305]],
    ['https://maps.google.com/?q=Caf%C3%A9+Luna,+5+Main+St,+Austin&ftid=1', ['Café Luna', '5 Main St, Austin', undefined]],
    ['https://maps.apple.com/place?address=7+Carmine+St&coordinate=40.73,-74.00&name=Joe%27s', ["Joe's", '7 Carmine St', 40.73]],
  ];
  for (const [url, expected] of cases) {
    const { restaurants: [r] } = await run(url);
    assert.deepEqual([r.title, r.addressHint, r.location?.latitude], expected);
    assert.equal(r.placeLookup, 'pending');
  }
  assert.equal((await run('https://maps.google.com/?q=40.73,-74.00')).manualEntryRequired, true);
  assert.equal(sent, null);
});

test('restaurant website: uses its structured data', async () => {
  pages['https://luna.test/'] = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Restaurant', name: 'Luna', servesCuisine: ['Italian'], priceRange: '$$',
    address: { streetAddress: '5 Main St', addressLocality: 'Austin', addressRegion: 'TX' },
  })}</script><p>Welcome</p>`;
  const { restaurants: [r] } = await run('https://luna.test/');
  assert.deepEqual([r.title, r.cuisine, r.priceRange, r.addressHint], ['Luna', 'Italian', '$$', '5 Main St, Austin, TX']);
  assert.equal(sent, null);
});
