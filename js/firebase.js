// Firebase connection. All reads and writes go through this file.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager,
  collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, getDocFromCache, getDoc,
  getDocsFromServer, getDocFromServer, query, where,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyB2-QjBl4nZq9Xtpv8L8POe_JVgDs05rHY",
  authDomain: "pg-stat-tracker.firebaseapp.com",
  projectId: "pg-stat-tracker",
  storageBucket: "pg-stat-tracker.firebasestorage.app",
  messagingSenderId: "309428897948",
  appId: "1:309428897948:web:3831857e8664cf25dac559",
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Saves everything on the phone first, then syncs when there's a signal.
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }),
});

export { onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail };

// Writes are not awaited on purpose: they finish on the phone instantly and
// sync later. Errors are passed to onError so the screen can show them.
let onError = () => {};
export const setErrorHandler = (fn) => { onError = fn; };
const fire = (promise) => { promise.catch((e) => onError(e)); };

export const newId = (col) => doc(collection(db, col)).id;
export const put = (col, id, data) => fire(setDoc(doc(db, col, id), data));
export const merge = (col, id, data) => fire(setDoc(doc(db, col, id), data, { merge: true }));
export const patch = (col, id, data) => fire(updateDoc(doc(db, col, id), data));
export const remove = (col, id) => fire(deleteDoc(doc(db, col, id)));

export function putMany(col, rows) {
  const b = writeBatch(db);
  rows.forEach(([id, data]) => b.set(doc(db, col, id), data));
  fire(b.commit());
}

// Listen to a whole collection. cb(rows, hasPendingWrites, fromCache)
export function watch(col, cb) {
  return onSnapshot(collection(db, col), { includeMetadataChanges: true }, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })), snap.metadata.hasPendingWrites, snap.metadata.fromCache);
  }, (e) => onError(e));
}

export async function readOnce(col, id) {
  const ref = doc(db, col, id);
  try { const s = await getDoc(ref); return s.exists() ? s.data() : null; }
  catch { try { const s = await getDocFromCache(ref); return s.exists() ? s.data() : null; } catch { return null; } }
}

// Delete many documents (batches of up to 400).
export function removeMany(col, ids) {
  for (let i = 0; i < ids.length; i += 400) {
    const b = writeBatch(db);
    ids.slice(i, i + 400).forEach((id) => b.delete(doc(db, col, id)));
    fire(b.commit());
  }
}

// Asks the database itself (not the phone's saved copy) which games and plays it has.
// Throws if there's no internet.
export async function serverCheck(gameIds) {
  const games = [], plays = [];
  for (const id of gameIds) { const g = await getDocFromServer(doc(db, "games", id)); if (g.exists()) games.push(id); }
  for (let i = 0; i < gameIds.length; i += 10) {
    const snap = await getDocsFromServer(query(collection(db, "plays"), where("gameId", "in", gameIds.slice(i, i + 10))));
    snap.docs.forEach((d) => plays.push(d.id));
  }
  return { games, plays };
}

// Ask the browser not to clear the app's saved data when storage runs low
// (protects stats that haven't synced yet). Android Chrome honors this for installed apps.
export async function protectStorage() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch {}
}

// Read one document (from the database, or this phone's saved copy when offline).
// Returns the data, null if it doesn't exist, or undefined if it can't be read.
export async function fetchDoc(col, id) {
  try { const d = await getDoc(doc(db, col, id)); return d.exists() ? d.data() : null; }
  catch { try { const d = await getDocFromCache(doc(db, col, id)); return d.exists() ? d.data() : null; } catch { return undefined; } }
}
