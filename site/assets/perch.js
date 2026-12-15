// Shared markup + behavior reused across every FlyerBox page. This is the
// multi-tenant descendant of the single-tenant "Stratum" helper object from
// C:\Users\scott\Scotts QR\site\assets\site.js — same UI behaviors (video
// state machines, gallery, Matterport toggle), but every piece of agent
// identity (name, phone, brokerage, branding) is now a parameter instead of
// a hardcoded constant, since one deploy serves every agent.
//
// IMPORTANT: every link and asset path in this file and every page that uses
// it must be ABSOLUTE ("/assets/...", "/" + agent.slug + "/listing?id=...").
// Pages are reached via Netlify rewrites that change which file is served
// without changing the browser's URL bar (e.g. /scott-bird/listing still
// serves listing.html), so a relative path resolves against whatever path
// segment depth the visitor is actually on, not the file's real location.
const Perch = (function () {
  const TYPE_LABEL = { residential: 'Residential', land: 'Land', business: 'Business Opportunity' };

  // Rentals: properties.listing_kind = 'lease' (default 'sale'). A rental's
  // price is monthly rent, and a rental marked Sold reads "Rented".
  function isRental(p) { return !!p && p.listing_kind === 'lease'; }
  function priceLabel(p) {
    const price = String((p && p.price) || '');
    return isRental(p) && price && !/\/|\bmo\b|month/i.test(price) ? price + '/mo' : price;
  }
  function statusLabel(p) { return isRental(p) && p.status === 'Sold' ? 'Rented' : ((p && p.status) || ''); }

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // agent.phone is stored as digits only ("4355907106"); this is purely for
  // display — tel:/sms: hrefs use the raw digit string directly.
  function formatPhone(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (d.length !== 10) return digits || '';
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }

  const GOOGLE_SVG = `<svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
<path fill="#4285F4" d="M17.64 9.2045c0-.6381-.0573-1.2518-.1636-1.8409H9v3.4814h4.8436c-.2086 1.125-.8427 2.0782-1.7959 2.7164v2.2581h2.9087c1.7018-1.5668 2.6836-3.8741 2.6836-6.615z"/>
<path fill="#34A853" d="M9 18c2.43 0 4.4673-.8055 5.9564-2.1805l-2.9087-2.2581c-.8059.54-1.8368.859-3.0477.859-2.3441 0-4.3282-1.5831-5.0359-3.7104H.9573v2.3318C2.4382 15.9832 5.4818 18 9 18z"/>
<path fill="#FBBC05" d="M3.9641 10.71c-.18-.54-.2822-1.1168-.2822-1.71s.1022-1.17.2822-1.71V4.9582H.9573C.3477 6.1732 0 7.5477 0 9s.3477 2.8268.9573 4.0418L3.9641 10.71z"/>
<path fill="#EA4335" d="M9 3.5795c1.3214 0 2.5077.4541 3.4405 1.346l2.5813-2.5814C13.4632.8918 11.4259 0 9 0 5.4818 0 2.4382 2.0168.9573 4.9582L3.9641 7.29C4.6718 5.1627 6.6559 3.5795 9 3.5795z"/>
</svg>`;

  const FACEBOOK_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<path fill="#1877F2" d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>
</svg>`;

  const INSTAGRAM_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#C13584" stroke-width="2" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.3" cy="6.7" r="1.2" fill="#C13584" stroke="none"/></svg>`;
  const YOUTUBE_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="5" width="22" height="14" rx="4" fill="#FF0000"/><path fill="#fff" d="M10 8.8v6.4l5.4-3.2z"/></svg>`;
  const TIKTOK_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#111" stroke-width="2.6" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg"><path d="M13.5 3v12.5a4 4 0 1 1-4-4"/><path d="M13.5 3c.5 3 2.5 4.8 5.5 5"/></svg>`;

  // agent: { slug, display_name, brokerage_name, phone, email, logo_url,
  //          headshot_url, license_number, address_line, google_url, facebook_url,
  //          instagram_url, youtube_url, tiktok_url }
  function renderHeader(agent) {
    const home = `/${agent.slug}`;
    const logo = agent.logo_url
      ? `<img class="logo" src="${esc(agent.logo_url)}" alt="${esc(agent.display_name)}">`
      : '';
    return `<header class="site-header">
  <div class="header-inner">
    <div class="header-left">
      <button class="hamburger-btn" id="hamburgerBtn" type="button" aria-label="Menu" aria-expanded="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
      </button>
      <a href="${home}" class="brand">
        ${logo}
        <div class="brand-text">
          <span class="agent-name">${esc(agent.display_name)}</span>
          ${agent.brokerage_name ? `<span class="agent-tag">${esc(agent.brokerage_name)}</span>` : ''}
        </div>
      </a>
      <div class="hamburger-dropdown" id="hamburgerDropdown">
        <a href="${home}">Home</a>
        <a href="${home}#contact">Contact</a>
      </div>
    </div>
    <nav class="site-nav">
      <a class="nav-link" href="${home}#listings">Listings</a>
      <a class="nav-link" href="${home}#contact">Contact</a>
      ${agent.phone ? `<a class="nav-cta" href="tel:${esc(agent.phone)}">${esc(formatPhone(agent.phone))}</a>` : ''}
    </nav>
  </div>
</header>`;
  }

  function wireHeader() {
    const btn = document.getElementById('hamburgerBtn');
    const menu = document.getElementById('hamburgerDropdown');
    if (!btn || !menu) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!menu.contains(e.target) && e.target !== btn) {
        menu.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { menu.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
    });
  }

  function renderFooter(agent) {
    // The site and its contents belong to FlyerBox (the agent supplies the
    // information), so the copyright line names FlyerBox, not the brokerage.
    // The brokerage name still appears in the page header and contact section.
    return `<footer class="site-footer">
  <span>&copy; ${new Date().getFullYear()} FlyerBox. Information deemed reliable but not guaranteed.</span>
</footer>`;
  }

  function renderContact(agent) {
    const socialButtons = [];
    if (agent.google_url) socialButtons.push(`<a class="social-btn" href="${esc(agent.google_url)}" target="_blank" rel="noopener" aria-label="Connect with Google">${GOOGLE_SVG}<span>Connect with Google</span></a>`);
    if (agent.facebook_url) socialButtons.push(`<a class="social-btn" href="${esc(agent.facebook_url)}" target="_blank" rel="noopener" aria-label="Connect with Facebook">${FACEBOOK_SVG}<span>Connect with Facebook</span></a>`);
    for (const [url, name, icon] of [[agent.instagram_url, 'Instagram', INSTAGRAM_SVG], [agent.youtube_url, 'YouTube', YOUTUBE_SVG], [agent.tiktok_url, 'TikTok', TIKTOK_SVG]]) {
      if (/^https?:\/\//i.test(url || '')) socialButtons.push(`<a class="social-btn" href="${esc(url)}" target="_blank" rel="noopener" aria-label="Connect with ${name}">${icon}<span>Connect with ${name}</span></a>`);
    }

    const headshot = agent.headshot_url
      ? `<img src="${esc(agent.headshot_url)}" alt="${esc(agent.display_name)}">`
      : '';

    return `<section class="contact-section" id="contact">
    <div class="contact-copy">
      <h2>Let's talk about Real Estate!</h2>
      <p>Whatever the property, whatever the goal, I'll bring the experience, insight, and numbers you need to make a confident decision&mdash;on your terms.</p>
      <div class="hero-actions">
        ${agent.phone ? `<a href="tel:${esc(agent.phone)}" class="btn btn-primary">Call ${esc(formatPhone(agent.phone))}</a>` : ''}
        ${agent.phone ? `<a href="sms:${esc(agent.phone)}" class="btn btn-ghost">Text ${esc(agent.display_name.split(' ')[0])}</a>` : ''}
        ${agent.email ? `<a href="mailto:${esc(agent.email)}" class="btn btn-ghost">Email ${esc(agent.display_name.split(' ')[0])}</a>` : ''}
      </div>
    </div>
    <div class="contact-card">
      ${headshot}
      <div>
        <h3>${esc(agent.display_name)}</h3>
        ${agent.license_number ? `<div class="contact-line">License #${esc(agent.license_number)}</div>` : ''}
        ${agent.brokerage_name ? `<div class="role">${esc(agent.brokerage_name)}</div>` : ''}
        ${agent.address_line ? `<div class="contact-line">${esc(agent.address_line)}</div>` : ''}
        ${agent.phone ? `<div class="contact-line"><a href="tel:${esc(agent.phone)}">${esc(formatPhone(agent.phone))}</a></div>` : ''}
        ${agent.email ? `<div class="contact-line"><a href="mailto:${esc(agent.email)}">${esc(agent.email)}</a></div>` : ''}
        ${socialButtons.length ? `<div class="social-row">${socialButtons.join('')}</div>` : ''}
      </div>
    </div>
  </section>`;
  }

  // Homepage welcome video: click-to-play. Only called when there is actually
  // a video to show. By default it shrinks to a fixed top-right box 5s after
  // starting, or immediately on click-to-skip/pause. With { keepSize: true }
  // (now used by the flyerbox.net landing page AND every agent's homepage) it
  // never shrinks: clicking just plays / pauses it in place, and pausing
  // then clicking again continues from where it stopped.
  function initHomeVideo(opts = {}) {
    const wrap = document.getElementById('heroVideoWrap');
    const video = document.getElementById('welcomeVideo');
    const overlay = document.getElementById('playOverlay');
    if (!wrap || !video) return;
    let minimizeTimer = null;

    // Shape the box to the video that was actually uploaded (landscape,
    // portrait or square) so it is never cropped. See ".hero-video-wrap" in
    // styles.css. Hidden until the shape is known; the timeout is a safety net
    // so it can never stay hidden if the metadata is slow or fails to load.
    function fitToVideo() {
      if (video.videoWidth && video.videoHeight) {
        const ratio = video.videoWidth / video.videoHeight;
        wrap.style.aspectRatio = String(ratio);
        const landscape = ratio > 1.1;
        wrap.classList.toggle('landscape', landscape);
        const grid = wrap.closest('.hero, .landing-hero-grid');
        if (grid) grid.classList.toggle('video-landscape', landscape);
      }
      wrap.classList.add('ready');
    }
    if (video.readyState >= 1) fitToVideo(); else video.addEventListener('loadedmetadata', fitToVideo);
    setTimeout(() => wrap.classList.add('ready'), 2500);

    function setPaused(isPaused) { wrap.classList.toggle('is-paused', isPaused); }
    function floatMinimized() {
      clearTimeout(minimizeTimer);
      if (!opts.keepSize) wrap.classList.add('small', 'floating');
    }
    function expand() { wrap.classList.remove('small', 'floating'); }
    function playFull() {
      expand();
      overlay.classList.add('hidden');
      setPaused(false);
      // Restart from the beginning — except when pausing in place, where
      // resuming should continue (a finished video still starts over).
      if (!opts.keepSize || video.ended || !video.currentTime) video.currentTime = 0;
      const p = video.play();
      if (p && p.catch) p.catch(() => { overlay.classList.remove('hidden'); setPaused(true); });
      clearTimeout(minimizeTimer);
      if (!opts.keepSize) minimizeTimer = setTimeout(floatMinimized, 5000);
    }

    video.addEventListener('playing', () => { overlay.classList.add('hidden'); setPaused(false); });
    video.addEventListener('pause', () => setPaused(true));
    video.addEventListener('ended', () => { floatMinimized(); setPaused(true); overlay.classList.remove('hidden'); });

    wrap.addEventListener('click', () => {
      if (wrap.classList.contains('small')) { playFull(); return; }
      if (video.paused) { playFull(); return; }
      clearTimeout(minimizeTimer);
      video.pause();
      floatMinimized();
    });
  }

  // Per-property "message from the agent" video: autoplays in full only the
  // first time a given browser visits this specific property (localStorage
  // flag keyed by property id), otherwise starts already docked small.
  // Floats (position:fixed) for its entire life.
  function initPropertyVideo(propertyId) {
    const KEY = 'perch_video_seen_' + propertyId;
    const overlay = document.getElementById('heroVideoOverlay');
    const video = document.getElementById('propVideo');
    const toggleBtn = document.getElementById('videoToggleBtn');
    if (!overlay || !video) return;
    let minimizeTimer = null;

    const baseRect = overlay.getBoundingClientRect();
    const headerEl = document.querySelector('.site-header');
    const minTop = (headerEl ? headerEl.getBoundingClientRect().bottom : 60) + 10;

    function setPaused(isPaused) { overlay.classList.toggle('is-paused', isPaused); }

    function clearInlineRect() {
      overlay.style.top = ''; overlay.style.left = ''; overlay.style.width = ''; overlay.style.height = '';
    }

    function floatMinimized() {
      clearInlineRect();
      overlay.classList.add('small', 'floating');
      clearTimeout(minimizeTimer);
    }

    function floatFull() {
      overlay.classList.remove('small');
      overlay.classList.add('floating');
      const margin = 8;
      const maxLeft = Math.max(window.innerWidth - baseRect.width - margin, margin);
      overlay.style.left = Math.min(Math.max(baseRect.left, margin), maxLeft) + 'px';
      overlay.style.top = Math.max(baseRect.top, minTop) + 'px';
      overlay.style.width = baseRect.width + 'px';
      overlay.style.height = baseRect.height + 'px';
    }

    video.addEventListener('loadedmetadata', () => {
      overlay.classList.toggle('portrait', video.videoHeight > video.videoWidth);
    });

    function playFull() {
      floatFull();
      overlay.classList.remove('needs-tap');
      setPaused(false);
      video.currentTime = 0;
      const p = video.play();
      if (p && p.catch) p.catch(() => { overlay.classList.add('needs-tap'); setPaused(true); });
      clearTimeout(minimizeTimer);
      minimizeTimer = setTimeout(() => { floatMinimized(); }, 5000);
    }

    video.addEventListener('playing', () => { overlay.classList.remove('needs-tap'); setPaused(false); });
    video.addEventListener('pause', () => setPaused(true));
    video.addEventListener('ended', () => {
      if (!overlay.classList.contains('enlarged')) floatMinimized();
      setPaused(true);
    });

    // ---- Enlarge button: large view over a dimmed page, without restarting ----
    const expandBtn = document.getElementById('videoExpandBtn');
    let backdrop = null;
    function onEscape(e) { if (e.key === 'Escape') closeEnlarged(); }
    function setExpandLabel(text) {
      if (expandBtn) { expandBtn.setAttribute('aria-label', text); expandBtn.title = text; }
    }
    function openEnlarged() {
      clearTimeout(minimizeTimer);
      backdrop = document.createElement('div');
      backdrop.className = 'video-backdrop';
      backdrop.addEventListener('click', (e) => { e.stopPropagation(); closeEnlarged(); });
      overlay.parentNode.insertBefore(backdrop, overlay);
      overlay.classList.add('floating', 'enlarged');
      overlay.classList.remove('small', 'needs-tap');
      setExpandLabel('Close large video');
      document.addEventListener('keydown', onEscape);
      if (video.paused) {
        setPaused(false);
        const p = video.play();
        if (p && p.catch) p.catch(() => { setPaused(true); });
      }
    }
    // Back to the small corner box; a playing video keeps playing there.
    function closeEnlarged() {
      overlay.classList.remove('enlarged');
      if (backdrop) { backdrop.remove(); backdrop = null; }
      document.removeEventListener('keydown', onEscape);
      setExpandLabel('Enlarge video');
      floatMinimized();
    }
    if (expandBtn) {
      expandBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (overlay.classList.contains('enlarged')) closeEnlarged(); else openEnlarged();
      });
    }

    overlay.addEventListener('click', () => {
      if (overlay.classList.contains('enlarged')) { if (video.paused) video.play(); else video.pause(); return; }
      if (overlay.classList.contains('needs-tap')) { playFull(); return; }
      if (overlay.classList.contains('small')) { playFull(); return; }
      clearTimeout(minimizeTimer);
      video.pause();
      floatMinimized();
    });

    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (video.paused) { video.play(); } else { video.pause(); }
      });
    }

    let seen = false;
    try { seen = !!localStorage.getItem(KEY); } catch (e) {}
    if (!seen) {
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
      playFull();
    } else {
      floatMinimized();
      setPaused(true);
    }
  }

  function initMatterport() {
    const card = document.getElementById('matterportCard');
    const toggle = document.getElementById('matterportToggle');
    if (!card || !toggle) return;
    const iconExpand = document.getElementById('matterportIconExpand');
    const iconCollapse = document.getElementById('matterportIconCollapse');
    const label = document.getElementById('matterportToggleLabel');
    function setMaximized(on) {
      card.classList.toggle('maximized', on);
      iconExpand.style.display = on ? 'none' : '';
      iconCollapse.style.display = on ? '' : 'none';
      label.textContent = on ? 'Minimize' : 'Full screen';
      document.body.style.overflow = on ? 'hidden' : '';
    }
    toggle.addEventListener('click', () => setMaximized(!card.classList.contains('maximized')));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && card.classList.contains('maximized')) setMaximized(false);
    });
  }

  function initGallery(photos) {
    const img = document.getElementById('pdHeroImg');
    const counter = document.getElementById('pdHeroCounter');
    const strip = document.getElementById('pdGalleryStrip');
    if (!img || photos.length < 2) return;
    let idx = 0;
    function show(i) {
      idx = (i + photos.length) % photos.length;
      img.src = photos[idx];
      if (counter) counter.textContent = (idx + 1) + ' / ' + photos.length;
      if (strip) strip.querySelectorAll('.pd-gallery-thumb').forEach((el, i2) => el.classList.toggle('active', i2 === idx));
    }
    const prevBtn = document.getElementById('pdHeroPrev');
    const nextBtn = document.getElementById('pdHeroNext');
    if (prevBtn) prevBtn.addEventListener('click', () => show(idx - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => show(idx + 1));
    if (strip) strip.querySelectorAll('.pd-gallery-thumb').forEach(btn => {
      btn.addEventListener('click', () => show(parseInt(btn.dataset.index, 10)));
    });

    const heroWrap = document.querySelector('.pd-hero');
    if (heroWrap) {
      let touchStartX = null, touchStartY = null;
      heroWrap.addEventListener('touchstart', (e) => {
        if (e.target.closest('.hero-video-overlay, .video-backdrop')) { touchStartX = null; return; }
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      }, { passive: true });
      heroWrap.addEventListener('touchend', (e) => {
        if (touchStartX === null) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        touchStartX = null;
        if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
        show(dx < 0 ? idx + 1 : idx - 1);
      });
    }
  }

  // The MLS sends fields it doesn't allow on public sites as "********";
  // those are left off the page entirely.
  function isMasked(v) { return /^\s*\*{3,}\s*$/.test(String(v == null ? '' : v)); }

  function renderFacts(facts) {
    return (facts || []).filter(([, v]) => !isMasked(v))
      .map(([k, v]) => `<div class="fact"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('\n');
  }

  // ---- Public listing reads (anti-scraping) ----------------------------
  // Visitors can't read the listings table directly (that would let anyone
  // download every agent's listings in one request). Public pages go through
  // three narrow database functions instead: one agent's current listings,
  // one listing, or one agent's listing locations (for QR codes). See
  // supabase/lock-public-listings.sql. Until that SQL has been run, each
  // falls back to the old direct read so nothing breaks in between.
  async function publicListings(agentId) {
    const r = await sb.rpc('public_listings_for_agent', { p_agent: agentId });
    if (!r.error) return { data: r.data || [], error: null };
    return sb.from('properties').select('*').eq('agent_id', agentId).neq('status', 'Sold').order('created_at', { ascending: true });
  }
  async function publicListing(agentId, id) {
    const r = await sb.rpc('public_listing', { p_agent: agentId, p_id: id });
    if (!r.error) return { data: (r.data && r.data[0]) || null, error: null };
    return sb.from('properties').select('*').eq('id', id).eq('agent_id', agentId).maybeSingle();
  }
  async function publicListingPoints(agentId) {
    const r = await sb.rpc('public_listing_points', { p_agent: agentId });
    if (!r.error) return { data: r.data || [], error: null };
    return sb.from('properties').select('id, lat, lng').eq('agent_id', agentId).not('lat', 'is', null).not('lng', 'is', null);
  }

  function renderRooms(rooms) {
    if (!rooms || !rooms.length) return '';
    const chips = rooms.map(r => `<span class="room-chip">${esc(r)}</span>`).join('\n');
    return `<div class="pd-section">
      <h3>Room list</h3>
      <div class="room-list">${chips}</div>
    </div>`;
  }

  function renderOtherListings(agent, properties, excludeId) {
    const items = properties
      .filter(p => p.id !== excludeId && p.status !== 'Sold')
      .map(p => `<a class="ol-card" href="/${agent.slug}/listing?id=${encodeURIComponent(p.id)}">
          <div class="ol-thumb">${p.hero_photo_url ? `<img src="${esc(p.hero_photo_url)}" alt="${esc(p.full_addr)}">` : ''}</div>
          <div class="ol-body">
            <div class="ol-addr">${esc(p.addr)}</div>
            <div class="ol-price">${esc(priceLabel(p))}${isRental(p) ? ' &middot; For rent' : ''}</div>
          </div>
        </a>`).join('');
    if (!items) return '';
    return `<div class="other-listings">
      <h3>Other listings</h3>
      <div class="ol-row">${items}</div>
    </div>`;
  }

  function renderTestimonialCard(t) {
    return `<div class="t-card">
      <div class="quote">&ldquo;${esc(t.quote)}&rdquo;</div>
      <div class="who">&mdash; ${esc(t.client_name)}</div>
    </div>`;
  }

  // Records a QR scan. Called by q.html (the /q/<id> redirector) right
  // before it forwards the visitor to the code's stored destination URL —
  // unlike the single-tenant site, individual pages don't need to check for
  // a "?qr=" query param themselves, since the redirector already logged the
  // scan upstream of a clean destination URL.
  async function recordQrScan(agentId, qrCodeId, coords) {
    const row = { agent_id: agentId, qr_code_id: qrCodeId };
    if (coords) { row.lat = coords.lat; row.lng = coords.lng; }
    try { await sb.from('qr_scans').insert(row); } catch (e) { console.error(e); }
  }

  // ---- Per-agent brand color --------------------------------------------
  // An agent picks ONE color (agents.brand_color); the rest of the palette is
  // derived from it. The site's theme variables --maroon / --maroon-bright /
  // --maroon-wash are just the primary / hover / tint roles under legacy
  // names, so overriding them on :root rethemes every existing rule.
  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function luminance(r, g, b) {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function mixWithWhite(rgb, t) { return rgb.map(v => v + (255 - v) * t); }

  // Returns { primary, bright, wash } as hex strings, or null for an invalid
  // color. The primary is darkened as needed so white button text always
  // meets 4.5:1 contrast, however light a color the agent picked.
  function brandPalette(hex) {
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
    let rgb = hexToRgb(hex);
    for (let i = 0; i < 30 && 1.05 / (luminance(...rgb) + 0.05) < 4.5; i++) rgb = rgb.map(v => v * 0.93);
    return {
      primary: rgbToHex(...rgb),
      bright: rgbToHex(...mixWithWhite(rgb, 0.16)),
      wash: rgbToHex(...mixWithWhite(rgb, 0.92)),
    };
  }

  function applyBrand(agent) {
    const pal = brandPalette(agent && agent.brand_color);
    if (!pal) return;
    const root = document.documentElement.style;
    root.setProperty('--maroon', pal.primary);
    root.setProperty('--maroon-bright', pal.bright);
    root.setProperty('--maroon-wash', pal.wash);
  }

  // How "complete" an agent's page is. One definition, used by the dashboard's
  // checklist card and by the admin users list, so they can never disagree.
  // Nothing here is required — it's a nudge. Seven equal items; the last one
  // (a welcome video on every listing that isn't Sold) is the one most agents
  // skip. Pass plain data in, get the checklist out.
  function profileCompletion({ agent, hasMls, properties, testimonialCount, qrCount, hasHomeVideo }) {
    const listings = properties || [];
    const tracked = listings.filter(p => p.status !== 'Sold');
    const withVideo = tracked.filter(p => p.video_url).length;
    // Same order as the dashboard tabs: Profile, Connect MLS, Properties
    // (listings, then their videos), Testimonials, Home Page, QR Codes.
    const items = [
      { key: 'profile', label: 'Profile and logo', done: !!(agent && agent.headshot_url && agent.logo_url && agent.brokerage_name), tab: 'profile', todo: 'Add your photo, logo and brokerage' },
      { key: 'mls', label: 'MLS connected', done: !!hasMls, tab: 'mls', todo: 'Connect your MLS' },
      { key: 'listings', label: 'Listings added', done: listings.length > 0, tab: 'properties', todo: 'Add your first listing' },
      {
        key: 'listingvideos',
        label: 'Listing videos',
        done: tracked.length > 0 && withVideo === tracked.length,
        detail: tracked.length ? `${withVideo} of ${tracked.length}` : 'add a listing first',
        tab: 'properties',
        todo: 'Add a welcome video to each listing',
      },
      { key: 'testimonials', label: 'Testimonials', done: (testimonialCount || 0) > 0, tab: 'testimonials', todo: 'Add a client testimonial' },
      { key: 'homevideo', label: 'Homepage video', done: !!hasHomeVideo, tab: 'homepage', todo: 'Add a welcome video to your homepage' },
      { key: 'qr', label: 'QR code created', done: (qrCount || 0) > 0, tab: 'qr', todo: 'Create your QR code' },
    ];
    const done = items.filter(i => i.done).length;
    return { items, done, total: items.length, percent: Math.round(done / items.length * 100) };
  }

  return {
    esc, TYPE_LABEL, formatPhone, profileCompletion, isRental, priceLabel, statusLabel, isMasked,
    publicListings, publicListing, publicListingPoints,
    renderHeader, wireHeader, renderFooter, renderContact,
    initHomeVideo, initPropertyVideo, initMatterport, initGallery,
    renderFacts, renderRooms, renderOtherListings, renderTestimonialCard,
    recordQrScan,
    brandPalette, applyBrand,
  };
})();
