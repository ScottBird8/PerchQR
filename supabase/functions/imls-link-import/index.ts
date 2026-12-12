// Reads the listings on an agent's MLS "public link" (Paragon boards such as
// Intermountain MLS) for the dashboard's "Import from MLS link" button, and
// saves the listing photos into the agent's own storage folder.
//
// This is a separate function on purpose: it has no connection to the Flexmls /
// Spark lookup (mls-lookup), so deploying or changing it can't affect that.
// It does NOT use any MLS feed or credentials: it only opens the one public
// link the signed-in agent pasted, when they click Look up / Import.
//
// Only callable by a signed-in agent with an active account.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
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
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'Not authenticated' }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) return json({ error: 'Not authenticated' }, 401);
    const agentId = userData.user.id;

    // Same account-status rule as the other functions.
    const { data: acct } = await admin
      .from('agents')
      .select('status_id, account_statuses(allows_access)')
      .eq('id', agentId)
      .maybeSingle();
    if ((acct as any)?.account_statuses?.allows_access === false) {
      return json({ error: 'Your account is not currently active' }, 403);
    }

    const body = await req.json().catch(() => ({}));
    try { return await handleParagon(body, admin, agentId); }
    catch (e) { return json({ error: String((e as Error)?.message || e) }, 502); }
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
