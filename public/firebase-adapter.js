// LuminaX – Firebase adapter.
// Gives the app the same small interface it uses inside Claude
// (window.claude.use("db" | "user" | "sample")), backed by
// Firebase Auth (Google sign-in), Cloud Firestore and a Cloud Function
// that talks to the Anthropic API.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, getDocs, getDocsFromCache, doc, getDoc, getDocFromCache, setDoc, deleteDoc, waitForPendingWrites } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-functions.js";

const OFFLINE_KEY = "petal-offline";
const resolveApi = window.__petalResolve;

const CFG_KEY = "lumina-fbcfg";

function nullApi() { return { use: async () => null }; }

// Keep a copy of the app on the phone so it opens with no signal.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/firebase-messaging-sw.js").catch(() => {}); });
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

async function loadConfig() {
  // Firebase Hosting serves your project's web config here automatically.
  // A copy is kept on the phone so the app still starts with no signal.
  let cfg = null;
  try {
    const r = await withTimeout(fetch("/__/firebase/init.json"), 6000);
    if (r.ok) { cfg = await r.json(); try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (_) {} }
  } catch (_) {}
  if (!cfg) { try { cfg = JSON.parse(localStorage.getItem(CFG_KEY) || "null"); } catch (_) {} }
  if (!cfg) throw new Error("Firebase config not found – deploy with Firebase Hosting.");
  // Use this site's own domain for the sign-in helper (Hosting serves /__/auth/handler),
  // which keeps Google sign-in working in browsers that block third-party storage.
  if (/\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) cfg.authDomain = location.hostname;
  return cfg;
}

/* ---------- sign-in screen ---------- */
function showGate(onGoogle, onOffline, errText) {
  let g = document.getElementById("petalGate");
  if (!g) {
    g = document.createElement("div");
    g.id = "petalGate";
    g.setAttribute("role", "dialog");
    g.setAttribute("aria-modal", "true");
    g.setAttribute("aria-labelledby", "gateTitle");
    g.innerHTML = `
      <style>
        #petalGate{position:fixed;inset:0;z-index:100;background:var(--bg,#FBF7FC);display:flex;align-items:center;justify-content:center;padding:24px}
        #petalGate .box{max-width:380px;width:100%;text-align:center}
        #petalGate h1{font-family:"Bricolage Grotesque",system-ui,sans-serif;font-size:2.6rem;color:var(--plum,#7B3FA0);margin:0}
        #petalGate p{color:var(--ink-2,#6E5A78);margin:8px 0 28px}
        #petalGate button{width:100%;border-radius:18px;padding:15px;font:600 1rem Figtree,system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px}
        #petalGate .g{background:#fff;color:#1f1f1f;border:1.5px solid #dadce0}
        #petalGate .o{background:none;border:0;color:var(--ink-2,#6E5A78);margin-top:10px}
        #petalGate .err{color:var(--rose,#D9416B);font-size:.9rem;min-height:1.2em;margin-top:12px}
        #petalGate small{display:block;color:var(--ink-2,#6E5A78);margin-top:22px;font-size:.8rem}
        #petalGate small a{color:var(--plum,#7B3FA0);font-weight:600}
      </style>
      <div class="box">
        <h1 id="gateTitle">LuminaX</h1>
        <p>Track your cycle, tests and pregnancy. Sign in to back up your logs and use the assistant.</p>
        <button class="g" id="gateGoogle"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Continue with Google</button>
        <button class="o" id="gateOffline">Use without an account</button>
        <div class="err" id="gateErr" aria-live="polite"></div>
        <small>Without an account, logs stay on this device and the assistant is turned off.</small>
        <small style="margin-top:14px"><a href="about.html">About &amp; pricing</a> · <a href="terms.html">Terms</a> · <a href="privacy.html">Privacy</a> · <a href="refund.html">Refunds</a></small>
      </div>`;
    document.body.appendChild(g);
  }
  g.querySelector("#gateGoogle").onclick = onGoogle;
  g.querySelector("#gateOffline").onclick = onOffline;
  g.querySelector("#gateErr").textContent = errText || "";
  g.style.display = "flex";
}
function hideGate() { const g = document.getElementById("petalGate"); if (g) g.remove(); }

/* ---------- capability shims ---------- */
// Works with or without signal: changes are saved in the phone's Firestore cache straight
// away and sent to the account automatically when the connection comes back, even if the
// app was closed in between. Reads fall back to the phone's copy when the signal is gone.
function makeDb(fs) {
  const meta = (m) => ({ fromCache: !!(m && m.fromCache), hasPendingWrites: !!(m && m.hasPendingWrites) });
  const snap = (d) => ({ id: d.id, exists: d.exists(), data: () => d.exists() ? d.data() : undefined, metadata: meta(d.metadata) });
  // Try the server (up to 8 s on a weak signal), otherwise use the copy on the phone.
  async function read(server, cache) {
    if (navigator.onLine === false) return cache();
    try { return await withTimeout(server(), 8000); }
    catch (e) { try { return await cache(); } catch (_) { throw e; } }
  }
  // Writes land in the phone's cache at once; the server confirmation can come much later.
  const queued = (p) => { p.catch((e) => console.warn("Sync failed", e)); return Promise.race([p, new Promise((r) => setTimeout(r, 1200))]); };
  return {
    collection(path) {
      return {
        path,
        doc(id) {
          const ref = doc(fs, path, id);
          return {
            id, path: path + "/" + id,
            get: async () => snap(await read(() => getDoc(ref), () => getDocFromCache(ref))),
            set: (data) => queued(setDoc(ref, data)),
            delete: () => queued(deleteDoc(ref)),
          };
        },
        async get() {
          const q = await read(() => getDocs(collection(fs, path)), () => getDocsFromCache(collection(fs, path)));
          const docs = q.docs.map((d) => ({ id: d.id, exists: true, data: () => d.data(), metadata: meta(d.metadata) }));
          return { docs, size: docs.length, empty: docs.length === 0, fromCache: !!(q.metadata && q.metadata.fromCache) };
        },
      };
    },
    doc(path) { const parts = path.split("/"); const id = parts.pop(); return this.collection(parts.join("/")).doc(id); },
    // Resolves once every change made on this phone has reached the account.
    flush: () => waitForPendingWrites(fs),
  };
}

function makeUser(u) {
  return {
    id: async () => u.uid,
    me: async () => ({ id: u.uid, name: u.displayName || "", email: u.email || null, isMe: true }),
    isOwner: async () => false, // everyone is a normal user; Premium comes from a trial or subscription
    canEdit: async () => true,
    can: async () => true,
    profiles: async (ids) => Object.fromEntries((ids || []).map((id) => [id, { id, name: id === u.uid ? (u.displayName || "") : "" }])),
  };
}

const blobToBase64 = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(b); });

function sampleError(e, text) {
  if (navigator.onLine === false) return { code: "upstream_error", message: "You’re offline. This needs an internet connection – try again when you have signal." };
  const c = (e && e.code) || "";
  const code = c.includes("unauthenticated") ? "session_expired"
    : c.includes("resource-exhausted") ? "rate_limited"
    : c.includes("invalid-argument") ? "invalid_request"
    : "upstream_error"; // server problems (API key, model, credit) – show the reason instead of hiding the assistant
  const err = { code, message: (e && e.message) || "Request failed" };
  if (text) err.text = text;
  return err;
}

function makeSample(functions) {
  const ask = httpsCallable(functions, "ask", { timeout: 150000 });
  async function call(input, opts = {}, wantJson = false) {
    if (opts.signal && opts.signal.aborted) throw { code: "cancelled", message: "Cancelled" };
    let messages = typeof input === "string" ? [{ role: "user", content: input }] : (Array.isArray(input) ? input.map((m) => ({ role: m.role, content: String(m.content) })) : null);
    if (!messages || !messages.length || messages[messages.length - 1].role !== "user") throw { code: "invalid_request", message: "Input must end with a user turn" };
    let images = [];
    if (opts.images) {
      const list = opts.images instanceof Blob ? [opts.images] : Array.from(opts.images);
      images = await Promise.all(list.slice(0, 4).map(async (b) => ({ type: b.type || "image/jpeg", data: await blobToBase64(b) })));
    }
    let res;
    try {
      res = await ask({ messages, images, tier: opts.modelTier || "default", maxTokens: wantJson ? 4096 : 2048 });
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw { code: "cancelled", message: "Cancelled" };
      throw sampleError(e);
    }
    if (opts.signal && opts.signal.aborted) throw { code: "cancelled", message: "Cancelled" };
    const text = (res.data && res.data.text) || "";
    if (!text) throw { code: "empty_completion", message: "No answer" };
    if (typeof opts.onText === "function") { try { opts.onText({ text, delta: text }); } catch (_) {} }
    return { text, truncated: res.data && res.data.stop === "max_tokens" };
  }
  const sample = (input, opts) => call(input, opts, false);
  sample.json = async (input, opts) => {
    const { text } = await call(input, opts, true);
    const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    const start = t.search(/[\[{]/);
    const end = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    try { return JSON.parse(start >= 0 && end > start ? t.slice(start, end + 1) : t); }
    catch (_) { throw { code: "invalid_json", message: "The answer wasn’t valid JSON", text }; }
  };
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 4, maxInputBytes: 20000000, mediaTypes: ["image/jpeg", "image/png", "image/webp"] } });
  return sample;
}

/* ---------- payments (Yoco on the website, Google Play in the app, via Cloud Functions) ---------- */
function makeBilling(functions) {
  // Website card payments go through Yoco (functions-yoco). Paystack stays only for managing old subscriptions.
  const checkout = httpsCallable(functions, "yocoCheckout");
  const yocoConfirm = httpsCallable(functions, "yocoConfirm", { timeout: 60000 });
  const manage = httpsCallable(functions, "manageSubscription");
  const testers = httpsCallable(functions, "testers");
  const transfer = httpsCallable(functions, "transferAccount", { timeout: 120000 });
  const delAcct = httpsCallable(functions, "deleteAccount", { timeout: 120000 });
  const playVerify = httpsCallable(functions, "playVerify");
  const pushRegister = httpsCallable(functions, "pushRegister");
  const pushSchedule = httpsCallable(functions, "pushSchedule");
  const shareSet = httpsCallable(functions, "shareSet");
  return {
    testers: async (action) => (await testers({ action })).data,
    transfer: async () => (await transfer({})).data,
    deleteAccount: async () => (await delAcct({})).data,
    playVerify: async (token, sku) => (await playVerify({ token, sku })).data,
    // Push notifications: ask for this phone's token and register it with the server.
    pushEnable: async () => {
      const m = await import("https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging.js");
      if (!(await m.isSupported())) throw { message: "Notifications aren’t supported on this browser." };
      const reg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
      const token = await m.getToken(m.getMessaging(functions.app), { serviceWorkerRegistration: reg });
      if (!token) throw { message: "Couldn’t get a notification token." };
      await pushRegister({ token });
      return true;
    },
    pushSchedule: async (items) => (await pushSchedule({ items })).data,
    shareSet: async (d) => (await shareSet(d)).data,
    checkout: async (plan, returnUrl) => (await checkout({ plan, returnUrl })).data,
    yocoConfirm: async () => (await yocoConfirm({})).data,
    manage: async () => (await manage({})).data,
  };
}

/* ---------- start ---------- */
(async function start() {
  let app, auth;
  try {
    app = initializeApp(await loadConfig());
    auth = getAuth(app);
  } catch (e) {
    console.error(e);
    resolveApi(nullApi());
    return;
  }
  let fs;
  try { fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
  catch (e) { console.warn("Offline storage unavailable", e); fs = getFirestore(app); }
  const functions = getFunctions(app);
  window.__petalFirebase = true;
  window.__petalSignOut = async () => {
    await signOut(auth);
    try { localStorage.removeItem("petal-v1"); localStorage.removeItem("petal-chat-v1"); localStorage.removeItem(OFFLINE_KEY); } catch (_) {}
    location.reload();
  };
  window.__petalDeleteAccount = async () => {
    const r = await makeBilling(functions).deleteAccount();
    try { await signOut(auth); } catch (_) {}
    try { localStorage.clear(); } catch (_) {}
    return r;
  };
  window.__petalSignIn = () => { try { localStorage.removeItem(OFFLINE_KEY); } catch (_) {} location.reload(); };

  if (navigator.onLine !== false) { try { await withTimeout(getRedirectResult(auth), 5000); } catch (e) { console.warn(e); } }

  let settled = false;
  const finish = (api) => { if (settled) return; settled = true; hideGate(); resolveApi(api); };

  onAuthStateChanged(auth, (user) => {
    if (user) {
      finish({ use: async (name) => name === "db" ? makeDb(fs) : name === "user" ? makeUser(user) : name === "sample" ? makeSample(functions) : name === "billing" ? makeBilling(functions) : null });
      return;
    }
    let offline = false;
    try { offline = localStorage.getItem(OFFLINE_KEY) === "1"; } catch (_) {}
    if (offline) { finish(nullApi()); return; }
    const google = async () => {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      try { await signInWithPopup(auth, provider); }
      catch (e) {
        if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) { await signInWithRedirect(auth, provider); return; }
        if (e && e.code === "auth/popup-closed-by-user") return;
        showGate(google, offlineFn, "Sign-in didn’t work. Please try again.");
      }
    };
    const offlineFn = () => { try { localStorage.setItem(OFFLINE_KEY, "1"); } catch (_) {} finish(nullApi()); };
    showGate(google, offlineFn);
  });
})();
