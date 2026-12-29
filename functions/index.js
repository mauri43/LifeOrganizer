const crypto = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const logger = require('firebase-functions/logger');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const { defineSecret, defineString } = require('firebase-functions/params');
const { normalizeUrl, recipeIdFor, sha256 } = require('./lib/links');
const { importLink } = require('./lib/importLink');

initializeApp();
setGlobalOptions({ region: 'us-central1', maxInstances: 10 });

const OPENAI_SECRET = defineSecret('OPENAI_API_KEY');
// Override in functions/.env when OpenAI retires this model.
const OPENAI_MODEL = defineString('OPENAI_MODEL', { default: 'gpt-6-luna' });
const aiOptions = () => ({ apiKey: OPENAI_SECRET.value(), model: OPENAI_MODEL.value() });

// An import still pending after this long has died and may be started again.
const STALE_IMPORT_MS = 5 * 60 * 1000;

function requireUser(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  return request.auth.uid;
}

function requireUrl(value) {
  const url = typeof value === 'string' && normalizeUrl(value);
  if (!url) throw new HttpsError('invalid-argument', 'This link is not supported.');
  return url;
}

// Adds a placeholder to the household's recipes, since it isn't known yet whether the link is a
// recipe or a restaurant. processRecipeImport then fills it in or turns it into restaurants.
async function queueImport(uid, url) {
  const db = getFirestore();
  const householdId = (await db.doc(`users/${uid}`).get()).get('householdId');
  const household = householdId && await db.doc(`households/${householdId}`).get();
  if (!household || !(household.get('members') || []).includes(uid)) {
    throw new HttpsError('failed-precondition', 'Join a household first.');
  }

  const importId = recipeIdFor(url);
  const restaurants = await household.ref.collection('items').where('importId', '==', importId).limit(1).get();
  if (!restaurants.empty) return 'duplicate';

  const ref = household.ref.collection('recipes').doc(importId);
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref);
    const now = new Date().toISOString();
    if (existing.exists) {
      const { importStatus, importRequestedAt } = existing.data();
      const stale = importStatus === 'pending' && Date.now() - Date.parse(importRequestedAt) > STALE_IMPORT_MS;
      if (importStatus !== 'failed' && !stale) return 'duplicate';
      transaction.update(ref, { importStatus: 'pending', importRequestedAt: now });
      return 'saved';
    }
    transaction.create(ref, {
      title: '',
      description: '',
      ingredients: [],
      steps: [],
      tags: [],
      notes: '',
      sourceUrl: url,
      videoUrl: url,
      favorited: false,
      source: 'share-extension',
      createdBy: uid,
      createdAt: now,
      importStatus: 'pending',
      importRequestedAt: now,
    });
    return 'saved';
  });
}

// The household item for a shared restaurant. The app looks up the exact place (placeLookup:
// 'pending'), unless the post didn't say where it is, which the person has to fill in.
const restaurantItem = ({ name, address, latitude, longitude, ...details }) => ({
  ...details,
  title: name,
  category: 'restaurants',
  completed: false,
  addressHint: address,
  placeLookup: address || latitude !== undefined ? 'pending' : 'needs-address',
  ...(latitude === undefined ? {} : { location: { address, latitude, longitude } }),
});

// Used by the "paste a link" form, which shows the result before saving.
exports.extractRecipe = onCall(
  { timeoutSeconds: 180, memory: '512MiB', secrets: [OPENAI_SECRET] },
  async (request) => {
    requireUser(request);
    const url = requireUrl(request.data?.url);
    const { restaurants, recipe, reviewNotes, hasRecipe, rawText } = await importLink(url, aiOptions());
    if (restaurants) return { restaurants: restaurants.map(restaurantItem) };
    if (hasRecipe) return { recipe, reviewNotes };
    return {
      manualEntryRequired: true,
      rawCaption: rawText,
      suggestedTitle: recipe.title,
      sourceUrl: recipe.sourceUrl,
      videoUrl: recipe.videoUrl,
      sourceName: recipe.sourceName,
      thumbnail: recipe.thumbnail,
    };
  }
);

// Used by the app for links the share extension couldn't send itself.
exports.queueRecipe = onCall(async (request) => {
  const uid = requireUser(request);
  return { status: await queueImport(uid, requireUrl(request.data?.url)) };
});

// The share extension has no Firebase session, so it gets its own key that can only add recipes.
exports.createShareToken = onCall(async (request) => {
  const uid = requireUser(request);
  const token = crypto.randomBytes(32).toString('hex');
  await getFirestore().doc(`shareTokens/${sha256(token)}`).set({ uid, createdAt: new Date().toISOString() });
  return { token };
});

exports.revokeShareToken = onCall(async (request) => {
  const uid = requireUser(request);
  const ref = getFirestore().doc(`shareTokens/${sha256(String(request.data?.token))}`);
  if ((await ref.get()).get('uid') === uid) await ref.delete();
  return {};
});

// Called by the iOS share extension.
exports.shareRecipe = onRequest(async (request, response) => {
  if (request.method !== 'POST') return response.status(405).json({ error: 'method-not-allowed' });

  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.get('authorization') || '')?.[1];
  const uid = token && (await getFirestore().doc(`shareTokens/${sha256(token)}`).get()).get('uid');
  if (!uid) return response.status(401).json({ error: 'unauthenticated' });

  try {
    return response.json({ status: await queueImport(uid, requireUrl(request.body?.url)) });
  } catch (err) {
    if (err instanceof HttpsError) return response.status(err.httpErrorCode.status).json({ error: err.code });
    logger.error('shareRecipe failed', err);
    return response.status(500).json({ error: 'internal' });
  }
});

exports.processRecipeImport = onDocumentWritten(
  {
    document: 'households/{householdId}/recipes/{recipeId}',
    timeoutSeconds: 180,
    memory: '512MiB',
    secrets: [OPENAI_SECRET],
  },
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (after?.importStatus !== 'pending') return;
    if (before?.importStatus === 'pending' && before.importRequestedAt === after.importRequestedAt) return;

    let update;
    let restaurants = [];
    try {
      const url = requireUrl(after.sourceUrl);
      const result = await importLink(url, aiOptions());
      const { recipe, reviewNotes, hasRecipe } = result;
      restaurants = result.restaurants || [];
      update = { ...recipe, reviewNotes, importStatus: hasRecipe ? 'done' : 'failed' };
    } catch (err) {
      logger.error('Recipe import failed', err);
      update = {
        title: 'Shared recipe',
        reviewNotes: ['Something went wrong. Share the link again to retry'],
        importStatus: 'failed',
      };
    }

    const ref = event.data.after.ref;
    const items = ref.parent.parent.collection('items');
    await ref.firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(ref);
      // Deleted, edited or restarted in the meantime
      if (current.get('importStatus') !== 'pending' ||
          current.get('importRequestedAt') !== after.importRequestedAt) return;
      if (!restaurants.length) {
        transaction.update(ref, update);
        return;
      }

      const saved = (await transaction.get(items.where('category', '==', 'restaurants'))).docs;
      // The same place from another post is already on the list
      const isSaved = ({ title, addressHint }) => saved.some((item) =>
        item.get('title')?.toLowerCase() === title.toLowerCase() &&
        (item.get('addressHint') || '').toLowerCase() === addressHint.toLowerCase());
      restaurants.map(restaurantItem).filter((item) => !isSaved(item)).forEach((item, index) => {
        transaction.create(items.doc(), {
          ...item,
          importId: ref.id,
          createdBy: after.createdBy || '',
          createdAt: new Date().toISOString(),
          order: saved.length + index,
        });
      });
      transaction.delete(ref);
    });
  }
);
