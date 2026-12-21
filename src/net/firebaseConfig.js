import { initializeApp, getApps, getApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';

const firebaseConfig = {
  apiKey: 'AIzaSyA5Fz54gKb3GpQl06e355tpkwCVRRpPGKg',
  authDomain: 'hitster-party-8d788.firebaseapp.com',
  databaseURL: 'https://hitster-party-8d788-default-rtdb.firebaseio.com',
  projectId: 'hitster-party-8d788',
  storageBucket: 'hitster-party-8d788.firebasestorage.app',
  messagingSenderId: '846299916035',
  appId: '1:846299916035:web:1d09f6a69a1bf3055fab36',
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getDatabase(app);

// Firebase RTDB rejects `undefined` values — strip them safely before writing.
export function sanitizeForRtdb(obj) {
  return JSON.parse(JSON.stringify(obj));
}
