// Looks up a listing by MLS number from the calling agent's own connected
// MLS (via the Spark API) and returns it mapped to this site's property
// fields, with photos already downloaded and re-hosted in our own Storage
// bucket (so the site never depends on Spark's CDN staying up).
//
// Multi-tenant descendant of the single-tenant version at
// C:\Users\scott\Scotts QR\supabase\functions\mls-lookup\index.ts. That
// version read one Spark token from a project-wide secret (SPARK_ACCESS_TOKEN)
// — this one looks up the CALLING AGENT's own token from `mls_credentials`
// (set via the admin's "Connect MLS" tab), since every beta agent brings
// their own free per-agent Spark access token. See PLANNING.md "RESOLVED:
// MLS credential model is per-agent, not shared."
//
// Requires one secret on this function (Project Settings -> Edge Functions ->
// Secrets): SUPABASE_SERVICE_ROLE_KEY is usually already available by default
// in Supabase Edge Functions; only add manually if missing.
//
// Only callable by a signed-in agent (verifies the caller's Supabase Auth
// session) — never public, and only ever touches that same agent's own
// mls_credentials row (enforced here in code, not just RLS, since this
// function runs with the service role and RLS doesn't apply to it).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// Spark hosts + the OIDC key (same secrets as the spark-oidc function; only
// needed for agents who connected with "Connect your Flexmls account").
const AUTH_BASE = (Deno.env.get('SPARK_AUTH_BASE') || 'https://sparkplatform.com').replace(/\/$/, '');
const API_BASE = (Deno.env.get('SPARK_API_BASE') || 'https://replication.sparkapi.com').replace(/\/$/, '');
const OIDC_CLIENT_ID = Deno.env.get('SPARK_OIDC_CLIENT_ID') || '';
const OIDC_CLIENT_SECRET = Deno.env.get('SPARK_OIDC_CLIENT_SECRET') || '';

// An OIDC agent's access token (they last 24h). Returns a still-valid one,
// refreshing it first when it's within 5 minutes of expiring (Spark rotates
// the refresh token on every refresh, so the new one is saved right away).
// Returns null when there's no usable connection — the agent must reconnect.
//
// Only ONE request may refresh at a time: the dashboard makes several calls
// at once (listing import + profile fill), and if two of them refreshed with
// the same refresh token, Spark treats the reuse as suspicious and cancels the
// whole connection ("The token you provided is invalid. A new authorization
// is required."). A request claims the refresh by bumping updated_at
// (conditional update); the others wait for the new token to appear.
async function getOidcAccessToken(admin: any, agentId: string): Promise<string | null> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data: row } = await admin
      .from('spark_oidc_tokens')
      .select('access_token, refresh_token, expires_at, updated_at')
      .eq('agent_id', agentId)
      .maybeSingle();
    if (!row) return null;
    const expiresMs = row.expires_at ? new Date(row.expires_at).getTime() : 0;
    if (expiresMs - Date.now() > 5 * 60 * 1000) return row.access_token;
    if (!row.refresh_token || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) return null;

    // Someone touched this row in the last 20 seconds and the token is still
    // old: another request is refreshing right now. Wait for it.
    const touchedMs = row.updated_at ? new Date(row.updated_at).getTime() : 0;
    if (Date.now() - touchedMs < 20 * 1000) { await new Promise(r => setTimeout(r, 1500)); continue; }

    const { data: claimed } = await admin
      .from('spark_oidc_tokens')
      .update({ updated_at: new Date().toISOString() })
      .eq('agent_id', agentId)
      .eq('updated_at', row.updated_at)
      .select('agent_id');
    if (!claimed || !claimed.length) { await new Promise(r => setTimeout(r, 1500)); continue; }
    return await refreshOidcToken(admin, agentId, row);
  }
  return null;
}

async function refreshOidcToken(admin: any, agentId: string, row: any): Promise<string | null> {

  const res = await fetch(`${AUTH_BASE}/openid/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: OIDC_CLIENT_ID,
      client_secret: OIDC_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: row.refresh_token,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.access_token) return null;
  await admin.from('spark_oidc_tokens').update({
    access_token: body.access_token,
    refresh_token: body.refresh_token || row.refresh_token,
    expires_at: new Date(Date.now() + (Number(body.expires_in) || 86400) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('agent_id', agentId);
  return body.access_token;
}

// Most active+pending listings one agent can plausibly have; more than this
// from the "list" action means the feed isn't limited to their own listings.
const MAX_LIVE_LISTINGS = 60;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Spark's wording when a connection has been cancelled/expired; replaced with
// a plain instruction the agent can act on.
const RECONNECT_MSG = 'Your Flexmls connection needs to be renewed. Go to the Connect MLS tab and click "Reconnect your Flexmls account".';
const SPARK_AUTH_PROBLEM = /token you provided is invalid|new authorization is required|invalid[_ ]token|token (has )?expired/i;

function json(body: any, status = 200) {
  if (body && typeof body.error === 'string' && SPARK_AUTH_PROBLEM.test(body.error)) {
    body = { ...body, error: RECONNECT_MSG, reconnect: true };
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function money(n: number | null | undefined): string {
  if (n == null) return '';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function mapStatus(standardStatus: string | null, mlsStatus: string | null): string {
  const s = (standardStatus || mlsStatus || '').toLowerCase();
  if (s.includes('pending') || s.includes('under contract')) return 'Pending';
  if (s.includes('closed') || s.includes('sold')) return 'Sold';
  return 'Active';
}

// A rental listing: any of the MLS's type/class fields mentions a lease or
// rental (Flexmls boards label these differently, e.g. "Residential Lease",
// "Rental", "For Lease").
function isLease(f: any): boolean {
  const s = ['PropertyType', 'PropertySubType', 'PropertyClass', 'PropertyTypeLabel', 'PropertySubTypeLabel']
    .map(k => (f?.[k] == null ? '' : String(f[k]))).join(' ').toLowerCase();
  return /\blease\b|\blease[ds]?\b|rental|for rent/.test(s);
}

function mapType(propertyType: string | null, propertySubType: string | null): string {
  const s = ((propertyType || '') + ' ' + (propertySubType || '')).toLowerCase();
  if (s.includes('land') || s.includes('farm') || s.includes('lot')) return 'land';
  if (s.includes('commercial') || s.includes('business')) return 'business';
  return 'residential';
}

// ---- Paragon "public link" import (e.g. Intermountain MLS) -----------------
// An agent pastes the public link their MLS gives them for their listings
// (https://<board>.paragonrels.com/paragonls/publink/view.mvc/?GUID=...). We
// read the listings on that link on the agent's behalf, ONLY when the agent
// asks, and ONLY for that one link: no scheduled fetching, no searching. The
// host is restricted to *.paragonrels.com (photos: kimg.paragon.ice.com) and
// the URLs we fetch are rebuilt from the link's GUID, so this can't be used to
// fetch arbitrary sites. The page text is turned into fields in the browser
// (see parseImlsSheet in app.html); this side only fetches and rehosts photos.
const PARAGON_HOST = /^[a-z0-9-]+\.paragonrels\.com$/i;
const PARAGON_PHOTO_HOST = 'kimg.paragon.ice.com';
const PARAGON_MAX_PHOTOS = 10;

function paragonLink(link: unknown): { origin: string; guid: string } | null {
  let u: URL;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !PARAGON_HOST.test(u.hostname)) return null;
  if (!/\/publink\//i.test(u.pathname)) return null;
  const guid = u.searchParams.get('GUID') || '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guid)) return null;
  return { origin: u.origin, guid };
}

async function paragonFetch(url: string): Promise<Response> {
  const r = await fetch(url, {
    redirect: 'manual',
    headers: { 'User-Agent': 'FlyerBox/1.0 (agent-requested import of their own listings)', Accept: '*/*' },
  });
  if (r.status >= 300 && r.status < 400) throw new Error('The MLS site redirected the request. Check that the link opens in your browser.');
  if (!r.ok) throw new Error(`The MLS site returned HTTP ${r.status}. Check that the link still works.`);
  return r;
}

function htmlDecode(s: string): string {
  return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n));
}

async function handleParagon(body: any, admin: any, agentId: string): Promise<Response> {
  const link = paragonLink(body.url);
  if (!link) {
    return json({ error: 'That doesn\'t look like an MLS public link. It should start with https:// and contain "publink" and a GUID.' }, 400);
  }
  const base = `${link.origin}/ParagonLS/publink/view.mvc`;

  // The list of listings on the link (with price, state and zip), and whose they are.
  if (body.action === 'paragon_ids') {
    const left = await (await paragonFetch(`${base}/LeftFrame?GUID=${link.guid}&Report=Yes&f=l`)).text();
    const listings: any[] = [];
    for (const m of left.matchAll(/<tr id="Row\d+"[^>]*data-subject="([^"]*)"[\s\S]*?MLS:\s*(\d{5,9})<\/a>[\s\S]*?Price:\s*([^<]*)</g)) {
      let subject: any = {};
      try { subject = JSON.parse(decodeURIComponent(m[1].replace(/\+/g, ' '))); } catch { /* ignore */ }
      listings.push({ mls: m[2], price: htmlDecode(m[3]).trim(), state: subject.state || '', zip: subject.zip || '' });
    }
    const label = (name: string) => {
      const mm = left.match(new RegExp(`aria-label="${name}">\\s*([^<]*?)\\s*<`, 'i'));
      return mm ? htmlDecode(mm[1]).trim() : '';
    };
    const layout = (left.match(/<option value="c(\d+)"/) || [])[1] || '100';
    return json({ agent: { name: label('Agent Name'), office: label('Office Name') }, listings: listings.slice(0, 100), layout });
  }

  // One listing: the positioned text of its full-detail sheet, plus its photos
  // downloaded and saved into this agent's own storage folder.
  if (body.action === 'paragon_listing') {
    const mls = String(body.mls || '').replace(/\D/g, '');
    if (!mls) return json({ error: 'Missing MLS number' }, 400);
    const layout = String(body.layout || '100').replace(/\D/g, '') || '100';
    const html = await (await paragonFetch(
      `${base}/Report?outputtype=HTML&GUID=${link.guid}&ListingID=${mls}:0&Report=Yes&view=29&layout_id=${layout}&screenWidth=1200`,
    )).text();

    const items: any[] = [];
    for (const m of html.matchAll(/<div[^>]*style="([^"]*)"[^>]*class="([^"]*)"[^>]*>([^<]*)<\/div>/g)) {
      const t = htmlDecode(m[3]).replace(/\s+/g, ' ').trim();
      const pos = m[1].match(/top:\s*(-?[\d.]+)px;\s*left:\s*(-?[\d.]+)px;\s*width:\s*([\d.]+)px/);
      if (t && pos) items.push({ t, top: +pos[1], left: +pos[2], w: +pos[3], cls: m[2].split(' ')[0] });
    }

    const photoUrls: string[] = [];
    for (const m of html.matchAll(/https:\/\/kimg\.paragon\.ice\.com\/ParagonImages\/[^"'\s<>,]+/g)) {
      if (!photoUrls.includes(m[0])) photoUrls.push(m[0]);
    }
    // body.photos === false: details only (used for the preview list), no downloading.
    const urls = body.photos === false ? [] : photoUrls.slice(0, PARAGON_MAX_PHOTOS);
    const saved: string[] = [];
    let failed = 0;
    for (let i = 0; i < urls.length; i++) {
      try {
        if (new URL(urls[i]).hostname !== PARAGON_PHOTO_HOST) { failed++; continue; }
        const img = await paragonFetch(urls[i]);
        const buf = new Uint8Array(await img.arrayBuffer());
        if (!buf.length || buf.length > 8 * 1024 * 1024) { failed++; continue; }
        const path = `${agentId}/imls-import/${mls}/${i}.jpg`;
        const { error: upErr } = await admin.storage.from('property-photos').upload(path, buf, { contentType: 'image/jpeg', upsert: true });
        if (upErr) { failed++; continue; }
        saved.push(admin.storage.from('property-photos').getPublicUrl(path).data.publicUrl);
      } catch { failed++; }
    }
    return json({ items, photos: saved, photo_total: photoUrls.length, photo_failed: failed });
  }
  return json({ error: 'Unknown action' }, 400);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'Not authenticated' }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) return json({ error: 'Not authenticated' }, 401);
    const agentId = userData.user.id;

    // Respect the account's status (pending/paused/suspended/canceled/archived
    // accounts can't use the dashboard). If the account-management tables
    // aren't set up yet this lookup simply finds nothing and lets it through.
    const { data: acct } = await admin
      .from('agents')
      .select('status_id, account_statuses(allows_access)')
      .eq('id', agentId)
      .maybeSingle();
    const allows = (acct as any)?.account_statuses?.allows_access;
    if (allows === false) return json({ error: 'Your account is not currently active' }, 403);

    // Public-link import (Paragon boards such as Intermountain MLS) needs no
    // Spark connection, so it's handled before the credentials check below.
    const reqBody = await req.json().catch(() => ({}));
    if (reqBody.action === 'paragon_ids' || reqBody.action === 'paragon_listing') {
      try { return await handleParagon(reqBody, admin, agentId); }
      catch (e) { return json({ error: String((e as Error)?.message || e) }, 502); }
    }

    // This agent's own Spark token, set via the admin's "Connect MLS" tab.
    const { data: creds, error: credsErr } = await admin
      .from('mls_credentials')
      .select('access_token, auth_type')
      .eq('agent_id', agentId)
      .maybeSingle();
    if (credsErr) return json({ error: 'Could not check your MLS connection' }, 500);
    if (!creds) return json({ error: 'Connect your MLS first (see the Connect MLS tab)' }, 400);

    let sparkToken: string | null = creds.access_token;
    if (creds.auth_type === 'oidc') {
      sparkToken = await getOidcAccessToken(admin, agentId);
      if (!sparkToken) {
        return json({ error: 'Your Flexmls connection has expired — please reconnect your MLS on the Connect MLS tab.' }, 400);
      }
    }

    const sparkHeaders = { Authorization: `Bearer ${sparkToken}`, Accept: 'application/json' };

    // ---- action "list": every listing this agent has in the MLS ----------
    // Used by the dashboard's automatic import (see syncMlsListings in
    // app.html). Returns only a short summary of each listing; the full
    // details + photos for the ones to import are then fetched one at a time
    // with the normal { mlsNumber } call below, so no single request has to
    // download dozens of photos.
    if (reqBody.action === 'list') {
      const select = 'ListingId,StandardStatus,MlsStatus,UnparsedFirstLineAddress,City,ListPrice,CurrentPrice,ModificationTimestamp';
      // One page of results, optionally filtered. Returns null on any failure so
      // callers can fall back instead of breaking the sync.
      const fetchPage = async (filter: string | null, limit: number): Promise<{ results: any[]; message?: string } | null> => {
        const f = filter ? `&_filter=${encodeURIComponent(filter)}` : '';
        try {
          const r = await fetch(
            `${API_BASE}/v1/my/listings?_limit=${limit}&_pagination=1&_orderby=-ModificationTimestamp&_select=${select}${f}`,
            { headers: sparkHeaders }
          );
          const b = await r.json().catch(() => ({}));
          if (!r.ok || !b?.D?.Success) return { results: [], message: b?.D?.Message || 'HTTP ' + r.status };
          return { results: b.D.Results || [] };
        } catch (_e) { return null; }
      };

      // Only live listings (Active / Pending): anything closed, expired,
      // canceled or withdrawn is not requested, so an agent with years of sold
      // listings never crowds the live ones out of the 500-row limit. Agents
      // mark their own listings Sold in FlyerBox.
      // If the MLS rejects the filter, fall back to the unfiltered request.
      const liveFilter = "StandardStatus Ne 'Closed' And StandardStatus Ne 'Expired' And StandardStatus Ne 'Canceled' And StandardStatus Ne 'Withdrawn'";
      let page = await fetchPage(liveFilter, 500);
      let results: any[] = [];
      let filtered = false;
      if (page && !page.message && page.results.length) {
        filtered = true;
        results = page.results;
      } else {
        page = await fetchPage(null, 500);
        if (!page || page.message) {
          return json({ error: `Couldn't list your MLS listings (${page?.message || 'network error'}).` }, 502);
        }
        results = page.results;
      }
      // Sold/closed listings are only used to mark existing ones Sold; anything
      // expired/withdrawn/canceled is "Inactive" and left alone.
      const bucketOf = (f: any): string => {
        const s = ((f?.StandardStatus || '') + ' ' + (f?.MlsStatus || '')).toLowerCase();
        if (/expired|withdrawn|cancel|delete|hold|incomplete|off market/.test(s)) return 'Inactive';
        return mapStatus(f?.StandardStatus, f?.MlsStatus);
      };
      const listings = results
        .map((r: any) => r?.StandardFields || {})
        .filter((f: any) => f.ListingId)
        .map((f: any) => ({
          mls: String(f.ListingId),
          bucket: bucketOf(f),
          addr: f.UnparsedFirstLineAddress || '',
          city: f.City || '',
          price: money(f.ListPrice ?? f.CurrentPrice),
          modified: f.ModificationTimestamp || '',
        }));
      // Safety valve: if this connection is somehow returning other agents'
      // listings too, stop instead of importing strangers' homes.
      const live = listings.filter((l: any) => l.bucket === 'Active' || l.bucket === 'Pending').length;
      if (live > MAX_LIVE_LISTINGS) {
        return json({ error: `Your MLS connection returned ${live} active listings, which is too many to all be yours, so nothing was imported.` }, 409);
      }
      return json({ listings, filtered });
    }

    // ---- action "profile": the agent's own MLS member profile -------------
    // Used by the dashboard to fill in EMPTY profile fields (name, brokerage,
    // phone, email, license, office address, Google/Facebook links, headshot,
    // logo). Everything is best effort: Spark's /my/account is the main source,
    // then their office record, then the list-agent fields on one of their own
    // listings. Images are only downloaded when the dashboard asks for them
    // (`want.headshot` / `want.logo`) and are re-hosted in our own Storage.
    if (reqBody.action === 'profile') {
      const getJson = async (url: string): Promise<any> => {
        try {
          const r = await fetch(url, { headers: sparkHeaders });
          const b = await r.json().catch(() => ({}));
          return r.ok && b?.D?.Success !== false ? b?.D?.Results?.[0] || null : null;
        } catch (_e) { return null; }
      };
      const acc = (await getJson(`${API_BASE}/v1/my/account`)) || {};
      const office = acc.OfficeId ? (await getJson(`${API_BASE}/v1/offices/${encodeURIComponent(acc.OfficeId)}`)) || {} : {};
      const lst = ((await getJson(`${API_BASE}/v1/my/listings?_limit=1&_orderby=-ModificationTimestamp`)) || {}).StandardFields || {};

      const arr = (v: any): any[] => Array.isArray(v) ? v : [];
      const str = (v: any): string => (v == null ? '' : String(v)).trim();
      const pick = (list: any[], typeRe: RegExp | null, valKey: string): string => {
        const items = list.filter(x => str(x?.[valKey]));
        const typed = typeRe ? items.find(x => typeRe.test(str(x.Type) + ' ' + str(x.Name))) : null;
        const chosen = typed || items.find(x => x.Primary) || items[0];
        return chosen ? str(chosen[valKey]) : '';
      };
      // Any field whose name mentions "license" (Spark's account fields vary by MLS).
      const findLicense = (o: any): string => {
        for (const [k, v] of Object.entries(o || {})) {
          if (/licen[cs]e/i.test(k) && v != null && typeof v !== 'object' && str(v) && !/expir|date|type|state$/i.test(k)) return str(v);
        }
        return '';
      };
      const digits = (s: string) => {
        const d = s.replace(/\D/g, '');
        return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
      };
      const isMasked = (s: string) => /\*{2,}|x{3,}/i.test(s);

      const phones = arr(acc.Phones).filter(p => !/fax/i.test(str(p.Type) + str(p.Name)));
      let phone = digits(pick(phones, /mobile|cell|direct/i, 'Number'));
      if (phone.length !== 10) phone = digits(str(lst.ListAgentPreferredPhone || lst.ListAgentCellPhone || lst.ListAgentDirectPhone || lst.ListAgentMobilePhone));
      if (phone.length !== 10) phone = '';

      let email = pick(arr(acc.Emails), null, 'Address');
      if (!email || isMasked(email)) email = str(lst.ListAgentEmail);
      if (isMasked(email) || !/@/.test(email)) email = '';

      const addrOf = (o: any): string => {
        const a = pick(arr(o?.Addresses), /office|work|business|mailing/i, 'Address');
        if (a) return a.replace(/\s*\n\s*/g, ', ');
        return '';
      };
      let address = addrOf(acc) || addrOf(office);
      if (!address && lst.ListOfficeAddress1) {
        address = [str(lst.ListOfficeAddress1), str(lst.ListOfficeCity), [str(lst.ListOfficeStateOrProvince), str(lst.ListOfficePostalCode)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      }

      const links = [...arr(acc.Websites), ...arr(acc.SocialMedia), ...arr(office.Websites)]
        .map(w => str(w?.Uri || w?.Url || w?.Address || w?.Value)).filter(u => /^https?:\/\//i.test(u));
      const facebook = links.find(u => /facebook\.com|fb\.me/i.test(u)) || '';
      const google = links.find(u => /g\.page|business\.google|google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|share\.google/i.test(u)) || '';

      const imgOf = (o: any, typeRe: RegExp): string => {
        const im = arr(o?.Images).find(i => typeRe.test(str(i?.Type) + ' ' + str(i?.Name)));
        return im ? str(im.Uri || im.UriLarge || im.Uri800 || im.Uri300) : '';
      };
      const headshotSrc = imgOf(acc, /photo|headshot|portrait|agent/i);
      const logoSrc = imgOf(acc, /logo/i) || imgOf(office, /logo/i);

      // Download + re-host an image under this agent's own folder.
      const want = reqBody.want || {};
      const problems: Record<string, string> = {};
      const rehost = async (src: string, kind: string): Promise<string> => {
        if (!src) { problems[kind] = 'no image in MLS profile'; return ''; }
        try {
          const r = await fetch(src);
          if (!r.ok) { problems[kind] = `download HTTP ${r.status}`; return ''; }
          let type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          // Some image hosts send a generic type; go by the file extension then.
          if (!type.startsWith('image/')) {
            if (/text\/html|json/.test(type)) { problems[kind] = `got ${type}, not an image`; return ''; }
            const m = src.toLowerCase().match(/\.(png|gif|webp|svg|jpe?g)(\?|$)/);
            type = m ? (m[1] === 'svg' ? 'image/svg+xml' : m[1].startsWith('jp') ? 'image/jpeg' : 'image/' + m[1]) : 'image/jpeg';
          }
          const ext = type.includes('png') ? 'png' : type.includes('gif') ? 'gif' : type.includes('webp') ? 'webp' : type.includes('svg') ? 'svg' : 'jpg';
          const path = `${agentId}/profile/mls-${kind}-${Date.now()}.${ext}`;
          const { error: upErr } = await admin.storage.from('property-photos')
            .upload(path, new Uint8Array(await r.arrayBuffer()), { contentType: type, upsert: true });
          if (upErr) { problems[kind] = `saving failed (${type}): ${upErr.message}`; return ''; }
          return admin.storage.from('property-photos').getPublicUrl(path).data.publicUrl;
        } catch (e) { problems[kind] = String((e as Error)?.message || e); return ''; }
      };

      const name = str(acc.Name) || [str(acc.FirstName), str(acc.LastName)].filter(Boolean).join(' ') || str(lst.ListAgentFullName);
      const profile = {
        display_name: name,
        // "Stratum Real Estate Group PLLC (Branch II)" -> "Stratum Real Estate Group".
        brokerage_name: str(acc.Office || acc.Company || office.Name || lst.ListOfficeName).replace(/\s*\([^)]*\bbranch\b[^)]*\)\s*$/i, '')
          .replace(/,?\s+(p\.?l\.?l\.?c|l\.?l\.?c|l\.?c|inc|corp|co|ltd)\.?$/i, ''),
        phone,
        email,
        license_number: findLicense(acc) || findLicense(office) || str(lst.ListAgentStateLicense),
        address_line: address,
        google_url: google,
        facebook_url: facebook,
        headshot_url: want.headshot ? await rehost(headshotSrc, 'headshot') : '',
        logo_url: want.logo ? await rehost(logoSrc, 'logo') : '',
      };
      // Field NAMES only (no values), to help adapt this to each MLS's data.
      const seen = {
        account: Object.keys(acc),
        office: Object.keys(office),
        hasHeadshot: !!headshotSrc,
        hasLogo: !!logoSrc,
        imageTypes: arr(acc.Images).map(i => str(i?.Type)),
        imageProblems: problems,
        linkCount: links.length,
      };
      return json({ profile, seen });
    }

    const { mlsNumber } = reqBody;
    if (!mlsNumber || typeof mlsNumber !== 'string') return json({ error: 'mlsNumber is required' }, 400);
    const cleanMls = mlsNumber.trim().replace(/'/g, '');

    // Try the number exactly as typed first, then — since MLS numbers with a
    // dash (e.g. "26-274631") are sometimes stored by Spark without it —
    // retry with non-alphanumerics stripped.
    async function trySparkFilter(idValue: string) {
      const filter = `ListingId Eq '${idValue}'`;
      const res = await fetch(
        `${API_BASE}/v1/listings?_filter=${encodeURIComponent(filter)}`,
        { headers: sparkHeaders }
      );
      const body = await res.json();
      return { res, body };
    }

    let attempt = await trySparkFilter(cleanMls);
    const strippedMls = cleanMls.replace(/[^a-zA-Z0-9]/g, '');
    if (attempt.body?.D?.Success && !attempt.body.D.Results?.length && strippedMls !== cleanMls) {
      attempt = await trySparkFilter(strippedMls);
    }
    const { res: listingRes, body: listingJson } = attempt;

    if (!listingRes.ok || !listingJson?.D?.Success) {
      return json({ error: listingJson?.D?.Message || 'Spark API request failed — check your MLS connection is still valid' }, 502);
    }
    const results: any[] = listingJson.D.Results || [];
    if (!results.length) {
      // Say how much of the MLS this connection can see at all, so "not found"
      // can be told apart from "this connection sees a tiny/test feed" or
      // "that listing isn't in the part of the feed this key can read".
      let seen = '';
      try {
        const countRes = await fetch(`${API_BASE}/v1/listings?_pagination=count`, { headers: sparkHeaders });
        const total = (await countRes.json())?.D?.Pagination?.TotalRows;
        if (typeof total === 'number') seen = ` This connection can see ${total.toLocaleString('en-US')} listing${total === 1 ? '' : 's'} in total.`;
        // A few examples (number, city, status) — shows which MLS/board this
        // connection is really reading and how its listing numbers look.
        const sampleRes = await fetch(
          `${API_BASE}/v1/listings?_limit=3&_select=ListingId,City,StateOrProvince,StandardStatus`,
          { headers: sparkHeaders }
        );
        const sample = ((await sampleRes.json())?.D?.Results || [])
          .map((r: any) => `${r?.StandardFields?.ListingId} (${[r?.StandardFields?.City, r?.StandardFields?.StateOrProvince].filter(Boolean).join(', ')}, ${r?.StandardFields?.StandardStatus})`)
          .join('; ');
        if (sample) seen += ` Examples it can see: ${sample}.`;
      } catch (_e) { /* just omit the extra detail */ }
      return json({ error: `No listing found for MLS #${cleanMls}.${seen}` }, 404);
    }
    // If more than one listing shares this number, prefer an Active one and
    // tell the agent so they can double-check it's the right property.
    const isActive = (r: any) => /^(active|coming)/i.test(r?.StandardFields?.StandardStatus || r?.StandardFields?.MlsStatus || '');
    const listing = results.find(isActive) || results[0];
    const f = listing.StandardFields || {};

    // Anything the agent should know about (things that didn't come through)
    // goes back as `notes` and is shown next to the Fetch button.
    const notes: string[] = [];
    if (results.length > 1) {
      notes.push(`${results.length} listings share this MLS number — pulled ${f.UnparsedFirstLineAddress || 'the first one'}. Check it's the right property.`);
    }

    // Photos: fetch the list, download each, re-upload into our own Storage
    // under this agent's own folder (matches the storage.objects RLS policy:
    // first path segment must equal the uploader's auth.uid()).
    let heroUrl: string | null = null;
    const galleryUrls: string[] = [];
    let photoCount = 0;
    let photoFailures = 0;
    let photoProblem = '';
    try {
      const photosRes = await fetch(
        `${API_BASE}/v1/listings/${listing.Id}/photos`,
        { headers: sparkHeaders }
      );
      const photosJson = await photosRes.json();
      let allPhotos: any[] = photosJson?.D?.Results || [];
      if (!photosRes.ok || photosJson?.D?.Success === false) {
        photoProblem = photosJson?.D?.Message || `Spark returned HTTP ${photosRes.status}`;
        // Fallback: some connections (e.g. a co-listing agent's) are refused
        // the photos endpoint but may get photos expanded on the listing
        // record itself. Try that before giving up.
        try {
          const altRes = await fetch(`${API_BASE}/v1/listings/${listing.Id}?_expand=Photos`, { headers: sparkHeaders });
          const altJson = await altRes.json().catch(() => ({}));
          const altPhotos = altJson?.D?.Results?.[0]?.StandardFields?.Photos;
          if (altRes.ok && altJson?.D?.Success !== false && Array.isArray(altPhotos) && altPhotos.length) {
            allPhotos = altPhotos;
            photoProblem = '';
          } else if (altJson?.D?.Message) {
            photoProblem += ` / second try: ${altJson.D.Message}`;
          }
        } catch (_e) { /* keep the first problem */ }
      }
      photoCount = allPhotos.length;
      const primary = allPhotos.find((p: any) => p.Primary);
      const rest = allPhotos.filter((p: any) => !p.Primary).slice(0, 10);
      const photos = primary ? [primary, ...rest] : allPhotos.slice(0, 11);
      for (const p of photos) {
        const srcUrl = p.Uri1600 || p.UriLarge || p.Uri1024 || p.Uri800;
        if (!srcUrl) { photoFailures++; continue; }
        try {
          const imgRes = await fetch(srcUrl);
          if (!imgRes.ok) { photoFailures++; if (!photoProblem) photoProblem = `photo download returned HTTP ${imgRes.status}`; continue; }
          const imgBuf = new Uint8Array(await imgRes.arrayBuffer());
          const path = `${agentId}/mls-import/${cleanMls}/${p.Id}.jpg`;
          const { error: upErr } = await admin.storage
            .from('property-photos')
            .upload(path, imgBuf, { contentType: 'image/jpeg', upsert: true });
          if (upErr) { photoFailures++; if (!photoProblem) photoProblem = `saving a photo failed: ${upErr.message}`; continue; }
          const { data: pub } = admin.storage.from('property-photos').getPublicUrl(path);
          if (p.Primary) heroUrl = pub.publicUrl;
          else galleryUrls.push(pub.publicUrl);
        } catch (e) { photoFailures++; if (!photoProblem) photoProblem = String((e as Error)?.message || e); }
      }
    } catch (e) { photoProblem = String((e as Error)?.message || e); }
    if (!heroUrl && galleryUrls.length) heroUrl = galleryUrls.shift()!;
    if (!heroUrl && !galleryUrls.length) {
      if (photoProblem) notes.push(`Photos could not be pulled (${photoProblem}).`);
      else if (photoCount === 0) notes.push('The MLS returned no photos for this listing — add them manually.');
    } else if (photoFailures) {
      notes.push(`${photoFailures} photo${photoFailures === 1 ? '' : 's'} could not be saved${photoProblem ? ` (${photoProblem})` : ''}.`);
    }

    // Virtual tour: the listing record's own tour fields first, then Spark's
    // virtual-tours list. Only a Matterport link fills the Matterport field.
    const tourUrls: string[] = [];
    for (const u of [f.VirtualTourURLUnbranded, f.VirtualTourURLBranded]) if (u) tourUrls.push(String(u));
    try {
      const toursRes = await fetch(
        `${API_BASE}/v1/listings/${listing.Id}/virtualtours`,
        { headers: sparkHeaders }
      );
      const toursJson = await toursRes.json();
      for (const t of toursJson?.D?.Results || []) if (t?.Uri) tourUrls.push(String(t.Uri));
    } catch (_e) { /* no tour list available - not fatal */ }
    const matterportUrl = tourUrls.find((u) => /matterport\.com/i.test(u)) || '';
    if (!matterportUrl && tourUrls.length) {
      notes.push(`The MLS lists a virtual tour (${tourUrls[0]}) but it isn't a Matterport link, so it wasn't filled in.`);
    }

    const rooms = Object.entries(f.RoomType || {})
      .filter(([, v]) => v === true)
      .map(([k]) => k);

    const facts: [string, string][] = [];
    if (f.MLSAreaMajor) facts.push(['MLS Area', f.MLSAreaMajor]);
    if (f.ParcelNumber) facts.push(['Parcel #', f.ParcelNumber]);
    if (f.ElementarySchool) facts.push(['Elementary School', f.ElementarySchool]);
    if (f.MiddleOrJuniorSchool) facts.push(['Middle School', f.MiddleOrJuniorSchool]);
    if (f.HighSchool) facts.push(['High School', f.HighSchool]);
    if (f.GarageSpaces) facts.push(['Garage Spaces', String(f.GarageSpaces)]);

    const remarks = (f.PublicRemarks || '').trim();
    const blurb = remarks.length > 160 ? remarks.slice(0, 157).replace(/\s+\S*$/, '') + '…' : remarks;

    const cityLine = [f.City, f.StateOrProvince].filter(Boolean).join(', ') + (f.PostalCode ? ' ' + f.PostalCode : '');

    return json({
      data: {
        addr: f.UnparsedFirstLineAddress || '',
        city: cityLine,
        price: money(f.ListPrice ?? f.CurrentPrice),
        status: mapStatus(f.StandardStatus, f.MlsStatus),
        type: mapType(f.PropertyType, f.PropertySubType),
        // "lease" for rentals (e.g. Property Type "Residential Lease"), else "sale".
        // Backup: a non-land listing priced under $20,000 can only be monthly
        // rent (some boards don't say "lease" in the type fields we read).
        listing_kind: (isLease(f) || (mapType(f.PropertyType, f.PropertySubType) !== 'land'
          && Number(f.ListPrice ?? f.CurrentPrice) > 0 && Number(f.ListPrice ?? f.CurrentPrice) < 20000)) ? 'lease' : 'sale',
        // What the MLS calls this listing's type (to tune rental detection).
        mls_type_text: ['PropertyType', 'PropertySubType', 'PropertyClass'].map(k => f[k]).filter(Boolean).join(' / '),
        mls: f.ListingId || cleanMls,
        beds: f.BedsTotal != null ? String(f.BedsTotal) : '',
        baths: f.BathroomsTotalDecimal != null ? String(f.BathroomsTotalDecimal) : '',
        sqft: f.BuildingAreaTotal ? Math.round(f.BuildingAreaTotal).toLocaleString('en-US') : '',
        lot: f.LotSizeAcres ? `${f.LotSizeAcres} ac` : '',
        subdivision: f.SubdivisionName || '',
        year_built: f.YearBuilt ? String(f.YearBuilt) : '',
        listed: (f.OnMarketDate || f.ListingContractDate || '').slice(0, 10),
        blurb,
        public_remarks: f.PublicRemarks || '',
        facts,
        rooms,
        lat: f.Latitude ?? null,
        lng: f.Longitude ?? null,
        hero_photo_url: heroUrl,
        gallery_photo_urls: galleryUrls,
        matterport_url: matterportUrl,
        notes,
      },
    });
  } catch (err) {
    return json({ error: String((err as Error)?.message || err) }, 500);
  }
});
