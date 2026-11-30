import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

let inMemoryIdToken: string | null = null;

export function getInMemoryFirebaseToken(): string | null {
  return inMemoryIdToken;
}

export async function signInWithGoogle(): Promise<{ idToken: string; email: string; uid: string; name: string }> {
  const result = await signInWithPopup(auth, googleAuthProvider);
  const idToken = await result.user.getIdToken();
  inMemoryIdToken = idToken;
  return {
    idToken,
    email: result.user.email || '',
    uid: result.user.uid,
    name: result.user.displayName || ''
  };
}

export async function signOutFirebase(): Promise<void> {
  inMemoryIdToken = null;
  await auth.signOut();
}

declare global {
  interface Window {
    eHubFirebaseAuth?: {
      signInWithGoogle: typeof signInWithGoogle;
      getToken: typeof getInMemoryFirebaseToken;
      signOut: typeof signOutFirebase;
    };
  }
}

if (typeof window !== 'undefined') {
  window.eHubFirebaseAuth = {
    signInWithGoogle,
    getToken: getInMemoryFirebaseToken,
    signOut: signOutFirebase
  };
}
