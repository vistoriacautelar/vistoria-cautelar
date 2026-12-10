// ============================================================================
// Vistoria Cautelar - Service Worker
// ============================================================================
// OBJETIVO (dez/2026): o app tem que ABRIR SEM SINAL, na hora, mesmo depois que o
// Chrome do Android fecha a aba por falta de memória e recarrega a página.
//
// 1) Páginas do app (index.html, manifest): rede com tempo-limite de 3 s.
//    - Com internet boa: pega a versão nova (atualizações continuam chegando).
//    - Sem sinal ou sinal fraco: em até 3 s abre a cópia guardada — nunca fica
//      em tela branca esperando uma rede que não responde.
// 2) Bibliotecas externas (Firebase, jsPDF, JSZip, XLSX, QR, docx): guardadas
//    no aparelho na instalação e servidas do cache (cache-first). São URLs com
//    versão fixa, então nunca mudam. Antes elas NÃO eram guardadas pelo app:
//    se o Chrome descartasse o cache dele, o app não abria offline.
//
// VERSIONAMENTO: incremente CACHE_VERSION a cada mudança no index.html.
// ============================================================================

const CACHE_VERSION = "v20261210-3";
const CACHE_NAME = "vistoria-cautelar-" + CACHE_VERSION;
// Cache das bibliotecas: separado e SEM versão do app — não é apagado a cada deploy.
const LIBS_CACHE = "vc-libs-v1";
const NAV_TIMEOUT_MS = 3000;

const SHELL_FILES = ["./", "./index.html", "./manifest.json"];

const LIBS = [
  "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js",
  "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js",
  "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js",
  "https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js",
  "https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.js"
];

function ehLib(url) {
  return (
    (url.hostname === "www.gstatic.com" && url.pathname.indexOf("/firebasejs/") === 0) ||
    url.hostname === "cdnjs.cloudflare.com" ||
    url.hostname === "cdn.jsdelivr.net"
  );
}

// === INSTALAÇÃO ===
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const c = await caches.open(CACHE_NAME);
        await c.addAll(SHELL_FILES);
      } catch (err) {
        console.warn("[SW] shell:", err);
      }
      // Bibliotecas: uma a uma (uma falha não impede as outras).
      try {
        const lc = await caches.open(LIBS_CACHE);
        await Promise.all(
          LIBS.map(async (u) => {
            try {
              if (await lc.match(u)) return;
              const r = await fetch(u, { mode: "cors", credentials: "omit" });
              if (r && r.ok) await lc.put(u, r);
            } catch (e) {
              console.warn("[SW] lib não guardada:", u, e);
            }
          })
        );
      } catch (err) {
        console.warn("[SW] libs:", err);
      }
      await self.skipWaiting();
    })()
  );
});

// === ATIVAÇÃO === apaga só caches antigos do app (o de bibliotecas fica)
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("vistoria-cautelar-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Rede com tempo-limite; se estourar ou falhar, usa o cache. A resposta da rede,
// se chegar depois, ainda atualiza o cache para a próxima abertura.
function redeComTempoLimite(req) {
  return new Promise((resolve) => {
    let resolvido = false;
    const usarCache = () =>
      caches.match(req).then((c) => c || (req.mode === "navigate" ? caches.match("./index.html") : null));
    const timer = setTimeout(async () => {
      const c = await usarCache();
      if (c && !resolvido) {
        resolvido = true;
        resolve(c);
      }
    }, NAV_TIMEOUT_MS);
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok) {
          const copia = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copia)).catch(() => {});
        }
        if (!resolvido) {
          resolvido = true;
          clearTimeout(timer);
          resolve(resp);
        }
      })
      .catch(async () => {
        if (resolvido) return;
        const c = await usarCache();
        resolvido = true;
        clearTimeout(timer);
        resolve(c || new Response("Offline e sem cache disponível", { status: 503, statusText: "Offline" }));
      });
  });
}

// === FETCH ===
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Bibliotecas externas: cache-first
  if (ehLib(url)) {
    event.respondWith(
      caches.open(LIBS_CACHE).then(async (lc) => {
        const hit = await lc.match(req.url);
        if (hit) return hit;
        try {
          const r = await fetch(req);
          if (r && (r.ok || r.type === "opaque")) lc.put(req.url, r.clone()).catch(() => {});
          return r;
        } catch (e) {
          return new Response("", { status: 503, statusText: "Offline" });
        }
      })
    );
    return;
  }

  // Outras origens (Firebase API, mapas, Google, Nominatim...): o navegador/SDK cuida
  if (url.origin !== self.location.origin) return;

  // Arquivos do próprio app
  event.respondWith(redeComTempoLimite(req));
});

// === MENSAGEM: forçar atualização imediata vinda do app ===
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
