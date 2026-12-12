// Reads the listings on an agent's MLS "public link" (Paragon boards such as
// Intermountain MLS, or UtahRealEstate.com's public listing / agent pages) for
// the dashboard's "Import from MLS link" button, and saves the listing photos
// into the agent's own storage folder.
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

// ---- UtahRealEstate.com public listing pages ----------------------------------
// Same idea as the Paragon links above: the agent pastes a link to THEIR listing
// (or to their public agent page, which lists their active listings), and this
// reads those public pages once, when they click. No sign-in, no searching, no
// scheduled fetching. Hosts are locked to utahrealestate.com / assets.utahrealestate.com.
const URE_HOST = /^(www\.)?utahrealestate\.com$/i;
const URE_PHOTO_HOST = 'assets.utahrealestate.com';
const URE_MAX_LISTINGS = 60;
const URE_MAX_PHOTOS = 10;

function ureParseLink(link: unknown): { kind: 'listing' | 'agent'; id: string } | null {
  let u: URL;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !URE_HOST.test(u.hostname)) return null;
  const agent = u.pathname.match(/\/agent\.listings\.report\.public\/agentid\/(\d{1,9})/);
  if (agent) return { kind: 'agent', id: agent[1] };
  // /2143648, /192-S-2050-W-Cedar-City-UT-84720/2143648, or a report link containing /listno/2143648/
  const one = u.pathname.match(/\/listno\/(\d{5,9})(?:\/|$)/) || u.pathname.match(/\/(\d{5,9})\/?$/);
  return one ? { kind: 'listing', id: one[1] } : null;
}

async function ureFetch(url: string): Promise<Response> {
  const r = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'FlyerBox/1.0 (agent-requested import of their own listings)', Accept: '*/*' },
  });
  if (!r.ok) throw new Error(`UtahRealEstate.com returned HTTP ${r.status}. Check that the link opens in your browser without signing in.`);
  return r;
}

function ureText(s: string): string {
  return htmlDecode(s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function ureListItems(html: string, id: string): string[] {
  const start = html.indexOf(`id="${id}"`);
  if (start < 0) return [];
  const next = html.indexOf('class="features___wrapper"', start + 10);
  const sec = html.slice(start, next > 0 ? next : start + 8000);
  return [...sec.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => ureText(m[1])).filter(Boolean);
}

function ureParseListing(html: string, mls: string): any {
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const price = ureText((title.split('|')[1] || ''));
  const pick = (re: RegExp) => ureText((html.match(re) || [])[1] || '');
  const street = pick(/"streetAddress"\s*:\s*"([^"]*)"/);
  const city = pick(/"addressLocality"\s*:\s*"([^"]*)"/);
  const zip = pick(/"postalCode"\s*:\s*"([^"]*)"/);
  const state = (title.match(/\s([A-Z]{2})\s+\d{5}/) || [])[1] || 'UT';

  const head: Record<string, string> = {};
  for (const m of html.matchAll(/<span class="facts-header">([^<]*)<\/span>\s*([^<]*)</g)) head[ureText(m[1])] = ureText(m[2]);

  const desc = ureText((html.match(/<div class="features-wrap">\s*<p>([\s\S]*?)<\/p>/) || [])[1] || '');

  const sizeItems = ureListItems(html, 'prop_size');
  const sqft = ((sizeItems.join(' | ').match(/Total:\s*([\d,]+)\s*sq/i)) || [])[1] || '';
  const lotRaw = (sizeItems.find((s) => /^Lot Size:/i.test(s)) || '').replace(/^Lot Size:\s*/i, '');
  const lot = /acre/i.test(lotRaw) ? lotRaw.replace(/\s*acres?/i, ' ac') : lotRaw;

  const floor = ureListItems(html, 'floor_dets');
  const beds = ((floor.join(' | ').match(/(\d+)\s+Total Bedrooms/i)) || [])[1] || '';
  let full = 0, half = 0;
  floor.forEach((t) => {
    const f = t.match(/(\d+)\s+Full/i), h = t.match(/(\d+)\s+Half/i);
    if (f) full += +f[1];
    if (h) half += +h[1];
  });
  const baths = full || half ? String(full + half * 0.5) : '';

  const facts: string[][] = [];
  if (head['Style']) facts.push(['Style', head['Style']]);
  if (head['Type']) facts.push(['Type', head['Type']]);
  const schools: Record<string, string> = {};
  for (const m of html.matchAll(/<span>(Elementary School|Middle School|High School|School District)<\/span>\s*<a[^>]*>([^<]*)<\/a>/g)) schools[m[1]] = ureText(m[2]);
  for (const k of ['Elementary School', 'Middle School', 'High School', 'School District']) if (schools[k]) facts.push([k, schools[k]]);
  const sections: Array<[string, string]> = [['int_feats', 'Interior'], ['ext_feats', 'Exterior'], ['other_feats', 'Other features'], ['incl', 'Included']];
  for (const [id, label] of sections) {
    const plain: string[] = [];
    for (const t of ureListItems(html, id)) {
      const m = t.match(/^([^:;]{2,30}):\s*(.+)$/);
      if (m) facts.push([m[1].trim(), m[2].trim()]);
      else if (!/:\s*$/.test(t)) plain.push(t.trim());
    }
    if (plain.length) facts.push([label, plain.join(', ')]);
  }

  const rooms: string[] = [];
  for (const m of html.matchAll(/data-type="([^"]*)"/g)) {
    const t = ureText(m[1]);
    if (t && !/^(Exterior|Other|Aerial|Hallway)$/i.test(t) && !rooms.includes(t)) rooms.push(t);
  }

  const photos: string[] = [];
  for (const m of html.matchAll(/https:\/\/assets\.utahrealestate\.com\/photos\/1024x768\/[^"'\s)]+\.jpg/g)) if (!photos.includes(m[0])) photos.push(m[0]);

  const status = /pend|contract/i.test(head['Status'] || '') ? 'Pending' : /sold|closed/i.test(head['Status'] || '') ? 'Sold' : 'Active';
  const kind = head['Type'] || '';
  const type = /land|lot|acre/i.test(kind) ? 'land' : /commercial|industrial|business/i.test(kind) ? 'business' : 'residential';

  return {
    listing: {
      mls: head['MLS#'] || mls, addr: street, city: [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      price, status, type, beds, baths, sqft, lot, year_built: head['Year Built'] || '',
      public_remarks: desc, facts, rooms,
    },
    agent: pick(/<div class="agent___overview___info">\s*<img[^>]*alt="([^"]*)"/),
    office: pick(/<h2>Listing Broker<\/h2>[\s\S]*?<strong>([^<]*)<\/strong>/),
    photos,
  };
}

async function handleUre(body: any, admin: any, agentId: string): Promise<Response> {
  const link = ureParseLink(body.url ?? (body.mls ? `https://www.utahrealestate.com/${String(body.mls).replace(/\D/g, '')}` : ''));
  if (!link) {
    return json({ error: 'That doesn\'t look like a UtahRealEstate.com listing link. Use the link to one listing (for example https://www.utahrealestate.com/2143648) or your public agent page.' }, 400);
  }

  // The listing numbers behind a link, and whose they are.
  if (body.action === 'ure_ids') {
    if (link.kind === 'listing') {
      const page = ureParseListing(await (await ureFetch(`https://www.utahrealestate.com/${link.id}`)).text(), link.id);
      return json({ agent: { name: page.agent, office: page.office }, listings: [{ mls: link.id, price: page.listing.price }] });
    }
    const html = await (await ureFetch(`https://www.utahrealestate.com/roster/agent.listings.report.public/agentid/${link.id}`)).text();
    const cut = html.search(/<h3>\s*Recent Sales/i);
    const area = cut > 0 ? html.slice(0, cut) : html;
    const mlsList: string[] = [];
    for (const m of area.matchAll(/href="https:\/\/www\.utahrealestate\.com\/[^"]*\/(\d{5,9})"/g)) if (!mlsList.includes(m[1])) mlsList.push(m[1]);
    const name = ureText((html.match(/<img id="agent-image-\d+"[^>]*alt="([^"]*)"/) || [])[1] || '');
    return json({ agent: { name, office: '' }, listings: mlsList.slice(0, URE_MAX_LISTINGS).map((mls) => ({ mls, price: '' })) });
  }

  // One listing: its details, and (unless photos === false) its photos saved to this agent's own folder.
  if (body.action === 'ure_listing') {
    const mls = link.kind === 'listing' ? link.id : String(body.mls || '').replace(/\D/g, '');
    if (!mls) return json({ error: 'Missing MLS number' }, 400);
    const page = ureParseListing(await (await ureFetch(`https://www.utahrealestate.com/${mls}`)).text(), mls);
    const urls = body.photos === false ? [] : page.photos.slice(0, URE_MAX_PHOTOS);
    const saved: string[] = [];
    let failed = 0;
    for (let i = 0; i < urls.length; i++) {
      try {
        if (new URL(urls[i]).hostname !== URE_PHOTO_HOST) { failed++; continue; }
        const buf = new Uint8Array(await (await ureFetch(urls[i])).arrayBuffer());
        if (!buf.length || buf.length > 8 * 1024 * 1024) { failed++; continue; }
        const path = `${agentId}/ure-import/${mls}/${i}.jpg`;
        const { error: upErr } = await admin.storage.from('property-photos').upload(path, buf, { contentType: 'image/jpeg', upsert: true });
        if (upErr) { failed++; continue; }
        saved.push(admin.storage.from('property-photos').getPublicUrl(path).data.publicUrl);
      } catch { failed++; }
    }
    return json({ listing: page.listing, agent: { name: page.agent, office: page.office }, photos: saved, photo_total: page.photos.length, photo_failed: failed });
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
    try {
      if (body.action === 'ure_ids' || body.action === 'ure_listing') return await handleUre(body, admin, agentId);
      return await handleParagon(body, admin, agentId);
    }
    catch (e) { return json({ error: String((e as Error)?.message || e) }, 502); }
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
