const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_MODEL = 'test-model';
const { extractRecipe } = require('../index.js');

const URL_OK = 'https://www.instagram.com/reel/abc/';
const page = (caption) => `<html><head>
  <meta property="og:title" content="Pasta night"><meta property="og:site_name" content="Instagram">
  <meta property="og:image" content="https://cdn.instagram.com/x.jpg">
  <meta property="og:description" content="${caption}"></head><body><script>var a = 1;</script>Hi</body></html>`;
const STRUCTURED = 'Best pasta\nIngredients:\n200g pasta\n1 egg\nInstructions:\nBoil pasta\nAdd egg';

const run = (data, auth = { uid: 'u1', token: {} }) => extractRecipe.run({ data, auth });
let html;
let openai;
let sent;

beforeEach(() => {
  html = page(STRUCTURED);
  sent = null;
  openai = () => ({ status: 500, body: { error: { message: 'down' } } });
  mock.method(axios, 'get', async () => ({ data: html }));
  mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(String(url), /api\.openai\.com\/v1\/responses$/);
    sent = JSON.parse(init.body);
    const { status, body } = openai();
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => mock.restoreAll());

const reply = (recipe) => () => ({
  status: 200,
  body: {
    id: 'r', object: 'response', status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(recipe), annotations: [] }] }],
  },
});

test('returns the recipe produced by OpenAI', async () => {
  openai = reply({
    title: 'Egg Pasta 🍝', description: 'Quick', notes: '', tags: ['dinner'],
    ingredients: [{ name: 'pasta', quantity: '200', unit: 'g' }], steps: ['Boil pasta'],
  });
  const { recipe } = await run({ url: URL_OK });
  assert.equal(recipe.title, 'Egg Pasta');
  assert.deepEqual(recipe.ingredients, [{ name: 'pasta', quantity: '200', unit: 'g' }]);
  assert.deepEqual(recipe.steps, ['Boil pasta']);
  assert.equal(recipe.thumbnail, 'https://cdn.instagram.com/x.jpg');
  assert.equal(sent.model, 'test-model');
  assert.equal(sent.text.format.type, 'json_schema');
  assert.match(sent.input, /200g pasta/);
});

test('falls back to the caption parser when OpenAI is down', async () => {
  const { recipe } = await run({ url: URL_OK });
  assert.deepEqual(recipe.ingredients.map((i) => i.name), ['200g pasta', '1 egg']);
  assert.deepEqual(recipe.steps, ['Boil pasta', 'Add egg']);
});

test('asks for manual entry when there is no recipe', async () => {
  html = page('Just a nice sunset');
  openai = reply({ title: '', description: '', notes: '', tags: [], ingredients: [], steps: [] });
  const result = await run({ url: URL_OK });
  assert.equal(result.manualEntryRequired, true);
  assert.equal(result.rawCaption, 'Just a nice sunset');
});

test('requires sign-in', async () => {
  await assert.rejects(run({ url: URL_OK }, null), { code: 'unauthenticated' });
});

test('only fetches TikTok and Instagram', async () => {
  for (const url of [
    'http://169.254.169.254/computeMetadata/v1/', 'https://example.com/a', 'https://instagram.com.evil.test/',
    'https://evilinstagram.com/', 'file:///etc/passwd', 'nope',
  ]) {
    await assert.rejects(run({ url }), { code: 'invalid-argument' }, url);
  }
  assert.equal(axios.get.mock.callCount(), 0);
  await run({ url: 'http://vm.tiktok.com/ZM123/' });
  const [fetched, options] = axios.get.mock.calls[0].arguments;
  assert.equal(fetched, 'https://vm.tiktok.com/ZM123/');
  assert.throws(() => options.beforeRedirect({ href: 'http://169.254.169.254/' }));
  options.beforeRedirect({ href: 'https://www.tiktok.com/@a/video/1' });
});
