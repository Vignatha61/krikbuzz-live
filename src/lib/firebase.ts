import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
} from 'firebase/auth';

const env = import.meta.env;

const apiKey =
  env.VITE_FIREBASE_API_KEY ||
  env.FIREBASE_API_KEY ||
  'AIzaSyPlaceholderKeyForBuild000000000';

const authDomain =
  env.VITE_FIREBASE_AUTH_DOMAIN ||
  env.FIREBASE_AUTH_DOMAIN ||
  'krikbuzz-live-34816.firebaseapp.com';

const projectId =
  env.VITE_FIREBASE_PROJECT_ID ||
  env.FIREBASE_PROJECT_ID ||
  'krikbuzz-live-34816';

const storageBucket =
  env.VITE_FIREBASE_STORAGE_BUCKET ||
  env.FIREBASE_STORAGE_BUCKET ||
  'krikbuzz-live-34816.firebasestorage.app';

const messagingSenderId =
  env.VITE_FIREBASE_MESSAGING_SENDER_ID ||
  env.FIREBASE_MESSAGING_SENDER_ID ||
  '000000000000';

const appId =
  env.VITE_FIREBASE_APP_ID ||
  env.FIREBASE_APP_ID ||
  '1:000000000000:web:0000000000000000000000';

const firebaseConfig = {
  apiKey,
  authDomain,
  projectId,
  storageBucket,
  messagingSenderId,
  appId,
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0]!;
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export function isFirebaseConfigured(): boolean {
  return Boolean(
    apiKey &&
      apiKey !== 'AIzaSyPlaceholderKeyForBuild000000000' &&
      apiKey.length > 10,
  );
}

export {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
};
