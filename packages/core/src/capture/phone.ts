import { pharmacyPrices, visitPharmacyForUrl } from "../pharmacy";
import { toCLP } from "../price";
import { parseListingUrl } from "../adapters";
import { extensionStoreForUrl, genericCapture, sanitizeCapture, type CapturedProduct, type ExtensionStore, type PriceCandidate } from "./index";

/*
 * Botón para el celular: un marcador que se toca en la página de una tienda o farmacia. Lee lo que ya está en pantalla
 * y abre la app con esos datos después de "#" (esa parte de la dirección no viaja al servidor). No lleva ninguna clave:
 * guardar o seguir lo confirma la persona en la app, con su sesión.
 */

const COLLECTOR = String.raw`(()=>{
const d=document,P=/^\$\s?\d{1,3}(?:\.\d{3})+$|^\$\s?\d{3,}$/,
T=e=>((e&&(e.innerText||e.textContent))||'').replace(/\s+/g,' ').trim(),
U=(e,n,f)=>{for(let i=0;e&&i<n;i++,e=e.parentElement){const r=f(e);if(r)return r}},
X=e=>U(e,3,p=>/^(DEL|S)$/.test(p.tagName)||getComputedStyle(p).textDecorationLine.includes('line-through'))?1:0,
L=e=>U(e.parentElement,3,p=>{const t=T(p);return t.length<=60&&t})||'',
H=e=>U(e,3,p=>/tarjeta|cmr|cencosud|cr[eé]dit|card|ripley|bci/i.test(String(p.className||'')+[...p.querySelectorAll('img')].map(i=>i.alt+' '+i.getAttribute('src')).join(' ')))?1:0,
C=b=>{const s=new Set,o=[],a=[...b.querySelectorAll('*')],k=n=>a.filter(e=>e.children.length<=n&&P.test((e.textContent||'').trim())&&e.getClientRects().length);
let l=k(0);if(!l.length)l=k(2);
for(const e of l){const r=[e.textContent.trim(),X(e),L(e),H(e)],q=r[0]+r[1]+r[3];if(o.length<12&&!s.has(q)){s.add(q);o.push(r)}}return o},
M=p=>{const m=d.querySelector('meta[property="'+p+'"]');return m?m.content:undefined},
B=(e,n,m)=>U(e,n,p=>{const t=p.innerText||'';return /\$\s?\d/.test(t)&&t.length<m&&p});
let j;for(const s of d.querySelectorAll('script[type="application/ld+json"]'))try{const v=JSON.parse(s.textContent),n=[v].flat().flatMap(x=>x&&x['@graph']||x).find(x=>x&&[x['@type']].flat().includes('Product'));if(n){const g={'@type':'Product'};for(const k of['name','brand','sku','gtin13','gtin','image','offers'])if(n[k]!=null)g[k]=n[k];if(JSON.stringify(g).length<8000)j=g;break}}catch(e){}
const h=d.querySelector('h1'),b=h&&B(h,8,6000),t=b?b.innerText:'',R=[],S=new Set;
if(/cruzverde|salcobrand|drsimi|novasalud/.test(location.hostname))for(const a of d.querySelectorAll('a[href]')){
if(R.length>29)break;const u=a.href.split(/[?#]/)[0];if(S.has(u)||!/[a-z0-9%]+(-[a-z0-9%.]+){2,}/i.test(a.pathname))continue;
const e=B(a,7,1500);if(!e)continue;const i=e.querySelector('img'),
n=[...[...e.querySelectorAll('[class*=name i]:not([class*=productBrandName]),[class*=title i],h2,h3,h4')].map(T),i&&i.alt,a.title,T(a)].find(x=>x&&x.length>5&&x.length<=150&&!x.includes('$'));
if(n){S.add(u);R.push([u,n,i&&i.src.startsWith('https')&&i.src.length<300?i.src:'',C(e),/agotado|sin stock/i.test(e.innerText)?1:0])}}
location.href='@APP@/leer#'+encodeURIComponent(JSON.stringify({v:1,u:location.href.split('#')[0],h:T(h).slice(0,300),j,t:M('og:title'),i:M('og:image'),c:b?C(b):[],
o:/agotado|sin stock|no disponible para compra/i.test(t)&&!/agregar al carr/i.test(t)?1:0,s:(t.match(/vendido por\s*:?\s*\n?\s*([^\n]{2,60})/i)||[])[1],r:R}))
})()`;

/** Dirección del marcador. Solo cambia la dirección de la app. */
export function phoneBookmark(appUrl: string): string {
  return `javascript:${encodeURIComponent(COLLECTOR.replace(/\n/g, "").replace("@APP@", new URL(appUrl).origin))}`;
}

export type PhoneReading =
  | { kind: "pharmacy"; id: string; name: string; results: CapturedProduct[] }
  | { kind: "product"; capture: CapturedProduct; storeName: string }
  /** Una página que no es ficha de una tienda conocida: se puede probar como sitio nuevo. */
  | { kind: "site"; url: string }
  | { kind: "empty"; name?: string };

const text = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function candidates(v: unknown): PriceCandidate[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).flatMap((x) => {
    const value = Array.isArray(x) && typeof x[0] === "string" ? toCLP(x[0]) : undefined;
    return value == null ? [] : [{ value, crossed: x[1] === 1, label: text(x[2], 60) ?? "", cardHint: x[3] === 1 }];
  });
}

/** Interpreta lo que mandó el marcador (viene de la dirección: no se confía en nada). `null` si no es un mensaje suyo. */
export function readPhonePage(hash: string): PhoneReading | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(decodeURIComponent(hash.replace(/^#/, "")));
  } catch {
    return null;
  }
  const url = text(o?.u, 1000);
  if (!o || o.v !== 1 || !url || !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return null;

  const page = (store: ExtensionStore) =>
    genericCapture(
      {
        url,
        h1: text(o.h),
        jsonLdProduct: o.j && typeof o.j === "object" && !Array.isArray(o.j) ? (o.j as Record<string, unknown>) : undefined,
        ogTitle: text(o.t),
        ogImage: text(o.i, 1000),
        candidates: candidates(o.c),
        outOfStockHint: o.o === 1,
        sellerText: text(o.s, 60),
      },
      store,
    );

  const pharmacy = visitPharmacyForUrl(url);
  if (pharmacy) {
    const listed = (Array.isArray(o.r) ? o.r : []).slice(0, 30).map((r) => {
      const row = Array.isArray(r) ? r : [];
      return sanitizeCapture({ url: row[0], title: row[1], imageUrl: row[2], ...pharmacyPrices(candidates(row[3])), stockStatus: row[4] === 1 ? "out_of_stock" : "in_stock" });
    });
    // La ficha de un remedio: su propio precio va primero.
    const own = pharmacy.productPath.test(new URL(url).pathname) ? page(pharmacy) : null;
    const main = own && sanitizeCapture({ ...own, priceNormal: undefined, priceOffer: undefined, priceCard: undefined, ...(candidates(o.c).length ? pharmacyPrices(candidates(o.c)) : own) });
    const seen = new Set<string>();
    const results = [main, ...listed].filter((c): c is CapturedProduct => !!c && visitPharmacyForUrl(c.url)?.id === pharmacy.id && !seen.has(c.url) && !!seen.add(c.url));
    return results.length ? { kind: "pharmacy", id: pharmacy.id, name: pharmacy.name, results } : { kind: "empty", name: pharmacy.name };
  }

  const parsed = parseListingUrl(url);
  if (!parsed.ok) return parsed.reason === "unsupported" ? { kind: "site", url } : { kind: "empty" };
  const store = extensionStoreForUrl(url) ?? { id: parsed.storeId, name: parsed.storeName, domain: new URL(url).hostname, productPath: /./, cardName: "tarjeta", ownSellers: /./ };
  const capture = sanitizeCapture(page(store));
  return capture ? { kind: "product", capture: { ...capture, url: parsed.url }, storeName: parsed.storeName } : { kind: "empty", name: parsed.storeName };
}
