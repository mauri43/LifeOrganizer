# Life Organizer

Expo (React Native) app with a Firebase backend: `App.js` and friends are the app, `functions/` is the recipe importer, `targets/` holds the iOS widget and share extension, and `modules/app-group/` passes data between them and the app.

## Run it

1. `npm install`
2. Copy `.env.example` to `.env` and fill it in.
3. The app uses native code that Expo Go doesn't include, so install a development build once: `eas build --profile development --platform ios`
4. `npm start`

`ios/` and `android/` are generated on every build. Don't edit or commit them.

## Ship it

- **App:** `eas build --profile production --platform ios`, then `eas submit --platform ios`. The variables in `.env.example` must also exist as EAS environment variables.
- **Database rules:** `firebase deploy --only firestore:rules`
- **Recipe importer:** `firebase functions:secrets:set OPENAI_API_KEY`, then `cd functions && npm install` and `firebase deploy --only functions`. To change the OpenAI model, set `OPENAI_MODEL` in `functions/.env`.

## Tests

- `cd functions && npm install && npm test`
- `cd tests/rules && npm install && npm test` (needs Java 21)
