import { signOut } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import AppGroup from './modules/app-group';
import { auth, functions } from './firebase';

// AppGroup is null on Android, where there is no share extension.

const readShareAccount = async () => {
  const json = await AppGroup.getShareAccount();
  return json ? JSON.parse(json) : null;
};

/**
 * Give the share extension its own key, so it can save recipes without opening the app.
 */
const connectShareExtension = async (uid) => {
  if ((await readShareAccount())?.uid === uid) return;

  const { data } = await httpsCallable(functions, 'createShareToken')();
  if (auth.currentUser?.uid !== uid) return;

  const { projectId } = functions.app.options;
  await AppGroup.setShareAccount(
    JSON.stringify({
      uid,
      token: data.token,
      endpoint: `https://us-central1-${projectId}.cloudfunctions.net/shareRecipe`,
    })
  );
};

/**
 * Send links the share extension couldn't, for example because there was no signal.
 */
const sendQueuedRecipes = async () => {
  for (const url of await AppGroup.getQueuedUrls()) {
    try {
      await httpsCallable(functions, 'queueRecipe')({ url });
    } catch (error) {
      // Only drop links that can never work; keep the rest for next time
      if (error.code !== 'functions/invalid-argument') throw error;
    }
    await AppGroup.removeUrl(url);
  }
};

let running = false;

/**
 * Call when the app opens or returns to the foreground with a signed-in household member.
 */
export const syncShareExtension = async (uid) => {
  if (!AppGroup || running) return;
  running = true;
  try {
    await connectShareExtension(uid);
    await sendQueuedRecipes();
  } catch (error) {
    console.warn('Could not sync the share extension:', error);
  } finally {
    running = false;
  }
};

/**
 * Sign out and stop the share extension from saving to this account.
 */
export const signOutUser = async () => {
  if (AppGroup) {
    try {
      const account = await readShareAccount();
      await AppGroup.clearShareAccount();
      if (account) {
        await Promise.race([
          httpsCallable(functions, 'revokeShareToken')({ token: account.token }),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
    } catch (error) {
      console.warn('Could not disconnect the share extension:', error);
    }
  }
  await signOut(auth);
};
