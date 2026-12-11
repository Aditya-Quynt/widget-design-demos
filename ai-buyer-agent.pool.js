/**
 * QUYNT AI Website Overlay — Full-Screen Immersive Experience
 *
 * Embed with:
 *   <script src="https://cdn.quynt.com/widget/quynt-agent.js" data-merchant="YOUR_API_KEY"></script>
 *
 * The overlay takes over the entire screen (not a sidebar chatbot) to deliver
 * a fully immersive AI assistant experience, answering from the site's own
 * content and (when configured) a product catalog.
 *
 * Opening it from the store's own markup (no styling of ours, any element):
 *
 *   <button data-hollou-open>Ask our expert</button>
 *       opens the assistant.
 *   <button data-hollou-open="Does this fit a 6 ft balcony?">Ask</button>
 *       opens it and sends that question, once per click, as if typed.
 *   window.HOLLOU.open()  /  window.HOLLOU.open({ question: '...' })
 *       the same from script. HOLLOU.ask('...') still works.
 *
 * Clicks are caught by delegation, so buttons the store adds later work
 * too, and they work where the launcher is hidden (cart and checkout).
 * Prefer a <button> or <a>: anything else is made focusable with
 * role="button" when the widget mounts, and Enter/Space open it.
 *
 * (c) 2026 QUYNT Inc. All rights reserved.
 */
;(function () {
  'use strict';

  // Prevent double-load if merchant accidentally includes script twice
  if (window.__QUYNT_LOADED__) return;
  window.__QUYNT_LOADED__ = true;

  /* ---------------------------------------------------------------
   * 1. CONFIGURATION
   * --------------------------------------------------------------- */

  // Read merchant key from the embedding script tag
  const scriptTag = document.currentScript || (function () {
    const tags = document.querySelectorAll('script[data-merchant]');
    return tags[tags.length - 1];
  })();

  const MERCHANT_KEY = scriptTag && scriptTag.getAttribute('data-merchant');
  if (!MERCHANT_KEY) {
    console.error('[chat widget] Missing data-merchant attribute on script tag.');
    return;
  }

  /*
   * Where to send API calls, most explicit first:
   *
   *   1. data-api on the script tag  — what POST /provision now emits, so a
   *      pasted snippet works on any merchant domain with no extra setup.
   *   2. window.__QUYNT_API__        — manual override, kept for existing embeds.
   *   3. the script's OWN origin     — the widget is served BY the instance, so
   *      wherever this file came from is the instance. This is what makes an
   *      un-attributed legacy snippet work instead of silently calling the
   *      wrong host.
   *
   * There is no compiled-in last resort any more (D-160). It used to be
   * https://api.quynt.com, a host that no longer answers: a widget that
   * could not work out its instance mounted anyway and failed every chat.
   * Now it says why in the console and does not mount.
   */
  // `let`: a store that moved to another server (a Free store upgraded to a
  // paid plan, 26 Nov 2026) answers widget-config with moved_to, and every
  // call after that goes there (followMove below).
  let API_BASE = (function () {
    var explicit = scriptTag && scriptTag.getAttribute('data-api');
    if (explicit) return explicit.replace(/\/+$/, '');
    if (window.__QUYNT_API__) return String(window.__QUYNT_API__).replace(/\/+$/, '');
    try {
      if (scriptTag && scriptTag.src) {
        var origin = new URL(scriptTag.src, location.href).origin;
        if (origin && origin !== 'null') return origin;
      }
    } catch (e) { /* malformed src — fall through */ }
    return '';
  })();
  if (!API_BASE) {
    console.error('[chat widget] Cannot tell which server to use: add data-api to the script tag.');
    return;
  }
  /*
   * Per-merchant display settings, fetched from /api/widget-config on init.
   *
   * These used to be hardcoded here, which meant changing one merchant's
   * behaviour required editing and redeploying this shared file — and meant
   * the file was not genuinely identical for every merchant, so it could not
   * be served from one CDN copy.
   *
   * The values below are fallbacks used only if the config fetch fails; the
   * server is the source of truth and always sends a complete set.
   */
  var CONFIG = {
    show_cart: true,

    // The merchant's own currency, served by /api/widget-config. Every amount
    // the widget renders uses it; there is no USD fallback in the UI.
    currency: 'USD',
    show_products: true,
    show_suggested_questions: true,
    show_contact_cta: true,

    // --- leading the conversation (see section 6b) ---
    // Offers in the agent's own voice after each answer.
    agent_offers: true,
    // Ask for a way to reach them, but only after the agent has been useful.
    lead_capture: true,
    lead_capture_after_turns: 2,
    // Pool-volume calculator (see poolVolume() below). Vertical-specific, so
    // it stays off unless a merchant that actually sells pools opts in via
    // widget_config -- see the DEFAULTS comment there.
    sizing_calculator: false,
    brand_color: null,
    launcher_label: 'Ask AI',
    // 'face' (the animated Face 2.0 launcher, also the Send button) or
    // 'icon': the launcher every store had before it (see renderMarks /
    // section 8b). ON by default (founder call); a merchant's own stored
    // 'icon' keeps the old look. An explicit 'face' always shows the face
    // on the launcher: show_platform_branding never replaces it, it shows
    // the platform mark in the open panel's header instead (renderMarks).
    // With 'icon', show_platform_branding still puts the platform mark on
    // the launcher, as before.
    launcher_style: 'face',
    // Panel colour theme: 'classic' (neutral #EFF1EC — default so existing
    // stores do not change look on deploy), 'warm' (Merchant Warmth — solid
    // surfaces tinted from --quynt-brand), 'dark' (Dark Field — opt-in dark
    // surfaces with >= 5.2:1 brand accent), or 'glass' (Clear Glass —
    // 1-blur surface on the desktop compact product-page card only).
    widget_theme: 'classic',
    // The open chat on a desktop: 'docked' (a column on the right, the
    // store's page reflowed beside it; section 8c) or 'overlay' (the
    // floating panel, as it has always been). This local value is only the
    // fallback used if the /api/widget-config fetch fails (or a fetched
    // config omits the key) -- the server's own default depends on the
    // merchant's type (widget_config.TYPE_DEFAULTS: a shop docks, a
    // service/B2B/lead-gen merchant overlays), which this file can't know
    // for a site it has no config for. 'overlay' is the safer guess for an
    // unknown site: it never reflows a page we haven't confirmed has room.
    // A merchant's own stored value always wins once the config loads.
    panel_layout: 'overlay',
    // 'center': on a phone held upright the launcher sits at the bottom
    // centre (see section 8c); desktops and tablets keep the corner either
    // way. 'left': bottom-left on BOTH desktop and phones, mirroring the
    // nudge, the "Continue your chat" pill and the compact product-page
    // card too (see the two `var left =` assignments below). ON by default
    // (phones only, for 'center'); a merchant's own stored 'right' keeps
    // the corner. Set by the control plane.
    launcher_position: 'center',
    // A "Powered by HOLLOU" link in the OPEN panel's footer. Never on the
    // launcher, and the launcher and header stay white-label. On by default
    // (the founder's call, as widget_config.DEFAULTS); a reseller's merchant
    // is served false by its control plane, and false turns it off.
    // (show_platform_branding already shows its own line: never two.)
    show_powered_by: true,
    // A pool store on Free or the Pro trial: {signup_url, report_url}, served
    // by the cell (never the store's own config). The credit line becomes
    // "Powered by HOLLOU · Get one free" (the sign-up page, this store as the
    // referral) with a "Report" link beside it. Null everywhere else.
    pool_badge: null,
    // Path prefixes where the launcher is not shown. Null: the built-in
    // cart and checkout detection (isLauncherOffPage).
    hide_on_paths: null,

    // WHITE-LABEL (non-negotiable #9). false => the widget wears the
    // MERCHANT's name and shows no platform wordmark or "Powered by" link.
    // The server default is also false; a merchant (e.g. QUYNT's own site)
    // opts back in via widget_config.
    show_platform_branding: false,
    position: 'bottom-right',
    // Null so openingMessage() composes a time-aware greeting at display
    // time. A merchant setting a string here (or via widget_config) wins.
    greeting: null,
    placeholder: 'Ask me anything...',
    
    // --- Assistant persona ---
    // A named counterpart gets answered more openly than an anonymous box.
    // The AI label beside the name is NOT configurable: whatever name or
    // face a merchant sets, a shopper must never be able to reasonably
    // conclude they are talking to a person.
    assistant_name: null,
    assistant_role: null,
    assistant_avatar_url: null,
    // The merchant's own logo for the panel header (D-109). Falls back to
    // the avatar, then a monogram of the merchant's name -- never to the
    // platform's mark unless show_platform_branding is on (D-036).
    logo_url: null,

    // Proactive nudge. A launcher nobody clicks produces no conversations, no
    // analytics, and no evidence for the merchant that any of this is working
    // -- so the store invites the shopper in every visit instead of waiting
    // to be found. At most once a page view, and once the shopper has
    // answered it (opened the chat, dismissed it, closed a panel that opened
    // by itself) not again that visit, in any tab -- see STORAGE_VISIT_KEY
    // and requestNudge(). A new visit starts over.
    proactive_enabled: true,
    proactive_delay_ms: 3000,
    // Left null so the invitation is composed at SHOW time, from the page it
    // is shown on -- see proactiveText(). Set a string to override it entirely.
    proactive_text: null,
    // Caps total nudge shows in a VISIT, across its pages and tabs (see
    // STORAGE_VISIT_KEY), so a visitor clicking through several pages isn't
    // re-nudged indefinitely. A later one must have something new to ask
    // about (requestNudge).
    proactive_max_shows: 2,
    // Whether the nudge/greeting bubble is shown at all (requestNudge). ON
    // by default; a merchant whose launcher sits over their own WhatsApp
    // float button, say, can turn just this off -- the launcher and
    // everything else are unchanged. Set by the control plane.
    show_nudge: true,

    // Whether an answer's "sources" (cited pages/products) are rendered --
    // see renderSources(). true unless a merchant opts out via widget_config.
    show_sources: true,

    // If the nudge goes unanswered, open the full overlay itself so a visitor
    // who won't click still sees the merchant-type greeting inside -- a
    // second, louder chance to be noticed rather than a silent bubble nobody
    // was looking at. Cancelled the moment the visitor dismisses the nudge or
    // opens/interacts with anything themselves (see dismissNudge()), and
    // never for a visit that has already answered the invitation.
    auto_open_enabled: true,
    auto_open_delay_ms: 8000,

    // Inline entry points: merchant-placed, in-layout, no overlay.
    inline_label: 'Not sure which one fits? Ask our product expert.',

    // 'retail' | 'service' | 'hybrid' (sells products AND offers
    // services), from /widget-config (control-plane-owned, not
    // merchant-settable via widget_config JSONB -- see widget_config.py).
    // Branches the generic (non-product-page) closing question in
    // openingMessage()/proactiveText() below. null until the config
    // response lands; treated the same as 'service' until then.
    merchant_type: null,

    // Merchant's own privacy-policy URL; when set, the panel footer shows
    // an 'AI-assisted chat \u00b7 Privacy' notice linking to it. Null = none.
    privacy_url: null,

    // Dedicated contact-channel blocks (see widget_config.py for the
    // authoritative doc). Digits-only, country code, no '+' -- e.g.
    // '919876543210'. Null = that block isn't shown.
    whatsapp_number: null,
    phone_number: null,
    // Lead-and-call mode's buttons a store shows: any of 'whatsapp', 'call',
    // 'price_list', 'photos'. Null = none (each one listed still needs its
    // number or link).
    lead_call_buttons: null,
    // WhatsApp and Call greyed out (served by widget-config): the store has
    // used this month's conversations, or its plan isn't active.
    // {reason, message} or null.
    contact_paused: null,

    // Contact channel for lead hand-off (a WhatsApp wa.me link, tel:, mailto:,
    // a booking page...). When set, the lead prompt shows a 'message us now'
    // button and surfaces immediately on contact-intent. contact_label is the
    // button text. Null = capture-only, no channel button. Superseded by
    // whatsapp_number/phone_number above when either is set (see
    // maybeOfferLeadCapture) -- kept for merchants who haven't set those yet.
    contact_url: null,
    contact_label: 'Message the team',

    // Lead-and-call mode (widget_config.py, services/lead_call.py): a store
    // that sells after a conversation (Bangalore Agrico's live plants).
    // 'lead_and_call' puts WhatsApp/Call on every card and in a bar above
    // the message box, asks for a mobile number first, and offers the team
    // when the shopper is choosing. Online checkout is unchanged.
    sales_mode: 'online',
    // 'on_intent' (default) or 'at_start': a call-back card under the
    // greeting, which the shopper can skip and chat anyway (never a gate).
    lead_ask: 'on_intent',
    // The bar's Price list / Live photos links. Null: asked for on WhatsApp.
    price_list_url: null,
    photo_gallery_url: null,

    // The merchant's own words for three places the widget has built-in
    // wording (widget_config, validated there). Null = the built-in.
    //   starter_chips       the opening chips (openingChoicesFor)
    //   product_page_chips  the opening chips on a product page
    //   progress_lines      what the waiting indicator says (progressLines)
    starter_chips: null,
    product_page_chips: null,
    progress_lines: null
  };

  const STORAGE_VISITOR_KEY = 'quynt_visitor_id';
  const STORAGE_CONTACT_CTA_SHOWN_KEY = 'quynt_contact_cta_shown';
  const STORAGE_LEAD_KEY = 'quynt_lead_prompt_shown';
  // Session-scoped: this visitor sent the lead form, so a later ask gets the
  // team's channels and "we already have your details", not a blank form.
  const STORAGE_LEAD_SENT_KEY = 'quynt_lead_sent';
  const STORAGE_PAGEVIEWS_KEY = 'quynt_pageviews';
  // The invitation's state for this VISIT, shared by every tab of the store
  // (team feedback, September 2026: "on each URL it's coming 2 times"). It
  // used to live per tab in sessionStorage, and the nudge was re-armed on
  // every page view: a shopper who had just chatted, dismissed the nudge or
  // closed the chat was invited again on the next page and in every new tab.
  // { at, shows, greeted, asked, engaged, declined, auto, claim } -- see readVisit().
  // Holds no message text: flags, a count, and the invitations' own
  // questions (the store's words about its pages).
  const STORAGE_VISIT_KEY = 'quynt_visit:' + MERCHANT_KEY;
  // A visit ends after this long with no page view, as an analytics session
  // does: a shopper back tomorrow is invited again (welcomed back if they
  // chatted before -- see proactiveText()).
  const VISIT_IDLE_MS = 30 * 60 * 1000;
  // The invitation questions a visit remembers, so none comes back: only the
  // last one was kept, and with proactive_max_shows at 3 a product's question
  // came back after a category's (review).
  const VISIT_ASKED_MAX = 5;
  // How long a tab's claim to open the chat by itself stands before it
  // opens it (scheduleAutoOpen): long enough for the other tabs' storage to
  // catch up.
  const AUTO_OPEN_CLAIM_MS = 150;
  // D-028's per-tab transcript and conversation id, retired: the turns sat
  // in sessionStorage in plain text, where every script on the store's page
  // could read them, and they reached neither a new tab nor a browser
  // restart. Removed on load; the conversation pointer below replaces them.
  const LEGACY_TRANSCRIPT_KEY = 'quynt_transcript';
  const LEGACY_CONVO_KEY = 'quynt_conversation_id';
  // The conversation pointer, shared by every tab of the store: which
  // conversation this browser is in and the secret that lets it read that
  // conversation back from the server (POST /api/chat/thread).
  // { cid, token, at } -- `at` is the ms time of the last completed turn.
  // It holds no message text: the turns come from the server, masked, with
  // the product cards at today's prices. So the shopper's conversation
  // follows them through the whole visit -- a page change, a new tab, a
  // browser or phone restart -- instead of starting over each time.
  // Trade-off (recorded in backend services/resume_token.py): the store's
  // own page scripts can read this token and fetch the masked thread, and
  // on a shared computer the next person sees it until "New chat".
  const STORAGE_THREAD_KEY = 'quynt_thread:' + MERCHANT_KEY;
  // Same limit as the server's: a conversation idle this long starts fresh.
  const THREAD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  // Per tab: the panel was open when the last page went away, and when.
  // The next page load re-opens it (or offers to, on a phone) -- see
  // resumeKeptOpen(). Only a load soon after counts: a shopper who comes
  // back to this tab tomorrow did not "keep it open".
  const STORAGE_KEEP_OPEN_KEY = 'quynt_keep_open';
  const KEEP_OPEN_MS = 30000;
  // The last widget-config this browser got for this merchant, so a slow or
  // failing config call can still mount what the merchant last set
  // (D-032/D-033). Keyed by embed key; never holds anything the public
  // endpoint does not already serve.
  const STORAGE_CONFIG_KEY = 'quynt_widget_config:' + MERCHANT_KEY;

  /* ---------------------------------------------------------------
   * 2. UTILITY HELPERS
   * --------------------------------------------------------------- */

  /** Generate a UUID v4. */
  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  /*
   * Browser storage that never throws (D-031). Reading `localStorage` or
   * `sessionStorage` at all throws in some browsers (blocked site data,
   * sandboxed frames, Safari private mode on old versions), and so can any
   * get or set (quota). One unguarded setItem after an answer used to leave
   * the widget locked with Send disabled. Every read and write in the chat
   * path goes through these; a failure just means nothing is remembered.
   */
  function storageArea(kind) {
    try { return kind === 'local' ? window.localStorage : window.sessionStorage; }
    catch (e) { return null; }
  }
  function safeGet(kind, key) {
    try { var st = storageArea(kind); return st ? st.getItem(key) : null; }
    catch (e) { return null; }
  }
  function safeSet(kind, key, value) {
    try { var st = storageArea(kind); if (st) st.setItem(key, value); return !!st; }
    catch (e) { return false; }
  }
  function safeRemove(kind, key) {
    try { var st = storageArea(kind); if (st) st.removeItem(key); }
    catch (e) { /* nothing to forget */ }
  }

  /** Retrieve or create a persistent visitor ID (safe in private browsing). */
  function getVisitorId() {
    var id = safeGet('local', STORAGE_VISITOR_KEY);
    if (!id) {
      id = uuid();
      safeSet('local', STORAGE_VISITOR_KEY, id);
    }
    return id;
  }

  /**
   * The conversation pointer from `raw` (storage's string), or null when it
   * is missing, malformed or older than THREAD_MAX_AGE_MS.
   */
  function parseThread(raw) {
    if (!raw) return null;
    var t = null;
    try { t = JSON.parse(raw); } catch (e) { return null; }
    if (!t || typeof t.cid !== 'string' || !t.cid || typeof t.token !== 'string' || !t.token ||
        typeof t.at !== 'number' || !isFinite(t.at)) return null;
    if (Date.now() - t.at > THREAD_MAX_AGE_MS) return null;
    return { cid: t.cid, token: t.token, at: t.at };
  }

  /** This browser's conversation pointer; an expired or broken one is removed. */
  function readThread() {
    var raw = safeGet('local', STORAGE_THREAD_KEY);
    var t = parseThread(raw);
    if (raw && !t) safeRemove('local', STORAGE_THREAD_KEY);
    return t;
  }

  /** Save the pointer after a completed turn. Returns what was saved. */
  function writeThread(cid, token) {
    var t = { cid: cid, token: token, at: Date.now() };
    var stored = safeSet('local', STORAGE_THREAD_KEY, JSON.stringify(t));
    return { cid: cid, token: token, at: t.at, stored: stored };
  }

  /** Escape HTML to prevent XSS when rendering API responses. */
  function escapeHtml(str) {
    if (str == null) return '';
    str = String(str);
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(str));
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * Neutralize a merchant-config URL before it reaches an href sink.
   *
   * escapeHtml only escapes markup-special characters -- it does nothing
   * about the URL SCHEME, so a javascript: value in a merchant-config field
   * (contact_url, privacy_url, contact_cta.url -- all reachable via the
   * public embed key) would execute on the shopper's session the moment
   * they clicked it. Only http(s), mailto, and tel are legitimate here;
   * everything else is neutralized to a harmless '#'. (Product pages and
   * an answer's sources, which link pages, use webPageUrl below.)
   */
  function safeUrl(url) {
    if (!url) return '#';
    var trimmed = String(url).trim();
    return /^(https?:|mailto:|tel:)/i.test(trimmed) ? trimmed : '#';
  }

  /**
   * A product page to link to or open: an absolute http(s) URL, or '' when
   * there is none. product_url is catalogue data, and a manual upload can
   * hold a relative one ('/products/x'); it is resolved against this page
   * first, the way a link would be, and only then is the scheme checked --
   * so '/products/x' opens, and javascript: or data: never does.
   *
   * Nor does one that resolves to the page the shopper is already on:
   * '', '#', '?' and this page's own address would only open it again in
   * a new tab (see isThisPage for what the buttons do instead).
   */
  function webPageUrl(url) {
    var trimmed = String(url || '').trim();
    if (/^[?#]*$/.test(trimmed)) return '';
    try {
      var u = new URL(trimmed, location.href);
      if (!/^https?:$/.test(u.protocol)) return '';
      if (u.origin === location.origin && u.pathname === location.pathname && u.search === location.search) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  /**
   * True when a product URL is the page the shopper is on: '#', '?', or
   * this page's own address (the agent is told which product the visitor
   * is viewing, so that product's card is a likely one there). An empty or
   * non-web URL is not a page at all, so it is not this one either.
   */
  function isThisPage(url) {
    var trimmed = String(url || '').trim();
    if (!trimmed) return false;
    if (/^[?#]+$/.test(trimmed)) return true;
    try {
      var u = new URL(trimmed, location.href);
      return /^https?:$/.test(u.protocol) && u.origin === location.origin &&
        u.pathname === location.pathname && u.search === location.search;
    } catch (_) {
      return false;
    }
  }

  /**
   * Turn plain-text emails, phone numbers, and URLs into clickable links.
   *
   * Runs on already-escaped HTML (see renderAiText), so this only ever
   * wraps already-safe substrings in tags — it never introduces raw
   * model-controlled markup, keeping this XSS-safe the same way
   * renderAiText already is.
   *
   * Uses a single regex with alternation (URL | email | phone, in that
   * priority order) rather than three separate .replace() passes, so a
   * match can never be re-matched by a later pattern — e.g. the "@" inside
   * an already-matched URL won't get separately wrapped as an email.
   */
  function linkifyText(html) {
    var pattern = /(https?:\/\/[^\s<>"]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|(\+?\(?\d[\d ().-]{6,}\d)/g;
    return html.replace(pattern, function (match, url, email, phone, offset, whole) {
      if (url) {
        // Sentences naturally end with "...see https://example.com."  —
        // strip trailing punctuation that's almost certainly prose, not
        // part of the URL, so the link (and its visible text) don't drag
        // a stray period/comma/etc. along with them.
        var trailing = '';
        var trailingMatch = url.match(/[.,;:!?)\]}]+$/);
        if (trailingMatch) {
          trailing = trailingMatch[0];
          url = url.slice(0, -trailing.length);
        }
        // Photo URLs (e.g. a team member's headshot, surfaced by the
        // crawler's "(Photo of NAME: url)" annotation and cited verbatim
        // by the LLM per the system prompt) render as an inline thumbnail
        // instead of a plain text link — actually showing the photo is
        // the point, not just linking to it.
        if (/\.(jpe?g|png|webp|gif|svg)(\?\S*)?$/i.test(url)) {
          return '<a href="' + url + '" target="_blank" rel="noopener noreferrer" class="quynt-msg-photo-link">' +
            '<img class="quynt-msg-photo" src="' + url + '" alt="" loading="lazy" />' +
            '</a>' + trailing;
        }
        return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>' + trailing;
      }
      if (email) {
        return '<a href="mailto:' + email + '">' + email + '</a>';
      }
      if (phone) {
        var href = _phoneHref(phone, whole.slice(Math.max(0, offset - 16), offset),
          whole.slice(offset + match.length, offset + match.length + 24));
        return href ? '<a href="' + href + '">' + phone + '</a>' : phone;
      }
      return match;
    });
  }

  /**
   * tel: link for a digit run in an answer, or null if it isn't phone-shaped.
   * "2023-2024", "12-05-2026" and "SKU 4455-6677-88" used to become links.
   * '+' → international (8-15 digits); otherwise 10-12 digits, not thousands,
   * decimals or years, not ending in a 2-digit group, not an order/SKU number,
   * not glued to a word (`before`/`after` are the text around it).
   */
  var _NUMBER_LABEL = /(?:^|[^A-Za-z])(?:sku|order|invoice|ref|id|model|part|item|tracking)(?:\s*(?:no|number|num)\b)?[\s.:#-]*$|#\s*$/i;
  // A model or part code: letters and a dash right before the digits
  // ("Model WD-9876543210"), unless the letters are a phone label ("Mob-").
  var _CODE_PREFIX = /(?:^|[^A-Za-z])([A-Za-z]{1,4})-$/;
  var _PHONE_LABELS = /^(?:tel|ph|phn|mob|mobi|cell|call|fone|fax|whts|wa)$/i;
  // A unit after a run of numbers makes it a list of sizes: "Tank sizes 500
  // 1000 1500 litres", "500 750 1000 gram packs" (round-4 review).
  var _UNIT_AFTER = /^\s*(?:litres?|liters?|ltrs?|l|ml|g|gm|gms|grams?|kg|kgs|kilos?|pcs|pieces|units|nos|mm|cm|metres?|meters?|inch(?:es)?|ft|feet|w|watts?|v|volts?|packs?|bags?|boxes|gallons?|lbs?|oz|sq)\b/i;
  // An Indian toll-free number: "1800 1234 5678", "1800-425-3800".
  var _TOLL_FREE = /^1(?:800|860)$/;
  function _phoneHref(text, before, after) {
    after = after || '';
    if (/[A-Za-z0-9_+]$/.test(before) || /^[A-Za-z0-9_]/.test(after)) return null;
    var t = text.trim();
    var digits = t.replace(/\D/g, '');
    if (t.charAt(0) === '+') {
      return digits.length >= 8 && digits.length <= 15 ? 'tel:+' + digits : null;
    }
    if (_NUMBER_LABEL.test(before)) return null;
    var code = before.match(_CODE_PREFIX);
    if (code && !_PHONE_LABELS.test(code[1])) return null;
    if (digits.length < 10 || digits.length > 12) return null;
    if (/^\d{1,3}(?:[ .]\d{3})+$/.test(t) || /^\d+\.\d+$/.test(t)) return null;
    var groups = t.replace(/[()]/g, ' ').split(/[\s.-]+/).filter(Boolean);
    if (groups.length > 1 && groups[groups.length - 1].length < 3) return null;
    // "Tank sizes 1000 1500 2000 litres": three or more groups of one length
    // are a list of numbers, not a phone number -- unless the first is a
    // toll-free prefix ("1800 1234 5678"). So are three or more round
    // numbers, or any run followed by a unit ("500 750 1000 gram packs").
    if (groups.length >= 3 && !_TOLL_FREE.test(groups[0]) &&
        groups.every(function (g) { return g.length === groups[0].length; })) return null;
    // Round numbers only when the run does not open like a phone number: an
    // STD code ("080 4110 2220") or a toll-free prefix ("1800 120 3400") is
    // one whatever its groups end in (round-5 review).
    if (groups.length >= 3 && (_UNIT_AFTER.test(after) ||
        (!/^0/.test(groups[0]) && !_TOLL_FREE.test(groups[0]) &&
         groups.every(function (g) { return /0$/.test(g); })))) return null;
    var years = groups.filter(function (g) { return /^(?:19|20)\d\d$/.test(g); });
    if (years.length === groups.length) return null;
    return 'tel:' + digits;
  }

  /**
   * Turn the AI's plain-text reply (which may contain simple markdown —
   * **bold**, "- " bullet lists, "1. " numbered lists, blank-line paragraphs)
   * into readable HTML. Escapes the raw text first, then only ever inserts
   * tags around already-escaped content, so this stays XSS-safe regardless
   * of what the model outputs.
   */
  function renderAiText(raw, streaming) {
    // The two private-use characters below are this function's own
    // placeholders; the same characters in the answer itself would point at
    // a link or code block that does not exist (and threw).
    var text = String(raw == null ? '' : raw).replace(/[\uE000\uE001]/g, '');
    // Mid-stream, an opened '**', '[' or '`' is held back until it closes,
    // so the reveal never flashes raw markers (D-118).
    if (streaming) text = holdBackOpenMarkdown(text);
    // [label](url) and `code` come out before escaping and linkifying, as
    // private-use placeholders, so the URL is not linked a second time and
    // code is shown as written. Both go back in escaped.
    var links = [];
    text = text.replace(/\[([^\[\]\n]{1,200})\]\(([^()\s]{1,2000})\)/g, function (m, label, url) {
      links.push({ label: label, url: url });
      return '\uE000' + (links.length - 1) + '\uE000';
    });
    var codes = [];
    text = text.replace(/`([^`\n]{1,300})`/g, function (m, code) {
      codes.push(code);
      return '\uE001' + (codes.length - 1) + '\uE001';
    });
    var escaped = escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    // *italic*: a single star that opens against a word and closes against
    // one. "* item" (a bullet) and "5 * 3" are left alone.
    escaped = escaped.replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g, '$1<em>$2</em>');
    escaped = linkifyText(escaped);
    escaped = escaped.replace(/\uE001(\d+)\uE001/g, function (m, i) {
      return codes[+i] == null ? '' : '<code>' + escapeHtml(codes[+i]) + '</code>';
    }).replace(/\uE000(\d+)\uE000/g, function (m, i) {
      var l = links[+i];
      if (!l) return '';
      var href = safeUrl(l.url);
      var label = escapeHtml(l.label).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      return href === '#' ? label
        : '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    var lines = escaped.split(/\n/);
    var html = '';
    var listItems = [];
    var listType = null;
    var paraLines = [];

    function flushList() {
      if (listItems.length) {
        html += '<' + listType + '>' + listItems.map(function (item) {
          return '<li>' + item + '</li>';
        }).join('') + '</' + listType + '>';
      }
      listItems = [];
      listType = null;
    }

    function flushPara() {
      if (paraLines.length) {
        html += '<p>' + paraLines.join('<br>') + '</p>';
      }
      paraLines = [];
    }

    lines.forEach(function (line) {
      var trimmed = line.trim();
      var heading = trimmed.match(/^#{1,6}\s+(.*)$/);
      var bullet = trimmed.match(/^[-*]\s+(.*)$/);
      var numbered = trimmed.match(/^\d+\.\s+(.*)$/);

      if (heading) {
        // "### Care" is a heading line, shown bold, not as "###".
        flushList();
        flushPara();
        html += '<p><strong>' + heading[1].replace(/\s+#+$/, '') + '</strong></p>';
      } else if (bullet) {
        flushPara();
        if (listType !== 'ul') { flushList(); listType = 'ul'; }
        listItems.push(bullet[1]);
      } else if (numbered) {
        flushPara();
        if (listType !== 'ol') { flushList(); listType = 'ol'; }
        listItems.push(numbered[1]);
      } else if (trimmed === '') {
        flushList();
        flushPara();
      } else {
        flushList();
        paraLines.push(trimmed);
      }
    });
    flushList();
    flushPara();

    return html || '<p></p>';
  }

  /** The streamed text so far, less a trailing markdown construct that is still open. */
  function holdBackOpenMarkdown(t) {
    var cut = t.length;
    if ((t.split('**').length - 1) % 2) cut = Math.min(cut, t.lastIndexOf('**'));
    else if (/(^|[^*])\*$/.test(t)) cut = Math.min(cut, t.length - 1);   // maybe the first half of '**'
    if ((t.split('`').length - 1) % 2) cut = Math.min(cut, t.lastIndexOf('`'));
    var ob = t.lastIndexOf('[');
    if (ob > -1) {
      var rest = t.slice(ob);
      if (/^\[[^\]\n]*$/.test(rest) || /^\[[^\]\n]*\]$/.test(rest) || /^\[[^\]\n]*\]\([^)\s]*$/.test(rest)) {
        cut = Math.min(cut, ob);
      }
    }
    return t.slice(0, cut);
  }

  /** The answer as a screen reader should hear it: no markdown markers. */
  function plainAnswer(t) {
    return String(t || '').replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1').replace(/[*_#`>]/g, '');
  }

  /** The shopper asked the OS for less motion (D-042, D-127). */
  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  /* --- Colour, for brand_color (D-124) ------------------------------------
   * A merchant's brand colour is a surface colour. The text on it, and the
   * shade of it that can be used AS text on the widget's light surfaces, are
   * worked out here by WCAG relative luminance, so a light brand (#FFD400)
   * gets black text and a darker yellow for links and prices, not white on
   * yellow at 1.4:1. */
  function parseColor(c) {
    var m = String(c || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      var h = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = String(c || '').trim().match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
    if (m) return [+m[1], +m[2], +m[3]].map(function (v) { return Math.min(255, v); });
    return null;
  }
  function luminance(rgb) {
    var a = rgb.map(function (v) {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }
  function contrastRatio(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function toHex(rgb) {
    return '#' + rgb.map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join('');
  }
  /** Any CSS colour as [r, g, b]: #hex and rgb() directly, anything else the
      browser accepts ('teal', hsl(), #rrggbbaa) read back from a probe --
      Release 1 put brand_color straight into --quynt-brand, so every form
      worked, and a merchant's 'teal' must not fall back to orange. */
  function resolveColor(c) {
    var rgb = parseColor(c);
    if (rgb) return rgb;
    try {
      var probe = document.createElement('span');
      probe.style.color = String(c || '');
      if (!probe.style.color) return null;   // not a colour the browser accepts
      probe.style.display = 'none';
      (document.body || document.documentElement).appendChild(probe);
      var computed = getComputedStyle(probe).color;
      probe.parentNode.removeChild(probe);
      return parseColor(computed);
    } catch (_) { return null; }
  }
  // The brand_color the backend serves when a merchant has not set one
  // (widget_config.DEFAULTS). It is the platform's colour, not a merchant's
  // choice, and white on it is 4.497:1 -- just under AA -- so the palette
  // would put BLACK text on every default merchant's launcher, header and
  // Send. It means "no override": the default palette below (#C9460E,
  // white text) applies.
  var SERVED_DEFAULT_BRAND = '#d1490f';
  var BG_LIGHT = [239, 241, 236];   // --quynt-bg, the darkest light surface text sits on
  /** Palette for a brand colour, or null when it can't be read. */
  function brandPalette(color) {
    var rgb = resolveColor(color);
    if (!rgb) return null;
    var white = [255, 255, 255], black = [0, 0, 0];
    var onBrand = contrastRatio(rgb, white) >= contrastRatio(rgb, black) ? '#FFFFFF' : '#000000';
    // As text on the light surfaces: darken towards black until it reads.
    var text = rgb.slice();
    for (var i = 0; i < 40 && contrastRatio(text, BG_LIGHT) < 4.6; i++) {
      text = text.map(function (v) { return v * 0.92; });
    }
    // As a graphic on the input bar (the Send face's bubble): the brand
    // itself when it reads at 3:1 on white (WCAG 1.4.11), else darkened
    // until it does; the eyes on it black or white by contrast.
    var mark = rgb.slice();
    for (i = 0; i < 40 && contrastRatio(mark, white) < 3.1; i++) {
      mark = mark.map(function (v) { return v * 0.92; });
    }
    var onMark = contrastRatio(mark, white) >= contrastRatio(mark, black) ? '#FFFFFF' : '#000000';
    // The face's rim (--quynt-face-rim): white, which keeps a dark bubble's
    // edge on a dark page; on a brand under 3:1 on white (#FFD400, white)
    // the mark, which keeps its edge on a white page (WCAG 1.4.11). Such a
    // brand is over 7:1 on black, so on a dark page the bubble itself reads.
    var rim = contrastRatio(rgb, white) < 3 ? toHex(mark) : '#FFFFFF';
    // Dark-mode accent (--quynt-dark-accent): lighten towards white until
    // >= 5.2:1 against Dark Field's #152420 surface (chips, prices, links, Send face).
    var darkBg = [21, 36, 32];
    var darkAccent = rgb.slice();
    for (i = 0; i <= 40 && contrastRatio(darkAccent, darkBg) < 5.2; i++) {
      var t = i / 40;
      darkAccent = rgb.map(function (v) { return v + (255 - v) * t; });
    }
    var darkOnMark = contrastRatio(darkAccent, white) >= contrastRatio(darkAccent, black) ? '#FFFFFF' : '#000000';
    return { brand: toHex(rgb), onBrand: onBrand, text: toHex(text), mark: toHex(mark), onMark: onMark,
      rim: rim, darkAccent: toHex(darkAccent), darkOnMark: darkOnMark };
  }

  /* Fallback symbols for the Intl-unavailable path. Keyed by the same codes
     services/currency.py knows; an unknown code falls back to the code itself
     ("SEK 120"), which is never wrong -- unlike guessing "$". */
  var CURRENCY_SYMBOLS = {
    USD: '$', INR: '\u20b9', EUR: '\u20ac', GBP: '\u00a3', JPY: '\u00a5',
    AUD: 'A$', CAD: 'C$', SGD: 'S$', AED: 'AED '
  };

  /** Format a price number to a locale-appropriate currency string.
      Defaults to the MERCHANT's currency, never to USD: defaulting to '$'
      is what showed a ₹999 plant as "$999.00" on an INR storefront. */
  // Grouping by currency (D-116): rupees group in lakhs and crores
  // (\u20b91,00,000), which en-US wrote as \u20b9100,000.
  var PRICE_LOCALES = { INR: 'en-IN' };
  var priceFormats = {};
  function formatPrice(amount, currency) {
    if (amount == null || isNaN(amount)) amount = 0;
    currency = currency || CONFIG.currency || 'USD';
    try {
      var fmt = priceFormats[currency];
      if (!fmt) {
        fmt = priceFormats[currency] = new Intl.NumberFormat(PRICE_LOCALES[currency] || 'en-US', {
          style: 'currency',
          currency: currency
        });
      }
      return fmt.format(amount);
    } catch (_) {
      var sym = CURRENCY_SYMBOLS[currency] || (currency + ' ');
      return sym + Number(amount).toFixed(2);
    }
  }

  /* ---------------------------------------------------------------
   * 3. INJECT STYLES
   * --------------------------------------------------------------- */

  // A phone held upright: where the chat is full-screen (the 640px Mobile
  // Responsive breakpoint) and the screen is tall enough to spare its bottom
  // centre (D-145's 400px: a phone on its side or 400% zoom keeps the
  // corner). launcher_position 'center' applies only here; the CSS below and
  // isCenterLauncher() both read this one string, so they cannot drift apart.
  var CENTER_MQ = '(max-width: 640px) and (min-height: 401px)';

  var STYLES = /* css */ `
/* =================================================================
   QUYNT AI Overlay — Scoped Styles
   All classes prefixed with .quynt- to avoid conflicts.
   ================================================================= */

/* --- CSS Custom Properties --- */
:root {
  /* Every pair below clears WCAG AA (4.5:1) for the text drawn on it (D-123).
     --quynt-brand / --quynt-accent are SURFACES, with --quynt-on-brand text on
     them; --quynt-brand-text / --quynt-accent-text are the brand as TEXT (and
     outlines) on the light surfaces (white, --quynt-bg). The old accent,
     #FF6B24, measured 2.85:1 under white text and 2.5:1 as text on white.
     applyConfig() derives all of them from a merchant's brand_color (D-124). */
  --quynt-brand: #C9460E;
  --quynt-brand-dark: #9A3609;
  --quynt-brand-text: #9A3609;
  --quynt-on-brand: #FFFFFF;
  /* Behind small text on the brand (the header's AI label, "New chat", the
     cart total): darkens it under white text, lightens it under black
     (applyConfig), so the text clears 4.5:1 on any brand colour. */
  --quynt-brand-scrim: rgba(0, 0, 0, 0.28);
  --quynt-accent: #C2410C;
  --quynt-accent-light: #C2410C;
  --quynt-accent-text: #9A3609;
  --quynt-dark-accent: #F2703A;
  --quynt-focus: #0F1210;
  --quynt-danger: #B91C1C;
  --quynt-success: #047857;
  --quynt-bg: #EFF1EC;
  --quynt-text: #0F1210;
  --quynt-text-secondary: #3D4438;
  --quynt-text-muted: #4A5145;
  --quynt-border: #DDE2D6;
  --quynt-white: #ffffff;
  --quynt-shadow: 0 8px 32px rgba(0, 0, 0, 0.12);
  --quynt-radius: 16px;
  --quynt-radius-sm: 10px;
  --quynt-transition: 300ms cubic-bezier(0.4, 0, 0.2, 1);
}

/* Scoped resets. The widget is embedded on arbitrary host pages (WordPress
   themes especially often ship a reset like "button, input, select,
   textarea { font: inherit; margin: 0; }") — without pinning these down
   ourselves, form elements like .quynt-input-area__field inherit the
   host page's font-family/line-height/margin, which combined with our
   fixed padding is exactly what pushes placeholder/typed text outside
   the input's visible rounded box. Scoped to .quynt- elements only, so
   none of this leaks out and affects the host page itself. */
.quynt-trigger,
.quynt-overlay,
.quynt-overlay *,
.quynt-overlay *::before,
.quynt-overlay *::after {
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: normal;
  /* Same host-page-leakage problem as above, but for text casing: sites
     that style their own <button>s uppercase (quynt.com's CTAs do) also
     uppercase every button label inside the widget — suggestion chips,
     Add to Cart, etc. — since these are plain <button> elements, not
     shadow-DOM isolated. !important because the host page's own button
     rule can carry higher specificity than a plain class selector here
     (confirmed live on quynt.com — a plain override lost the cascade). */
  text-transform: none !important;
  /* Not !important (D-148): a shopper's own text-spacing override (WCAG
     1.4.12, e.g. a letter-spacing bookmarklet or user style) has to win. */
  letter-spacing: normal;
}

/* Two elements intentionally want uppercase styling (full definitions
   further below); re-assert it here since an !important rule can only
   be beaten by another !important rule, and the reset above is
   !important. Their letter-spacing is ordinary cascade (defined below). */
.quynt-header__logo,
.quynt-compare__header {
  text-transform: uppercase !important;
}

.quynt-overlay input,
.quynt-overlay button,
.quynt-overlay textarea {
  margin: 0 !important;
  -webkit-appearance: none;
  appearance: none;
}

/* ...and the widget's own margins on its buttons, re-asserted the same way:
   a plain margin loses to the reset above. It had quietly zeroed them all
   (overlap audit OV-01): New chat, the cart and the close touched, with the
   cart's badge over the close; inline "Add to cart" ran into the product
   name, "Add all to cart" into the cards, and Remove / Retry lost the auto
   margin that puts them at the end of their row. The header's controls are
   spaced with a gap on their row instead (below), which no host rule can
   reach. */
.quynt-overlay .quynt-inline-cart { margin: 0 2px 0 6px !important; }
.quynt-overlay .quynt-products__addall { margin-top: 8px !important; }
.quynt-overlay .quynt-cart-drawer__retry,
.quynt-overlay .quynt-cart-item__remove { margin-left: auto !important; }

/* Host themes restyle every <button> on hover, focus and press. Astra (live
   on mindfulpartnergrowth.com): "button:hover, button:focus { color: #fff;
   background-color: <theme>; border-color: <theme> }". At (0,1,1) that
   outranks each control's own resting rule (one class, 0,1,0), so the
   launcher's transparent border became a blue box that stayed for as long
   as the launcher kept focus after a click, the cart drawer's close went
   white on white, and the chips lost their outline. Each control's resting
   colours are re-asserted here at (0,1,2) -- "html body" and the control's
   own selector: above a theme's type-level button states, still below the
   widget's own :hover, pressed and variant rules (two classes, 0,2,0), which
   keep working as before. Modifiers follow their base so they still win.
   Forced colours keep their system-colour rules (not matched here).
   Keep in step: change a control's resting colours, change its line here
   (backend/tests/test_widget_host_button_states.py checks they match). */
@media (forced-colors: none) {
  html body .quynt-trigger { border-color: transparent; background-color: var(--quynt-brand); color: var(--quynt-on-brand); box-shadow: 0 14px 28px -10px rgba(15, 18, 16, 0.45), 0 2px 8px rgba(15, 18, 16, 0.18); }
  html body .quynt-header__cart { border-color: transparent; background-color: rgba(255, 255, 255, 0.12); color: var(--quynt-on-brand); }
  html body .quynt-header__cart--total { background-color: var(--quynt-brand-scrim); }
  html body .quynt-header__close { border-color: transparent; background-color: rgba(255, 255, 255, 0.12); color: var(--quynt-on-brand); }
  html body .quynt-header__dock { border-color: transparent; background-color: rgba(255, 255, 255, 0.12); color: var(--quynt-on-brand); }
  html body .quynt-header__new { border-color: transparent; background-color: var(--quynt-brand-scrim); color: var(--quynt-on-brand); }
  html body .quynt-suggestions__chip { border-color: var(--quynt-accent-text); background-color: transparent; color: var(--quynt-accent-text); }
  html body .quynt-offer__chip { border-color: var(--quynt-brand-text); background-color: transparent; color: var(--quynt-brand-text); }
  html body .quynt-input-area__send { border-color: transparent; background-color: transparent; color: var(--quynt-on-brand); }
  html body .quynt-feedback__btn { border-color: transparent; background-color: transparent; color: var(--quynt-text-secondary); }
  html body .quynt-retry__btn { border-color: rgba(15, 23, 42, 0.15); background-color: #fff; color: #1a1a2e; }
  html body .quynt-stepper__btn { background-color: var(--quynt-accent); color: var(--quynt-on-brand); }
  html body .quynt-product-card__btn { border-color: transparent; }
  html body .quynt-product-card__btn--cart { background-color: var(--quynt-accent); color: var(--quynt-on-brand); }
  html body .quynt-product-card__btn--view { border-color: var(--quynt-border); background-color: transparent; color: var(--quynt-text-secondary); }
  html body .quynt-product-card__option { border-color: var(--quynt-accent-text); background-color: transparent; color: var(--quynt-accent-text); box-shadow: none; }
  html body .quynt-product-card__option--added { border-color: var(--quynt-success); background-color: var(--quynt-success); color: #fff; }
  html body .quynt-products__addall { border-color: var(--quynt-accent-text); background-color: transparent; color: var(--quynt-accent-text); }
  html body .quynt-inline-cart { border-color: var(--quynt-accent-text); background-color: transparent; color: var(--quynt-accent-text); }
  html body .quynt-inline { border-color: rgba(15, 23, 42, 0.12); background-color: var(--quynt-white, #fff); color: #1a1a2e; }
  html body .quynt-cart-drawer__close { border-color: transparent; background-color: transparent; color: var(--quynt-text-secondary); }
  html body .quynt-cart-drawer__checkout { background-color: transparent; color: var(--quynt-on-brand); }
  html body .quynt-cart-drawer__retry { border-color: currentColor; background-color: transparent; color: inherit; }
  html body .quynt-cart-item__qty-btn { border-color: var(--quynt-border); background-color: var(--quynt-white); color: var(--quynt-text); }
  html body .quynt-cart-item__remove { border-color: transparent; background-color: transparent; color: var(--quynt-danger); }
  html body .quynt-calc__go { border-color: transparent; background-color: var(--quynt-brand); color: var(--quynt-on-brand); }
  html body .quynt-calc__tab { border-color: var(--quynt-border); background-color: transparent; color: var(--quynt-text-muted); }
  html body .quynt-calc__tab--on { border-color: var(--quynt-brand-text); color: var(--quynt-brand-text); }
  html body .quynt-lead__send { border-color: transparent; background-color: var(--quynt-brand); color: var(--quynt-on-brand); }
  html body .quynt-lead__skip { border-color: transparent; background-color: transparent; color: var(--quynt-text-muted); }
  html body .quynt-contact-cta__btn { background-color: var(--quynt-white); color: var(--quynt-brand-text); }
  html body .quynt-continue__open { background-color: transparent; color: inherit; }
  html body .quynt-nudge__close { background-color: transparent; color: #64748b; }
}

/* --- Trigger Button --- */
.quynt-trigger {
  position: fixed;
  bottom: 24px;
  right: 24px;
  z-index: 999999;
  /* 68px, and wider only for a label with a word longer than that: the
     launcher is as wide as its longest word (min-content), up to 144px
     (a 16-letter store name), and a longer word breaks. At a fixed 68px,
     "Ask Bangaloreagrico" ran out of the button onto the store's page and
     off the screen (overlap audit OV-02); every label that fitted before
     is laid out as before. */
  width: -webkit-min-content;
  width: min-content;
  min-width: 68px;
  max-width: 144px;
  min-height: 68px;
  border-radius: 20px;
  border: 1px solid transparent;
  cursor: pointer;
  background: radial-gradient(140% 180% at 12% -30%, rgba(255,255,255,.30), transparent 55%), var(--quynt-brand);
  color: var(--quynt-on-brand);
  box-shadow: 0 14px 28px -10px rgba(15, 18, 16, 0.45), 0 2px 8px rgba(15, 18, 16, 0.18);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 10px 8px 9px;
  transition: transform 0.2s ease, box-shadow 0.2s ease;
  /* Three pulses, then still (D-043): an endless box-shadow animation kept
   * the host page painting for as long as it was open. */
  animation: quynt-pulse 3s ease-in-out 3;
  -webkit-tap-highlight-color: transparent;
}

/* D-040: a visible keyboard focus ring on every widget control. Dark on the
   light surfaces, white on the brand ones (header, launcher); both at least
   3:1 against what is behind them. :focus-visible, so a mouse click draws
   nothing. */
.quynt-trigger:focus-visible {
  outline: 3px solid var(--quynt-focus);
  outline-offset: 3px;
  box-shadow: 0 0 0 3px #fff;
}
.quynt-overlay button:focus-visible,
.quynt-overlay a:focus-visible,
.quynt-overlay input:focus-visible,
.quynt-overlay [tabindex]:focus-visible,
.quynt-nudge button:focus-visible,
.quynt-inline:focus-visible {
  outline: 2px solid var(--quynt-focus);
  outline-offset: 2px;
}
.quynt-overlay .quynt-header button:focus-visible {
  outline-color: var(--quynt-on-brand);
}
/* The chat log takes focus only as a parking spot (tabindex=-1) when the
   control a shopper used goes away; it is not a control itself. */
.quynt-overlay .quynt-chat:focus { outline: none; }

.quynt-trigger:hover {
  transform: scale(1.06);
  box-shadow: 0 16px 32px -8px rgba(15, 18, 16, 0.5), 0 2px 8px rgba(15, 18, 16, 0.22);
}

.quynt-trigger:active {
  transform: scale(0.96);
}

.quynt-trigger svg {
  width: 28px;
  height: 28px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.quynt-trigger__mark {
  width: 36px;
  height: 36px;
  flex: none;
  background: #FFFFFF;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 3px rgba(15, 18, 16, 0.3);
}

.quynt-trigger__spin {
  width: 26px;
  height: 26px;
  display: block;
  animation: quynt-mark-spin 5.2s cubic-bezier(.45,0,.2,1) infinite;
}

.quynt-trigger__spin img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  align-self: center !important;
}

.quynt-trigger__label {
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--quynt-on-brand);
  line-height: 1;
  /* Inside the button whatever the label (OV-02): break-word, not
     anywhere, so the button's min-content width is still the longest
     word (above). The merchant's words keep their own direction (OV-14). */
  max-width: 100%;
  overflow-wrap: break-word;
  text-align: center;
  unicode-bidi: plaintext;
}

@keyframes quynt-pulse {
  0%, 100% { box-shadow: 0 14px 28px -10px rgba(15, 18, 16, 0.45), 0 2px 8px rgba(15, 18, 16, 0.18); }
  50%      { box-shadow: 0 16px 34px -8px rgba(15, 18, 16, 0.58), 0 2px 8px rgba(15, 18, 16, 0.22); transform: scale(1.03); }
}

@keyframes quynt-mark-spin {
  0%   { transform: rotate(0deg)   scale(1); }
  35%  { transform: rotate(150deg) scale(1.16); }
  50%  { transform: rotate(180deg) scale(1.16); }
  85%  { transform: rotate(330deg) scale(1); }
  100% { transform: rotate(360deg) scale(1); }
}

/* Hide trigger when overlay is open */
.quynt-trigger--hidden {
  pointer-events: none;
  opacity: 0;
  transform: scale(0.6);
  transition: opacity 0.2s ease, transform 0.2s ease;
}

/* Not on the store's cart and checkout pages (or the merchant's
   hide_on_paths): the shopper is paying, and a launcher over the order
   summary is in the way. The panel still opens from [data-hollou-open]. */
.quynt-trigger.quynt-trigger--offpage { display: none !important; }

/* --- Face launcher (launcher_style: 'face') ------------------------------
 * Face 2.0, our own character, not a copy of anyone's: a rounded speech
 * bubble in the store's brand colour with two pill eyes (a glint in each)
 * and a small solid mouth, and the store's launcher_label in a pill beside
 * it. Inline SVG and CSS only; solid shapes on the 64-unit grid (exact at
 * 64px, legible at 24 in Send). States are classes on the button (the
 * launcher, or Send), set in section 8b, and move only transform and
 * opacity: glance (the eyes toward --quynt-gx/gy, the head 40% as far; on
 * Send, listening), blink, nod, smile, wink, curious (a tilt, an "o"),
 * thinking (dots for a mouth) and happy (a squint, a grin, one hop). Hover
 * or keyboard focus smiles and winks; under Reduce Motion nothing moves.
 * ---------------------------------------------------------------------- */
.quynt-trigger.quynt-trigger--face {
  width: auto;
  min-width: 0;
  max-width: none;
  min-height: 0;
  padding: 0;
  gap: 8px;
  flex-direction: row-reverse;
  align-items: center;
  background: none;
  box-shadow: none;
  border-radius: 32px;
  animation: none;
}
.quynt-trigger.quynt-trigger--face.quynt-pos-left { flex-direction: row; }
.quynt-trigger.quynt-trigger--face:hover { transform: scale(1.04); box-shadow: none; }
/* D-040's two-tone ring, back on the face. The two rules above clear the
   icon launcher's shadow and are as specific as .quynt-trigger:focus-visible
   and later, so they also took its white halo: on a dark store only the dark
   outline was left, over a transparent button -- no visible focus at all
   (WCAG 2.4.7, 1.4.11). The halo fills the 3px between the button and the
   outline, so one of the two rings is at least 3:1 on any background.
   (Forced colours drop box-shadow and keep D-148's Highlight outline.) */
.quynt-trigger.quynt-trigger--face:focus-visible { box-shadow: 0 0 0 3px #fff; }
/* 64px, 1:1 with the viewBox (58 in Face 1.0); 60px on a phone. */
.quynt-trigger--face .quynt-trigger__mark,
.quynt-trigger .quynt-face {
  width: 64px;
  height: 64px;
}
.quynt-trigger--face .quynt-trigger__mark {
  background: none;
  border-radius: 0;
  box-shadow: none;
}
.quynt-trigger--face .quynt-trigger__label {
  background: var(--quynt-brand);
  color: var(--quynt-on-brand);
  font-size: 11px;
  letter-spacing: 0.06em;
  line-height: 1.2;
  padding: 7px 12px;
  /* 18px, not 999px: a one-line pill looks the same (the radius clamps to
     half its height), and a two-line one is a rounded box. */
  border-radius: 18px;
  /* The bubble's rim, so a pill keeps its edge on a page its own colour. */
  box-shadow: 0 0 0 1.5px var(--quynt-face-rim, #FFFFFF), 0 6px 16px -6px rgba(15, 18, 16, 0.45);
  /* The whole label the control plane accepts (24 characters) on one line
     where the screen has room, on two where it has not -- never cut. At a
     fixed 180px with an ellipsis, "Ask the Mangosteen Guide" read "ASK THE
     MANGOSTEEN…" on every page, and it is the launcher's only visible label
     (overlap audit OV-03). The 110px is the face, the gap and the
     launcher's offset from the screen's edge. */
  max-width: min(240px, calc(100vw - 110px));
  overflow-wrap: break-word;
  text-align: center;
}
/* Under 300px (a phone at 150% page zoom) the face goes alone: the pill
   would push it off the other edge. The label is still its accessible
   name (launcherName). */
@media (max-width: 299px) {
  .quynt-trigger--face .quynt-trigger__label { display: none; }
}
/* .quynt-trigger .quynt-face, not .quynt-face: .quynt-trigger svg (the
   icon's 28px stroke style) would otherwise win. */
.quynt-trigger .quynt-face {
  display: block;
  overflow: visible;
  fill: none;
  stroke: none;
  filter: drop-shadow(0 6px 10px rgba(15, 18, 16, 0.28));
}
@media (max-width: 640px) {
  .quynt-trigger--face .quynt-trigger__mark,
  .quynt-trigger .quynt-face { width: 60px; height: 60px; }
}
/* The rim: white, or on a brand under 3:1 on white its --quynt-mark shade
   (brandPalette), so the bubble has a 3:1 edge on any page (WCAG 1.4.11).
   The tail points at the page, so it flips with the launcher on the left. */
.quynt-face__bubble { fill: var(--quynt-brand); stroke: var(--quynt-face-rim, #FFFFFF); stroke-width: 2; stroke-linejoin: round; }
.quynt-trigger.quynt-pos-left .quynt-face__bubble { transform: scaleX(-1); transform-origin: 32px 32px; }
.quynt-face__look { transform-origin: 32px 30px; }
.quynt-face__eye,
.quynt-face__mouth,
.quynt-face__o,
.quynt-face__dots { fill: var(--quynt-on-brand); }
/* The store's own rules leave it alone: a theme's "svg rect" or "svg path"
   fill (or "svg circle" stroke) beats a paint a shape only inherits, and
   would recolour the eyes and the mouth. The shapes with no class of their
   own (the eyes, the mouth, the cheeks, the dots, the squint) take theirs
   from their group; the glint, the tongue and the "o" have no outline. */
.quynt-face g > :not([class]) { fill: inherit; stroke: inherit; }
.quynt-face__glint,
.quynt-face__tongue,
.quynt-face__o { stroke: none; }
/* A highlight in a dark eye, nothing in a white one. Blush and tongue show
   only while it smiles. */
.quynt-face__glint { fill: #FFFFFF; }
.quynt-face__cheeks,
.quynt-face__tongue { fill: #FF6B8B; opacity: 0; }
.quynt-face__happy {
  fill: none;
  stroke: var(--quynt-on-brand);
  stroke-width: 3.4;
  stroke-linecap: round;
  opacity: 0;
}
.quynt-face__dots { opacity: 0; }
.quynt-face__eye,
.quynt-face__mouth,
.quynt-face__o,
.quynt-face__dots circle { transform-box: fill-box; transform-origin: center; }
.quynt-face__mouth { transform-origin: 50% 0; }   /* it opens downward */
.quynt-face__o { transform: scale(0); }
/* Into a state with a little overshoot (a change of expression reads as
   life, not a slide); back to rest a little faster. */
.quynt-face * { transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.14s ease; }
[class*="quynt-face--"] .quynt-face *,
.quynt-trigger--face:is(:hover, :focus-visible) .quynt-face * {
  transition-duration: 0.3s, 0.18s;
  transition-timing-function: cubic-bezier(0.34, 1.36, 0.64, 1), ease;
}

.quynt-face--blink .quynt-face__eye { animation: quynt-face-blink 0.2s ease-in-out 1; }
.quynt-face--nod .quynt-face__look { animation: quynt-face-nod 0.5s ease-in-out 1; }
/* The eyes travel the whole vector, the rest of the face 40%: a head turn. */
.quynt-face--glance .quynt-face__look { transform: translate(calc(var(--quynt-gx, -4px) * 0.4), calc(var(--quynt-gy, -2px) * 0.4)); }
.quynt-face--glance .quynt-face__eyes { transform: translate(calc(var(--quynt-gx, -4px) * 0.6), calc(var(--quynt-gy, -2px) * 0.6)); }
.quynt-face--smile .quynt-face__eye,
:is(.quynt-face--wink, .quynt-trigger--face:focus-visible) .quynt-face__eye--l { transform: translateY(-1px) scaleY(0.82); }
:is(.quynt-face--wink, .quynt-trigger--face:focus-visible) .quynt-face__eye--r { transform: scaleY(0.16); }
:is(.quynt-face--smile, .quynt-face--wink, .quynt-trigger--face:focus-visible) .quynt-face__mouth { transform: scale(1.5, 1.6); }
:is(.quynt-face--smile, .quynt-face--wink, .quynt-face--happy, .quynt-trigger--face:focus-visible) .quynt-face__tongue { opacity: 1; }
:is(.quynt-face--smile, .quynt-face--wink, .quynt-face--happy, .quynt-trigger--face:focus-visible) .quynt-face__cheeks { opacity: 0.7; }
/* Pointed at with a mouse: the same smile and wink. Not on a touch screen,
   where a tap leaves :hover on the launcher (iOS keeps it until the next
   tap elsewhere), so the face would stay winking after the chat closed,
   and where a hover that shows something (the tongue, the blush) can make
   iOS take the first tap as a hover only. */
@media (hover: hover) {
  .quynt-trigger--face:hover .quynt-face__eye--l { transform: translateY(-1px) scaleY(0.82); }
  .quynt-trigger--face:hover .quynt-face__eye--r { transform: scaleY(0.16); }
  .quynt-trigger--face:hover .quynt-face__mouth { transform: scale(1.5, 1.6); }
  .quynt-trigger--face:hover .quynt-face__tongue { opacity: 1; }
  .quynt-trigger--face:hover .quynt-face__cheeks { opacity: 0.7; }
}
.quynt-face--curious .quynt-face__look { transform: rotate(-8deg); }
.quynt-face--curious .quynt-face__eye--l { transform: scale(1.12, 1.16); }
.quynt-face--curious .quynt-face__eye--r { transform: translateY(1px) scaleY(0.78); }
.quynt-face--curious .quynt-face__mouth { opacity: 0; transform: scale(0.4, 0.3); }
.quynt-face--curious .quynt-face__o { transform: none; }
/* Send while the shopper types (its glance): listening. */
.quynt-input-area__send.quynt-face--glance .quynt-face__eye { transform: scale(1.08, 1.14); }
.quynt-input-area__send.quynt-face--glance .quynt-face__mouth { transform: scale(0.7, 0.8); }
.quynt-face--thinking .quynt-face__eyes { transform: translate(2px, -3px); }
.quynt-face--thinking .quynt-face__mouth { opacity: 0; transform: scale(0.5, 0.3); }
.quynt-face--thinking .quynt-face__dots { opacity: 1; }
.quynt-face--thinking .quynt-face__dots circle { animation: quynt-face-dot 1.1s ease-in-out infinite; }
.quynt-face--thinking .quynt-face__dots circle:nth-child(2) { animation-delay: 0.15s; }
.quynt-face--thinking .quynt-face__dots circle:nth-child(3) { animation-delay: 0.3s; }
/* On the launcher (the chat closed mid-answer) three bounces, then the dots
   hold: nothing on the page moves for over 5 s (WCAG 2.2.2). In the open
   chat they bounce while the input waits, a progress indicator. */
.quynt-trigger.quynt-face--thinking .quynt-face__dots circle { animation-iteration-count: 3; }
.quynt-face--happy .quynt-face__eye { opacity: 0; }
.quynt-face--happy .quynt-face__happy { opacity: 1; }
/* .quynt-face in the middle: as specific as the focus and hover smile
   above, and later, so the grin still shows on a focused launcher (focus
   comes back to it as the chat closes, just when the squint plays). */
.quynt-face--happy .quynt-face .quynt-face__mouth { transform: scale(1.7, 2.1); }
.quynt-face--happy .quynt-face { animation: quynt-face-hop 0.5s cubic-bezier(0.3, 0.7, 0.4, 1) 1; }

@keyframes quynt-face-blink {
  0%, 100% { transform: scaleY(1); }
  45%, 55% { transform: scaleY(0.1); }
}
@keyframes quynt-face-dot {
  0%, 60%, 100% { transform: translateY(0); }
  30%           { transform: translateY(-3px); }
}
@keyframes quynt-face-nod { 40% { transform: translateY(2px); } }
@keyframes quynt-face-hop { 40% { transform: translateY(-4px) scale(1.04); } }

/* --- Peek launcher (launcher_style: 'peek') ------------------------------
 * The face machinery (states, idle life, Send) drawing a round character
 * with white eyes and dark pupils, which peeks up from the screen's bottom
 * edge: only its top shows at rest (--quynt-peek-gap is the launcher's
 * distance from that edge, set by placePeek). It comes all the way up while
 * the invitation shows and under a pointer or keyboard focus, and sinks
 * back to peeking when the invitation goes. The
 * offset is on the mark, not the SVG: the SVG's own transform is the happy
 * hop. The label pill steps aside while the invitation speaks for it.
 * ---------------------------------------------------------------------- */
.quynt-trigger--peek .quynt-trigger__mark {
  transform: translateY(calc(var(--quynt-peek-gap, 24px) + 34%));
  transition: transform 0.45s cubic-bezier(0.34, 1.36, 0.64, 1);
  animation: quynt-peek-in 0.8s cubic-bezier(0.34, 1.3, 0.64, 1) 0.9s backwards;
}
.quynt-trigger--peek.quynt-peek--talking .quynt-trigger__mark { transform: none; }
.quynt-trigger--peek:is(:hover, :focus-visible) .quynt-trigger__mark { transform: none; }
/* A store button or link under it (peekShy): only its eyes peek up, and it
   does not rise to ask, so the store's own button keeps its taps (found on
   quynt.com and hollou.ai phones, 2026-09-30). A pointer still raises it. */
.quynt-trigger--peek.quynt-peek--shy .quynt-trigger__mark,
.quynt-trigger--peek.quynt-peek--shy.quynt-peek--talking .quynt-trigger__mark { transform: translateY(calc(var(--quynt-peek-gap, 24px) + 58%)); }
.quynt-trigger--peek.quynt-peek--shy:is(:hover, :focus-visible) .quynt-trigger__mark { transform: none; }
/* Even its eyes would sit on a store's control (one along the bottom edge,
   where it peeks from): it tucks below the edge and takes no taps until the
   page moves (peekShy). Keyboard focus still brings it up. */
.quynt-trigger--peek.quynt-peek--tucked .quynt-trigger__mark,
.quynt-trigger--peek.quynt-peek--tucked.quynt-peek--talking .quynt-trigger__mark { transform: translateY(calc(var(--quynt-peek-gap, 24px) + 115%)); pointer-events: none; }
.quynt-trigger--peek.quynt-peek--tucked .quynt-trigger__label { visibility: hidden; pointer-events: none; }
.quynt-trigger--peek.quynt-peek--tucked:focus-visible .quynt-trigger__mark { transform: none; }
.quynt-trigger--peek.quynt-peek--tucked:focus-visible .quynt-trigger__label { visibility: visible; }
/* Only what shows takes taps: the launcher's own box stays where the risen
   character would be, and above a peeking one it is empty -- it took the
   taps meant for the store's page under it (a "Connect" button, 30 Sep).
   So the box lets them through, and the character and its label take them
   (a click on either still reaches the launcher's handler). */
.quynt-trigger.quynt-trigger--peek { pointer-events: none; }
.quynt-trigger--peek .quynt-trigger__mark,
.quynt-trigger--peek .quynt-trigger__label { pointer-events: auto; }
/* A steady place for the pointer: under the risen character, down to the
   screen's edge where it peeked from. Without it the rising character left
   the pointer on nothing, it sank back under the pointer, rose again -- a
   shake. On the character itself, so it is only as wide as the character
   and sits off screen while it peeks. It sinks back only after a moment. */
.quynt-trigger--peek .quynt-trigger__mark { position: relative; }
.quynt-trigger--peek .quynt-trigger__mark::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: calc(var(--quynt-peek-gap, 24px) + 60%);
}
.quynt-trigger--peek.quynt-peek--lifted .quynt-trigger__mark::after { display: none; }
.quynt-trigger--peek:not(:hover):not(:focus-visible):not(.quynt-peek--talking) .quynt-trigger__mark { transition-delay: 0.2s; }
.quynt-trigger--peek.quynt-peek--talking .quynt-trigger__label { display: none; }
/* The label sits low beside the peeking head (rising with it); centred on
   a phone, where the head would sit on it, the character goes alone. */
.quynt-trigger--peek .quynt-trigger__label {
  transform: translateY(calc(var(--quynt-peek-gap, 24px) + 10px));
  transition: transform 0.45s cubic-bezier(0.34, 1.36, 0.64, 1);
}
.quynt-trigger--peek:is(:hover, :focus-visible) .quynt-trigger__label { transform: none; }
.quynt-trigger--peek.quynt-peek--centred .quynt-trigger__label { display: none; }
/* Moved up by the widget (above a cart or cookie bar, or the keyboard):
   there is no edge to peek from, so the character shows whole. */
.quynt-trigger--peek.quynt-peek--lifted .quynt-trigger__mark,
.quynt-trigger--peek.quynt-peek--lifted .quynt-trigger__label { transform: none; animation: none; }
.quynt-nudge.quynt-nudge--peek.quynt-peek--lifted { translate: none; }
.quynt-trigger.quynt-trigger--peek:hover { transform: none; }
@keyframes quynt-peek-in { from { transform: translateY(calc(var(--quynt-peek-gap, 24px) + 105%)); } }
/* White eyes on any body; outlined in the brand's own text colour, so on
   a white or pale brand (dark text) they keep their edge, and on a dark
   one the white outline simply disappears into the white. */
.quynt-face__sclera { fill: #FFFFFF; stroke: var(--quynt-on-brand, #1B1D1C); stroke-width: 1.5; }
.quynt-face__pupil { fill: #1B1D1C; stroke: none; }
/* The peek character is yellow on every store (founder's call, 2026-09-29):
   the colour everyone reads as a friendly face, and one that stands apart
   from the store's own buttons, where the brand colour blended in. A dark
   gold rim gives it a 3:1 edge on a white page (yellow alone is 1.6:1), and
   its mouth, squint and dots are dark on it. A merchant who wants the
   launcher in their own colour has the face. */
.quynt-face--peekshape { --quynt-peek-body: #FFC220; --quynt-peek-rim: #8A6500; --quynt-peek-ink: #3A2A00; }
/* Doubled class: as specific as Send's own paint (.quynt-input-area__send
   .quynt-face__bubble, later in this sheet) and more, so the character is
   yellow there too. */
.quynt-face.quynt-face--peekshape .quynt-face__bubble { fill: var(--quynt-peek-body); stroke: var(--quynt-peek-rim); stroke-width: 2; }
.quynt-face.quynt-face--peekshape .quynt-face__mouth,
.quynt-face.quynt-face--peekshape .quynt-face__o,
.quynt-face.quynt-face--peekshape .quynt-face__dots { fill: var(--quynt-peek-ink); }
.quynt-face.quynt-face--peekshape .quynt-face__happy { stroke: var(--quynt-peek-ink); }
/* Spark: rosy cheeks always (a round, cute face), the AI sparkle on top
   that twinkles as it pops up to ask and under a pointer, and pupils that
   follow the pointer (placePupils; --quynt-px/py). */
.quynt-face.quynt-face--peekshape .quynt-face__cheeks { fill: #FF8FA3; opacity: 0.75; }
.quynt-face--peekshape .quynt-face__stem { fill: none; stroke: var(--quynt-peek-rim); stroke-width: 2; stroke-linecap: round; }
.quynt-face--peekshape .quynt-face__star { fill: #7C5CFF; stroke: #4B32C3; stroke-width: 0.8; }
.quynt-face--peekshape .quynt-face__spark { transform-box: fill-box; transform-origin: 50% 100%; }
.quynt-peek--talking .quynt-face--peekshape .quynt-face__spark,
.quynt-trigger--peek:hover .quynt-face--peekshape .quynt-face__spark { animation: quynt-peek-twinkle 1.1s ease-in-out 2; }
.quynt-peek--talking .quynt-face--peekshape { animation: quynt-face-hop 0.5s cubic-bezier(0.3, 0.7, 0.4, 1) 0.35s 1; }
@keyframes quynt-peek-twinkle { 0%, 100% { transform: none; } 35% { transform: scale(1.3) rotate(18deg); } 70% { transform: scale(0.9) rotate(-8deg); } }
.quynt-trigger--peek .quynt-face__pupils { transform: translate(var(--quynt-px, 0px), var(--quynt-py, 0px)); }
@media (prefers-reduced-motion: reduce) {
  .quynt-face--peekshape .quynt-face__spark, .quynt-peek--talking .quynt-face--peekshape { animation: none !important; }
  .quynt-trigger--peek .quynt-face__pupils { transform: none; }
}
/* In the panel's header, as the assistant's own avatar. */
.quynt-header__mark.quynt-mark--peek { background: none; box-shadow: none; }
.quynt-header__mark.quynt-mark--peek .quynt-face { width: 30px; height: 30px; display: block; overflow: visible; }
.quynt-face--peekshape .quynt-face__sclera { stroke: var(--quynt-peek-ink); }
.quynt-face__pupils { transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1); }
/* The pupils look, inside still eyes: the whole eye travelling read as the
   eyes sliding over the face. */
.quynt-face--glance .quynt-face--peekshape .quynt-face__eyes,
.quynt-face--glance.quynt-face--peekshape .quynt-face__eyes { transform: none; }
.quynt-face--glance .quynt-face--peekshape .quynt-face__pupils,
.quynt-face--glance.quynt-face--peekshape .quynt-face__pupils { transform: translate(calc(var(--quynt-gx, -4px) * 0.55), calc(var(--quynt-gy, -2px) * 0.55)); }
/* Its invitation sits lower too, beside the lowered character (the
   independent translate property: the bubble's own transform animates). */
.quynt-nudge.quynt-nudge--peek { translate: none; }
/* Its questions take turns in the invitation (rotateNudgeQuestions). */
.quynt-nudge--peek .quynt-nudge__text { transition: opacity 0.22s ease, transform 0.22s ease; }
.quynt-nudge--peek .quynt-nudge__text.quynt-nudge__text--swap { opacity: 0; transform: translateY(4px); }
@media (prefers-reduced-motion: reduce) {
  .quynt-trigger--peek .quynt-trigger__mark { animation: none; transition: none; }
  .quynt-nudge--peek .quynt-nudge__text { transition: none; }
}

/* --- Inline entry points -----------------------------------------------
 * Merchant-placed, part of the page layout rather than over it. Google's
 * interstitial guidance is entirely about elements that obscure content, so
 * an in-flow element is outside it by construction -- and it reaches the
 * shoppers who never look at a corner launcher, which is most of them.
 *
 * Usage, anywhere in the merchant's markup:
 *   <div data-hollou-ask></div>
 *   <div data-hollou-ask="Ask if this fits your 18ft pool"></div>
 * ---------------------------------------------------------------------- */
.quynt-inline {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  box-sizing: border-box;
  padding: 14px 18px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 12px;
  background: var(--quynt-white, #fff);
  color: #1a1a2e;
  font: inherit;
  font-size: 15px;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.quynt-inline:hover {
  border-color: var(--quynt-brand);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
}


.quynt-inline__mark {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--quynt-brand) 0%, var(--quynt-accent) 100%);
  display: flex;
  align-items: center;
  justify-content: center;
}

.quynt-inline__mark svg { width: 16px; height: 16px; stroke: #fff; fill: none; stroke-width: 2; }
.quynt-inline__text { flex: 1; }
.quynt-inline__go { flex: none; color: var(--quynt-brand-text); font-weight: 600; white-space: nowrap; }

@media (max-width: 520px) {
  .quynt-inline { font-size: 14px; padding: 12px 14px; }
  .quynt-inline__go { display: none; }
}

/* --- Proactive nudge ---------------------------------------------------
 * A small bubble beside the launcher, NOT an auto-opened overlay. Opening the
 * full-screen overlay unprompted would hijack body scroll and the focus ring
 * on someone who never asked for it; a teaser they can ignore is the version
 * that respects the visitor and still gets the product noticed.
 * ---------------------------------------------------------------------- */
.quynt-nudge {
  position: fixed;
  bottom: 96px;
  right: 24px;
  z-index: 999998;
  max-width: 288px;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 14px 14px 16px;
  border-radius: 16px 16px 4px 16px;
  background: var(--quynt-white, #fff);
  color: #1a1a2e;
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 12px 34px rgba(15, 23, 42, 0.18);
  font-size: 14px;
  line-height: 1.5;
  cursor: pointer;
  opacity: 0;
  /* A bubble lifted clear of the store's buttons rises from beside the
     launcher to its spot (--quynt-rise, placeBubble), so it still reads as
     the launcher's, not a stray pop-up (review). */
  transform: translateY(calc(8px + var(--quynt-rise, 0px))) scale(0.98);
  transition: opacity 0.28s ease, transform 0.28s ease;
  pointer-events: none;
}

/* The safe area, where the launcher takes it and only there: a phone's
   launcher (640px and under) sits at 16px plus env(safe-area-inset-bottom),
   34px on an iPhone with a home indicator, so a nudge or "Continue your
   chat" without it covered the launcher's top by about 24px. Above 640px
   the launcher's 24px has no inset, so neither has the bubble: on an iPad
   or a landscape iPhone it keeps its gap. Before the 520px block below, so
   its 88px still wins there. */
@media (max-width: 640px) {
  .quynt-nudge { bottom: calc(96px + env(safe-area-inset-bottom, 0px)); }
}
/* Above a face launcher on a wide screen, 6px higher: the face grew 6px
   (Face 2.0, 64px), and the 12px it had below the nudge is the room its
   focus ring (3px offset, 3px outline) needs with the hover's scale. */
@media (min-width: 641px) {
  .quynt-nudge.quynt-nudge--face { bottom: 102px; }
}

.quynt-nudge--visible {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
}

/* A hidden bubble is gone, not transparent. The display: flex above beats
   the browser's own [hidden] { display: none }, so a hidden nudge or
   "Continue your chat" pill stayed at opacity 0 with its buttons in the tab
   order and the accessibility tree on every page, the cart page included
   (release review, WCAG 2.4.3 / 2.4.7). */
.quynt-nudge[hidden] { display: none; }
/* Shown, but with nowhere to go for now: the launcher moved up to where
   the bubble would cover the store's pinned header, say (placeBubble).
   Back when there is room again. */
.quynt-nudge--aside { visibility: hidden; }

/* The invitation is a button (a keyboard can take it up too), dressed as
   the bubble's text. Pinned against a store theme's own button rules
   (uppercase, a dark fill, padding, a fixed height or width, a float, a
   text shadow), which reach it outside the panel: a theme's
   button{height:40px} left the text spilling out of the bubble (review). */
.quynt-nudge button {
  text-transform: none !important;
  letter-spacing: normal;
  -webkit-appearance: none;
  appearance: none;
  box-shadow: none;
  text-shadow: none;
  float: none;
  min-width: 0;
}
.quynt-nudge .quynt-nudge__text {
  display: block;
  flex: 1;
  width: auto;
  max-width: none;
  height: auto;
  min-height: 0;
  max-height: none;
  float: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: inherit;
  text-align: left;
  text-decoration: none;
  text-shadow: none;
  white-space: normal;
  cursor: pointer;
}

/* The dismiss control is a real button with a real hit target. A nudge you
 * cannot get rid of in one obvious tap is an advert, not an offer of help. */
.quynt-nudge__close {
  flex: none;
  width: 26px;
  height: 26px;
  /* A theme's button padding made it 56px wide, and its min-height or
     max-width made it 20x48 (review): its own size, whatever the theme. */
  min-height: 0;
  max-width: none;
  max-height: none;
  margin: -4px -4px 0 0;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #64748b;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.quynt-nudge__close:hover { background: rgba(15, 23, 42, 0.06); color: #1a1a2e; }

/* Google's interstitial guidance accepts "banners that take up only a small
 * fraction of the screen" and rejects anything that obscures the page. Full
 * width (left+right:16px) measured 90% of screen width / 9.3% of viewport on a
 * 375pt device, which reads as a popup card rather than a banner. Anchored and
 * capped instead, so it stays a banner on every device. */
@media (max-width: 520px) {
  .quynt-nudge {
    right: 16px;
    left: auto;
    max-width: 270px;
    bottom: 88px;
    bottom: calc(88px + env(safe-area-inset-bottom, 0px));
    padding: 12px 12px 12px 14px;
    font-size: 13.5px;
  }
  /* A phone nudge is a short line, not a card over the store's buttons
   * (D-062): at most 58% of the screen wide, with a close control a
   * fingertip can hit. */
  .quynt-nudge { box-sizing: border-box; max-width: 58vw; padding: 8px 6px 8px 12px; align-items: center; }
  .quynt-nudge__close { width: 44px; height: 44px; margin: -6px -4px -6px 0; }
}
/* Under 300px (an iPhone at 150% page zoom is 260) 58% leaves the words
   about 84px: a product nudge took five lines. The width of the screen
   less its margins there. */
@media (max-width: 299px) {
  .quynt-nudge { max-width: calc(100vw - 32px); }
}

/* White-label marks (D-036/D-109): a chat icon, the merchant's logo or a
 * monogram, in the brand colour on the white disc. */
.quynt-mark--neutral svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: var(--quynt-brand, #D1490F);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.quynt-mark--mono { color: var(--quynt-brand, #D1490F); font-weight: 700; font-size: 14px; line-height: 1; }
.quynt-mark--logo { overflow: hidden; }
.quynt-mark--logo img { width: 100%; height: 100%; object-fit: contain; display: block; }

/* The store's and the answer's words keep their own direction inside the
   widget's left-to-right chrome (see the roots' dir, OV-14): an Arabic
   suggestion or store name reads right to left, an English one on an
   Arabic store left to right. */
.quynt-suggestions__chip,
.quynt-nudge__text,
.quynt-header__merchant,
.quynt-persona__name,
.quynt-persona__said,
.quynt-persona__role,
.quynt-compare__title,
.quynt-src__item,
.quynt-inline__text { unicode-bidi: plaintext; }

/* A failed or cut-off answer (D-029/D-030/D-141). */
.quynt-notice { margin-top: 8px; font-size: 12.5px; color: #64748b; }

/* Thumbs up/down under an answer (Sparky teardown, lane C). Quiet until
   used: outline icons in the secondary text colour, the pressed one in the
   merchant's accent. 28px on a mouse (above the 24px WCAG 2.5.8 floor),
   44px under a fingertip (the touch block below). */
.quynt-feedback {
  display: flex;
  gap: 4px;
  margin-top: 4px;
}
.quynt-feedback__btn {
  width: 28px;
  height: 28px;
  padding: 0;
  margin: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--quynt-text-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease, color 0.15s ease;
}
.quynt-feedback__btn svg {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.quynt-feedback__btn:hover { background: var(--quynt-bg); }
.quynt-feedback__btn[aria-pressed="true"] {
  color: var(--quynt-accent-text);
  border-color: var(--quynt-accent-text);
}
.quynt-feedback__btn[aria-pressed="true"] svg { fill: currentColor; fill-opacity: 0.18; }
.quynt-feedback__btn:focus-visible {
  outline: 2px solid var(--quynt-accent-text);
  outline-offset: 2px;
}

/* The line the waiting indicator shows (progressLines). A new line fades in;
   Reduce Motion drops the fade with every other animation (D-042). */
.quynt-filler-line { animation: quynt-fade-in 0.3s ease; }
@keyframes quynt-fade-in { from { opacity: 0; } }
.quynt-input-area__field--busy::placeholder { font-style: italic; opacity: 0.75; }
.quynt-retry__btn {
  border: 1px solid rgba(15, 23, 42, 0.15);
  background: #fff;
  color: #1a1a2e;
  border-radius: 999px;
  padding: 8px 16px;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  min-height: 36px;
}
.quynt-container:focus { outline: none; }

@media (prefers-reduced-motion: reduce) {
  .quynt-trigger { animation: none; }
  .quynt-nudge { transition: opacity 0.01ms; transform: none; }
  .quynt-nudge--visible { transform: none; }
  .quynt-trigger__spin { animation: none !important; }
}

/* --- Full-Screen Overlay Backdrop --- */
.quynt-overlay {
  position: fixed;
  inset: 0;
  /* iOS Safari sizes a fixed, inset:0 element against the LAYOUT viewport,
   * which does not shrink when the on-screen keyboard opens -- so tapping
   * the chat input left the overlay (and everything centered inside it,
   * including the header/close button) taller than the space actually
   * visible above the keyboard, pushing the top of the widget off-screen.
   * Found live on iPhone Safari. 100dvh tracks the real visible viewport
   * (keyboard, address bar) instead of the full device height; falls back
   * to the inset:0-derived full height on browsers that predate dvh
   * (Safari 15.4+ / 2022, universal on real iPhone traffic today). */
  height: 100dvh;
  /* The open chat is on top: nothing on the storefront may sit on top of it.
   * At 999999 Bangalore Agrico's WhatsApp button (z-index 99999999) covered
   * our Send button on phones. The closed launcher stays at 999999 so we
   * never cover a merchant's own floating buttons -- and so does a chat that
   * opened itself, until it is used (see .quynt-overlay--unprompted). The
   * full panel is modal; the compact card on a product page is on top but
   * not modal (see the compact block below). */
  z-index: 2147483646;
  background: rgba(15, 36, 64, 0.6);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  visibility: hidden;
  transition: opacity var(--quynt-transition), visibility 0s linear 300ms;
}

/* Opened by itself (auto-open), not by the shopper: keep the stacking the
   overlay had before it became modal, so a consent prompt the shopper
   still has to answer (OneTrust's banner sits at 2147483645, CookieYes and
   Cookiebot also above 999999) is not buried under a chat nobody asked
   for. Real use lifts this: a tap or click inside it, typing, or Enter --
   not a Tab or Escape on the way to that prompt. */
.quynt-overlay.quynt-overlay--unprompted {
  z-index: 999999;
}

.quynt-overlay--open {
  opacity: 1;
  visibility: visible;
  transition: opacity var(--quynt-transition), visibility 0s linear 0s;
}

/* --- Main Container --- */
.quynt-container {
  width: 90%;
  max-width: 900px;
  height: 90vh;
  height: 90dvh; /* see .quynt-overlay comment above -- same keyboard-shrink issue */
  max-height: 860px;
  background: var(--quynt-bg);
  border-radius: var(--quynt-radius);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* clip, where supported: focus moving into an off-screen child (the cart
     drawer) can't scroll the panel sideways (D-039). */
  overflow: clip;
  box-shadow: var(--quynt-shadow);
  transform: translateY(40px) scale(0.97);
  opacity: 0;
  transition: transform var(--quynt-transition), opacity var(--quynt-transition);
}

.quynt-overlay--open .quynt-container {
  transform: translateY(0) scale(1);
  opacity: 1;
}

/* A product page on a desktop-sized screen: a compact card in the corner
   instead of the big centred panel, so the store's own buy box (price,
   variant picker, Add to cart) stays in view while the shopper asks about
   it -- in the other corner when the buy box is on this side
   (compactOnLeft). Phones, and anything under 401px tall (400% zoom, a phone on its
   side -- D-145), keep the full-screen layout. See isProductPage().
   The card is not modal (isModelessPanel): the store's page beside it stays
   usable -- no tint, no scroll lock, and a click outside the card is the
   page's. Its tinted backdrop used to lie over the buy box it had just
   made room for, so the store's quantity box and Add to cart were in view
   but a click on them only closed the chat (team demo, "it's not working
   at the cart"; PR #53's follow-up). COMPACT_MEDIA in the script is this
   query. */
@media (min-width: 641px) and (min-height: 401px) {
  .quynt-overlay.quynt-overlay--compact {
    background: transparent;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    pointer-events: none;
    align-items: flex-end;
    justify-content: flex-end;
    padding: 24px;
  }
  .quynt-overlay--compact .quynt-container { pointer-events: auto; }
  .quynt-overlay.quynt-overlay--compact.quynt-overlay--left { justify-content: flex-start; }
  .quynt-overlay--compact.quynt-overlay--left .quynt-container { transform-origin: bottom left; }
  .quynt-overlay--compact .quynt-container {
    width: 400px;
    max-width: calc(100vw - 48px);
    height: 600px;
    max-height: calc(100vh - 48px);
    max-height: calc(100dvh - 48px);
    box-shadow: 0 24px 60px -12px rgba(15, 18, 16, 0.45), 0 4px 16px rgba(15, 18, 16, 0.18);
    transform-origin: bottom right;
    pointer-events: auto;
    /* Above a store bar pinned to the bottom under it (checkCardPlace).
       With var() in it the declaration always parses, so a dvh one would
       drop to "none" on an engine without dvh instead of falling back: vh
       here, dvh where it is known (below). */
    margin-bottom: var(--quynt-card-lift, 0px);
    max-height: calc(100vh - 48px - var(--quynt-card-lift, 0px));
  }
  @supports (height: 100dvh) {
    .quynt-overlay--compact .quynt-container { max-height: calc(100dvh - 48px - var(--quynt-card-lift, 0px)); }
  }
  /* The page is not locked: the chat's own scroll does not carry on into it. */
  .quynt-overlay--compact .quynt-chat,
  .quynt-overlay--compact .quynt-cart-drawer__items { overscroll-behavior: contain; }
  /* The card steps aside (checkCardPlace) while the store's own drawer or
     dialog is over its place, or while a page control that keyboard focus
     is on lies entirely under it. Instant, no transition. */
  .quynt-overlay--compact.quynt-overlay--aside .quynt-container { visibility: hidden; }
  /* ...and for one Tab, stepped aside for focus only, it is in the Tab
     order again though still unseen, so that Tab can come back into it
     (see the Tab listener). */
  .quynt-overlay--compact.quynt-overlay--aside.quynt-overlay--peek .quynt-container {
    visibility: visible;
    opacity: 0;
    pointer-events: none;
    transition: none;
  }
  .quynt-overlay--compact .quynt-header { padding: 12px 16px; }
  .quynt-overlay--compact .quynt-chat { padding: 16px; }
  .quynt-overlay--compact .quynt-suggestions { padding: 0 16px 12px; }
  .quynt-overlay--compact .quynt-input-area { padding: 12px 16px; }
  .quynt-overlay--compact .quynt-msg { max-width: 92%; }
}

/* --- Header --- */
/* The brand, flat. Its white sheen (the launcher's) sat right behind the
   store's name and the persona's lines: white text on a mid-tone brand
   (the default orange, a #1F6FEB blue) measured 3.8-4.5:1 under it, below
   AA for this size. On the flat brand the palette's on-brand colour clears
   4.5:1 by construction (brandPalette). */
/* The store's name (or the persona) and the controls share one row while
   the name has at least 120px beside them, and the persona's longest word
   fits; with less -- a phone at 150% page zoom, a lakh cart total beside a
   persona, the compact card with a cart total -- the controls move to a
   row of their own, rather than squeezing the name to a few letters a line
   (overlap audit OV-05). */
.quynt-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 16px 24px;
  background: var(--quynt-brand);
  color: var(--quynt-on-brand);
  flex-shrink: 0;
}

.quynt-header__brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.quynt-header__mark {
  width: 30px;
  height: 30px;
  flex: none;
  background: #FFFFFF;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 3px rgba(15, 18, 16, 0.3);
}

.quynt-header__mark img {
  width: 25px;
  height: 25px;
  display: block;
  align-self: center !important;
  object-fit: contain;
}

.quynt-header__logo {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 1.5px;
  text-transform: uppercase;
}

/* The store's name is the header's title: full strength (at 0.75 opacity
   it measured about 3:1 on the brand). */
.quynt-header__merchant {
  font-size: 14px;
  font-weight: 600;
}

.quynt-header__id {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
}
.quynt-header__title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

/* The AI disclosure: small, but never hidden or faded (it is the one line
   of the panel that must be read), on its own scrim so it clears 4.5:1
   on any brand colour. The transparent border is the chip's edge under
   forced colours. */
.quynt-header__ai,
.quynt-persona__ai {
  flex: none;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: var(--quynt-brand-scrim);
  color: var(--quynt-on-brand);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.35;
  white-space: nowrap;
}
/* One line wherever it fits (see the 400px rule by the cart); in a header
   squeezed further still, its two words wrap rather than run under the
   controls (review: 1px into "New chat" at 360px). */
.quynt-header__ai {
  max-width: 100%;
  white-space: normal;
}

.quynt-header__close {
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid transparent;
  color: var(--quynt-on-brand);
  /* 44, not 36, on desktop too (D-121): it is the way out. */
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease;
  font-size: 18px;
  line-height: 1;
}

.quynt-header__close:hover {
  background: rgba(255, 255, 255, 0.24);
}

/* "New chat" (Start fresh). A labelled pill, not a bare icon: it throws the
   conversation away, so it says so. 44px tall everywhere, like the close. */
.quynt-header__new {
  /* The scrim, not a white tint: its label is text (4.5:1, not 3:1). */
  background: var(--quynt-brand-scrim);
  border: 1px solid transparent;
  color: var(--quynt-on-brand);
  height: 44px;
  min-width: 44px;
  padding: 0 14px 0 12px;
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  transition: background 0.15s ease;
}
.quynt-header__new[hidden] { display: none; }
.quynt-header__new:hover { box-shadow: inset 0 0 0 44px rgba(0, 0, 0, 0.1); }
/* While an answer streams (updateFreshBtn): visibly unavailable. */
.quynt-header__new[aria-disabled="true"],
.quynt-header__new[aria-disabled="true"]:hover {
  background: rgba(255, 255, 255, 0.06);
  box-shadow: none;   /* no hover shade on a button that does nothing yet */
  opacity: 0.55;
  cursor: not-allowed;
}
.quynt-header__new svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* A phone keeps the header's name readable: the icon alone, and the name
   (aria-label) still says what it does. Its place is kept while it is
   hidden, so the header does not reflow when the first answer brings it
   in. Review: at 381-430px (iPhone 13 is 390) the 109px pill arrived with
   the first answer and pushed a long store name from one line to two,
   mid-conversation. visibility:hidden keeps it out of the tab order and
   the accessibility tree, as [hidden] did. */
@media (max-width: 640px) {
  .quynt-header__new { padding: 0; width: 44px; }
  .quynt-header__new-label { display: none; }
  .quynt-header__new[hidden] { display: inline-flex; visibility: hidden; }
}
/* The same in any panel under 480px wide -- the compact card on a product
   page (400px): with the label, New chat and a cart total left the store's
   name a few letters a line, or a row of its own (OV-05). The panel is the
   query's container (its width never depends on its content). */
.quynt-container { container-type: inline-size; }
@container (max-width: 480px) {
  .quynt-header__new { padding: 0; width: 44px; }
  .quynt-header__new-label { display: none; }
}

/* A message sent while the earlier turns are still loading (sendMessage):
   on screen at once, sent when they are. */
.quynt-msg--queued { opacity: 0.6; }

/* "Continue your chat" (see resumeKeptOpen): the nudge's bubble, with the
   words as the button that opens the chat. */
.quynt-continue { align-items: center; padding-top: 6px; padding-bottom: 6px; }
.quynt-continue__open {
  flex: 1;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  padding: 0;
  min-height: 32px;
  cursor: pointer;
}

/* --- Chat Area --- */
.quynt-chat {
  flex: 1;
  overflow-y: auto;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  scroll-behavior: smooth;
}

/* Scrollbar styling */
.quynt-chat::-webkit-scrollbar {
  width: 6px;
}
.quynt-chat::-webkit-scrollbar-track {
  background: transparent;
}
.quynt-chat::-webkit-scrollbar-thumb {
  background: var(--quynt-border);
  border-radius: 3px;
}

/* --- Messages --- */
.quynt-msg {
  max-width: 80%;
  /* Visible by default; the animation only fades it in from 'from' (D-042).
     A base opacity of 0 left every message invisible wherever the animation
     does not run -- Reduce Motion on hollou.ai showed a blank chat. */
  animation: quynt-msg-in 0.25s ease;
}

@keyframes quynt-msg-in {
  from { opacity: 0; transform: translateY(10px); }
}

.quynt-msg-ai {
  align-self: flex-start;
}

.quynt-msg-user {
  align-self: flex-end;
}

.quynt-msg__bubble {
  padding: 12px 16px;
  border-radius: var(--quynt-radius-sm);
  font-size: 14px;
  line-height: 1.55;
  word-wrap: break-word;
  /* dir="auto" equivalent: detects the bubble's own paragraph direction
     from its first strong-directional character, so an Arabic/Hebrew
     reply renders right-aligned and RTL instead of being forced into the
     page's LTR layout. Per-element, so English and RTL bubbles in the
     same conversation each render correctly regardless of each other. */
  unicode-bidi: plaintext;
}

.quynt-msg-ai .quynt-msg__bubble {
  background: var(--quynt-white);
  color: var(--quynt-text);
  border: 1px solid var(--quynt-border);
  border-bottom-left-radius: 4px;
}

.quynt-msg-user .quynt-msg__bubble {
  background: linear-gradient(135deg, var(--quynt-brand) 0%, var(--quynt-accent) 100%);
  color: var(--quynt-on-brand);
  border-bottom-right-radius: 4px;
}

/* --- Formatted AI reply content (paragraphs, lists, bold) --- */
.quynt-msg__bubble p {
  margin: 0 0 10px;
}
.quynt-msg__bubble p:last-child {
  margin-bottom: 0;
}
.quynt-msg__bubble ul,
.quynt-msg__bubble ol {
  margin: 0 0 10px;
  padding-left: 20px;
}
.quynt-msg__bubble li {
  margin-bottom: 6px;
}
.quynt-msg__bubble li:last-child {
  margin-bottom: 0;
}
.quynt-msg__bubble ul + p,
.quynt-msg__bubble ol + p {
  margin-top: 4px;
}
.quynt-msg-ai .quynt-msg__bubble strong {
  color: var(--quynt-brand-text);
  font-weight: 600;
}
.quynt-md-done > :last-child { margin-bottom: 10px; }
.quynt-md-done:empty { display: none; }
.quynt-msg__bubble h4 {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 700;
}
.quynt-msg__bubble code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  background: rgba(15, 18, 16, 0.06);
  border-radius: 4px;
  padding: 1px 4px;
}
.quynt-msg-ai .quynt-msg__bubble a {
  color: var(--quynt-brand-text);
}
.quynt-msg-user .quynt-msg__bubble strong {
  font-weight: 700;
}

/* --- Inline photo thumbnails (e.g. a team member's headshot) --- */
.quynt-msg-photo-link {
  display: inline-block;
  margin: 4px 6px 4px 0;
  vertical-align: middle;
  line-height: 0;
}
.quynt-msg-photo {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 50%;
  border: 1px solid var(--quynt-border);
  vertical-align: middle;
}

/* --- The waiting indicator (the mark, when branded, + a progress line) --- */
/* ...and "Loading your chat" while a resumed thread is on its way. */
.quynt-msg-filler .quynt-msg__bubble,
.quynt-thread-loading .quynt-msg__bubble {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--quynt-text-secondary);
}

.quynt-filler-cursor {
  display: inline-block;
  width: 2px;
  height: 14px;
  margin-left: 1px;
  vertical-align: text-bottom;
  background: var(--quynt-text-secondary);
  animation: quynt-cursor-blink 0.9s step-end infinite;
}

@keyframes quynt-cursor-blink {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0; }
}

.quynt-filler-mark {
  width: 24px;
  height: 24px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
}
.quynt-filler-spin {
  width: 19px;
  height: 19px;
  display: block;
  animation: quynt-mark-spin 5.2s cubic-bezier(.45,0,.2,1) infinite;
}
.quynt-filler-spin img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  align-self: center !important;
}

@media (prefers-reduced-motion: reduce) {
  .quynt-filler-spin { animation: none !important; }
}

/* --- Quick Suggestion Chips --- */
.quynt-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 24px 16px;
  flex-shrink: 0;
}

/* A long chip wraps inside the chat instead of running off the screen
   edge (D-059): nowrap cut "Which plants suit a north-facing balcony?"
   off at the right of a phone. */
.quynt-suggestions__chip {
  padding: 8px 16px;
  border-radius: 20px;
  border: 1px solid var(--quynt-accent-text);
  background: transparent;
  color: var(--quynt-accent-text);
  font-size: 13px;
  line-height: 1.3;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  white-space: normal;
  max-width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}

.quynt-suggestions__chip:hover {
  background: var(--quynt-brand);
  border-color: var(--quynt-brand);
  color: var(--quynt-on-brand);
}

/* --- Contact CTA (get-in-touch invitation) --- */
/* Solid, filled treatment — deliberately distinct from the outlined
   suggestion chips above, since this is a different kind of prompt: an
   exit-the-chat action (go fill out the real contact form), not another
   question to ask the assistant. */
.quynt-contact-cta {
  background: linear-gradient(135deg, var(--quynt-brand) 0%, var(--quynt-accent) 100%);
  border-radius: var(--quynt-radius-sm);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  animation: quynt-card-in 0.35s ease forwards;
}

.quynt-contact-cta__text {
  color: var(--quynt-on-brand);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.quynt-contact-cta__btn {
  align-self: flex-start;
  background: var(--quynt-white);
  color: var(--quynt-brand-text);
  padding: 8px 18px;
  border-radius: 20px;
  font-size: 13px;
  font-weight: 700;
  text-decoration: none;
  transition: opacity 0.15s ease;
}

.quynt-contact-cta__btn:hover {
  opacity: 0.85;
}

/* No channel configured: the banner's action opens the lead form. */
button.quynt-contact-cta__btn {
  border: 0;
  font-family: inherit;
  cursor: pointer;
}

/* --- Product Cards ---
   A horizontal scroll-snap strip, not a grid: at the widget's own width
   (~350-400px) a grid of full-width cards collapsed to a single column, so
   even the capped MAX_RECOMMENDATION_CARDS=3 rendered as ~3 stacked
   ~280px-tall blocks -- combined with everything finalize() appends after
   them (suggestions, contact CTA, sources, agent offer), the actual AI
   answer above the cards ended up scrolled out of view (regression
   finding: "more than three cards ... push the primary AI answer out of
   the viewport"). A fixed-width horizontal strip keeps the cards' total
   footprint to one card's height regardless of count. */
.quynt-products {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-snap-type: x mandatory;
  -webkit-overflow-scrolling: touch;
  margin-top: 8px;
  padding-bottom: 4px;
}

.quynt-product-card {
  flex: 0 0 200px;
  scroll-snap-align: start;
  background: var(--quynt-white);
  border: 1px solid var(--quynt-border);
  border-radius: var(--quynt-radius-sm);
  overflow: hidden;
  transition: box-shadow 0.2s ease, transform 0.2s ease;
  /* Visible by default, like .quynt-msg (D-042): the keyframes only fade in. */
  animation: quynt-card-in 0.35s ease backwards;
}

.quynt-product-card:nth-child(2) { animation-delay: 0.08s; }
.quynt-product-card:nth-child(3) { animation-delay: 0.16s; }
.quynt-product-card:nth-child(n+4) { animation-delay: 0.24s; }

/* A list request ("top 10", "show me your saws") can bring up to six cards
   (MAX_LIST_CARDS), and on a phone the strip shows about one and a half. The
   count says how many there are, and the fade on the right edge says the
   strip goes on; both only when it does. */
.quynt-products__count {
  font-size: 12px;
  color: var(--quynt-text-secondary);
  margin: 8px 0 -2px;
}
.quynt-products--more {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
}
.quynt-products--more.quynt-products--end {
  -webkit-mask-image: none;
  mask-image: none;
}
.quynt-products:focus-visible {
  outline: 2px solid var(--quynt-focus);
  outline-offset: 2px;
}

@keyframes quynt-card-in {
  from { opacity: 0; transform: translateY(12px); }
}

.quynt-product-card:hover {
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
  transform: translateY(-2px);
}

.quynt-product-card__img {
  width: 100%;
  height: 160px;
  object-fit: cover;
  display: block;
  background: #eef2f7;
}
/* No image: the same slot, with the placeholder, so cards line up (D-117). */
.quynt-product-card__img--none {
  object-fit: contain;
}

.quynt-product-card__body {
  padding: 12px;
}

.quynt-product-card__title-link,
.quynt-product-link {
  color: var(--quynt-accent-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.quynt-product-card__title-link:hover,
.quynt-product-link:hover {
  opacity: 0.8;
}

/* 24px tall at the least (WCAG 2.5.8; 32px under a fingertip, the touch
   block): at 23px its spacing circle met the product link before it
   (overlap audit OV-17). inline-flex keeps it on the text's baseline. */
.quynt-inline-cart {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  margin: 0 2px 0 6px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--quynt-accent-text);
  background: transparent;
  color: var(--quynt-accent-text);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  cursor: pointer;
  vertical-align: baseline;
  white-space: nowrap;
}

.quynt-inline-cart:hover:not(:disabled) {
  background: var(--quynt-brand);
  color: var(--quynt-on-brand);
}

.quynt-inline-cart:disabled {
  cursor: default;
  opacity: 0.85;
}

/* An inline Add travels with the one word before it, so it is never left
   alone on a line. Only that word: when the word ends a product link, the
   span holds the link, but the link itself wraps as usual, so a long name
   never pushes the button past the edge of the bubble. */
.quynt-inline-cart-glue {
  white-space: nowrap;
}

.quynt-inline-cart-glue > a {
  white-space: normal;
}

/* Three lines (OV-15): a store's SEO title tells its sizes apart late
   ("... 2–3 ft Tall" and "... 4–5 ft Tall"), and at two lines two cards
   read the same. The whole name is the link's text (a screen reader reads
   all of it) and the product page's. */
.quynt-product-card__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--quynt-text);
  margin: 0 0 6px;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  unicode-bidi: plaintext;
}
/* The link's focus ring went round its text inside that clamp, and the
   clamp's overflow cut it (review, WCAG 2.4.7): the ring goes round the
   clamped title instead, outside what it cuts. Where :has() is missing,
   the link keeps its own. */
@supports selector(:has(a)) {
  .quynt-overlay .quynt-product-card__title-link:focus-visible { outline: none; }
  .quynt-product-card__title:has(.quynt-product-card__title-link:focus-visible) {
    outline: 2px solid var(--quynt-focus);
    outline-offset: 2px;
    border-radius: 2px;
  }
}

/* The "was" price takes its own line when both do not fit: a lakh price and
   a lakh "was" price in a 172px phone card cut it to "₹1,50,0" (overlap
   audit OV-06). */
.quynt-product-card__price {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 6px;
  row-gap: 0;
  margin-bottom: 6px;
}

.quynt-product-card__price-current {
  font-size: 15px;
  font-weight: 700;
  color: var(--quynt-accent-text);
}

.quynt-product-card__price-compare {
  font-size: 12px;
  color: var(--quynt-text-secondary);
  text-decoration: line-through;
}

/* Stock, and the store's word on an add (sold out, max in cart, a new price). */
.quynt-product-card__stock {
  font-size: 12px;
  font-weight: 600;
  color: #b45309;
  margin-top: 2px;
}
.quynt-product-card__stock--out {
  color: var(--quynt-text-secondary);
}
.quynt-product-card__note {
  font-size: 12px;
  line-height: 1.35;
  color: var(--quynt-text-secondary);
  margin-top: 6px;
}
.quynt-inline-cart__note {
  font-size: 12px;
  color: var(--quynt-text-secondary);
  margin-left: 6px;
}

.quynt-product-card__rating {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #B45309;
  margin-bottom: 10px;
}

.quynt-product-card__rating span {
  color: var(--quynt-text-secondary);
}

/* Add and View side by side where they fit on one line each (D-117: "Add
   to Cart" wrapped to two in a 172px phone card), View on its own line
   under Add where they do not, and a label wraps only when it alone is
   wider than the card. With a shopper's text spacing (WCAG 1.4.12) the
   one-line ellipsis cut them to "Add to C…" (overlap audit OV-11). */
.quynt-product-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.quynt-product-card__btn {
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  transition: opacity 0.15s ease;
  overflow-wrap: break-word;
}

.quynt-product-card__btn:hover {
  opacity: 0.85;
}

.quynt-product-card__btn--cart {
  background: var(--quynt-accent);
  color: var(--quynt-on-brand);
}

.quynt-product-card__btn--view {
  flex: 0 0 auto;
  background: transparent;
  border: 1px solid var(--quynt-border);
  color: var(--quynt-text-secondary);
}

/* Why this card is here (card_facts.card_reason on the server: the shopper's
   budget, a rating, a sale, stock -- catalogue facts only, never the model's
   words). Above the title, in the store's accent as text (AA on white). */
.quynt-product-card__reason {
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--quynt-accent-text);
  margin: 0 0 4px;
}

/* A card's Add, once its product is in the cart: "- qty +", bound to that
   cart line (the drawer's own +/- path). View wraps under it in a narrow
   card rather than squeezing the buttons below a fingertip. */
.quynt-product-card__actions--stepper {
  flex-wrap: wrap;
}
.quynt-stepper {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  min-width: 0;
  border: 1px solid var(--quynt-accent);
  border-radius: 6px;
  overflow: hidden;
}
.quynt-stepper__btn {
  flex: 0 0 auto;
  width: 32px;
  min-height: 32px;
  border: 0;
  background: var(--quynt-accent);
  color: var(--quynt-on-brand);
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.quynt-stepper__btn:disabled {
  cursor: default;
  opacity: 0.45;
}
/* The stepper clips its buttons to its rounded border (overflow: hidden),
   which clipped D-040's ring drawn outside them: a keyboard user on "-" or
   "+" saw no focus at all (WCAG 2.4.7). The ring goes inside the button,
   in the colour that reads on the brand (as the header's controls). */
.quynt-overlay .quynt-stepper__btn:focus-visible {
  outline: 2px solid var(--quynt-on-brand);
  outline-offset: -4px;
}
.quynt-stepper__qty {
  flex: 1 1 auto;
  min-width: 24px;
  text-align: center;
  font-size: 13px;
  font-weight: 700;
  color: var(--quynt-text);
}
/* A picked option's line in the cart, under the card's options: the
   option's name and its stepper. */
.quynt-product-card__optlines {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 8px;
}
.quynt-product-card__optline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
}
/* Whole words: when the name and the stepper don't fit side by side (a
   phone's card, 44px steps), the stepper goes under the name. */
.quynt-product-card__optline-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--quynt-text);
  overflow-wrap: break-word;
}
.quynt-product-card__optline .quynt-stepper {
  flex: 0 0 auto;
  width: 112px;
  margin-left: auto;
}
/* An inline Add's stepper, in its place in the text. */
.quynt-stepper.quynt-stepper--inline {
  display: inline-flex;
  flex: none;
  vertical-align: middle;
  margin: 0 2px 0 6px;
}
.quynt-stepper--inline .quynt-stepper__btn {
  width: 24px;
  min-height: 24px;
  font-size: 14px;
}
.quynt-stepper--inline .quynt-stepper__qty {
  min-width: 22px;
  padding: 0 4px;
  font-size: 12px;
}

/* "Add all to cart" under an answer with two or more products. */
.quynt-products__addall {
  margin-top: 8px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--quynt-accent-text);
  background: transparent;
  color: var(--quynt-accent-text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
/* Hover only where there is one: iOS keeps :hover on a tapped button, and
   the done chip showed its filled hover look after a tap (review). */
@media (hover: hover) {
  .quynt-products__addall:hover:not(:disabled) {
    background: var(--quynt-brand);
    color: var(--quynt-on-brand);
  }
}
.quynt-products__addall:disabled {
  cursor: default;
  opacity: 0.85;
}
/* Done: everything "Add all" can add is in the cart, and the chip is the
   way to it ("All added · View cart"). Its own rules, so a restyle of the
   chip above leaves this state alone. #047857 on the chat is 4.8:1. */
.quynt-products__addall[data-state="done"] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-color: var(--quynt-success);
  color: var(--quynt-success);
}
@media (hover: hover) {
  .quynt-products__addall[data-state="done"]:hover:not(:disabled) {
    background: var(--quynt-success);
    color: #fff;
  }
}
/* Spent (nothing it could add): hidden. The browser's own [hidden] loses
   to a store's "button { display: inline-block }", which kept it on screen
   as an enabled "Add all to cart" (review; as .quynt-nudge[hidden]). */
.quynt-products__addall[hidden] { display: none; }
.quynt-products__addall-check {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.quynt-products__addall-note {
  font-size: 12px;
  line-height: 1.4;
  color: var(--quynt-text-secondary);
  margin-top: 6px;
}
.quynt-products__addall-note:empty {
  display: none;
}

/* iPhone home indicator: without this the full-screen chat's input sits
   under it. env() is 0 unless the page opts into viewport-fit=cover, so
   this is a no-op everywhere it isn't needed. */
@media (max-width: 640px) {
  .quynt-input-area {
    padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  }
}

/* D-041: every message says who wrote it, to a screen reader only. Generated
   content, so innerText and copy-paste carry the message alone. */
.quynt-msg-user::before,
.quynt-msg-ai.quynt-msg--said::before {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}
.quynt-msg-user::before { content: "You said:"; }
.quynt-msg-ai.quynt-msg--said::before { content: "Assistant:"; }

/* Visually hidden, still read by screen readers. */
.quynt-sr-only {
  position: absolute !important;
  width: 1px !important;
  height: 1px !important;
  padding: 0 !important;
  margin: -1px !important;
  overflow: hidden !important;
  clip: rect(0, 0, 0, 0) !important;
  white-space: nowrap !important;
  border: 0 !important;
}

/* widget_config.position = "bottom-left". Accepted by the server since v8
   but never applied until now -- the launcher was always bottom-right. */
.quynt-trigger.quynt-pos-left,
.quynt-nudge.quynt-pos-left {
  right: auto;
  left: 24px;
}
@media (max-width: 640px) {
  .quynt-trigger.quynt-pos-left { left: 16px; right: auto; }
}

/* The bubble's sharp corner is its tail, pointing at the launcher; mirror
   it to the left corner too (continuePill shares the same .quynt-nudge
   class, so this covers "Continue your chat" as well). */
.quynt-nudge.quynt-pos-left { border-radius: 16px 16px 16px 4px; }

/* Variation picker for a product with options (sizes, ages). Explicit box
   properties throughout: a storefront's own button styles otherwise
   restyle these (see the send-icon fix). */
.quynt-product-card__options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 0 8px;
}
.quynt-product-card__options[hidden] {
  display: none;
}
.quynt-product-card__options-label {
  flex: 0 0 100%;
  font-size: 12px;
  color: var(--quynt-text-secondary);
  margin: 0;
}
.quynt-product-card__option {
  flex: 1 1 auto;
  margin: 0;
  padding: 6px 8px;
  min-height: 32px;
  border-radius: 6px;
  border: 1px solid var(--quynt-accent-text);
  background: transparent;
  color: var(--quynt-accent-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
  text-decoration: none;
  text-transform: none;
  letter-spacing: normal;
  box-shadow: none;
  cursor: pointer;
}
.quynt-product-card__option--soldout {
  opacity: 0.45;
  cursor: not-allowed;
}
.quynt-product-card__option--added {
  background: var(--quynt-success);
  border-color: var(--quynt-success);
  color: #fff;
}
@media (pointer: coarse) {
  .quynt-product-card__option { min-height: 44px; }
}

/* --- Comparison Cards --- */
.quynt-compare {
  margin-bottom: 16px;
}

.quynt-compare__header {
  font-size: 14px;
  font-weight: 700;
  color: var(--quynt-accent-text);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 10px;
  padding-bottom: 6px;
  border-bottom: 2px solid var(--quynt-accent-text);
}

/* Two columns, each at least half the row and at least 120px: two side by
   side, as ever, and one above the other where two 120px columns do not
   fit (a 260px screen, where 1fr 1fr's content made the chat scroll
   sideways -- overlap audit OV-07). */
.quynt-compare__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(max(120px, calc((100% - 12px) / 2)), 1fr));
  gap: 12px;
  margin-bottom: 10px;
}

.quynt-compare__card {
  background: var(--quynt-white);
  border: 1px solid var(--quynt-border);
  border-radius: 10px;
  padding: 12px;
  font-size: 13px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.quynt-compare__img {
  width: 100%;
  height: 100px;
  object-fit: contain;
  margin-bottom: 8px;
  border-radius: 6px;
  background: #f8f9fa;
}

.quynt-compare__title {
  font-weight: 700;
  font-size: 13px;
  color: var(--quynt-text-primary);
  margin-bottom: 4px;
  line-height: 1.3;
}

.quynt-compare__price {
  font-size: 16px;
  font-weight: 700;
  color: var(--quynt-accent-text);
  margin-bottom: 8px;
}

.quynt-compare__specs {
  margin-bottom: 8px;
  padding: 6px 8px;
  background: #f8f9fa;
  border-radius: 6px;
}

.quynt-compare__spec-row {
  display: flex;
  justify-content: space-between;
  padding: 2px 0;
  font-size: 11px;
}

.quynt-compare__spec-label {
  color: var(--quynt-text-secondary);
  font-weight: 500;
}

.quynt-compare__spec-value {
  color: var(--quynt-text-primary);
  font-weight: 600;
}

.quynt-compare__pros,
.quynt-compare__cons {
  margin-bottom: 6px;
}

.quynt-compare__pro-item,
.quynt-compare__con-item {
  font-size: 11px;
  padding: 2px 0;
  line-height: 1.4;
}

.quynt-compare__pro-item::before {
  content: "\\2713 ";
  color: var(--quynt-success);
  font-weight: 700;
}

.quynt-compare__con-item::before {
  content: "\\2717 ";
  color: var(--quynt-danger);
  font-weight: 700;
}

.quynt-compare__bestfor {
  font-size: 11px;
  padding: 4px 8px;
  background: #ecfdf5;
  color: #047857;
  border-radius: 4px;
  font-weight: 600;
  text-align: center;
  margin-top: 6px;
}

.quynt-compare__verdict {
  font-size: 12px;
  padding: 8px 12px;
  background: #f0f9ff;
  border-left: 3px solid var(--quynt-accent);
  border-radius: 4px;
  color: var(--quynt-text-primary);
  line-height: 1.5;
  margin-top: 4px;
}

/* --- Cart Icon in Header ---
   Hidden until product/service listings go live — re-enable by changing
   "display: none" back to "display: flex" below. */
.quynt-header__cart {
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid transparent;
  color: var(--quynt-on-brand);
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease;
  position: relative;
}

.quynt-header__cart:hover {
  background: rgba(255, 255, 255, 0.24);
}

.quynt-header__cart svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.quynt-header__cart-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  background: var(--quynt-danger);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  min-width: 18px;
  height: 18px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  line-height: 1;
  box-shadow: 0 1px 3px rgba(0,0,0,0.3);
}

.quynt-header__cart-badge:empty,
.quynt-header__cart-badge[data-count="0"] {
  display: none;
}

/* The cart's total beside its icon, in the store's currency, whenever the
   cart holds something: the shopper sees what they are spending without
   opening the drawer. The button grows from a circle to a pill for it. */
.quynt-header__cart-total {
  display: none;
  margin-left: 6px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.quynt-header__cart--total {
  width: auto;
  min-width: 44px;
  padding: 0 12px;
  border-radius: 22px;
  background: var(--quynt-brand-scrim);   /* as "New chat": the total is text */
}
.quynt-header__cart--total:hover { background: var(--quynt-brand-scrim); box-shadow: inset 0 0 0 44px rgba(0, 0, 0, 0.1); }
.quynt-header__cart--total .quynt-header__cart-total {
  display: inline;
}
/* The pill must not squeeze the store's name out of the header. On an
   iPhone 13 (390px) a ₹1,999.00 pill (112px) wrapped the persona's "Sales
   assistant · Pool Factory" onto two lines; a lakh total (₹1,23,456.00) or one more
   header control would push it to three. So: the header's controls never
   shrink, the name wraps to at most two lines (a screen reader still reads
   all of it), the pill is tighter on a phone, and below 360px it is the
   plain icon again -- the button's name, the badge and the drawer still
   carry the total. The brand is never narrower than the name's longest
   word (min-content: the persona's name breaks between words, the store's
   name anywhere): at 120px a phone split "Venkataraman" and "Krishnamurthy"
   mid-word beside an ordinary cart total (review). So the controls take
   their own row when the name's longest word would not fit beside them. */
.quynt-header__brand {
  flex: 1 1 120px;
  min-width: 0;
  min-width: min-content;
}
/* New chat, the cart and the close: spaced by the row's gap (OV-01), wide
   enough that the cart's badge (4px past the cart's edge) stays clear of
   the close. At the end of the header's row, or of their own. */
.quynt-header__brand + div {
  flex: none;
  gap: 10px;
  margin-left: auto;
}
.quynt-header__merchant,
.quynt-persona__role {   /* no more specific: D-145's short-screen rule below hides it */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
@media (max-width: 480px) {
  .quynt-header__brand + div {
    gap: 8px;
  }
  .quynt-header__cart--total {
    padding: 0 10px;
  }
  .quynt-header__cart-total {
    margin-left: 4px;
    font-size: 11px;
  }
}
/* 360px with "New chat" and a lakh total: the "AI assistant" label ran
   1px under "New chat" (review). The pill's sides are a little tighter
   there; it is still 44px tall. */
@media (max-width: 400px) {
  .quynt-header__cart--total {
    padding: 0 8px;
  }
}
@media (max-width: 359px) {
  .quynt-header__cart--total {
    width: 44px;
    padding: 0;
    border-radius: 50%;
  }
  .quynt-header__cart--total .quynt-header__cart-total {
    display: none;
  }
}

/* --- Cart Drawer --- */
.quynt-cart-drawer {
  position: absolute;
  top: 0;
  right: 0;
  width: 340px;
  max-width: 100%;
  height: 100%;
  background: var(--quynt-bg);
  z-index: 10;
  display: flex;
  flex-direction: column;
  transform: translateX(100%);
  /* Closed means gone (D-039): hidden once it has slid out, so its controls
     leave the tab order and the accessibility tree (JS adds inert too). A
     Tab into the closed drawer used to scroll the chat sideways. */
  visibility: hidden;
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1), visibility 0s linear 0.3s;
  box-shadow: -4px 0 20px rgba(0,0,0,0.15);
}

.quynt-cart-drawer--open {
  transform: translateX(0);
  visibility: visible;
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1), visibility 0s linear 0s;
}

.quynt-cart-drawer__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  background: var(--quynt-white);
  border-bottom: 1px solid var(--quynt-border);
  flex-shrink: 0;
}

.quynt-cart-drawer__title {
  font-size: 16px;
  font-weight: 700;
  color: var(--quynt-text);
  display: flex;
  align-items: center;
  gap: 8px;
}

.quynt-cart-drawer__title svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: var(--quynt-accent-text);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.quynt-cart-drawer__close {
  background: none;
  border: 1px solid transparent;
  font-size: 20px;
  cursor: pointer;
  color: var(--quynt-text-secondary);
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: background 0.15s ease;
}

.quynt-cart-drawer__close:hover {
  background: var(--quynt-border);
}

.quynt-cart-drawer__items {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

.quynt-cart-drawer__empty {
  text-align: center;
  padding: 40px 20px;
  color: var(--quynt-text-secondary);
  font-size: 14px;
}

.quynt-cart-drawer__empty svg {
  width: 48px;
  height: 48px;
  fill: none;
  stroke: var(--quynt-border);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  margin-bottom: 12px;
}

.quynt-cart-drawer__notice {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  margin-bottom: 8px;
  border: 1px solid #fcd34d;
  border-radius: 10px;
  background: #fffbeb;
  color: #92400e;
  font-size: 12px;
  line-height: 1.4;
}

.quynt-cart-drawer__retry {
  flex-shrink: 0;
  margin-left: auto;
  padding: 4px 10px;
  border: 1px solid currentColor;
  border-radius: 6px;
  background: none;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.quynt-cart-drawer__retry:disabled {
  opacity: 0.5;
  cursor: default;
}

.quynt-cart-item {
  display: flex;
  gap: 12px;
  padding: 12px;
  background: var(--quynt-white);
  border: 1px solid var(--quynt-border);
  border-radius: 10px;
  margin-bottom: 8px;
  animation: quynt-card-in 0.25s ease forwards;
}

.quynt-cart-item__img {
  width: 60px;
  height: 60px;
  border-radius: 8px;
  object-fit: cover;
  background: #eef2f7;
  flex-shrink: 0;
}

.quynt-cart-item__info {
  flex: 1;
  min-width: 0;
}

/* The whole name, wrapped: the cart is where a shopper checks exactly what
   they are buying, and one line with an ellipsis ("Miyazaki Mango Plant –
   Graft…") hid the size that told two lines apart. Its only other copy was
   a title attribute, which a touch screen never shows (overlap audit
   OV-15). */
.quynt-cart-item__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--quynt-text);
  margin-bottom: 4px;
  overflow-wrap: anywhere;
  unicode-bidi: plaintext;
}

.quynt-cart-item__price {
  font-size: 14px;
  font-weight: 700;
  color: var(--quynt-accent-text);
  margin-bottom: 6px;
}

.quynt-cart-item__controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.quynt-cart-item__qty-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--quynt-border);
  background: var(--quynt-white);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 600;
  color: var(--quynt-text);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.quynt-cart-item__qty-btn:hover:not(:disabled) {
  border-color: var(--quynt-accent-text);
  background: var(--quynt-bg);
}

.quynt-cart-item__qty-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.quynt-cart-item__qty {
  font-size: 14px;
  font-weight: 600;
  color: var(--quynt-text);
  min-width: 20px;
  text-align: center;
}

.quynt-cart-item__notice {
  font-size: 12px;
  line-height: 1.35;
  color: #b91c1c;
  margin-top: 4px;
}

.quynt-cart-item__remove {
  background: none;
  border: 1px solid transparent;
  color: var(--quynt-danger);
  cursor: pointer;
  font-size: 12px;
  padding: 4px 8px;
  border-radius: 4px;
  transition: background 0.15s ease;
  margin-left: auto;
}

.quynt-cart-item__remove:disabled {
  opacity: 0.4;
  cursor: default;
}

.quynt-cart-item__remove:hover:not(:disabled) {
  background: #fef2f2;
}

.quynt-cart-drawer__footer {
  padding: 16px 20px;
  background: var(--quynt-white);
  border-top: 1px solid var(--quynt-border);
  flex-shrink: 0;
}

.quynt-cart-drawer__subtotal {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.quynt-cart-drawer__subtotal-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--quynt-text);
}

.quynt-cart-drawer__subtotal-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--quynt-accent-text);
}

.quynt-cart-drawer__checkout {
  width: 100%;
  padding: 12px;
  border: none;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--quynt-brand) 0%, var(--quynt-accent) 100%);
  color: var(--quynt-on-brand);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.quynt-cart-drawer__checkout:hover {
  opacity: 0.9;
}

.quynt-cart-drawer__checkout:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.quynt-cart-drawer__viewcart {
  display: block;
  width: fit-content;
  margin: 8px auto 0;
  padding: 4px 8px;
  min-height: 24px;
  color: var(--quynt-brand-text);
  font-size: 13px;
  font-weight: 600;
  text-align: center;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.quynt-cart-drawer__viewcart[hidden] { display: none; }

@media (max-width: 640px) {
  .quynt-cart-drawer {
    width: 100%;
  }
}

/* --- Input Area --- */
.quynt-input-area {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 24px;
  border-top: 1px solid var(--quynt-border);
  background: var(--quynt-white);
  flex-shrink: 0;
}

.quynt-input-area__field {
  flex: 1;
  /* !important throughout: many WordPress themes ship a global reset
     targeting input[type="text"]/select/textarea (e.g. a "material
     design" underline-input style) that beats a single class selector
     on CSS specificity (element+attribute > class). Confirmed live on
     quynt.com's theme, which was overriding padding, border, and
     background here, collapsing the pill input down to a bare
     underline with the text pushed to the edge. */
  padding: 12px 16px !important;
  border-radius: 24px !important;
  border: 1px solid var(--quynt-border) !important;
  /* 16px, not 14 -- iOS Safari auto-zooms the whole page on focus for any
     input under 16px, which is what dragged the fixed-position header off
     screen behind the keyboard (reported as "widget get zoomed"). */
  font-size: 16px !important;
  background: var(--quynt-bg) !important;
  color: var(--quynt-text) !important;
  height: auto !important;
  width: auto !important;
  /* An input's own minimum width is about 20 characters: on a 260px screen
     (an iPhone at 150% page zoom) the row overflowed and the panel cut all
     but 3px of the Send button off (overlap audit OV-07). */
  min-width: 0 !important;
  transition: border-color 0.15s ease;
}

.quynt-input-area__field:focus {
  border-color: var(--quynt-accent-text) !important;
}

.quynt-input-area__field::placeholder {
  color: var(--quynt-text-secondary);
}

/* padding is declared, not left to the host. A merchant theme styling its
   own buttons (e.g. a button rule setting padding: 15px 30px) wins here,
   and with box-sizing: border-box a 44px button is left with ZERO content
   width -- the icon, a flex item, then shrinks to nothing. Found live on
   mindfulpartnergrowth.com: padding computed to 15px 30px, content width
   0px, and the send button rendered as an empty circle. The same theme's
   buttons are fine on bangaloreagrico.in (1px 6px), which is why it looked
   site-specific rather than like a widget bug. */
.quynt-input-area__send {
  width: 44px;
  height: 44px;
  padding: 0;
  margin: 0;
  border-radius: 50%;
  border: 1px solid transparent;
  background: linear-gradient(135deg, var(--quynt-brand) 0%, var(--quynt-accent) 100%);
  color: var(--quynt-on-brand);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.15s ease, transform 0.15s ease;
  flex-shrink: 0;
}

.quynt-input-area__send:hover {
  opacity: 0.9;
  transform: scale(1.05);
}

.quynt-input-area__send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  transform: none;
}

.quynt-input-area__send svg {
  width: 18px;
  height: 18px;
  /* Belt and braces behind the padding reset above: whatever a host theme
     does to the button box, the icon is never a candidate for shrinking. */
  flex: 0 0 auto;
  min-width: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* The face as Send (launcher_style 'face'): the launcher's face in place of
   the paper plane, on a clear 44px button, so the row does not move. The
   bubble is --quynt-mark, the brand as a graphic on the white bar (at least
   3:1, WCAG 1.4.11; the brand itself unless it is too light), with
   --quynt-on-mark features; unthemed, the default brand already reads. No
   rim and no blush: on the bar they would only crowd a 40px face. States
   are the launcher's classes, set in section 8b (sendFace); there is no
   idle life here, only glance (listening while the shopper types), wink
   (sent), thinking and happy. Disabled fades it as it faded the plane. */
.quynt-input-area__send.quynt-input-area__send--face {
  background: none;
}
.quynt-input-area__send .quynt-face {
  width: 40px;
  height: 40px;
  min-width: 40px;
  display: block;
  overflow: visible;
  fill: none;
  stroke: none;
}
.quynt-input-area__send .quynt-face__bubble { fill: var(--quynt-mark, var(--quynt-brand)); stroke: none; }
.quynt-input-area__send .quynt-face__eye,
.quynt-input-area__send .quynt-face__mouth,
.quynt-input-area__send .quynt-face__o,
.quynt-input-area__send .quynt-face__dots { fill: var(--quynt-on-mark, var(--quynt-on-brand)); }
.quynt-input-area__send .quynt-face__happy { stroke: var(--quynt-on-mark, var(--quynt-on-brand)); }
.quynt-input-area__send .quynt-face__cheeks { display: none; }
/* The launcher face's focus ring (D-040): dark outline, white halo. */
.quynt-input-area__send.quynt-input-area__send--face:focus-visible {
  outline: 3px solid var(--quynt-focus);
  outline-offset: 3px;
  box-shadow: 0 0 0 3px #fff;
}

/* --- Lead-and-call: the bar above the message box, and each card's line --- */
.quynt-callbar { display: flex; gap: 4px; padding: 8px 10px 0; overflow-x: auto; scrollbar-width: none; }
.quynt-callbar[hidden] { display: none; }
.quynt-callbar::-webkit-scrollbar { display: none; }
.quynt-callbar__btn {
  flex: 1 1 auto; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-height: 32px; padding: 0 8px;
  border-radius: 999px; border: 1px solid #d5dbe3; background: #fff; color: #1f2937;
  font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1; text-decoration: none; white-space: nowrap; cursor: pointer;
}
.quynt-callbar__btn svg { width: 14px; height: 14px; flex: 0 0 auto; }
/* The smallest phones (320 px): the words, not the icons, except WhatsApp's.
   Past that, a button shrinks before the bar scrolls, its label ending in "…". */
@media (max-width: 359px) {
  .quynt-callbar__btn:not(.quynt-callbar__btn--whatsapp) svg { display: none; }
  .quynt-callbar__btn { padding: 0 7px; }
}
.quynt-callbar__btn span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.quynt-callbar__btn:hover { border-color: #9aa5b4; }
.quynt-callbar__btn:focus-visible { outline: 2px solid var(--quynt-brand); outline-offset: 2px; }
.quynt-callbar__btn--whatsapp { background: #e9f9ef; color: #0f7a35; border-color: #bfe9cd; }
.quynt-product-card__talk {
  display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 6px; min-height: 34px;
  border-radius: 8px; border: 1px solid #bfe9cd; background: #e9f9ef; color: #0f7a35;
  font-family: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.2; text-decoration: none; text-align: center; padding: 6px 8px;
}
.quynt-product-card__talk svg { width: 15px; height: 15px; flex: 0 0 auto; }
.quynt-product-card__talk--phone { background: #fff; color: #1f2937; border-color: #d5dbe3; }
.quynt-product-card__talk:focus-visible { outline: 2px solid var(--quynt-brand); outline-offset: 2px; }

/* --- Powered-by Footer --- */
.quynt-footer {
  text-align: center;
  padding: 8px;
  font-size: 11px;
  color: var(--quynt-text-secondary);
  flex-shrink: 0;
}

.quynt-privacy { display: block; margin-bottom: 4px; opacity: .85; }
.quynt-privacy a { color: var(--quynt-accent-text); text-decoration: underline; }
.quynt-footer a {
  color: var(--quynt-accent-text);
  text-decoration: underline;
}
/* show_powered_by: the white-label store's credit line. 12px (the footer
   is 11px), a 24px target (WCAG 2.5.8), the accent-as-text colour that
   clears 4.5:1 on the panel background. */
.quynt-footer a.quynt-poweredby__link {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 4px;
  font-size: 12px;
}
/* The free-plan "Report" link: quieter than the credit line beside it. */
.quynt-footer a.quynt-poweredby__report {
  margin-left: 6px;
  color: var(--quynt-text-muted, inherit);
  opacity: .85;
}

/* --- Assistant persona in the header --- */
.quynt-persona__av {
  width: 34px; height: 34px; border-radius: 50%; flex: none; overflow: hidden;
  background: rgba(255,255,255,.22); color: var(--quynt-on-brand);
  display: grid; place-items: center; font-weight: 700; font-size: 14px;
}
.quynt-persona__av img { width: 100%; height: 100%; object-fit: cover; display: block; }
.quynt-persona__col { display: flex; flex-direction: column; line-height: 1.25; min-width: 0; }
/* The AI badge wraps under a name that leaves it no room, rather than being
   pushed out of the column under New chat and the cart (overlap audit
   OV-05: "Priya Venkataraman" and a lakh cart total on a phone). */
.quynt-persona__name {
  display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; min-width: 0;
  overflow-wrap: break-word; font-weight: 650; font-size: 14px;
  /* A single word longer than the panel is the one thing that still
     breaks (the header's width less its padding and the avatar). */
  max-width: calc(100cqi - 94px);
}
.quynt-persona__said { min-width: 0; overflow-wrap: break-word; }
/* The badge (styled with .quynt-header__ai above) is the line between
   personalising an assistant and impersonating a colleague. The role line
   is not faded: at 11.5px it needs the full 4.5:1 (it measured 3.9:1). */
.quynt-persona__ai { padding: 0 5px; letter-spacing: .06em; font-weight: 800; }
.quynt-persona__role { font-size: 11.5px; }

/* --- Answer sources: the checkable half of "catalog-grounded" --- */
.quynt-src { font-size: 11.5px; color: var(--quynt-text-muted); line-height: 1.6; }
.quynt-src__lead { opacity: .8; }
.quynt-src__item { color: var(--quynt-brand-text); text-decoration: none; }
a.quynt-src__item:hover { text-decoration: underline; }
/* A source with no page to open (a document, this very page): its label,
   in the text colour, so it doesn't pass for a link. */
span.quynt-src__item { color: inherit; }
.quynt-src__sep { margin: 0 5px; opacity: .5; }

/* --- Sizing calculator --- */
.quynt-calc {
  border: 1px solid var(--quynt-border); border-radius: 12px; padding: 14px;
  background: var(--quynt-surface, #fff);
}
.quynt-calc__title { font-weight: 600; font-size: 13.5px; margin-bottom: 10px; }
.quynt-calc__shape { display: flex; gap: 6px; margin-bottom: 10px; }
.quynt-calc__tab {
  border: 1px solid var(--quynt-border); background: transparent; color: var(--quynt-text-muted);
  border-radius: 16px; padding: 6px 12px; font: inherit; font-size: 12.5px; cursor: pointer;
}
.quynt-calc__tab--on { border-color: var(--quynt-brand-text); color: var(--quynt-brand-text); font-weight: 600; }
.quynt-calc__row { display: flex; gap: 8px; margin-bottom: 10px; }
.quynt-calc__f { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.quynt-calc__f span { font-size: 11.5px; color: var(--quynt-text-muted); }
.quynt-calc__f input {
  width: 100%; border: 1px solid var(--quynt-border); border-radius: 8px;
  padding: 9px 10px; font: inherit; font-size: 16px; color: var(--quynt-text);
  background: var(--quynt-surface, #fff); box-sizing: border-box;
}
.quynt-calc__f input:focus { border-color: var(--quynt-brand-text); }
.quynt-calc__out { font-size: 13px; min-height: 1.3em; margin-bottom: 10px; color: var(--quynt-text); }
.quynt-calc__go {
  width: 100%; background: var(--quynt-brand); color: var(--quynt-on-brand); border: 1px solid transparent; border-radius: 9px;
  padding: 11px 14px; font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer;
}
.quynt-calc__go:disabled { opacity: .45; cursor: default; }

/* --- Agent offers: what the assistant proposes to do next --- */
.quynt-offer__box {
  border: 1px dashed var(--quynt-border);
  border-radius: 12px;
  padding: 10px 12px;
  background: var(--quynt-bg-subtle, rgba(15,18,16,.03));
}
.quynt-offer__lead {
  font-size: 12px;
  color: var(--quynt-text-muted);
  margin-bottom: 8px;
}
.quynt-offer__row { display: flex; flex-wrap: wrap; gap: 6px; }
.quynt-offer__chip {
  border: 1px solid var(--quynt-brand-text);
  background: transparent;
  color: var(--quynt-brand-text);
  border-radius: 16px;
  padding: 7px 12px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  line-height: 1.3;
}
.quynt-offer__chip:hover { background: var(--quynt-brand); border-color: var(--quynt-brand); color: var(--quynt-on-brand); }

/* --- Lead capture --- */
/* Own colours: on a dark storefront the title inherited #eee on white. */
.quynt-lead {
  border: 1px solid var(--quynt-border);
  border-radius: 12px;
  padding: 14px;
  background: var(--quynt-surface, #fff);
  color: var(--quynt-text);
}
.quynt-lead__form { margin: 0; padding: 0; border: 0; }
.quynt-lead__title { font-weight: 600; font-size: 14px; margin-bottom: 4px; color: var(--quynt-text); }
.quynt-lead__privacy {
  font-size: 12px; line-height: 1.45; color: var(--quynt-text-muted); margin: 0 0 10px;
}
.quynt-lead__privacy a { color: inherit; text-decoration: underline; }
.quynt-lead__sub {
  font-size: 12.5px; color: var(--quynt-text-muted); margin-bottom: 10px; line-height: 1.45;
}
.quynt-lead__fields { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
.quynt-lead__channel { display: block; text-align: center; text-decoration: none; background: var(--quynt-brand); color: var(--quynt-on-brand); font-weight: 600; font-size: 13px; padding: 10px 12px; border-radius: 8px; margin-bottom: 10px; }
.quynt-lead__channel:hover { filter: brightness(1.06); }
.quynt-lead__channels { display: flex; gap: 8px; margin-bottom: 10px; }
.quynt-lead__channel-block {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-decoration: none;
  border: 1px solid var(--quynt-border);
  border-radius: 10px;
  padding: 10px 8px;
  font-size: 12.5px;
  font-weight: 600;
  transition: filter 0.15s, transform 0.1s;
}
.quynt-lead__channel-block:hover { filter: brightness(0.97); }
.quynt-lead__channel-block:active { transform: scale(0.98); }
.quynt-lead__channel-icon { display: flex; }
.quynt-lead__channel-block--whatsapp { background: #e9f9ef; color: #128c3e; border-color: #bfe9cd; }
.quynt-contact--paused { opacity: .45; filter: grayscale(1); cursor: not-allowed; pointer-events: none; }
.quynt-contact__paused-note { margin: 6px 0 0; font-size: 12px; color: #6b7280; }
.quynt-lead__channel-block--phone { background: var(--quynt-brand-tint, rgba(15,18,16,.04)); color: var(--quynt-brand-text); border-color: var(--quynt-border); }
.quynt-lead__in {
  width: 100%;
  border: 1px solid var(--quynt-border);
  border-radius: 9px;
  padding: 10px 12px;
  font: inherit;
  font-size: 16px;   /* below 16px iOS Safari auto-zooms the page on focus */
  color: var(--quynt-text);
  background: var(--quynt-surface, #fff);
  box-sizing: border-box;
}
.quynt-lead__in:focus { border-color: var(--quynt-brand-text); }
.quynt-lead__in[aria-invalid="true"] { border-color: var(--quynt-danger); }
.quynt-lead__label { display: block; font-size: 12.5px; font-weight: 600; color: var(--quynt-text); margin: 0 0 3px; }
.quynt-lead__actions { display: flex; gap: 8px; align-items: center; }
.quynt-lead__send {
  background: var(--quynt-brand); color: var(--quynt-on-brand); border: 1px solid transparent; border-radius: 9px;
  padding: 9px 16px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
}
.quynt-lead__send:hover { filter: brightness(1.06); }
.quynt-lead__skip {
  background: none; border: 1px solid transparent; color: var(--quynt-text-muted);
  font: inherit; font-size: 13px; cursor: pointer; padding: 9px 4px;
}
.quynt-lead__msg { font-size: 12px; color: var(--quynt-text-muted); margin-top: 8px; min-height: 1em; }
.quynt-lead__msg--err { color: #b42318; }

/* --- Mobile Responsive --- */
@media (max-width: 640px) {
  .quynt-trigger {
    bottom: 16px;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    right: 16px;
    min-width: 60px;
    min-height: 60px;
    padding: 9px 6px 8px;
  }

  .quynt-container {
    width: 100%;
    height: 100%;
    height: 100dvh; /* explicit, not just inherited via the dvh parent -- see .quynt-overlay comment */
    max-height: 100%;
    border-radius: 0;
  }

  .quynt-header {
    padding: 14px 16px;
  }

  .quynt-chat {
    padding: 16px;
  }

  .quynt-suggestions {
    padding: 0 16px 12px;
  }

  .quynt-input-area {
    padding: 12px 16px;
  }

  .quynt-msg {
    max-width: 90%;
  }

  .quynt-product-card {
    flex-basis: 172px;
  }
}

/* Touch targets.
   Measured on a 375px viewport, every one of these came in under the 44px
   touch minimum (Apple HIG; WCAG 2.5.5 AAA): the two close buttons at 36 and
   32, the quick-reply chips at 34, the message field at 43 and the checkout
   button at 41. All of them clear the 24px WCAG 2.5.8 AA floor, so this is
   not an AA fix -- it is that a 32px close button under a thumb is a miss
   waiting to happen, and the cart close is the control a shopper reaches for
   when they want OUT.

   Two conditions, either one is enough. "pointer: coarse" is the question we
   actually mean -- is the primary input a fingertip -- and it is the one that
   catches a 768px iPad, which sits ABOVE the 640px breakpoint above and would
   otherwise have kept the 32-36px controls. The max-width arm is the safety
   net: some embedded and in-app browsers report a fine pointer even on a
   phone, and at 640px and below the odds that a real fingertip is driving are
   high enough that oversized targets are the cheaper mistake.

   Padding rather than a fixed height on the text controls, so a chip whose
   label wraps grows instead of clipping. */
@media (pointer: coarse), (max-width: 640px) {
  .quynt-header__close,
  .quynt-cart-drawer__close {
    width: 44px;
    height: 44px;
  }

  .quynt-suggestions__chip {
    min-height: 44px;
    padding-top: 10px;
    padding-bottom: 10px;
  }

  .quynt-input-area__field {
    min-height: 44px;
  }

  .quynt-cart-drawer__checkout {
    min-height: 44px;
  }

  .quynt-cart-drawer__viewcart {
    min-height: 44px;
    line-height: 36px;
  }

  .quynt-feedback__btn {
    width: 44px;
    height: 44px;
  }

  /* D-121: the rest of the controls a thumb reaches for. */
  .quynt-lead__in,
  .quynt-lead__send,
  .quynt-lead__skip,
  .quynt-offer__chip,
  .quynt-contact-cta__btn,
  .quynt-product-card__btn,
  .quynt-calc__tab,
  .quynt-calc__go,
  .quynt-cart-drawer__retry {
    min-height: 44px;
  }
  .quynt-contact-cta__btn {
    display: inline-flex;
    align-items: center;
  }
  .quynt-lead__send { min-width: 44px; }
  .quynt-src__item {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  .quynt-nudge__close {
    width: 44px;
    height: 44px;
    margin: -12px -12px -8px 0;
  }
  .quynt-continue__open { min-height: 44px; }
  .quynt-continue .quynt-nudge__close { margin: 0 -8px 0 0; }
  .quynt-cart-item__qty-btn {
    width: 44px;
    height: 44px;
  }
  .quynt-cart-item__remove {
    min-height: 44px;
    min-width: 44px;
  }
  .quynt-cart-item__controls { flex-wrap: wrap; }
  .quynt-stepper__btn,
  .quynt-stepper--inline .quynt-stepper__btn {
    width: 44px;
    min-height: 44px;
  }
  .quynt-products__addall { min-height: 44px; }
  /* In a sentence: 32px, not 44, so a line with one in it does not open a
     gap in the answer (OV-17). */
  .quynt-inline-cart { min-height: 32px; }
  /* "Powered by HOLLOU" is on by default: a 44px target under a thumb, its
     negative margin taking the footer's padding so the footer grows 4px,
     not 20. With a privacy line, the two share one row (and wrap, 8px
     apart, where they do not fit): stacked, the 44px target reached 4px
     into the privacy line and its 13px Privacy link (overlap audit OV-13).
     Privacy is a 24px target here. */
  .quynt-footer {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    column-gap: 12px;
    row-gap: 8px;
  }
  .quynt-privacy { margin-bottom: 0; }
  .quynt-privacy:empty,
  .quynt-poweredby:empty { display: none; }
  .quynt-privacy a {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
  }
  .quynt-footer a.quynt-poweredby__link {
    min-height: 44px;
    margin: -8px 0;
  }
  /* Two 44px targets side by side: keep 8px between "Get one free" and Report. */
  .quynt-footer a.quynt-poweredby__report { margin: -8px 0 -8px 8px; }
}

/* A phone's nudge is tighter (8px 6px of padding, D-062): its 44px x takes
   no more room than that padding, so the x stays inside its bubble. The
   touch block's margin hung 6px of it past the bubble's edge, over the
   launcher (overlap audit OV-04). */
@media (max-width: 520px) {
  .quynt-nudge__close { margin: -8px -6px -8px 0; }
  .quynt-continue .quynt-nudge__close { margin: 0 -6px 0 0; }
}

/* D-059: on a phone, chips wrap but never take more than two rows; the
   rest scroll inside the row instead of pushing the chat up. */
@media (max-width: 640px) {
  .quynt-suggestions {
    max-height: 112px;
    overflow-y: auto;
  }
}

/* D-145: 400% zoom (320x256 CSS px) or a phone on its side. The header and
   the input stay on screen, the chips collapse to one scrolling row, and the
   message log keeps a usable height. */
@media (max-height: 400px) {
  .quynt-container { height: 100%; height: 100dvh; max-height: 100%; width: 100%; border-radius: 0; }
  .quynt-header { padding: 4px 12px; }
  .quynt-header__mark, .quynt-persona__av { width: 26px; height: 26px; }
  .quynt-persona__role { display: none; }
  .quynt-chat { padding: 8px 12px; gap: 8px; min-height: 96px; }
  .quynt-suggestions {
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    max-height: none;
    padding: 0 12px 6px;
  }
  .quynt-suggestions__chip { white-space: nowrap; flex: none; max-width: none; }
  .quynt-input-area { padding: 4px 12px; }
  .quynt-footer { padding: 2px 8px; }
  .quynt-poweredby { display: none; }
  /* A free-plan store's badge and its Report link stay (guardrails §8.4). */
  .quynt-poweredby.quynt-poweredby--badge { display: inline; }
  .quynt-privacy { margin-bottom: 0; }
}

/* --- Docked (panel_layout "docked", section 8c) ---
   The open panel as a full-height column on the right, --quynt-dock-w wide
   (the page's margin is the same width), beside the store's page: no
   backdrop, no blur, no radius. It slides in and out (transform only,
   200 ms); the page's reflow is never animated. A hairline and a soft
   shadow mark its edge. The layout inside is the compact card's, for
   360-420 px. */
.quynt-overlay.quynt-overlay--docked {
  inset: 0 0 0 auto;
  width: var(--quynt-dock-w, 360px);
  height: 100vh;
  height: 100dvh;
  padding: 0;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  align-items: stretch;
  justify-content: stretch;
  opacity: 1;
  transition: visibility 0s linear 200ms;
}
.quynt-overlay.quynt-overlay--docked.quynt-overlay--open {
  transition: visibility 0s linear 0s;
}
.quynt-overlay--docked .quynt-container {
  width: 100%;
  max-width: none;
  height: 100%;
  max-height: none;
  border-radius: 0;
  opacity: 1;
  transform: translateX(100%);
  box-shadow: -1px 0 0 rgba(15, 18, 16, 0.12), -18px 0 40px -28px rgba(15, 18, 16, 0.55);
  transition: transform 200ms cubic-bezier(0.2, 0, 0, 1);
}
.quynt-overlay--docked.quynt-overlay--open .quynt-container { transform: none; }
/* A switch between docked and floating, or the column the snippet kept on
   the next page: no slide, no fade. */
.quynt-overlay.quynt-overlay--instant,
.quynt-overlay--instant .quynt-container { transition: none !important; }
/* 36px header controls (a desktop, a mouse: well over 24x24) so the store's
   name keeps room at 360px; 76px tall, as the snippet's placeholder band. */
.quynt-overlay--docked .quynt-header { padding: 20px 16px; }
.quynt-overlay--docked .quynt-header__brand { gap: 10px; }
.quynt-overlay--docked .quynt-header__close,
.quynt-overlay--docked .quynt-header__dock,
.quynt-overlay--docked .quynt-header__cart { width: 36px; height: 36px; }
/* Space between the controls: the overlay's reset takes every button's
   margin (margin: 0 !important), so a gap -- and the cart's count badge,
   4 px past its corner, stays clear of the toggle beside it. */
.quynt-overlay--docked .quynt-header__brand + div { gap: 6px; }
.quynt-overlay--docked .quynt-header__cart--total { width: auto; min-width: 36px; padding: 0 10px; border-radius: 18px; }
.quynt-overlay--docked .quynt-header__cart-total { margin-left: 4px; font-size: 11px; }
/* "New chat" as its icon (the name still says it), its place kept while
   hidden, as on a phone: the header does not reflow when it arrives. */
.quynt-overlay--docked .quynt-header__new { width: 36px; min-width: 36px; height: 36px; padding: 0; }
.quynt-overlay--docked .quynt-header__new-label { display: none; }
.quynt-overlay--docked .quynt-header__new[hidden] { display: inline-flex; visibility: hidden; }
.quynt-overlay--docked .quynt-chat { padding: 16px; overscroll-behavior: contain; }
.quynt-overlay--docked .quynt-suggestions { padding: 0 16px 12px; }
.quynt-overlay--docked .quynt-input-area { padding: 12px 16px; }
.quynt-overlay--docked .quynt-msg { max-width: 92%; }

/* Float / Dock, for a docked merchant: a toggle, pressed while the chat is
   docked. Pressed is a filled button with the icon's column filled in --
   never colour alone (and a heavier border in forced colours, below). */
.quynt-header__dock {
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid transparent;
  color: var(--quynt-on-brand);
  width: 44px;
  height: 44px;
  margin-right: 10px;
  border-radius: 50%;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 0.15s ease;
}
.quynt-header__dock[hidden] { display: none; }
.quynt-header__dock:hover { background: rgba(255, 255, 255, 0.24); }
.quynt-header__dock svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.quynt-header__dock .quynt-dock-col { fill: currentColor; stroke: none; opacity: 0; }
.quynt-header__dock[aria-pressed="true"] { background: var(--quynt-on-brand); color: var(--quynt-brand); }
.quynt-header__dock[aria-pressed="true"]:hover { opacity: 0.88; }
.quynt-header__dock[aria-pressed="true"] .quynt-dock-col { opacity: 1; }

@media (forced-colors: active) {
  /* The shadow is gone in forced colours: a system-colour edge instead. */
  .quynt-overlay--docked .quynt-container { border-left: 1px solid CanvasText; }
  .quynt-overlay .quynt-header__dock[aria-pressed="true"] { border: 3px solid ButtonText; }
}

/* Printed, the store's page is its own: no docked panel. */
@media print {
  .quynt-overlay.quynt-overlay--docked { display: none !important; }
}

/* --- launcher_position 'center': a phone held upright (section 8c) ----------
 * The launcher sits at the bottom centre, where the thumb rests; the nudge
 * and "Continue your chat" are centred above it with a caret pointing down
 * at it. After .quynt-pos-left and the Mobile Responsive block: the same
 * specificity, so these win. bottom stays the Mobile Responsive block's
 * 16px + safe area; placeCentered() lifts it above the store's own bottom
 * bars, and places the bubbles from where the launcher really is (the face
 * stack's height is not a constant).
 * ---------------------------------------------------------------------- */
@media ${CENTER_MQ} {
  /* Centred by auto margins between left:0 and right:0, with the button's
     own width, so it is only as wide as it looks -- not a full-width strip
     that would swallow taps meant for the page. */
  .quynt-trigger.quynt-pos-center { left: 0; right: 0; margin: 0 auto; }
  /* The face stacks: the face on top, the store's label under it. */
  .quynt-trigger.quynt-trigger--face.quynt-pos-center {
    width: max-content;
    flex-direction: column;
    gap: 0;
    border-radius: 24px;
  }
  .quynt-trigger--face.quynt-pos-center .quynt-trigger__label {
    box-sizing: border-box;
    margin-top: -2px;
    padding: 4px 10px;
    /* Clear of a store's corner chat bubble (56px at a 16px inset, plus a
       16px gap: 88px a side, less the button's 1px borders) on a 320px
       phone; an ellipsis beyond. The name stays whole (launcherName). */
    max-width: min(180px, calc(100vw - 178px));
  }
  .quynt-nudge.quynt-pos-center {
    left: 0;
    right: 0;
    margin: 0 auto;
    width: max-content;
    /* D-062's 58vw kept the corner's bubble clear of the store's left-hand
       buttons; centred, that only wrapped it to three lines at 360px. The
       whole width less 32px a side keeps it a line or two, not a card. */
    max-width: min(300px, calc(100vw - 64px));
    border-radius: 16px;
  }
  /* A caret down to the launcher: a square turned 45deg in the bubble's own
     background and border, so forced colours paint it as the bubble. */
  .quynt-nudge.quynt-pos-center::after {
    content: "";
    position: absolute;
    left: 50%;
    bottom: -6px;
    width: 10px;
    height: 10px;
    margin-left: -5px;
    box-sizing: border-box;
    background: inherit;
    border-right: 1px solid rgba(15, 23, 42, 0.08);
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
    transform: rotate(45deg);
  }
  /* The same full-screen panel, grown from where the launcher is. */
  .quynt-overlay.quynt-pos-center .quynt-container { transform-origin: 50% 100%; }
}

/* The centred launcher steps aside (placeCentered): out of sight, out of the
   tab order and the accessibility tree, and no hit target, while the store's
   own drawer, sheet, menu or modal is open, its keyboard is up, or its bottom
   UI is too tall to clear. For keyboard focus it would hide (WCAG 2.4.11),
   and at the end of the page over a store link nothing can scroll clear, it
   only goes transparent (--soft): taps reach the store, and it is still the
   next Tab stop -- shown again as focus leaves the store's control, or
   reaches it. At the end of the page it fades (Reduce Motion: at once), and
   the nudge and "Continue your chat" stay, above it: no caret points at the
   see-through launcher (--alone). */
.quynt-yield {
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
}
.quynt-trigger.quynt-yield.quynt-yield--soft { visibility: visible !important; }
.quynt-trigger[data-quynt-yield="end"] { transition: opacity 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease; }
.quynt-nudge.quynt-nudge--alone::after { display: none; }

/* D-042 / D-127: Reduce Motion stops every widget animation, transition and
   smooth scroll, and keeps everything at full opacity. The typed reveal is
   skipped in JS (prefersReducedMotion). */
@media (prefers-reduced-motion: reduce) {
  .quynt-trigger,
  .quynt-trigger *,
  .quynt-nudge,
  .quynt-inline,
  .quynt-overlay,
  .quynt-overlay *,
  .quynt-overlay *::before,
  .quynt-overlay *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
  .quynt-msg,
  .quynt-product-card,
  .quynt-contact-cta,
  .quynt-cart-item { opacity: 1 !important; transform: none !important; }
  .quynt-filler-cursor { display: none; }
  /* The face stays at rest: no glance, blink, nod, smile, wink, tilt,
     squint or hop. The thinking dots still show in the mouth's place (they
     say something), they just do not bounce. */
  .quynt-face,
  .quynt-face__look,
  .quynt-face__eyes,
  .quynt-face__eye,
  .quynt-face__mouth { transform: none !important; opacity: 1 !important; }
  .quynt-face__happy,
  .quynt-face__o,
  .quynt-face__cheeks,
  .quynt-face__tongue { opacity: 0 !important; }
  .quynt-face--thinking .quynt-face__mouth { opacity: 0 !important; }
}

/* D-148: Windows High Contrast / forced colours. Button boundaries come from
   the transparent borders above (forced colours paint them); add a system
   colour outline for focus, and keep the launcher and the send button
   visible as buttons. */
@media (forced-colors: active) {
  .quynt-trigger,
  .quynt-overlay button,
  .quynt-nudge button {
    border: 1px solid ButtonText;
  }
  .quynt-trigger:focus-visible,
  .quynt-overlay button:focus-visible,
  .quynt-overlay a:focus-visible,
  .quynt-overlay input:focus-visible,
  .quynt-nudge button:focus-visible {
    outline: 2px solid Highlight;
    box-shadow: none;
  }
  .quynt-input-area__field { border: 1px solid FieldText !important; }
  /* The nudge's close circle reaches into the bubble's padding with negative
     margins, 44px under a fingertip; with the border above it ran past the
     bubble's own edge. Inside the bubble, in the corner and the centre. */
  .quynt-nudge .quynt-nudge__close { margin: 0; }
  .quynt-nudge.quynt-pos-center::after {
    background: Canvas;
    border-right-color: CanvasText;
    border-bottom-color: CanvasText;
  }
  /* The face in the system's button colours, whatever the brand: a
     ButtonFace bubble with a ButtonText edge and features; no glints, blush,
     tongue or shadow. */
  .quynt-face.quynt-face { forced-color-adjust: none; filter: none; }
  .quynt-face .quynt-face__bubble { fill: ButtonFace; stroke: ButtonText; stroke-width: 2; }
  .quynt-face .quynt-face__eye,
  .quynt-face .quynt-face__mouth,
  .quynt-face .quynt-face__o,
  .quynt-face .quynt-face__dots { fill: ButtonText; }
  .quynt-face .quynt-face__happy { stroke: ButtonText; }
  .quynt-face .quynt-face__glint,
  .quynt-face .quynt-face__cheeks,
  .quynt-face .quynt-face__tongue { display: none; }
  .quynt-input-area__send.quynt-input-area__send--face:focus-visible {
    outline: 2px solid Highlight;
    box-shadow: none;
  }
}
/* Forced colours drop the compact card's shadow, and with no backdrop behind
   it the card had no edge against the store's page. */
@media (forced-colors: active) and (min-width: 641px) and (min-height: 401px) {
  .quynt-overlay--compact .quynt-container { border: 1px solid CanvasText; }
}

/* --- Voted Panel Themes (widget_theme: classic | warm | dark | glass) --- */

/* 1. Merchant Warmth (opt-in): solid surfaces tinted with merchant's own --quynt-brand */
.quynt-overlay.quynt-theme-warm {
  --quynt-text-secondary: #2B3027;
  --quynt-text-muted: #2B3027;
}
.quynt-overlay.quynt-theme-warm .quynt-container,
.quynt-overlay.quynt-theme-warm .quynt-chat {
  background: color-mix(in srgb, var(--quynt-brand, #C9460E) 7%, #EFF1EC);
  color: #0F1210;
}
.quynt-overlay.quynt-theme-warm .quynt-msg-ai .quynt-msg__bubble,
.quynt-overlay.quynt-theme-warm .quynt-product-card,
.quynt-overlay.quynt-theme-warm .quynt-lead,
.quynt-overlay.quynt-theme-warm .quynt-compare__card,
.quynt-overlay.quynt-theme-warm .quynt-compare__title,
.quynt-overlay.quynt-theme-warm .quynt-compare__spec-value,
.quynt-overlay.quynt-theme-warm .quynt-compare__verdict {
  color: #0F1210;
}
.quynt-overlay.quynt-theme-warm .quynt-msg-ai .quynt-msg__bubble,
.quynt-overlay.quynt-theme-warm .quynt-product-card,
.quynt-overlay.quynt-theme-warm .quynt-lead {
  background: #FFFFFF;
  border-color: color-mix(in srgb, var(--quynt-brand, #C9460E) 22%, #C9CFC2);
}
.quynt-overlay.quynt-theme-warm .quynt-src {
  background: #FFFFFF;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--quynt-brand, #C9460E) 18%, #DDE2D6);
}
html body .quynt-overlay.quynt-theme-warm .quynt-suggestions__chip,
html body .quynt-overlay.quynt-theme-warm .quynt-offer__chip,
html body .quynt-overlay.quynt-theme-warm .quynt-products__addall {
  background-color: #FFFFFF;
}
html body .quynt-overlay.quynt-theme-warm .quynt-suggestions__chip:hover,
html body .quynt-overlay.quynt-theme-warm .quynt-offer__chip:hover,
html body .quynt-overlay.quynt-theme-warm .quynt-products__addall:hover:not(:disabled) {
  background-color: var(--quynt-brand);
  border-color: var(--quynt-brand);
  color: var(--quynt-on-brand);
}
.quynt-overlay.quynt-theme-warm .quynt-compare__header {
  background: rgba(255, 255, 255, 0.88);
  padding: 6px 10px;
  border-radius: 6px;
}
.quynt-overlay.quynt-theme-warm .quynt-footer,
.quynt-overlay.quynt-theme-warm .quynt-footer a {
  color: #2B3027;
}

/* 2. Dark Field (opt-in): redefine --quynt-* tokens across all components */
.quynt-overlay.quynt-theme-dark {
  --quynt-text: #E9EDE6;
  --quynt-text-primary: #E9EDE6;
  --quynt-text-secondary: #B7C4B9;
  --quynt-text-muted: #C7D4C9;
  --quynt-bg: #0D1A15;
  --quynt-white: #152420;
  --quynt-surface: #152420;
  --quynt-border: #2C3F38;
  --quynt-focus: #E9EDE6;
  --quynt-danger: #FCA5A5;
}
.quynt-overlay.quynt-theme-dark .quynt-container {
  background: #0D1A15;
  color: #E9EDE6;
  border: 1px solid #2C3F38;
}
.quynt-overlay.quynt-theme-dark .quynt-chat {
  background: #0D1A15;
}
.quynt-overlay.quynt-theme-dark .quynt-msg-ai .quynt-msg__bubble,
.quynt-overlay.quynt-theme-dark .quynt-product-card,
.quynt-overlay.quynt-theme-dark .quynt-lead,
.quynt-overlay.quynt-theme-dark .quynt-offer__box {
  background: #152420;
  border-color: #2C3F38;
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-header__cart-badge {
  background: #B91C1C;
  color: #FFFFFF;
}
.quynt-overlay.quynt-theme-dark .quynt-cart-item__img {
  background: #0D1A15;
}
.quynt-overlay.quynt-theme-dark .quynt-cart-item__notice {
  color: #FCA5A5;
}
.quynt-overlay.quynt-theme-dark .quynt-cart-item__remove:hover:not(:disabled) {
  background: rgba(252, 165, 165, 0.14);
}
.quynt-overlay.quynt-theme-dark .quynt-msg-ai .quynt-msg__bubble strong {
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-msg-ai .quynt-msg__bubble a {
  color: var(--quynt-dark-accent, #F2703A);
}
.quynt-overlay.quynt-theme-dark .quynt-msg-ai .quynt-msg__bubble code {
  background: rgba(255, 255, 255, 0.10);
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__header {
  color: var(--quynt-dark-accent, #F2703A);
  border-bottom-color: var(--quynt-dark-accent, #F2703A);
}
.quynt-overlay.quynt-theme-dark .quynt-compare__card {
  background: #152420;
  border-color: #2C3F38;
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__img,
.quynt-overlay.quynt-theme-dark .quynt-compare__specs {
  background: #0D1A15;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__title,
.quynt-overlay.quynt-theme-dark .quynt-compare__spec-value,
.quynt-overlay.quynt-theme-dark .quynt-calc__title {
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__price {
  color: var(--quynt-dark-accent, #F2703A);
}
.quynt-overlay.quynt-theme-dark .quynt-compare__spec-label,
.quynt-overlay.quynt-theme-dark .quynt-compare__pro-item,
.quynt-overlay.quynt-theme-dark .quynt-compare__con-item {
  color: #C7D4C9;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__pro-item::before {
  color: #6EE7B7;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__con-item::before {
  color: #FCA5A5;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__bestfor {
  background: #143326;
  color: #86EFAC;
}
.quynt-overlay.quynt-theme-dark .quynt-compare__verdict {
  background: #152420;
  border-left-color: var(--quynt-dark-accent, #F2703A);
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-product-card__title,
.quynt-overlay.quynt-theme-dark .quynt-product-card__title-link,
.quynt-overlay.quynt-theme-dark .quynt-product-card__price,
.quynt-overlay.quynt-theme-dark .quynt-product-card__stock,
.quynt-overlay.quynt-theme-dark .quynt-product-card__note,
.quynt-overlay.quynt-theme-dark .quynt-lead__title,
.quynt-overlay.quynt-theme-dark .quynt-lead__label,
.quynt-overlay.quynt-theme-dark .quynt-lead__channel-label,
.quynt-overlay.quynt-theme-dark .quynt-lead__msg,
.quynt-overlay.quynt-theme-dark .quynt-offer__lead {
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-product-card__rating {
  color: #FCD34D;
}
.quynt-overlay.quynt-theme-dark .quynt-lead__msg--err {
  color: #FCA5A5;
}
.quynt-overlay.quynt-theme-dark .quynt-product-card__price-current {
  color: var(--quynt-dark-accent, #F2703A);
}
.quynt-overlay.quynt-theme-dark .quynt-product-card__price-compare,
.quynt-overlay.quynt-theme-dark .quynt-products__count,
.quynt-overlay.quynt-theme-dark .quynt-products__addall-note,
.quynt-overlay.quynt-theme-dark .quynt-feedback,
.quynt-overlay.quynt-theme-dark .quynt-feedback__label,
.quynt-overlay.quynt-theme-dark .quynt-feedback__btn,
.quynt-overlay.quynt-theme-dark .quynt-src,
.quynt-overlay.quynt-theme-dark .quynt-src__lead,
.quynt-overlay.quynt-theme-dark .quynt-src__item,
.quynt-overlay.quynt-theme-dark .quynt-lead__sub,
.quynt-overlay.quynt-theme-dark .quynt-lead__privacy,
.quynt-overlay.quynt-theme-dark .quynt-lead__skip,
.quynt-overlay.quynt-theme-dark .quynt-lead__consent,
.quynt-overlay.quynt-theme-dark .quynt-contact__paused-note,
.quynt-overlay.quynt-theme-dark .quynt-notice,
.quynt-overlay.quynt-theme-dark .quynt-footer,
.quynt-overlay.quynt-theme-dark .quynt-footer a {
  color: #B7C4B9;
}
.quynt-overlay.quynt-theme-dark .quynt-product-card__btn--view,
.quynt-overlay.quynt-theme-dark .quynt-stepper__qty {
  color: #E9EDE6;
  border-color: #3D544B;
}
html body .quynt-overlay.quynt-theme-dark .quynt-suggestions__chip,
html body .quynt-overlay.quynt-theme-dark .quynt-offer__chip,
html body .quynt-overlay.quynt-theme-dark .quynt-product-card__option:not(.quynt-product-card__option--added),
html body .quynt-overlay.quynt-theme-dark .quynt-products__addall {
  background: #152420;
  border-color: var(--quynt-dark-accent, #F2703A);
  color: var(--quynt-dark-accent, #F2703A);
}
html body .quynt-overlay.quynt-theme-dark .quynt-product-card__option--added {
  background: #047857;
  border-color: #6EE7B7;
  color: #FFFFFF;
}
html body .quynt-overlay.quynt-theme-dark .quynt-suggestions__chip:hover,
html body .quynt-overlay.quynt-theme-dark .quynt-offer__chip:hover,
html body .quynt-overlay.quynt-theme-dark .quynt-products__addall:hover:not(:disabled) {
  background: #233830;
  color: #FFFFFF;
}
.quynt-overlay.quynt-theme-dark .quynt-input-area {
  background: #152420;
  border-top-color: #2C3F38;
}
.quynt-overlay.quynt-theme-dark .quynt-input-area__field,
.quynt-overlay.quynt-theme-dark .quynt-lead__in,
.quynt-overlay.quynt-theme-dark .quynt-calc__f input {
  background: #0D1A15;
  border-color: #2C3F38;
  color: #E9EDE6;
}
.quynt-overlay.quynt-theme-dark .quynt-input-area__field::placeholder {
  color: #97A699;
}
.quynt-overlay.quynt-theme-dark .quynt-lead__channel-block--phone {
  background: #1E2F29;
  border-color: #3D544B;
  color: var(--quynt-dark-accent, #F2703A);
}
.quynt-overlay.quynt-theme-dark .quynt-lead__channel-block--whatsapp {
  background: #143326;
  border-color: #2E6F51;
  color: #86EFAC;
}
.quynt-overlay.quynt-theme-dark .quynt-lead__channel-block--whatsapp .quynt-lead__channel-label {
  color: #86EFAC;
}

/* 3. Clear Glass: scoped ONLY to desktop compact product-page card (1 blur layer, >= 88% solid text surfaces) */
@media (min-width: 641px) and (min-height: 401px) {
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact {
    --quynt-text: #E9EDE6;
    --quynt-text-primary: #E9EDE6;
    --quynt-text-secondary: #C7D4C9;
    --quynt-text-muted: #C7D4C9;
    --quynt-bg: #0D1A15;
    --quynt-white: #152420;
    --quynt-surface: #152420;
    --quynt-border: rgba(255, 255, 255, 0.2);
    --quynt-focus: #E9EDE6;
    --quynt-danger: #FCA5A5;
  }
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-container {
    background: rgba(255, 255, 255, 0.72);
    backdrop-filter: blur(12px) saturate(140%);
    -webkit-backdrop-filter: blur(12px) saturate(140%);
    border: 1px solid rgba(255, 255, 255, 0.85);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-container {
    background: rgba(13, 26, 21, 0.78);
    border-color: rgba(255, 255, 255, 0.24);
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-chat {
    background: transparent;
  }
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-msg-ai .quynt-msg__bubble,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-product-card,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-input-area,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-lead,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-offer__box {
    background: rgba(255, 255, 255, 0.90);
    color: #12140F;
  }
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-suggestions__chip,
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-offer__chip,
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-products__addall {
    background: rgba(255, 255, 255, 0.90);
  }
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-suggestions__chip:hover,
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-offer__chip:hover,
  html body .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-products__addall:hover:not(:disabled) {
    background: var(--quynt-brand);
    border-color: var(--quynt-brand);
    color: var(--quynt-on-brand);
  }
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-products__count,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-src,
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-feedback {
    background: rgba(255, 255, 255, 0.90);
    color: #2D3329;
    border-radius: 8px;
    padding: 4px 8px;
  }
  .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-footer {
    background: rgba(255, 255, 255, 0.88);
    color: #3D4438;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-msg-ai .quynt-msg__bubble,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-input-area,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-offer__box {
    background: rgba(18, 30, 25, 0.90);
    border-color: rgba(255, 255, 255, 0.2);
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-header__cart-badge {
    background: #B91C1C;
    color: #FFFFFF;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-cart-item__img {
    background: rgba(11, 18, 15, 0.92);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-cart-item__notice {
    color: #FCA5A5;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-cart-item__remove:hover:not(:disabled) {
    background: rgba(252, 165, 165, 0.14);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-msg-ai .quynt-msg__bubble strong {
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-msg-ai .quynt-msg__bubble a {
    color: var(--quynt-dark-accent, #F2703A);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-msg-ai .quynt-msg__bubble code {
    background: rgba(255, 255, 255, 0.10);
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__header {
    color: var(--quynt-dark-accent, #F2703A);
    border-bottom-color: var(--quynt-dark-accent, #F2703A);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__card {
    background: rgba(18, 30, 25, 0.90);
    border-color: rgba(255, 255, 255, 0.2);
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__img,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__specs {
    background: rgba(11, 18, 15, 0.92);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__title,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__spec-value,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-calc__title {
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__price {
    color: var(--quynt-dark-accent, #F2703A);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__spec-label,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__pro-item,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__con-item {
    color: #C7D4C9;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__pro-item::before {
    color: #6EE7B7;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__con-item::before {
    color: #FCA5A5;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__bestfor {
    background: rgba(20, 51, 38, 0.94);
    color: #86EFAC;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-compare__verdict {
    background: rgba(18, 30, 25, 0.90);
    border-left-color: var(--quynt-dark-accent, #F2703A);
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-products__count,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-feedback {
    background: rgba(18, 30, 25, 0.90);
    border-radius: 8px;
    padding: 4px 8px;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__title,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__title-link,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__price,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__stock,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__note,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__btn--view,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-stepper__qty,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__title,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__label,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__channel-label,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__msg,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-offer__lead {
    color: #E9EDE6;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__rating {
    color: #FCD34D;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__msg--err {
    color: #FCA5A5;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__price-current {
    color: var(--quynt-dark-accent, #F2703A);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__price-compare,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-products__count,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-products__addall-note,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-feedback,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-feedback__label,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-feedback__btn,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__sub,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__privacy,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__skip,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__consent,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-contact__paused-note,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-notice {
    color: #C7D4C9;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-footer,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-footer a,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-src,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-src__lead,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-src__item {
    background: rgba(18, 30, 25, 0.90);
    color: #B7C4B9;
  }
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-suggestions__chip,
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-offer__chip,
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__option:not(.quynt-product-card__option--added),
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-products__addall {
    background: rgba(18, 30, 25, 0.92);
    border-color: var(--quynt-dark-accent, #F2703A);
    color: var(--quynt-dark-accent, #F2703A);
  }
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-product-card__option--added {
    background: #047857;
    border-color: #6EE7B7;
    color: #FFFFFF;
  }
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-suggestions__chip:hover,
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-offer__chip:hover,
  html body .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-products__addall:hover:not(:disabled) {
    background: #233830;
    color: #FFFFFF;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-input-area__field,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__in,
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-calc__f input {
    background: rgba(11, 18, 15, 0.94);
    color: #E9EDE6;
    border-color: rgba(255, 255, 255, 0.22);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__channel-block--phone {
    background: rgba(24, 40, 34, 0.94);
    border-color: rgba(255, 255, 255, 0.22);
    color: var(--quynt-dark-accent, #F2703A);
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__channel-block--whatsapp {
    background: rgba(20, 51, 38, 0.94);
    border-color: #2E6F51;
    color: #86EFAC;
  }
  .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-lead__channel-block--whatsapp .quynt-lead__channel-label {
    color: #86EFAC;
  }
  @media (prefers-reduced-transparency: reduce) {
    .quynt-overlay.quynt-theme-glass.quynt-overlay--compact .quynt-container {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      background: #EFF1EC;
    }
    .quynt-overlay.quynt-theme-glass.quynt-theme-glass--dark.quynt-overlay--compact .quynt-container {
      background: #0D1A15;
    }
  }
}
`;

  /** Inject the stylesheet into the document head. */
  function injectStyles() {
    var style = document.createElement('style');
    style.setAttribute('data-quynt', 'overlay');
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  /* ---------------------------------------------------------------
   * 4. SVG ICONS
   * --------------------------------------------------------------- */

  var ICON_CHAT = '<svg viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7A8.38 8.38 0 014 11.5a8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"></path></svg>';
  var ICON_SEND = '<svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
  var ICON_CLOSE = '&#x2715;';
  // The Float/Dock toggle (section 8c): a window with a column on its right,
  // the column filled while the chat is docked.
  var ICON_DOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path class="quynt-dock-col" d="M14 5h5a1 1 0 011 1v12a1 1 0 01-1 1h-5z"/><path d="M14 4v16"/></svg>';
  var ICON_NEW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>';
  var ICON_CART = '<svg viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 002 1.61h9.72a2 2 0 002-1.61L23 6H6"/></svg>';
  // Brand mark -- the actual Hollou sparkle logo, embedded so the widget
  // stays a single portable file with no extra asset request.
  // The platform's four-point spark with a hollow centre, as SVG (the same
  // path as hollou-admin-ui's HollouMark). It was a 275 px base64 PNG, about
  // 5 KB of the widget's payload (D-045).
  var HOLLOU_MARK_SRC = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%20100%20100%22%3E%3Cpath%20fill=%22%23D1490F%22%20fill-rule=%22evenodd%22%20d=%22M50%202Q61%2039%2098%2050Q61%2061%2050%2098Q39%2061%202%2050Q39%2039%2050%202ZM50%2038a12%2012%200%201%200%200%2024a12%2012%200%201%200%200-24Z%22/%3E%3C/svg%3E';

  /* ---------------------------------------------------------------
   * 4b. CART STATE MANAGEMENT
   * --------------------------------------------------------------- */

  var CART_STORAGE_KEY = 'quynt_cart';

  /**
   * Where the storefront's routes start: window.Shopify.routes.root, which
   * is "/fr/" or "/en-ca/" for a shopper on a language or market
   * subfolder, else "/". Every cart call and page the widget sends a
   * Shopify shopper to starts here, as Shopify's AJAX Cart reference
   * builds them: a bare "/cart" sent a shopper on /fr/ back to the store's
   * default language and currency (shopify.dev, "Support multiple
   * currencies and languages"). Only a same-site path is taken: never
   * "//host/" (another origin).
   */
  function shopifyRoot() {
    try {
      var r = window.Shopify && window.Shopify.routes && window.Shopify.routes.root;
      if (typeof r === 'string' && /^\/(?:[^\/?#\\]+\/)*$/.test(r)) return r;
    } catch (_) { /* a theme's own global */ }
    return '/';
  }

  /**
   * Shopify's own public, unauthenticated AJAX Cart API -- the same one
   * every theme's own "Add to Cart" button calls. This widget script is
   * SERVED from api.hollou.ai, but it EXECUTES in the context of the page
   * it's embedded on (the merchant's own Shopify storefront), so a
   * relative fetch here is same-origin against that storefront, not
   * against this widget's own origin -- no CORS, no auth token, no
   * backend integration needed. credentials:'same-origin' is set
   * explicitly rather than relying on the fetch default, since that
   * default has changed across spec revisions.
   */
  function shopifyCartAdd(variantId, qty) {
    return fetch(shopifyRoot() + 'cart/add.js', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ id: variantId, quantity: qty }] })
    });
  }

  /**
   * Set one line of the Shopify cart to `qty` (0 removes it). `lineId` is
   * the line's own key from the store ("40002:9c4f..."); a line saved
   * before the drawer was built from /cart.js has only its variant id,
   * which Shopify takes too (the first line of that variant). The answer is
   * the whole cart, or a 4xx whose `description` says why not.
   */
  function shopifyCartChange(lineId, qty) {
    return fetch(shopifyRoot() + 'cart/change.js', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: lineId, quantity: qty })
    });
  }

  /**
   * Why Shopify refused a cart write, from its error body
   * ({status: 422, message: "Cart Error", description: "..."}), as the Error
   * runAddToCart and the drawer read:
   *   storeMessage -- the store's own sentence, shown to the shopper;
   *   soldOut      -- "The product 'X' is already sold out.";
   *   maxInCart    -- the cart holds all the store will sell of it:
   *                   "All 3 X are in your cart.", "You can't add more X
   *                   to the cart.", "You can only add 3 X to the cart."
   *                   Since Shopify's 2025-03-04 Cart AJAX API change
   *                   also "The maximum quantity of this item is already
   *                   in your cart." -- which read as "Try again".
   *   productPageOnly -- a 404: the variant is gone from the store since
   *                   the catalogue synced it ("Cannot find variant"), or
   *                   this page has no Shopify cart at all (a page, not
   *                   JSON). The product page may still sell it; a retry
   *                   never can (see onUseProductPage).
   *   refused      -- any other 4xx with the store's reason: the store
   *                   said no, and asking again the same way will not
   *                   change that. The card shows the reason and no "Try
   *                   again"; only a network failure, a 408/429 or a 5xx
   *                   is retried.
   * The text is the store's locale's; an English one is classified, any
   * other is still shown.
   */
  function shopifyCartError(status, body) {
    var e = new Error('shopify cart returned ' + status);
    e.httpStatus = status;
    var text = body && typeof body.description === 'string' ? body.description
      : body && typeof body.message === 'string' && body.message !== 'Cart Error' ? body.message : '';
    e.storeMessage = decodeHtmlEntities(String(text)).trim().slice(0, 240);
    e.maxInCart = /\bare in your cart|\bis in your cart|already in your cart|maximum quantity|can[’']?t add more|cannot add more|can only add/i.test(e.storeMessage);
    e.soldOut = !e.maxInCart && /sold out|out of stock/i.test(e.storeMessage);
    var left = e.maxInCart && /(?:only add|All)\s+(\d[\d,]*)\s/i.exec(e.storeMessage);
    e.left = left ? Number(left[1].replace(/,/g, '')) : null;
    e.productPageOnly = status === 404;
    // A timeout (408) or too many requests (429) is the store's moment, not its no.
    e.refused = !e.productPageOnly && status >= 400 && status < 500 && status !== 408 && status !== 429 && !!e.storeMessage;
    return e;
  }

  /** A Shopify line's unit price as the store charges it (final_price, in cents), or null. */
  function shopifyUnitPrice(line) {
    if (!line) return null;
    var cents = typeof line.final_price === 'number' ? line.final_price
      : typeof line.price === 'number' ? line.price : null;
    return cents == null ? null : cents / 100;
  }

  /**
   * The widget's cart, on a Shopify store, is the store's own cart:
   * /cart.js is read when the widget mounts, when the drawer opens, when
   * the page comes back from the back/forward cache, and after every
   * write, and the Shopify lines are rebuilt from it -- lines the theme's
   * own buttons added included, and at the store's quantities. The saved
   * copy used to be all there was: the drawer, badge and subtotal drifted
   * from the store's (3 lines at $599.96 against the store's 4 at $624.95
   * on blay), and a visitor who checked out came back to a badge still
   * counting what they had bought (D-065).
   *
   * Reads are not ordered after writes, so a read that a write overtook
   * (one started, or one still out) drops its answer: a drawer change is
   * answered with the whole cart, which is taken instead, and an add reads
   * again once it lands.
   *
   * A store that doesn't answer /cart.js with a cart (not Shopify after
   * all, or unreachable) leaves the saved lines as they are.
   */
  var shopSync = { reading: false, again: false, writes: 0, adding: 0 };
  var shopPending = {};   // cart_key -> true while a drawer change for that line is out
  var shopNotice = null;  // { key, text }: the store's answer to the last drawer change it refused

  /** A Shopify storefront: its theme defines window.Shopify. */
  function shopifyStorefront() {
    try {
      var s = window.Shopify;
      return !!(s && typeof s === 'object' && (s.shop || s.routes || s.theme));
    } catch (_) {
      return false;
    }
  }

  function shopifyCartInUse() {
    return shopifyStorefront() || loadCart().some(function (it) { return it.cart_platform === 'shopify'; });
  }

  function shopifyWriting() {
    if (shopSync.adding > 0) return true;
    for (var k in shopPending) if (shopPending[k]) return true;
    return false;
  }

  function syncShopifyCart(force) {
    if (!force && !shopifyCartInUse()) return;
    if (shopSync.reading) { shopSync.again = true; return; }
    shopSync.reading = true;
    shopSync.again = false;
    var writesAtStart = shopSync.writes;
    var savedElsewhereAtStart = cartSavedElsewhere;
    fetch(shopifyRoot() + 'cart.js', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (res) {
        // Shopify serves /cart.js as text/javascript, not application/json; a page
        // (a store with no /cart.js) still fails below, in res.json().
        if (!res.ok || !/json|javascript/i.test(res.headers.get('Content-Type') || '')) throw new Error('cart.js ' + res.status);
        return res.json();
      })
      .then(function (cart) {
        if (!cart || !Array.isArray(cart.items)) return;
        if (shopSync.writes !== writesAtStart || shopifyWriting()) {
          // A write overtook this read. Once none is out, read again; while
          // one is, its own answer (or the read after an add) will do.
          if (!shopifyWriting()) shopSync.again = true;
          return;
        }
        // Another tab saved the store's answer to its own write while this
        // read was out: this answer may be from before that write, and
        // saving it would put the older cart back (see showSavedCart).
        if (cartSavedElsewhere !== savedElsewhereAtStart) return;
        shopifyApplyCart(cart);
      })
      .catch(function () { /* not a Shopify cart here, or unreachable: keep the saved lines */ })
      .then(function () {
        shopSync.reading = false;
        if (shopSync.again) syncShopifyCart(true);
      });
  }

  /**
   * Rebuild the widget's Shopify lines from `cart`, the store's cart
   * (/cart.js, or /cart/change.js's answer). One drawer line per store line,
   * in the store's order, named, priced (final_price: what checkout
   * charges) and counted as the store has it. A line's cart_key is its
   * variant id -- what an add from a card finds it by -- and, for a second
   * line of the same variant (other line properties), the store's line
   * key. True when the saved cart changed.
   */
  function shopifyApplyCart(cart) {
    cartReadHere = true;   // the store's whole cart (cartForServer)
    var noticeKept = false;
    var currency = typeof cart.currency === 'string' && /^[A-Z]{3}$/.test(cart.currency) ? cart.currency : null;
    var old = loadCart();
    var before = {};
    old.forEach(function (it) { if (it.cart_platform === 'shopify') before[it.cart_key] = it; });
    var seen = {};
    var lines = [];
    cart.items.forEach(function (l) {
      if (!l || typeof l.quantity !== 'number' || l.quantity <= 0) return;
      var vid = l.variant_id != null ? l.variant_id : l.id;
      if (vid == null) return;
      vid = String(vid);
      var key = seen[vid] && l.key ? String(l.key) : vid;
      if (seen[vid] && !l.key) return;
      seen[vid] = true;
      var prev = before[key] || null;
      var unit = shopifyUnitPrice(l);
      var name = String(l.product_title || l.title || (prev && prev.title) || 'Product');
      var variant = typeof l.variant_title === 'string' && l.variant_title && !/^default title$/i.test(l.variant_title)
        ? l.variant_title : '';
      var image = typeof l.image === 'string' && l.image ? l.image
        : l.featured_image && typeof l.featured_image.url === 'string' ? l.featured_image.url : '';
      if (shopNotice && shopNotice.key === key) noticeKept = true;
      lines.push({
        title: variant ? name + ' — ' + variant : name,
        price: unit != null ? unit : (prev ? prev.price : 0),
        currency: currency || (prev && prev.currency) || CONFIG.currency,
        image_url: image || (prev && prev.image_url) || '',
        cart_platform: 'shopify',
        cart_key: key,
        cart_item_key: l.key ? String(l.key) : null,
        qty: l.quantity,
        store_qty: l.quantity
      });
    });
    // A line the store no longer holds takes its refusal with it: added
    // again later (the theme's button, another tab), it showed the old
    // reason under it.
    if (shopNotice && !noticeKept) shopNotice = null;
    var next = old.filter(function (it) { return it.cart_platform !== 'shopify'; }).concat(lines);
    if (JSON.stringify(next) === JSON.stringify(old)) return false;
    saveCart(next);
    updateCartBadge();
    renderCartItems();
    return true;
  }

  /**
   * After the widget changed the Shopify cart, the theme's own cart UI is
   * refreshed the way Shopify's updateCart action recognises a theme
   * (shopify.dev, "Configure actions"), without opening anything:
   *   - Dawn and its descendants: each cart element with getSectionsToRender()
   *     (cart-drawer, cart-notification, cart-items, cart-drawer-items) names
   *     the sections it shows. They are fetched in one Section Rendering API
   *     request, with the header bubble (#cart-icon-bubble), and swapped in
   *     by their selectors, as Dawn's own add does. The widget used to
   *     refresh the bubble only (D-138): the drawer still said "Your cart is
   *     empty" after an add, and a shopper who opened it concluded the add
   *     had failed.
   *   - Horizon and every theme or app on Shopify's standard storefront
   *     events: shopify:cart:lines-update, with the cart as the store now
   *     holds it (announceShopifyCartChange).
   *   - cart:refresh, for themes that listen for it.
   * Shopify.actions.updateCart is not used: on a theme it does not
   * recognise, it reloads the page.
   * `lines`: the lines the widget just changed, [{ id: line key, quantity:
   * its new quantity }]; `cart`: the store's cart if the write answered
   * with it (change.js), else it is read.
   */
  function refreshShopifyTheme(lines, cart) {
    try {
      document.dispatchEvent(new CustomEvent('cart:refresh', { bubbles: true, detail: { source: 'hollou' } }));
    } catch (_) { /* old browser */ }
    announceShopifyCartChange(lines, cart);
    var sections = shopifyThemeSections();
    if (!sections.length || typeof DOMParser !== 'function') return;
    var ids = [];
    sections.forEach(function (s) { if (ids.indexOf(s.section) < 0 && ids.length < 5) ids.push(s.section); });
    fetch((location.pathname || '/') + '?sections=' + encodeURIComponent(ids.join(',')),
      { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (rendered) {
        if (!rendered || typeof rendered !== 'object') return;
        var docs = {};
        ids.forEach(function (id) {
          if (typeof rendered[id] === 'string') docs[id] = new DOMParser().parseFromString(rendered[id], 'text/html');
        });
        sections.forEach(function (s) {
          var doc = docs[s.section];
          if (!doc) return;
          try { s.apply(doc); } catch (_) { /* one section's markup is not the rest's */ }
        });
        // Empty or not, as the store rendered it: Dawn marks the drawer (and
        // its cart-items) is-empty, and its CSS hides the lines by it.
        ['cart-drawer', 'cart-drawer-items', 'cart-items'].forEach(function (tag) {
          var live = document.querySelector(tag);
          if (!live) return;
          for (var id in docs) {
            var fresh = docs[id].querySelector(tag);
            if (fresh) { live.classList.toggle('is-empty', fresh.classList.contains('is-empty')); return; }
          }
        });
      })
      .catch(function () { /* the theme's cart catches up on the next page */ });
  }

  /**
   * The sections the theme's cart UI shows on this page, each with how to
   * swap it in: { section, apply(doc) }. Dawn's two shapes: a cart-drawer or
   * cart-notification entry { id, selector? } is the section `id`, swapped
   * into `selector` (else the element with that id); a cart-items entry
   * { id, section, selector } is the section `section`, swapped into
   * `selector` inside the element `id`. An entry whose selector names a
   * line the element has not shown ("[id=cart-notification-product-undefined]")
   * is skipped.
   */
  var SHOPIFY_CART_ELEMENTS = ['cart-drawer', 'cart-notification', 'cart-items', 'cart-drawer-items'];
  function shopifyThemeSections() {
    var out = [];
    var seen = {};
    function inner(doc, selector) {
      var el = doc.querySelector(selector || '.shopify-section');
      return el ? el.innerHTML : null;
    }
    // Swap `html` into `target`. Dawn's drawer section is its whole
    // #CartDrawer, overlay included, and Dawn listens for a click on the
    // overlay (close the drawer) on the element itself: its constructor
    // and its own renderContents attach that listener. A widget add lost
    // it -- the theme's drawer no longer closed on a click beside it -- so
    // it is attached again, as Dawn's renderContents does.
    function swap(target, html) {
      target.innerHTML = html;
      var overlay = target.querySelector('#CartDrawer-Overlay');
      var drawer = overlay && overlay.closest('cart-drawer');
      if (drawer && typeof drawer.close === 'function') overlay.addEventListener('click', drawer.close.bind(drawer));
    }
    function add(key, section, apply) {
      if (seen[key]) return;
      seen[key] = true;
      out.push({ section: section, apply: apply });
    }
    if (document.getElementById('cart-icon-bubble')) {
      add('cart-icon-bubble|#cart-icon-bubble', 'cart-icon-bubble', function (doc) {
        var html = inner(doc, '.shopify-section');
        var bubble = document.getElementById('cart-icon-bubble');
        if (html != null && bubble) swap(bubble, html);
      });
    }
    SHOPIFY_CART_ELEMENTS.forEach(function (tag) {
      var el = document.querySelector(tag);
      if (!el || typeof el.getSectionsToRender !== 'function') return;
      var list = null;
      try { list = el.getSectionsToRender(); } catch (_) { return; }
      (Array.isArray(list) ? list : []).forEach(function (s) {
        if (!s || typeof s.id !== 'string' || !s.id) return;
        var selector = typeof s.selector === 'string' ? s.selector : '';
        if (/undefined|null/.test(selector)) return;
        if (typeof s.section === 'string' && s.section) {
          add(s.id + '|' + s.section + '|' + selector, s.section, function (doc) {
            var host = document.getElementById(s.id);
            var target = host && selector ? (host.querySelector(selector) || host) : host;
            var html = inner(doc, selector);
            if (target && html != null) swap(target, html);
          });
        } else {
          add(s.id + '|' + (selector || '#' + s.id), s.id, function (doc) {
            var target = selector ? document.querySelector(selector) : document.getElementById(s.id);
            var html = inner(doc, selector);
            if (target && html != null) swap(target, html);
          });
        }
      });
    });
    // Dawn's drawer before its script has upgraded it (cart-drawer.js loads
    // deferred), or a theme that kept Dawn's markup but not its script: the
    // section Dawn's drawer names for itself. A store without that section
    // renders it as null, and nothing is swapped.
    var drawer = document.querySelector('cart-drawer');
    if (drawer && typeof drawer.getSectionsToRender !== 'function' && document.getElementById('CartDrawer')) {
      add('cart-drawer|#CartDrawer', 'cart-drawer', function (doc) {
        var target = document.getElementById('CartDrawer');
        var html = inner(doc, '#CartDrawer');
        if (target && html != null) swap(target, html);
      });
    }
    return out;
  }

  /**
   * Tell the theme, and any app on the page, that the widget changed the
   * cart, with Shopify's standard storefront event shopify:cart:lines-update:
   * Horizon's header count, cart drawer and product form re-render on it,
   * from the cart its promise resolves with. No storefront defines the
   * event's class globally -- Horizon imports it as a module
   * (@shopify/events, from its import map) -- so the widget dispatches an
   * Event of that name and shape: action, context, lines and a promise of
   * { cart, detail } (cart in the standard events' shape, as their
   * createCartFromAjaxResponse makes it; detail.itemCount), which is all
   * those listeners read. It used to wait for a window.StandardEvents that
   * never exists, and sent nothing.
   *
   * An "update" of the line, an add too ("remove" when it went): Horizon's
   * drawer opens itself on an "add" when the merchant has its auto-open on
   * -- over the chat, taking focus -- and every listener re-renders on any
   * action.
   * Context "dialog": the change came from a dialog on the page, not the
   * theme's product form or cart. Dispatched on document, where the
   * standard events are listened for; the widget's own listener ignores it
   * (ownShopifyEvent). `lines`: the lines changed, [{ id: line key,
   * quantity: the line's new quantity }]; `cart`: the store's cart if the
   * write answered with it (change.js), else it is read.
   */
  var ownShopifyEvent = false;
  function announceShopifyCartChange(lines, cart) {
    var settle = {};
    var promise = new Promise(function (resolve, reject) { settle.resolve = resolve; settle.reject = reject; });
    promise.catch(function () { /* a theme with no listener leaves it unhandled */ });
    try {
      var ev = new Event('shopify:cart:lines-update', { bubbles: true, cancelable: true });
      ev.action = lines && lines.length && lines.every(function (l) { return l.quantity === 0; }) ? 'remove' : 'update';
      ev.context = 'dialog';
      ev.lines = lines || [];
      ev.promise = promise;
      ownShopifyEvent = true;
      try { document.dispatchEvent(ev); } finally { ownShopifyEvent = false; }
    } catch (_) {
      return;   // no Event constructor: nothing sent
    }
    (cart && Array.isArray(cart.items) ? Promise.resolve(cart)
      : fetch(shopifyRoot() + 'cart.js', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
        .then(function (res) { return res.json(); }))
      .then(function (now) {
        settle.resolve({ cart: standardShopifyCart(now), userErrors: [], warnings: [],
          detail: { source: 'hollou', itemCount: typeof now.item_count === 'number' ? now.item_count : null } });
      })
      .catch(function (err) { settle.reject(err); });
  }

  /**
   * An AJAX Cart API cart (/cart.js) in the standard events' shape, as
   * their createCartFromAjaxResponse makes it: { id (the cart's GID),
   * totalQuantity, cost, lines (by line key), discountCodes }, amounts as
   * decimal strings in the cart's currency. null when `c` is not a cart.
   */
  function standardShopifyCart(c) {
    if (!c || !Array.isArray(c.items)) return null;
    var currency = typeof c.currency === 'string' && /^[A-Z]{3}$/.test(c.currency) ? c.currency : 'USD';
    var digits = 2;
    try { digits = new Intl.NumberFormat('en', { style: 'currency', currency: currency }).resolvedOptions().maximumFractionDigits; } catch (_) { /* 2 */ }
    var money = function (cents) {
      return { amount: (Number(cents || 0) / 100).toFixed(digits), currencyCode: currency };
    };
    var token = c.token ? String(c.token) : '';
    return {
      id: 'gid://shopify/Cart/' + token,
      totalQuantity: typeof c.item_count === 'number' ? c.item_count : 0,
      cost: { totalAmount: money(c.total_price) },
      lines: c.items.map(function (l) {
        return { id: String((l && (l.key || l.id)) || ''), quantity: l && l.quantity,
          cost: { totalAmount: money(l && l.final_line_price) } };
      }),
      discountCodes: (Array.isArray(c.discount_codes) ? c.discount_codes : []).map(function (d) {
        return { applicable: !!(d && d.applicable), code: d && d.code };
      })
    };
  }

  /**
   * A drawer "+", "-" or Remove on a Shopify line: the store is asked first,
   * and the drawer shows its answer (the whole cart). Until it answers, the
   * line's buttons wait; a refusal (422: more than the store has, a line it
   * no longer holds) or no answer leaves the line at the store's count,
   * with the store's reason under it. The drawer used to show the new count
   * at once and send the change best-effort: 26 in the drawer, 25 in the
   * store, and no word why (D-066).
   */
  function shopifyChangeLine(item, qty) {
    var key = item.cart_key;
    if (shopPending[key]) return;
    shopPending[key] = true;
    shopSync.writes++;
    if (shopNotice && shopNotice.key === key) shopNotice = null;
    renderCartItems();
    var done = function () {
      delete shopPending[key];
      shopSync.writes++;
    };
    shopifyCartChange(item.cart_item_key || item.cart_key, Math.max(qty, 0)).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        if (res.ok && body && Array.isArray(body.items)) {
          done();
          shopifyApplyCart(body);
          renderCartItems();
          refreshShopifyTheme([{ id: String(item.cart_item_key || item.cart_key), quantity: Math.max(qty, 0) }], body);
          return;
        }
        throw shopifyCartError(res.status, body || {});
      });
    }).catch(function (err) {
      if (shopPending[key]) done();
      shopNotice = {
        key: key,
        text: (err && err.storeMessage) ||
          (err && err.httpStatus ? 'The store didn’t accept that change.' : 'Couldn’t reach the store. Please try again.')
      };
      renderCartItems();
      syncShopifyCart(true);   // what the store holds now, if it answers
    });
  }

  /**
   * WooCommerce's cart, through its Store API on the shopper's own session
   * COOKIE plus a `Nonce` header -- the way WooCommerce's own same-origin
   * JS (the Cart and Checkout blocks) calls it. Never with a `Cart-Token`.
   *
   * 17951ef found what this has to get right: the widget's cart and the
   * store's /cart/ page must be the same cart. Its diagnosis of why the
   * Store API missed it holds -- the widget then sent a Cart-Token, which
   * names a separate token-only session, not the wp_woocommerce_session_*
   * cookie that /cart/ and /checkout/ read; and LiteSpeed cached the GET
   * that handed the token out (571e383), so every shopper shared one.
   * Without the Cart-Token header the Store API reads and writes that same
   * cookie session, so it lands where 17951ef's classic endpoints land:
   * on the real /cart/ (verified live on bangaloreagrico.in, bd90de2).
   *
   * What the Store API adds over the classic endpoints: the add-item
   * response is the whole cart as JSON, so the new line's key, quantity and
   * price come from the store instead of from diffing two renders of the
   * /cart/ page; a rejected add is a JSON error, not a notice left in the
   * session for the shopper's next page; and a write is one request, not
   * three (two of them uncached full-page renders).
   *
   * The nonce is read with a URL no cache can have seen (571e383's
   * cache-busting query), and a 401/403 -- a nonce gone stale -- is
   * retried once with the fresh nonce WooCommerce sends on every response.
   */
  var wcNonce = '';
  var wcRest = null;   // where the REST API lives; see wcStoreUrl
  // Set once the Store API has answered "not here" (see addToRealCart):
  // later cards go straight to the product page instead of failing again.
  var wcStoreApiMissing = false;

  /** A query value no cache (LiteSpeed, a CDN) can have stored a response for. */
  function wooCommerceCartBust() {
    return Date.now() + '_' + Math.random().toString(36).slice(2);
  }

  /**
   * What the widget reads of a cart line, as a `_fields` list. WordPress
   * trims every REST response, the Store API's included, to the `_fields`
   * asked for (core's rest_filter_response_fields, on rest_post_dispatch).
   * It trims after the response is built, so it saves bytes, not the
   * store's time: a line of the whole cart is ~21 KB on bangaloreagrico.in
   * (16 KB of it the srcsets of eight images, 3.4 KB its description);
   * trimmed, it is ~3 KB. Two things about core's filter decide where it
   * can be used:
   *   - It trims a LIST response entry by entry (GET cart/items), but a
   *     list inside an object only by index: `_fields=items.key` on the
   *     whole cart keeps the entries of `items` whose index is "key" --
   *     none -- and answers `items: []`, which would read as an empty cart.
   *     So a write's response (the whole cart) is only cut to
   *     `_fields=items`: totals, addresses and cross-sells go (~1 KB here),
   *     a line's own fields stay.
   *   - `images.0` keeps the first image whole: images are objects, and the
   *     filter does not look inside objects.
   * A store whose WordPress ignored `_fields` would answer in full, which
   * reads the same.
   */
  var WC_LINE_FIELDS = 'key,id,quantity,quantity_limits,name,variation,prices,images.0';

  /**
   * A Store API URL on THIS origin. WordPress names its REST root on every
   * page (<link rel="https://api.w.org/">): /wp-json/ normally, /shop/wp-json/
   * for a store installed in a subdirectory, and /?rest_route=/ when pretty
   * permalinks are off -- where /wp-json/ is a 404 and every add failed.
   * Only the path is kept: the cart has to be read where the session cookie
   * lives, even when WordPress's own home URL is the apex and the shopper is
   * on www. Any other query argument on the root (a language plugin's
   * ?lang=fr) is carried along as a parameter, never glued to the route.
   */
  function wcStoreUrl(route, params) {
    if (!wcRest) {
      wcRest = { path: '/wp-json/', viaQuery: false, query: [] };
      try {
        var link = document.querySelector('link[rel="https://api.w.org/"]');
        if (link && link.href) {
          var u = new URL(link.href, location.href);
          var viaQuery = u.searchParams.has('rest_route');
          var rootQuery = [];
          u.searchParams.forEach(function (v, k) {
            if (k !== 'rest_route') rootQuery.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
          });
          wcRest = { path: viaQuery ? u.pathname : u.pathname.replace(/\/?$/, '/'), viaQuery: viaQuery, query: rootQuery };
        }
      } catch (_) { /* keep the default */ }
    }
    var query = wcRest.query.concat(Object.keys(params || {}).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }));
    if (wcRest.viaQuery) {
      // Plain permalinks: the route itself is the rest_route parameter.
      return wcRest.path + '?rest_route=/wc/store/v1/' + route + (query.length ? '&' + query.join('&') : '');
    }
    return wcRest.path + 'wc/store/v1/' + route + (query.length ? '?' + query.join('&') : '');
  }

  /**
   * The store's own cart page. Its slug is translated when WooCommerce is
   * installed ("warenkorb", "panier"), so '/cart/' is only the fallback.
   * Where the page names it, most exact first:
   *   - wcSettings.storePages.cart (block themes): the cart page itself.
   *   - the mini-cart's "View cart" link (classic themes): wc_get_cart_url(),
   *     never its "Checkout" link beside it.
   *   - wc_add_to_cart_params.cart_url: not strictly the cart page -- it is
   *     passed through the woocommerce_add_to_cart_redirect filter, so a
   *     store that sends shoppers on after an add (to checkout, back to the
   *     shop) has that page here. Still better than a guessed '/cart/'.
   * Path only, for the same cookie reason as wcStoreUrl.
   */
  function wooCommerceCartPageUrl() {
    var named = [
      function () { return window.wcSettings.storePages.cart.permalink; },
      function () {
        return document.querySelector('.widget_shopping_cart_content a.wc-forward:not(.checkout), ' +
          '.widget_shopping_cart a.wc-forward:not(.checkout)').href;
      },
      function () { return window.wc_add_to_cart_params.cart_url; }
    ];
    for (var i = 0; i < named.length; i++) {
      try {
        var url = named[i]();
        if (!url || typeof url !== 'string') continue;
        var u = new URL(url, location.href);
        if (/^https?:$/.test(u.protocol)) return u.pathname + u.search;
      } catch (_) { /* not on this page; try the next */ }
    }
    return '/cart/';
  }

  /**
   * The store's checkout page, where the page names it exactly -- its slug
   * is translated too ("kasse"): wcSettings.storePages.checkout (block
   * themes), or the classic mini-cart's "Checkout" link (wc_get_checkout_url()).
   * Path only, for the cookie. null when the page does not say.
   */
  function wooCommerceCheckoutUrl() {
    var named = [
      function () { return window.wcSettings.storePages.checkout.permalink; },
      function () {
        return document.querySelector('.widget_shopping_cart_content a.checkout, .widget_shopping_cart a.checkout').href;
      }
    ];
    for (var i = 0; i < named.length; i++) {
      try {
        var url = named[i]();
        if (!url || typeof url !== 'string') continue;
        var u = new URL(url, location.href);
        if (/^https?:$/.test(u.protocol)) return u.pathname + u.search;
      } catch (_) { /* not on this page; try the next */ }
    }
    return null;
  }

  /**
   * Where the drawer's buttons go, for the cart's store: "Proceed to
   * Checkout" goes to checkout itself -- it used to land on the store's
   * cart page, where the shopper had to press checkout again -- and "View
   * full cart" to the cart page, the way the store itself goes:
   *   - Shopify, where the theme's own cart drawer or add notification on
   *     this page checks out directly (shopifyThemeChecksOut): the cart
   *     form's "checkout" submit (shopifyCheckout), as that button does,
   *     keeping the shopper's language and market. Where the store sends
   *     shoppers through its cart page instead -- a cart-page app's
   *     delivery date, terms box or order note lives there -- the one
   *     button goes there too, and says so ("View cart & checkout").
   *   - WooCommerce: the checkout page the store names; where it names
   *     none, the cart page, and it says so.
   */
  function cartExits(cart) {
    if (cart.length && cart[0].cart_platform === 'woocommerce') {
      var checkout = wooCommerceCheckoutUrl();
      var cartPage = wooCommerceCartPageUrl();
      return checkout
        ? { label: 'Proceed to Checkout', checkout: checkout, cartPage: cartPage }
        : { label: 'View cart & checkout', checkout: cartPage, cartPage: null };
    }
    return shopifyThemeChecksOut()
      ? { label: 'Proceed to Checkout', shopifyCheckout: true, cartPage: shopifyRoot() + 'cart' }
      : { label: 'View cart & checkout', checkout: shopifyRoot() + 'cart', cartPage: null };
  }

  /**
   * The Shopify theme's own cart UI on this page goes straight to checkout:
   * a submit named "checkout" of a form posting to the cart -- Dawn's and
   * Horizon's cart drawer, Dawn's add notification (disabled while the cart
   * is empty, but there).
   */
  function shopifyThemeChecksOut() {
    var els = document.querySelectorAll('button[name="checkout"], input[name="checkout"]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (isWidgetElement(el) || (el.form && el.form.hasAttribute('data-hollou-checkout'))) continue;
      var action = el.form ? String(el.form.getAttribute('action') || '') : '';
      if (/\/cart\/?(\?.*)?$/.test(action)) return true;
    }
    return false;
  }

  /** Shopify's checkout for the current cart: POST the cart page's form with "checkout", as a theme's cart does. */
  function shopifyCheckout() {
    var form = document.createElement('form');
    form.method = 'post';
    form.action = shopifyRoot() + 'cart';
    form.setAttribute('data-hollou-checkout', '');
    form.style.display = 'none';
    var go = document.createElement('input');
    go.type = 'hidden';
    go.name = 'checkout';
    go.value = 'Checkout';
    form.appendChild(go);
    document.body.appendChild(form);
    form.submit();
  }

  function wooCommerceNonce() {
    if (wcNonce) return Promise.resolve(wcNonce);
    // Any cart route answers with the nonce; this one, trimmed to the line
    // keys, is the smallest read of it.
    return fetch(wcStoreUrl('cart/items', { _fields: 'key', _qcb: wooCommerceCartBust() }), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) {
        wcNonce = res.headers.get('Nonce') || '';
        return wcNonce;
      });
  }

  /**
   * One cart write at a time. WooCommerce loads the session when a request
   * starts and saves it when the request ends, so two overlapping writes
   * race and the slower one's stale copy wins: two quick "+" taps in the
   * drawer showed 4 while the store's cart kept 3. Each write waits until
   * the previous response has fully arrived (the session is saved by then),
   * or until that write has run for 10s, so one hung request can't wedge
   * every later Add to Cart. The 10s is counted from when the write starts,
   * not from when it was queued: timed from the tap, five quick taps on a
   * slow store all ran out together and the last ones overlapped again.
   *
   * A write the queue gave up on can still save when it finally ends, and
   * it saves the session it loaded before the writes that went on without
   * it: four quick "+" taps, the first one hung for 30s, left the store at
   * 2 while the drawer said 5. So when such a write lands, the drawer is
   * re-read from the store -- it shows what the store kept.
   */
  var wcWriteQueue = Promise.resolve();

  function wooCommerceWrite(path, body) {
    var gaveUp = false;
    var result = wcWriteQueue.then(function () {
      return wooCommerceSend(path, body, false).then(function (res) {
        return res.clone().arrayBuffer().then(function () { return res; }, function () { return res; });
      });
    });
    wcWriteQueue = wcWriteQueue.then(function () {
      // Runs right after the write above has started.
      return Promise.race([
        result.catch(function () { /* the next write still goes */ }),
        new Promise(function (resolve) { setTimeout(function () { gaveUp = true; resolve(); }, 10000); })
      ]);
    });
    function landed() { if (gaveUp) syncWooCommerceCart(true); }
    result.then(landed, landed);
    return result;
  }

  function wooCommerceSend(path, body, isRetry) {
    return wooCommerceNonce().then(function (nonce) {
      return fetch(wcStoreUrl('cart/' + path, { _fields: 'items' }), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Nonce': nonce },
        body: JSON.stringify(body)
      });
    }).then(function (res) {
      var fresh = res.headers.get('Nonce');
      if (fresh) wcNonce = fresh;
      if ((res.status === 401 || res.status === 403) && !isRetry) {
        if (!fresh) wcNonce = '';
        return wooCommerceSend(path, body, true);
      }
      return res;
    });
  }

  /**
   * Resolves with the Store API's Response. `productId` is a simple
   * product's id or a variation's own id -- WooCommerce resolves a
   * variation's parent and attributes itself (ea0dfe5 stores the
   * variation's id for exactly this reason).
   */
  function wooCommerceCartAdd(productId, qty) {
    return wooCommerceWrite('add-item', { id: Number(productId), quantity: qty });
  }

  /**
   * The Store API addresses a cart LINE by its `key` -- the same key the
   * /cart/ page's quantity inputs and remove links carry -- not by product
   * id, unlike Shopify's /cart/change.js.
   */
  function wooCommerceCartUpdate(cartItemKey, qty) {
    return wooCommerceWrite('update-item', { key: cartItemKey, quantity: qty });
  }

  function wooCommerceCartRemove(cartItemKey) {
    return wooCommerceWrite('remove-item', { key: cartItemKey });
  }

  /**
   * A variable product (sizes, ages, colours) can't be added by its parent
   * id -- WooCommerce answers 400 woocommerce_rest_missing_attributes. That
   * was 64 of Bangalore Agrico's 118 products, including most of what the
   * agent recommends, and every one of them showed "Try again". ea0dfe5
   * has the sync store one resolved variation's id instead, which adds --
   * but a card can still carry a parent id (a row synced before ea0dfe5,
   * or a variation that could not be resolved). The variations, with their
   * own prices and stock, are public on the same Store API; for such a
   * card the widget offers them as choices and adds the one picked.
   *
   * Resolves to { options, attributes, truncated }: `attributes` names what
   * the shopper is choosing ("Plant Size", "Pot"), `truncated` is true when
   * the store has more variations than one Store API page (max 100) holds.
   */
  var WC_VARIATIONS_PAGE = 100;

  function wooCommerceVariations(parentId) {
    var total = NaN;
    return fetch(wcStoreUrl('products', { type: 'variation', per_page: WC_VARIATIONS_PAGE, parent: parentId }),
      { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('variations ' + res.status);
        total = parseInt(res.headers.get('X-WP-Total'), 10);
        return res.json();
      })
      .then(function (rows) {
        rows = Array.isArray(rows) ? rows : [];
        var attributes = [];
        var options = rows.map(function (v) {
          var prices = v.prices || {};
          var minor = typeof prices.currency_minor_unit === 'number' ? prices.currency_minor_unit : 2;
          // "Plant Size: 2+ years, Pot: 5,000 ml" -> "2+ years · 5,000 ml".
          // The Store API texturizes this ("Clay &#038; Coir"), so decode
          // first; then split only where a new "Name:" starts, since a value
          // can hold a comma of its own.
          var parts = decodeHtmlEntities(String(v.variation || '')).split(/,\s*(?=[^,:]+:)/);
          var values = [];
          parts.forEach(function (part) {
            var idx = part.indexOf(':');
            var name = idx >= 0 ? part.slice(0, idx).trim() : '';
            var value = (idx >= 0 ? part.slice(idx + 1) : part).trim();
            if (name && attributes.indexOf(name) < 0) attributes.push(name);
            if (value) values.push(value);
          });
          return {
            id: String(v.id),
            label: values.join(' · ') || decodeHtmlEntities(String(v.name || 'Option')),
            price: prices.price != null ? Number(prices.price) / Math.pow(10, minor) : null,
            inStock: v.is_in_stock !== false && v.is_purchasable !== false
          };
        }).sort(function (a, b) { return (a.price || 0) - (b.price || 0); });
        return {
          options: options,
          attributes: attributes,
          truncated: isNaN(total) ? rows.length >= WC_VARIATIONS_PAGE : total > rows.length
        };
      });
  }

  /**
   * "Totapuri", "1 year · Clay pot": the options of a variation line in
   * the Store API's cart response, as text. '' for a simple product.
   */
  function wooCommerceLineOptions(line) {
    var values = [];
    ((line && line.variation) || []).forEach(function (a) {
      var value = decodeHtmlEntities(String((a && a.value) || '')).trim();
      if (value) values.push(value);
    });
    return values.join(' · ');
  }

  function decodeHtmlEntities(text) {
    var el = document.createElement('textarea');
    el.innerHTML = text;
    return el.value;
  }

  /**
   * A Shopify product's variants, live, from the storefront's own public
   * product JSON (/products/<handle>.js) -- the same data its theme uses.
   * The catalogue sync stores ONE variant id per product (the first
   * available), so a product sold in sizes or colours was added in
   * whichever variant happened to be first, without asking. Resolves to the
   * same shape as wooCommerceVariations(), or null if the product URL has
   * no Shopify handle.
   */
  function shopifyVariants(productUrl) {
    var m = /\/products\/([^\/?#]+)/.exec(String(productUrl || ''));
    if (!m) return Promise.resolve(null);
    return fetch(shopifyRoot() + 'products/' + m[1] + '.js', { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('shopify product ' + res.status);
        return res.json();
      })
      .then(function (prod) {
        var variants = (prod && Array.isArray(prod.variants)) ? prod.variants : [];
        var names = (prod && Array.isArray(prod.options)) ? prod.options.map(function (o) {
          return typeof o === 'string' ? o : (o && o.name) || '';
        }).filter(function (n) { return n && n !== 'Title'; }) : [];
        return {
          options: variants.map(function (v) {
            return {
              id: String(v.id),
              label: decodeHtmlEntities(String(v.public_title || v.title || 'Option')),
              price: typeof v.price === 'number' ? v.price / 100 : null,
              inStock: v.available !== false
            };
          }),
          attributes: names,
          truncated: false
        };
      });
  }

  /**
   * Tell the storefront's own cart UI that the cart changed, so its header
   * count updates the way it does after its own Add to Cart button, and
   * after a change from the widget's drawer too. Classic themes refresh on
   * wc_fragment_refresh (wc-cart-fragments); block themes listen for
   * wc-blocks_added_to_cart / wc-blocks_removed_from_cart. All are no-ops
   * when absent.
   */
  var ownStoreEvent = false;   // the widget's own wc-blocks_* dispatch, which its listener ignores
  function refreshStorefrontCart(removed) {
    try {
      if (window.jQuery) window.jQuery(document.body).trigger('wc_fragment_refresh');
    } catch (_) { /* theme without jQuery */ }
    // Listeners run during dispatchEvent, so the flag covers exactly them.
    ownStoreEvent = true;
    try {
      document.body.dispatchEvent(new CustomEvent(
        removed ? 'wc-blocks_removed_from_cart' : 'wc-blocks_added_to_cart', { bubbles: true }));
    } catch (_) { /* old browser */ }
    ownStoreEvent = false;
  }

  /** Load cart from localStorage or return empty array. Validates data integrity. */
  function loadCart() {
    try {
      var data = localStorage.getItem(CART_STORAGE_KEY);
      if (!data) return [];
      var parsed = JSON.parse(data);
      if (!Array.isArray(parsed)) return [];
      // Validate each item has required fields. cart_platform/cart_key are
      // required here (not just present-if-available): every item that
      // reaches this local cart was added via a successful real
      // shopifyCartAdd()/wooCommerceCartAdd() call, which needs these to
      // succeed in the first place -- so an entry without them is a
      // leftover from before this cart synced with a real storefront cart
      // at all, not a real cart item, and showing it would let a shopper
      // "check out" something that was never actually added to the
      // merchant's real cart.
      return parsed.filter(function (item) {
        return item &&
          typeof item.title === 'string' &&
          typeof item.price === 'number' && !isNaN(item.price) &&
          typeof item.qty === 'number' && !isNaN(item.qty) && item.qty > 0 &&
          (item.cart_platform === 'shopify' || item.cart_platform === 'woocommerce') &&
          typeof item.cart_key === 'string' && item.cart_key;
      });
    } catch (_) {
      return [];
    }
  }

  var cartEdits = 0;           // bumped on every change made in this tab; see syncWooCommerceCart
  var cartSavedElsewhere = 0;  // bumped when another tab's widget saves the cart; ditto
  var cartChangeWaiters = [];

  /** Run `fn` once, the next time the cart changes (here, or in another tab). */
  function onNextCartChange(fn) {
    cartChangeWaiters.push(fn);
  }

  function cartChanged() {
    var waiting = cartChangeWaiters;
    cartChangeWaiters = [];
    waiting.forEach(function (fn) {
      try { fn(); } catch (_) { /* one button's trouble is not the cart's */ }
    });
  }

  /** Save cart to localStorage. */
  function saveCart(cart) {
    cartEdits++;
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch (_) { /* storage full or unavailable */ }
    cartChanged();
  }

  /**
   * Add item to the LOCAL display cart (or increment qty if already
   * present). Caller's responsibility to have already added it to the
   * real storefront cart first -- see the Add to Cart button handler
   * below, which is the only caller. cart_item_key is WooCommerce-only
   * (the Store API's cart line identifier, needed for later qty/remove
   * calls); null/unused for Shopify, which addresses by variant id directly.
   * `qty`, when given, is the store's own quantity for the line after the
   * add (WooCommerce returns the whole cart): the line may already have
   * held some from the storefront's own button, and the drawer's +/- send
   * absolute quantities, so the local count must be the store's. It is
   * kept as the line's `store_qty` too, with the store's `max` for it
   * (see wooCommerceTakeLine).
   */
  function addToCart(product) {
    var cart = loadCart();
    var existing = null;
    for (var i = 0; i < cart.length; i++) {
      if (cart[i].cart_platform === product.cart_platform && cart[i].cart_key === product.cart_key) {
        existing = cart[i];
        break;
      }
    }
    // product.added: how many this add asked for, when the store did not
    // say what the line holds now.
    var added = product.added > 1 ? product.added : 1;
    if (existing) {
      existing.qty = product.qty || existing.qty + added;
      if (product.cart_item_key) existing.cart_item_key = product.cart_item_key;
    } else {
      existing = {
        title: product.title,
        price: product.price,
        currency: product.currency || CONFIG.currency,
        image_url: product.image_url || '',
        cart_platform: product.cart_platform,
        cart_key: product.cart_key,
        cart_item_key: product.cart_item_key || null,
        qty: product.qty || added
      };
      cart.push(existing);
    }
    if (product.cart_platform === 'woocommerce' && typeof product.qty === 'number') {
      existing.store_qty = product.qty;
      existing.max = product.max == null ? null : product.max;
      existing.step = product.step || null;
      existing.min = product.min || null;
    }
    if (product.cart_platform === 'shopify' && typeof product.qty === 'number') {
      // The store's line after the add (add.js answers with it): its count
      // is the store's, and so are its key and price.
      existing.store_qty = product.qty;
      if (typeof product.price === 'number') existing.price = product.price;
    }
    saveCart(cart);
    updateCartBadge();
    renderCartItems();
    return existing.qty;
  }

  /**
   * Drawer changes to WooCommerce lines the store hasn't answered yet, by
   * line (cart_key): `n` quantity changes, the last of them asking for
   * `target`; and the lines a Remove is on its way for. What the drawer
   * shows while they are out: the target, not an older answer's count --
   * three quick "+" taps answered one by one would otherwise count 2, 3, 4
   * back up to the 4 already shown -- and a line being removed stays gone.
   */
  var wcPending = {};
  var wcRemoving = {};
  // { key, text }: the store's reason for refusing the last change to a
  // WooCommerce line ("must be a multiple of 6"), shown under it in the
  // drawer and said by its stepper -- as shopNotice is for Shopify.
  var wcNotice = null;

  /** The store's `quantity_limits.maximum` for a cart line, or null. */
  function wooCommerceLineMax(line) {
    var limits = line && line.quantity_limits;
    return limits && typeof limits.maximum === 'number' && limits.maximum > 0 ? limits.maximum : null;
  }

  /**
   * How the store sells a cart line, from its `quantity_limits`: `step` (its
   * multiple_of: a tray sold in 6s) and `min` (its minimum), each null when
   * it is 1. A store running Min/Max Quantities, or any
   * woocommerce_store_api_product_quantity_* filter, sets them; the Store
   * API refuses any other total (400 invalid_quantity).
   */
  function wooCommerceLineSteps(line) {
    var limits = (line && line.quantity_limits) || {};
    var step = typeof limits.multiple_of === 'number' && limits.multiple_of > 1 ? Math.floor(limits.multiple_of) : null;
    var min = typeof limits.minimum === 'number' && limits.minimum > 1 ? Math.floor(limits.minimum) : null;
    return { step: step, min: min };
  }

  /**
   * Take the store's answer for one local line: its quantity (`store_qty`,
   * and what the drawer shows unless changes are still on their way), its
   * key, and how many the store lets the cart hold (`max`: its stock, or 1
   * for a product sold individually). True when anything changed.
   */
  function wooCommerceTakeLine(it, line) {
    var changed = false;
    if (typeof line.quantity === 'number') {
      if (it.store_qty !== line.quantity) { it.store_qty = line.quantity; changed = true; }
      var pending = wcPending[it.cart_key];
      var shown = pending && pending.n > 0 ? pending.target : line.quantity;
      if (it.qty !== shown) { it.qty = shown; changed = true; }
    }
    if (line.key && line.key !== it.cart_item_key) { it.cart_item_key = line.key; changed = true; }   // so +/- reach it
    var max = wooCommerceLineMax(line);
    if ((it.max == null ? null : it.max) !== max) { it.max = max; changed = true; }
    var steps = wooCommerceLineSteps(line);
    if ((it.step || null) !== steps.step) { it.step = steps.step; changed = true; }
    if ((it.min || null) !== steps.min) { it.min = steps.min; changed = true; }
    return changed;
  }

  /**
   * Bring the WooCommerce lines in line with `items`, the store's cart as
   * it just answered: a re-sync's read, or the response to a drawer write
   * (which is the whole cart). Quantities, keys and limits follow the
   * store, lines it no longer has are dropped, and lines only it has are
   * added. True when the local cart changed.
   *
   * A line's product is matched by id; its key is only trusted with its
   * product's id -- a line from 17951ef's page diff can carry another
   * product's key, and gets the store's key for its own product here.
   */
  function wooCommerceApplyCart(items) {
    cartReadHere = true;   // the store's whole cart (cartForServer)
    var changed = false;
    // A line the store no longer holds (its cart page, another tab, a 409)
    // takes its refusal with it: added again, it showed the old reason.
    if (wcNotice && !items.some(function (l) { return l && String(l.id) === wcNotice.key; })) wcNotice = null;
    var cart = loadCart().filter(function (it) {
      if (it.cart_platform !== 'woocommerce') return true;
      // The store's line for this product: the one with this line's key
      // if it is still there, else any line of the same product (id).
      var byKey = null, byId = null;
      items.forEach(function (l) {
        if (!l || String(l.id) !== it.cart_key) return;
        if (it.cart_item_key && l.key === it.cart_item_key) byKey = l;
        else if (!byId) byId = l;
      });
      var line = byKey || byId;
      if (!line) { changed = true; return false; }
      if (wooCommerceTakeLine(it, line)) changed = true;
      return true;
    });
    // Lines only the store has -- added with the store's own buttons,
    // in another tab, or saved back by a write that landed late. The
    // store's /cart/ and checkout will charge for them, so the drawer
    // lists them too, from the store's own name, options, price and
    // image. One local line per product: a second store line of the
    // same product (other cart item data) is left to /cart/. A line whose
    // Remove is still on its way is not brought back by an older answer.
    items.forEach(function (l) {
      if (!l || l.id == null || !l.key || typeof l.quantity !== 'number' || l.quantity <= 0) return;
      var id = String(l.id);
      if (wcRemoving[id]) return;
      if (cart.some(function (it) { return it.cart_platform === 'woocommerce' && it.cart_key === id; })) return;
      var prices = l.prices || {};
      var minor = typeof prices.currency_minor_unit === 'number' ? prices.currency_minor_unit : 2;
      var name = decodeHtmlEntities(String(l.name || 'Product')).trim() || 'Product';
      var options = wooCommerceLineOptions(l);
      var image = (l.images && l.images[0] && (l.images[0].thumbnail || l.images[0].src)) || '';
      cart.push({
        title: options ? name + ' — ' + options : name,
        price: prices.price != null ? Number(prices.price) / Math.pow(10, minor) : 0,
        currency: prices.currency_code || CONFIG.currency,
        image_url: typeof image === 'string' ? image : '',
        cart_platform: 'woocommerce',
        cart_key: id,
        cart_item_key: l.key,
        qty: l.quantity,
        store_qty: l.quantity,
        max: wooCommerceLineMax(l),
        step: wooCommerceLineSteps(l).step,
        min: wooCommerceLineSteps(l).min
      });
      changed = true;
    });
    if (!changed) return false;
    saveCart(cart);
    updateCartBadge();
    renderCartItems();
    return true;
  }

  /**
   * Update item quantity, mirroring the change to the real storefront
   * cart. If qty <= 0, remove it. A WooCommerce line is updated
   * optimistically (the shopper's click should feel instant); a Shopify
   * line waits for the store's answer (shopifyChangeLine).
   *
   * WooCommerce answers every change with the whole cart, and the drawer
   * takes that answer (wooCommerceApplyCart): the line's count, key and
   * limit, and whatever else changed in the store's cart meanwhile. A
   * change the store refused -- more than it has in stock, a line already
   * removed on /cart/ (409), a failed request -- re-reads the cart, so the
   * drawer never keeps showing a count the store doesn't hold.
   */
  function updateCartQty(cartPlatform, cartKey, newQty) {
    var cart = loadCart();
    var item = null;
    for (var i = 0; i < cart.length; i++) {
      if (cart[i].cart_platform === cartPlatform && cart[i].cart_key === cartKey) {
        item = cart[i];
        break;
      }
    }
    if (cartPlatform === 'shopify') {
      // The store answers first; the drawer shows its answer.
      if (item) shopifyChangeLine(item, newQty);
      return;
    }
    var oldQty = item ? item.qty : 0;
    if (newQty <= 0) {
      cart = cart.filter(function (it) {
        return !(it.cart_platform === cartPlatform && it.cart_key === cartKey);
      });
    } else if (item) {
      item.qty = newQty;
    }
    saveCart(cart);
    updateCartBadge();
    renderCartItems();

    if (cartPlatform === 'woocommerce' && item && item.cart_item_key) {
      var removing = newQty <= 0;
      var pending = null;
      if (wcNotice && wcNotice.key === cartKey) wcNotice = null;
      if (removing) {
        wcRemoving[cartKey] = (wcRemoving[cartKey] || 0) + 1;
      } else {
        pending = wcPending[cartKey] || (wcPending[cartKey] = { n: 0, target: newQty });
        pending.n++;
        pending.target = newQty;
      }
      var answered = function () {
        if (removing) {
          if (--wcRemoving[cartKey] <= 0) delete wcRemoving[cartKey];
        } else if (--pending.n <= 0 && wcPending[cartKey] === pending) {
          delete wcPending[cartKey];
        }
      };
      var wcPromise = removing
        ? wooCommerceCartRemove(item.cart_item_key)
        : wooCommerceCartUpdate(item.cart_item_key, newQty);
      wcPromise.then(function (res) {
        if (!res.ok) {
          answered();
          // Refused (the store's stock or quantity rules, a line gone): the
          // store's count comes back with the read, and its reason is shown.
          return res.json().catch(function () { return null; }).then(function (body) {
            var said = body && typeof body.message === 'string' ? decodeHtmlEntities(body.message).trim().slice(0, 240) : '';
            if (res.status < 500) {
              wcNotice = { key: cartKey, text: said || 'The store didn’t accept that change.' };
              // The store kept what it had: the line shows that at once,
              // beside the reason, not the count it refused until the read
              // lands (unless another change for it is still on its way).
              if (!wcPending[cartKey]) {
                var now = loadCart();
                var line = now.filter(function (it) { return it.cart_platform === cartPlatform && it.cart_key === cartKey; })[0];
                if (line && typeof line.store_qty === 'number' && line.qty !== line.store_qty) {
                  line.qty = line.store_qty;
                  saveCart(now);
                  updateCartBadge();
                }
              }
            }
            syncWooCommerceCart(true);
          });
        }
        refreshStorefrontCart(newQty < oldQty);
        // Counted as answered when its answer is taken, not before it is
        // read: a "+" in between counted from the line's store_qty -- the
        // answer before this one -- and asked for this change's count
        // again (three quick "+" left the store at 3).
        return res.json().then(function (data) {
          answered();
          if (data && Array.isArray(data.items)) wooCommerceApplyCart(data.items);
          else syncWooCommerceCart(true);
        }, function () { answered(); syncWooCommerceCart(true); });
      }, function () {
        answered();
        syncWooCommerceCart(true);
      });
    }
  }

  /** Remove item from cart. */
  function removeFromCart(cartPlatform, cartKey) {
    updateCartQty(cartPlatform, cartKey, 0);
  }

  /**
   * Bring the WooCommerce lines in line with the store's cookie cart --
   * what /cart/ and checkout will show. The shopper can change that cart
   * without the widget: on the store's own /cart/ page, with its own Add to
   * Cart buttons, in another tab, or by checking out, which empties it (the
   * widget kept counting the bought items). Quantities follow the store,
   * lines it no longer has are dropped, and lines only it has are added.
   * Run when the widget mounts, when the drawer opens and when the theme's
   * own Add to Cart announces a change -- and only while there is a cart to
   * read (wooCommerceCartInUse), so a visitor with an empty cart costs the
   * store nothing. It reads after any write still in flight.
   *
   * This is also what checks lines from earlier builds. A line whose
   * product is not in the cookie cart is dropped -- such as one added
   * through the old Cart-Token session, which the store never showed. A
   * line with no key, or another product's key (17951ef's page diff can
   * miss or mismatch), gets the store's key for its product, so +/- and
   * Remove reach the right line.
   *
   * One read at a time. While it is out, the drawer's WooCommerce +, -
   * and Remove wait for it (wooCommerceReading): they send absolute
   * quantities and line keys, and until the store has answered, the drawer
   * may hold neither -- a "+" tapped on a page load before the read landed
   * sent 2 for a line the site's own button had filled to 3.
   *
   * A change made in this tab while it reads (an add landing, a drawer
   * write answered) wins over what it read -- and it reads again, rather
   * than leaving the rest of the cart at what the drawer said.
   *
   * A read overtaken only by another tab's widget saving the cart drops
   * its answer and does not read again. That tab saves only what the store
   * answered it, or a change it is sending the store -- and then saves the
   * store's whole-cart answer to it, which this tab shows (the `storage`
   * event). A read here is not ordered after that tab's writes: saving its
   * answer, or a second read's, put a count from before them back over
   * theirs, and the other tab's drawer counted 2>3>4>3>4 for three "+".
   * A read asked for as `fresh` (below) meanwhile still reads again.
   *
   * A read that was itself started `fresh`, and is overtaken that way, drops
   * its answer too -- but reads again (once, not fresh). What made it fresh
   * is a change the other tab need not have seen: the theme's own Add to
   * Cart here, a page restored from the back/forward cache, storage cleared.
   * That tab's save can be a read that began before it, or a chat-card add
   * that saves only its own line; dropping the fresh read left both tabs
   * showing a cart without the change until the next drawer open or page
   * load (verify:phase2a: 16-19 of 40 simulated runs of two theme adds in
   * two tabs; 28 of 40 of Back from /cart/ while the other tab read).
   *
   * `force`: read even if the drawer holds no WooCommerce line, and read
   * again if a read is already out. Used when a write lands after the
   * queue gave up on it (see wooCommerceWrite) -- a first add that lands
   * late, after a second add that went on without it, has not recorded its
   * line yet when it lands -- and when the store refused a drawer write.
   * `fresh`: the cart may have changed since a read that is already out
   * began (a page restored from the back/forward cache, storage cleared in
   * another tab, the theme's own Add to Cart), so read again after it.
   * Otherwise (the widget mounting, the drawer opening) a read already out
   * is fresh enough.
   *
   * A read that fails -- no answer within WC_SYNC_CAP_MS (the request is
   * then aborted, so a hung one doesn't keep holding one of the browser's
   * few connections to the store), a network error, a 5xx -- leaves the
   * WooCommerce lines unconfirmed: +, - and Remove stay disabled and the
   * drawer says "Couldn't reach the store", with a Retry. Re-enabling them
   * from the saved count let a "+" after a 12 s read send 2 for a line the
   * site's own button had filled to 3. It is read again after
   * WC_SYNC_RETRY_MS, then only when the drawer opens or the shopper taps
   * Retry. A store that answers the read with no Store API (404, 401/403
   * from a plugin that closes the REST API, a page instead of JSON) is not
   * read again on a timer: that answer won't change in a minute, and the
   * cookie alone (see wooCommerceCartInUse) would have every page view of
   * such a store send a volley of reads.
   */
  var wcSync = { reading: false, again: false, againFresh: false, failed: false, retries: 0, retryTimer: null, after: [] };
  var WC_SYNC_CAP_MS = 10000;   // a read that hangs doesn't hold the drawer's buttons for longer
  var WC_SYNC_RETRY_MS = [2000, 4000, 8000, 16000, 32000];

  function wooCommerceReading() {
    return wcSync.reading;
  }

  /**
   * Whether the drawer's WooCommerce lines hold what the store last said:
   * no read of its cart is out, and the last one answered. +, - and Remove
   * send absolute quantities and line keys, so they wait for it.
   */
  function wooCommerceConfirmed() {
    return !wcSync.reading && !wcSync.failed;
  }

  /**
   * Whether the store's cart is worth a read: the widget's cart holds a
   * WooCommerce line, or the store's does. WooCommerce keeps a
   * `woocommerce_items_in_cart` cookie (readable by scripts) while its cart
   * holds anything, so a cart filled only with the store's own buttons is
   * listed in the drawer too -- and a visitor with an empty cart costs the
   * store no request.
   */
  function wooCommerceCartInUse() {
    if (loadCart().some(function (it) { return it.cart_platform === 'woocommerce'; })) return true;
    try {
      return /(?:^|;\s*)woocommerce_items_in_cart=[^;]/.test(document.cookie);
    } catch (_) {
      return false;
    }
  }

  function syncWooCommerceCart(force, fresh) {
    if (!force && !wooCommerceCartInUse()) {
      wcSync.failed = false;   // no line of the store's to confirm
      return;
    }
    if (wcSync.reading) {
      if (force || fresh) wcSync.again = true;
      if (fresh) wcSync.againFresh = true;   // the read after this one is fresh too
      return;
    }
    clearTimeout(wcSync.retryTimer);
    wcSync.retryTimer = null;
    wcSync.reading = true;
    wcSync.again = false;
    wcSync.againFresh = false;
    var freshRead = !!fresh;
    renderCartItems();   // +, - and Remove wait for the read
    var editsAtStart = cartEdits;
    var elsewhereAtStart = cartSavedElsewhere;
    var answered = false;   // the store answered with its lines
    var noStoreApi = false;
    wcWriteQueue.then(function () {
      var abort = typeof AbortController === 'function' ? new AbortController() : null;
      // The lines alone, trimmed to what is read of them (WC_LINE_FIELDS).
      var read = fetch(wcStoreUrl('cart/items', { _fields: WC_LINE_FIELDS, _qcb: wooCommerceCartBust() }),
        { credentials: 'same-origin', cache: 'no-store', signal: abort ? abort.signal : undefined })
        .then(function (res) {
          var fresh = res.headers.get('Nonce');
          if (fresh) wcNonce = fresh;
          if (!res.ok || !/json/i.test(res.headers.get('Content-Type') || '')) {
            noStoreApi = res.ok || res.status === 404 || res.status === 401 || res.status === 403;
            throw new Error('cart ' + res.status);
          }
          return res.json();
        });
      return Promise.race([read, new Promise(function (_, reject) {
        setTimeout(function () {
          if (abort) abort.abort();
          reject(new Error('cart read timed out'));
        }, WC_SYNC_CAP_MS);
      })]);
    })
      .then(function (list) {
        if (!Array.isArray(list)) {
          noStoreApi = true;   // JSON, but not the Store API's lines
          return;
        }
        answered = true;
        if (cartEdits !== editsAtStart) {
          wcSync.again = true;   // after this tab's own change
          return;
        }
        if (cartSavedElsewhere !== elsewhereAtStart) {
          // Another tab's answer is on its way -- unless this read was fresh:
          // that tab may not have seen the change it was for, so read again.
          if (freshRead) wcSync.again = true;
          return;
        }
        wooCommerceApplyCart(list);
      })
      .catch(function () { /* unconfirmed: see below */ })
      .then(function () {
        wcSync.reading = false;
        wcSync.failed = !answered;
        if (answered) wcSync.retries = 0;
        if (wcSync.again) {
          syncWooCommerceCart(true, wcSync.againFresh);
          return;
        }
        if (!answered && !noStoreApi) retryWooCommerceSync();
        renderCartItems();
        var after = wcSync.after;
        wcSync.after = [];
        after.forEach(function (fn) {
          try { fn(answered); } catch (_) { /* one caller's trouble is not the read's */ }
        });
      });
  }

  /** Run `fn` once the next read of the store's cart has landed (or failed); start one with syncWooCommerceCart(true). */
  function wooCommerceAfterRead(fn) {
    wcSync.after.push(fn);
  }

  /** After a failed read: read again after the next of WC_SYNC_RETRY_MS, if one is left. */
  function retryWooCommerceSync() {
    var wait = WC_SYNC_RETRY_MS[wcSync.retries];
    if (wait == null) return;   // until the drawer opens, or the shopper taps Retry
    wcSync.retries++;
    wcSync.retryTimer = setTimeout(function () {
      wcSync.retryTimer = null;
      syncWooCommerceCart();
    }, wait);
  }

  /**
   * The quantity a drawer "+" (delta 1) or "-" (-1) asks the store for,
   * or null when it can't be sent now. For a WooCommerce line it counts
   * from what the store will hold: the quantity the store last answered
   * for the line (store_qty) -- or, while changes are still on their way,
   * the one the last of them asks for -- never from a count the store
   * hasn't confirmed. "+" stops at the line's max (the store's stock).
   * Nothing is sent while a read of the store's cart is out, or after one
   * failed (wooCommerceConfirmed).
   */
  function cartStepQty(item, delta) {
    if (item.cart_platform === 'shopify') {
      // From the store's count for the line, never a local tally of taps:
      // the theme's own button may have added to the same line.
      if (shopPending[item.cart_key]) return null;
      return (typeof item.store_qty === 'number' ? item.store_qty : item.qty) + delta;
    }
    if (item.cart_platform !== 'woocommerce') return item.qty + delta;
    if (!wooCommerceConfirmed()) return null;
    var pending = wcPending[item.cart_key];
    var base = pending && pending.n > 0 ? pending.target
      : typeof item.store_qty === 'number' ? item.store_qty : item.qty;
    // A line sold in 6s steps by 6, and one below its minimum leaves the
    // cart: "+" and "-" by one were refused (400 invalid_quantity) and the
    // count snapped back with no word why, so "-" could never remove it.
    var next = base + delta * cartLineStep(item);
    if (delta < 0 && next < (item.min || 1)) return 0;
    if (delta > 0 && typeof item.max === 'number' && next > item.max) return null;
    return next;
  }

  /** How many a "+" or "-" on the line moves it by: the store's multiple_of, else 1. */
  function cartLineStep(item) {
    return item && item.cart_platform === 'woocommerce' && item.step > 1 ? item.step : 1;
  }

  /** A "-" on the line takes it out of the cart (at 1, or at the store's minimum). */
  function cartMinusRemoves(item) {
    return item.qty - cartLineStep(item) < (item.cart_platform === 'woocommerce' && item.min > 1 ? item.min : 1);
  }

  /**
   * Why the Store API refused an add, from its 400 body, as the Error that
   * runAddToCart reads:
   *   needsOptions -- a choice is still missing (a variable product's parent
   *                   id, or a variation with an "any" attribute);
   *   maxInCart    -- the cart already holds all the store will sell of it:
   *                   woocommerce_rest_product_partially_out_of_stock
   *                   ("... not enough stock (9 remaining)."), or a
   *                   product sold one per cart that is already in it --
   *                   readonly_quantity ('The quantity of "X" cannot be
   *                   changed'), which is what add-item answers for it in
   *                   WooCommerce 11.1 (CartController::add_to_cart ->
   *                   QuantityLimits::validate_cart_item_quantity). The
   *                   Store API sends too_many_in_cart only for a cart or
   *                   checkout that is already over its limits; it is
   *                   kept for any build that answers an add with it.
   *                   `left` is the count the message gives, when it does;
   *   soldOut      -- none left at all;
   *   productPageOnly -- the cart can't take it (see onUseProductPage).
   *   invalidQuantity -- the store's quantity rules refused the line's new
   *                   total (QuantityLimits: "must be a multiple of 6", a
   *                   minimum): the line is in the cart already, and its
   *                   stepper steps as the store sells it (cartStepQty).
   *                   At the maximum it is maxInCart.
   *   storeMessage -- the store's own sentence, for every code: shown to
   *                   the shopper, never a bare "Try again".
   * partially_out_of_stock also matches /out_of_stock/: it used to read as
   * "Sold out", for good, on a product the store still sells.
   */
  function wooCommerceAddError(body) {
    var code = (body && body.code) || '';
    var e = new Error('woocommerce cart add returned 400 ' + code);
    e.code = code;
    e.storeMessage = decodeHtmlEntities(String((body && typeof body.message === 'string' && body.message) || '')).trim().slice(0, 240);
    e.needsOptions = /missing_attributes|variation_data|invalid_variation/.test(code);
    e.maxInCart = /partially_out_of_stock|too_many_in_cart|readonly_quantity/.test(code) ||
      (/invalid_quantity/.test(code) && /maximum/i.test(e.storeMessage));
    e.invalidQuantity = !e.maxInCart && /invalid_quantity/.test(code);
    e.soldOut = !e.maxInCart && /out_of_stock/.test(code);
    // An external/affiliate or grouped product (not_purchasable), or an id
    // the store no longer has (cart_invalid_product): trying again never
    // works, the product page may.
    e.productPageOnly = /not_purchasable|invalid_product/.test(code);
    // "(9 remaining)" -- the last parenthesis of partially_out_of_stock's
    // message only: a product name can hold one of its own ("(4-8 Years)").
    var left = /partially_out_of_stock/.test(code) &&
      /\((\d[\d,]*)[^()]*\)[^()]*$/.exec(decodeHtmlEntities(String((body && body.message) || '')));
    e.left = left ? Number(left[1].replace(/,/g, '')) : null;
    return e;
  }

  /** How many of `cartKey` the widget's cart holds (0 when none). */
  function heldInCart(cartPlatform, cartKey) {
    var line = loadCart().filter(function (it) {
      return it.cart_platform === cartPlatform && it.cart_key === String(cartKey);
    })[0];
    return line ? line.qty : 0;
  }

  /** Get total item count. */
  function getCartCount() {
    var cart = loadCart();
    var count = 0;
    for (var i = 0; i < cart.length; i++) count += cart[i].qty;
    return count;
  }

  /** Get cart subtotal. */
  function getCartSubtotal() {
    var cart = loadCart();
    var total = 0;
    for (var i = 0; i < cart.length; i++) total += cart[i].price * cart[i].qty;
    return total;
  }

  /* ---------------------------------------------------------------
   * 5. BUILD DOM
   * --------------------------------------------------------------- */

  var visitorId = getVisitorId();
  safeRemove('session', LEGACY_TRANSCRIPT_KEY);
  safeRemove('session', LEGACY_CONVO_KEY);
  // The conversation comes from the pointer when this browser has one, so
  // the next message continues it; its turns are fetched and shown when the
  // panel opens (showThreadOnOpen). Without one -- a first visit, a fresh
  // start, storage the browser blocks -- a new conversation, as before.
  var thread = readThread();
  var conversationId = thread ? thread.cid : uuid();
  // The resume token for conversationId, and which conversation it is for.
  var threadAuth = thread ? { cid: thread.cid, token: thread.token } : null;
  var threadShown = false;    // this page shows the pointer's conversation
  var threadStale = false;    // ...but another tab has added turns since
  var threadAt = 0;           // `at` of the turns this page shows
  var threadLoading = false;  // POST /api/chat/thread in flight
  var threadSeq = 0;          // bumped to drop an answer that is no longer wanted
  // A tab's pointer changed while this tab was sending: looked at again
  // once the answer is on screen (see onThreadChangedElsewhere).
  var threadCheckAfterSend = false;
  // Read and cleared at once: it is for this page load only. null, or
  // { card: true } when it was the compact card beside a product page
  // ("<ms>:card", see the pagehide listener).
  var keptOpen = (function () {
    var raw = String(safeGet('session', STORAGE_KEEP_OPEN_KEY) || '');
    safeRemove('session', STORAGE_KEEP_OPEN_KEY);
    var at = parseInt(raw, 10) || 0;
    var age = Date.now() - at;
    return at > 0 && age >= 0 && age <= KEEP_OPEN_MS ? { card: /:card$/.test(raw) } : null;
  })();
  var isOpen = false;
  var isSending = false;
  var isCartOpen = false;
  var merchantName = ''; // Will be set from API response or defaults
  var lastUserMessage = '';  // drives context-sensitive helpers like the sizing calculator
  var exchangeCount = 0;        // completed question/answer pairs this session
  // lead_capture_after_turns counts turns the agent actually ANSWERED (no
  // 'unanswered' contact_cta this turn) -- release review, 2026-09-26: an
  // early "no match" turn (its own banner, not a form yet) still counted
  // toward exchangeCount, so the generic "want someone to follow up?" form
  // fired one turn later, right under the FIRST turn that actually helped.
  // Not the same signal as the lead capture guard below.
  var answeredExchangeCount = 0;
  var leadCaptureShown = false; // in-memory guard; sessionStorage is the durable one
  var leadSent = false;         // same, for STORAGE_LEAD_SENT_KEY

  // -- Trigger button
  var trigger = document.createElement('button');
  trigger.className = 'quynt-trigger';
  trigger.type = 'button';
  // D-144: the name starts with the visible label (WCAG 2.5.3), and says it
  // opens a dialog and whether it is open.
  trigger.setAttribute('aria-label', launcherName());
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.innerHTML =
    // Neutral until the config says the merchant opted in to the platform's
    // mark (D-036); renderMarks() swaps it once the config lands.
    '<span class="quynt-trigger__mark quynt-mark--neutral">' + ICON_CHAT + '</span>' +
    // launcher_label has existed in DEFAULTS ('Ask AI') since widget_config
    // landed but was never read here -- the wordmark was hardcoded, so every
    // merchant's storefront advertised the platform. Rendered from CONFIG and
    // refreshed in applyConfig() once the real value arrives.
    '<span class="quynt-trigger__label">' + escapeHtml(CONFIG.launcher_label || 'Ask AI') + '</span>';

  // -- Proactive nudge bubble (hidden until scheduled)
  var nudge = document.createElement('div');
  nudge.className = 'quynt-nudge';
  nudge.setAttribute('role', 'status');
  // Polite, not assertive: this must never interrupt a screen-reader user
  // mid-sentence to advertise itself.
  nudge.setAttribute('aria-live', 'polite');
  nudge.hidden = true;

  // -- "Continue your chat" (a phone's keep-open, see resumeKeptOpen): the
  // nudge's bubble and placement, with its own button. Not a nudge: it is
  // not counted against the nudge cap and logs no nudge events.
  var continuePill = document.createElement('div');
  continuePill.className = 'quynt-nudge quynt-continue';
  continuePill.setAttribute('role', 'status');
  continuePill.setAttribute('aria-live', 'polite');
  continuePill.hidden = true;
  continuePill.innerHTML =
    '<button type="button" class="quynt-continue__open" aria-haspopup="dialog">Continue your chat</button>' +
    '<button type="button" class="quynt-nudge__close" aria-label="Dismiss"><span aria-hidden="true">&times;</span></button>';

  // -- Overlay wrapper
  var overlay = document.createElement('div');
  overlay.className = 'quynt-overlay';

  // The widget's own words (all English for now) run left to right on a
  // right-to-left store: inheriting the page's dir="rtl" read a chip as
  // "?Which suits me" and put the sources' "From" at the end (overlap audit
  // OV-14). The store's and the answer's words keep their own direction
  // (unicode-bidi: plaintext on store text; dir="auto" on every message
  // bubble and on the message field, so an Arabic answer's paragraphs and
  // lists are right to left, right-aligned, as they were before this: the
  // bubble's plaintext alone is not inherited by the <p> and <li> inside
  // it). A translated, right-to-left UI would set its own direction here.
  [trigger, nudge, continuePill, overlay].forEach(function (el) { el.dir = 'ltr'; });
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'AI assistant');
  // The launcher's aria-controls, for a docked merchant (section 8c).
  overlay.id = 'quynt-panel';

  // -- Build inner HTML
  overlay.innerHTML = [
    '<div class="quynt-container">',
      '<div class="quynt-header">',
        '<div class="quynt-header__brand">',
          '<span class="quynt-header__mark quynt-mark--neutral">' + ICON_CHAT + '</span>',
          '<span class="quynt-header__id">',
            '<span class="quynt-header__title">',
              // Platform wordmark only when the merchant opted in; otherwise the
              // header carries the merchant's own name (filled from
              // /widget-config's merchant_name, see the fetch handler below).
              '<span class="quynt-header__logo" hidden></span>',
              '<span class="quynt-header__merchant"></span>',
            '</span>',
            // Says what this is, in words, whatever the invitation, the
            // launcher's label or the persona say (team feedback 4: the
            // invitation speaks as a person would, so the panel must not
            // leave anyone thinking one is answering). Not configurable;
            // renderPersona() shows its own "AI" badge in its place.
            '<span class="quynt-header__ai">AI assistant</span>',
          '</span>',
        '</div>',
        '<div style="display:flex;align-items:center;">',
          // "Start fresh": the conversation now follows the shopper across
          // pages, tabs and visits, so there has to be a way out of it.
          // Visible text, and a name that contains it (WCAG 2.5.3).
          '<button type="button" class="quynt-header__new" aria-label="Start a new chat" hidden>' + ICON_NEW + '<span class="quynt-header__new-label">New chat</span></button>',
          '<button type="button" class="quynt-header__cart" aria-label="Cart" aria-haspopup="dialog" aria-expanded="false" aria-controls="quynt-cart-drawer">' + ICON_CART + '<span class="quynt-header__cart-badge" data-count="0" aria-hidden="true"></span></button>',
          // Float / Dock (panel_layout "docked", section 8c): shown only
          // where docking applies. A toggle with one name; pressed = docked.
          '<button type="button" class="quynt-header__dock" aria-pressed="false" aria-label="Dock beside the page" title="Dock beside the page" hidden>' + ICON_DOCK + '</button>',
          '<button type="button" class="quynt-header__close" aria-label="Close">' + ICON_CLOSE + '</button>',
        '</div>',
      '</div>',
      // Not a live region (streaming would be read out in fragments); the
      // polite status node below announces. tabindex=-1: focus parks here
      // when the control a shopper used goes away (D-143).
      '<div class="quynt-chat" id="quynt-chat" role="region" aria-label="Conversation" tabindex="-1"></div>',
      '<div class="quynt-suggestions" id="quynt-suggestions"></div>',
      // Lead-and-call mode's ways to reach the team (renderCallBar).
      '<div class="quynt-callbar" role="group" aria-label="Talk to the team" hidden></div>',
      '<div class="quynt-input-area">',
        '<input class="quynt-input-area__field" type="text" dir="auto" placeholder="Ask me anything..." aria-label="Message" autocomplete="off" maxlength="2000" enterkeyhint="send" />',
        '<button class="quynt-input-area__send" aria-label="Send message">' + ICON_SEND + '</button>',
      '</div>',
      '<div class="quynt-footer">' +
          '<span class="quynt-privacy" id="quynt-privacy"></span>' +
          // Filled by applyConfig: the "Powered by HOLLOU" link (show_powered_by,
          // on unless false), or platform branding's own line. Footer only.
          '<span class="quynt-poweredby"></span>' +
        '</div>',
      // Cart drawer (slides in from right)
      // D-122: a dialog; inert (out of the tab order and the tree) while closed (D-039).
      '<div class="quynt-cart-drawer" id="quynt-cart-drawer" role="dialog" aria-label="Cart" inert>',
        '<div class="quynt-cart-drawer__header">',
          '<div class="quynt-cart-drawer__title">' + ICON_CART + ' Your Cart</div>',
          '<button type="button" class="quynt-cart-drawer__close" aria-label="Close cart">&#x2715;</button>',
        '</div>',
        '<div class="quynt-cart-drawer__items" id="quynt-cart-items"></div>',
        '<div class="quynt-cart-drawer__footer" id="quynt-cart-footer">',
          '<div class="quynt-cart-drawer__subtotal">',
            '<span class="quynt-cart-drawer__subtotal-label">Subtotal</span>',
            '<span class="quynt-cart-drawer__subtotal-value" id="quynt-cart-subtotal"></span>',
          '</div>',
          '<button class="quynt-cart-drawer__checkout" id="quynt-cart-checkout">Proceed to Checkout</button>',
          // The store's own cart page (coupons, notes, shipping estimate),
          // beside a checkout that goes straight to checkout (cartExits).
          '<a class="quynt-cart-drawer__viewcart" id="quynt-cart-view" href="#" hidden>View full cart</a>',
        '</div>',
      '</div>',
    '</div>'
  ].join('');

  // Cache element references
  var container      = overlay.querySelector('.quynt-container');
  // Focus target on a touch screen, where focusing the input would pop the
  // keyboard over the greeting (D-136). -1: reachable by script, not by Tab.
  container.setAttribute('tabindex', '-1');
  // Belt and braces for engines without the inert attribute: closed, the
  // drawer is also aria-hidden.
  overlay.querySelector('#quynt-cart-drawer').setAttribute('aria-hidden', 'true');
  var chatArea       = overlay.querySelector('#quynt-chat');
  // Finished answers are announced here, once, as plain text. The chat area
  // itself is not a live region: streaming updates it dozens of times per
  // answer, which a screen reader would read out as fragments.
  var srLive = document.createElement('div');
  srLive.className = 'quynt-sr-only';
  srLive.setAttribute('role', 'status');
  srLive.setAttribute('aria-live', 'polite');
  overlay.appendChild(srLive);

  /** Say `text` once through the one persistent status node (D-041): its
      text changes, the node itself is never replaced. */
  var announceTimer = null;
  function announce(text) {
    if (!text) return;
    srLive.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(function () { srLive.textContent = String(text).slice(0, 1000); }, 50);
  }
  var suggestions    = overlay.querySelector('#quynt-suggestions');
  var inputField     = overlay.querySelector('.quynt-input-area__field');
  var sendBtn        = overlay.querySelector('.quynt-input-area__send');
  var closeBtn       = overlay.querySelector('.quynt-header__close');
  var dockBtn        = overlay.querySelector('.quynt-header__dock');
  var freshBtn       = overlay.querySelector('.quynt-header__new');
  var merchantEl     = overlay.querySelector('.quynt-header__merchant');
  var cartBtn        = overlay.querySelector('.quynt-header__cart');
  var cartBadge      = overlay.querySelector('.quynt-header__cart-badge');
  // The cart's running total beside the icon (updateCartBadge). Added here
  // rather than in the header markup, so the header's own layout stays as is.
  var cartTotalEl    = document.createElement('span');
  cartTotalEl.className = 'quynt-header__cart-total';
  cartTotalEl.setAttribute('aria-hidden', 'true');   // the button's name says it
  cartBtn.appendChild(cartTotalEl);
  var cartDrawer     = overlay.querySelector('#quynt-cart-drawer');
  var cartItemsEl    = overlay.querySelector('#quynt-cart-items');
  var cartSubtotalEl = overlay.querySelector('#quynt-cart-subtotal');
  var cartCloseBtn   = overlay.querySelector('.quynt-cart-drawer__close');
  var cartCheckoutBtn = overlay.querySelector('#quynt-cart-checkout');
  var cartViewLink   = overlay.querySelector('#quynt-cart-view');
  var cartFooterEl   = overlay.querySelector('#quynt-cart-footer');

  // Hidden until we know there's something in it. updateCartBadge (defined
  // later, but hoisted) re-shows it immediately for a returning visitor
  // whose local cart already has items from an earlier session.
  cartBtn.style.display = 'none';
  updateCartBadge();

  /* ---------------------------------------------------------------
   * 6. CHAT RENDERING HELPERS
   * --------------------------------------------------------------- */

  /**
   * D-143: where focus goes when the control a shopper used goes away (a
   * chip that is cleared, a button that is disabled or rebuilt): the input
   * for a keyboard or mouse user, the conversation on a touch screen, where
   * focusing the input would pop the on-screen keyboard.
   */
  function parkFocus(onLog) {
    var coarse = false;
    try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch (_) { /* ignore */ }
    var target = (onLog || coarse || inputField.disabled) ? chatArea : inputField;
    try { target.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
  }

  /** Focus was on `el`, inside the chat, and has since been lost. */
  function focusLost(el) {
    if (!isOpen || !el || el === document.body || !container.contains(el) && document.contains(el)) return false;
    var now = document.activeElement;
    return !now || now === document.body || !document.contains(el) || !!el.disabled;
  }

  /** Scroll the chat area to the bottom. */
  function scrollToBottom() {
    requestAnimationFrame(function () {
      chatArea.scrollTop = chatArea.scrollHeight;
    });
  }

  /** Append a user message bubble. */
  function appendUserMessage(text) {
    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-user';
    wrapper.innerHTML = '<div class="quynt-msg__bubble" dir="auto">' + escapeHtml(text) + '</div>';
    chatArea.appendChild(wrapper);
    scrollToBottom();
  }

  /** Append an AI text message bubble; returns it. */
  function appendAiMessage(text) {
    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai quynt-msg--said';
    wrapper.innerHTML = '<div class="quynt-msg__bubble" dir="auto">' + renderAiText(text) + '</div>';
    chatArea.appendChild(wrapper);
    scrollToBottom();
    return wrapper;
  }

  /** Append an AI bubble with raw HTML (for rich content like order summaries). */
  function appendAiHtml(html) {
    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai quynt-msg--said';
    wrapper.innerHTML = '<div class="quynt-msg__bubble" dir="auto">' + html + '</div>';
    chatArea.appendChild(wrapper);
    scrollToBottom();
  }

  /** Generate star rating HTML (1-5 stars). */
  function renderStars(rating) {
    var full = Math.floor(rating);
    var half = rating - full >= 0.5 ? 1 : 0;
    var empty = 5 - full - half;
    var html = '';
    for (var i = 0; i < full; i++)  html += '&#9733;';
    for (var j = 0; j < half; j++)  html += '&#9734;';
    for (var k = 0; k < empty; k++) html += '&#9734;';
    html += ' <span>(' + rating.toFixed(1) + ')</span>';
    return html;
  }

  /** Product's real-cart target: which storefront it syncs to and its id there. */
  function cartTargetOf(p) {
    var platform = p.shopify_variant_id ? 'shopify' : (p.woocommerce_product_id ? 'woocommerce' : null);
    var key = platform === 'shopify' ? p.shopify_variant_id
      : platform === 'woocommerce' ? p.woocommerce_product_id : null;
    return { platform: platform, key: key };
  }

  /**
   * A WooCommerce store's page: what WooCommerce prints on every page of
   * one -- its body class (woocommerce-no-js, swapped for woocommerce-js by
   * its script, or woocommerce), its script settings, or its cart cookie.
   * Not WordPress's REST root link alone: every WordPress site prints it,
   * a blog whose store is on Shopify elsewhere too, and there the widget
   * told the assistant, every turn, that the store's cart was empty.
   */
  function wooCommercePage() {
    try {
      var cls = String((document.body && document.body.className) || '');
      if (/(^|\s)woocommerce(-no-js|-js)?(\s|$)/.test(cls)) return true;
      if (window.wc_add_to_cart_params || window.wcSettings) return true;
      return /(?:^|;\s*)woocommerce_items_in_cart=/.test(document.cookie || '');
    } catch (_) {
      return false;
    }
  }

  /**
   * The product's own page is on this site: the store the catalogue was
   * synced from is the one the shopper is on (a relative URL counts).
   */
  function productOnThisSite(p) {
    try {
      var u = p && (p.product_url || p.url);
      return !!u && new URL(String(u), location.href).origin === location.origin;
    } catch (_) {
      return false;
    }
  }

  /**
   * Whether `p` can go in a cart from this page. A catalogue id is not
   * enough: the page has to be the store's. A Shopify catalogue shown on a
   * page that is not the storefront (the merchant's blog or marketing
   * domain, the docker-compose demo page, localhost) answered every Add
   * to Cart with a 404 and "Try again", forever; a WooCommerce one sent
   * its first tap to a Store API that was not there. Such a card offers
   * the product's page instead, from the start. A Shopify storefront
   * always defines window.Shopify; a WooCommerce page is known by its
   * markup (wooCommercePage). A product whose page is on this site marks
   * the store too.
   */
  function cartUsable(p, platform) {
    if (CONFIG.show_cart === false || !platform) return false;
    if (platform === 'shopify') return shopifyStorefront() || productOnThisSite(p);
    if (platform === 'woocommerce') return !wcStoreApiMissing && (wooCommercePage() || productOnThisSite(p));
    return false;
  }

  var PRODUCT_TITLE_SEPARATOR = /\s+[–—|]\s+|\s+-\s+|\s*\(/;
  var PRODUCT_STOPWORDS = /^(the|and|for|with|your|our|best|buy|online|india|premium|quality|plant|plants|seed|seeds|tree|trees|sapling|saplings|kit|kits|pack|packs|set|sets|combo|pot|pots)$/;

  function productHead(title) {
    return String(title || '').split(PRODUCT_TITLE_SEPARATOR)[0].trim();
  }

  function productTokens(text) {
    var out = [];
    (String(text || '').toLowerCase().match(/[a-z0-9]+/g) || []).forEach(function (t) {
      if (t.length > 2 && !PRODUCT_STOPWORDS.test(t)) out.push(t);
    });
    return out;
  }

  /**
   * A named product's link. The URL goes through webPageUrl, like the
   * card's View (product_url is catalogue data: a relative one opens on
   * this site, a javascript: one never does). When the product's page is
   * the one the shopper is on, the link closes the chat onto it instead of
   * opening it again.
   */
  function buildProductLink(p, text) {
    var url = p.product_url || p.url;
    var page = webPageUrl(url);
    var a = document.createElement('a');
    a.className = 'quynt-product-link';
    a.href = page || location.href;
    if (page) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.textContent = text;
    a.addEventListener('click', function (e) {
      logEvent('product_click', p.id ? { product_id: String(p.id) } : null);
      if (!page) { e.preventDefault(); closeOverlay(); }
    });
    return a;
  }

  /**
   * The small Add to cart beside a named product. It adds through the same
   * runAddToCart as the cards. A product WooCommerce can't add without a
   * choice (a parent id) or a store without a Store API has no picker here:
   * the button then says so, and its next tap opens the product page.
   */
  function buildInlineCartButton(p) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quynt-inline-cart';
    btn.textContent = 'Add to cart';
    var toPage = false;
    function sendToPage(label) {
      toPage = true;
      btn.textContent = label;
    }
    function openPage() {
      logEvent('product_click', p.id ? { product_id: String(p.id) } : null);
      var page = webPageUrl(p.product_url || p.url);
      if (page) window.open(page, '_blank', 'noopener');
      else if (isThisPage(p.product_url || p.url)) closeOverlay();
    }
    // Once its product is in the cart, a small stepper in the button's
    // place, in the same run of text (the glue span keeps it off a line of
    // its own): the button used to go back to "Add to cart", and each tap
    // silently put in one more. When the line leaves the cart, the button
    // comes back.
    var inlineSt = null;
    function inlineStepper(platform, key) {
      if (inlineSt && document.contains(inlineSt.el)) return inlineSt.plus;
      inlineSt = buildCardStepper(platform, key, p.title || 'Product', function (hadFocus) {
        inlineSt = null;
        btn.style.display = '';
        if (hadFocus) { try { btn.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
      }, { inline: true });
      if (!inlineSt || !btn.parentNode) return null;
      btn.parentNode.insertBefore(inlineSt.el, btn);
      btn.style.display = 'none';
      return inlineSt.plus;
    }
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      if (toPage) {
        openPage();
        return;
      }
      function addNow(liveKey) {
        runAddToCart(p, btn, 'Add to cart', {
          liveKey: liveKey,
          onNeedsOptions: function () { sendToPage('Choose options'); },
          onUseProductPage: function (openNow) {
            sendToPage('View product');
            if (openNow) openPage();
          },
          onAdded: inlineStepper
        });
      }
      // A Shopify product sold in sizes or colours: the catalogue holds one
      // variant id, so adding it would pick a variant the shopper never
      // chose (the cards ask, cc4b435). There is no picker here, so the
      // button points at the product page instead.
      if (cartTargetOf(p).platform === 'shopify' && !shopifyChecked) {
        shopifyChecked = true;
        btn.disabled = true;
        shopifyVariants(p.product_url || p.url).then(function (result) {
          var opts = result ? result.options : [];
          if (opts.length === 1 && !opts[0].inStock) {
            btn.textContent = 'Sold out';
            return;   // stays disabled
          }
          btn.disabled = false;
          if (opts.length > 1) { sendToPage('Choose options'); return; }
          addNow(opts.length === 1 ? opts[0].id : null);
        }, function () {
          btn.disabled = false;
          addNow(null);
        });
        return;
      }
      addNow(null);
    });
    var shopifyChecked = false;
    return btn;
  }

  function collectTextNodes(root) {
    var nodes = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      if (n.parentNode.closest('a, button')) continue;
      if (n.nodeValue && n.nodeValue.trim()) nodes.push(n);
    }
    return nodes;
  }

  // A letter or digit in any script: what may not touch a linked name.
  var NAME_WORD_CHAR = (function () {
    try { return new RegExp('[\\p{L}\\p{N}]', 'u'); } catch (e) {
      return /[A-Za-z0-9À-ɏͰ-ϿЀ-ӿऀ-෿]/;
    }
  })();

  /**
   * Where `needle` (lower-cased) stands in `text` as a whole name: not a
   * piece of a longer word ("mango" in "Mangosteen", "sour" in "Soursop")
   * and not half of a hyphenated one ("sour" in "sweet-sour"). A one-word
   * needle must also be written as a name is, with a capital ("Soursop",
   * "Cheena"), not as an ordinary word ("a sour taste"). -1 when it
   * doesn't.
   */
  function wholeNameIndex(text, needle) {
    var lower = text.toLowerCase();
    var oneWord = !/\s/.test(needle);
    var from = 0;
    while (from <= lower.length) {
      var idx = lower.indexOf(needle, from);
      if (idx === -1) return -1;
      from = idx + 1;
      var end = idx + needle.length;
      var before = text.charAt(idx - 1), after = text.charAt(end);
      if (before && NAME_WORD_CHAR.test(before)) continue;
      if (after && NAME_WORD_CHAR.test(after)) continue;
      if (before === '-' && NAME_WORD_CHAR.test(text.charAt(idx - 2))) continue;
      if (after === '-' && NAME_WORD_CHAR.test(text.charAt(end + 1))) continue;
      if (oneWord) {
        var first = text.charAt(idx);
        if (first === first.toLowerCase()) continue;
      }
      return idx;
    }
    return -1;
  }

  function hasWholeWord(text, word) {
    var lower = text.toLowerCase();
    var from = 0;
    while (from <= lower.length) {
      var idx = lower.indexOf(word, from);
      if (idx === -1) return false;
      from = idx + 1;
      var before = text.charAt(idx - 1), after = text.charAt(idx + word.length);
      if ((!before || !NAME_WORD_CHAR.test(before)) && (!after || !NAME_WORD_CHAR.test(after))) return true;
    }
    return false;
  }

  /**
   * Put `btn` right after `prev` (a text node or a product link), glued to
   * the one word before it: a no-wrap span holds that word, a no-break
   * space and the button, so when the line is full they wrap together and
   * the button is never alone on a line. Only one word is held. A text
   * node's last word is split off; a link is held whole but wraps inside
   * the span as usual (the CSS gives it white-space: normal), so in effect
   * only its last word travels with the button and a long name still
   * wraps instead of pushing the button past the bubble's edge. Closing
   * punctuation right after ("Plant, and ...") joins the span too, so a
   * comma never starts a line.
   */
  function glueAfter(prev, btn) {
    var glue = document.createElement('span');
    glue.className = 'quynt-inline-cart-glue';
    var held = null;
    if (prev.nodeType === 3) {
      var trimmed = prev.nodeValue.replace(/\s+$/, '');
      var m = /\S+$/.exec(trimmed);
      if (m) {
        if (trimmed.length < prev.nodeValue.length) prev.splitText(trimmed.length);
        held = m.index > 0 ? prev.splitText(m.index) : prev;
      }
    } else {
      held = prev;
    }
    if (held) {
      held.parentNode.insertBefore(glue, held);
      glue.appendChild(held);
    } else {
      prev.parentNode.insertBefore(glue, prev.nextSibling);
    }
    // A no-break space: the gap a plain ' ' gave, without a break point.
    glue.appendChild(document.createTextNode('\u00a0'));
    glue.appendChild(btn);
    var next = glue.nextSibling;
    var punct = next && next.nodeType === 3 && /^[,.;:!?)\]]+/.exec(next.nodeValue);
    if (punct) {
      if (punct[0].length < next.nodeValue.length) next.splitText(punct[0].length);
      glue.appendChild(next);
    }
  }

  /**
   * Put `btn` at the end of list item `li`, glued to the item's last word
   * (glueAfter): when the line is full the word and the button wrap
   * together, so the button is never alone on a line between two items.
   * Text of a nested list is not this item's end.
   */
  function appendToItem(li, btn) {
    var last = null;
    var walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      if (n.parentNode.closest('button, .quynt-inline-cart-glue')) continue;
      if (n.parentNode.closest('li') !== li) continue;
      if (n.nodeValue && n.nodeValue.trim()) last = n;
    }
    if (!last) {
      // Nothing to hold (an item with no text of its own): the button ends it.
      var only = document.createElement('span');
      only.className = 'quynt-inline-cart-glue';
      only.appendChild(btn);
      li.appendChild(only);
      return;
    }
    var link = last.parentNode.closest('a');
    glueAfter(link && li.contains(link) ? link : last, btn);
  }

  /**
   * Put `btn` right after a product's own mention, `anchor` (its link) --
   * after a trailing "(4-8 Years)" rather than splitting the name from it
   * -- glued to the word before it (glueAfter).
   */
  function placeAfterMention(anchor, btn) {
    var prev = anchor;
    var next = anchor.nextSibling;
    if (next && next.nodeType === 3) {
      var paren = /^\s*\([^)]{0,40}\)/.exec(next.nodeValue);
      if (paren) {
        if (paren[0].length < next.nodeValue.length) next.splitText(paren[0].length);
        prev = next;
      }
    }
    glueAfter(prev, btn);
  }

  /**
   * Turn each catalog product NAMED in a written answer into a link to its
   * product page, and (when several are listed) give each a small inline
   * Add to cart -- so a shopper can act from the list itself instead of
   * only from the few cards underneath. `products` is the backend's
   * listed_products: only real catalog rows the answer actually named, so
   * a link never points anywhere the model made up. Text is only ever
   * split into text nodes + created elements (never innerHTML), so this
   * stays as XSS-safe as renderAiText.
   *
   * One Add per product per answer, and one place for it:
   *   - a product that also has a card under the answer (`cardProducts`)
   *     keeps its name link but gets no inline Add -- the card's Add is the
   *     one with the option picker, price range and sold-out state, and the
   *     answer itself points the shopper at the cards;
   *   - every other named product gets exactly one, for its first mention
   *     (its link): at the end of its list item when the item names no
   *     other product, glued to the item's last word; right after its own
   *     mention when the item names two or more, with or without cards (an
   *     unlabeled button at the end of a line can only mean one product),
   *     or when the mention is not in a list.
   * A name links only as a whole name (see wholeNameIndex).
   */
  function linkifyProductNames(bubble, products, cardProducts) {
    if (!bubble || !products || !products.length) return;
    var seenIds = {};
    var withUrl = products.filter(function (p) {
      var u = p.product_url || p.url;
      if (!p.title || !(webPageUrl(u) || isThisPage(u))) return false;
      var key = p.id != null ? String(p.id) : 't:' + String(p.title).trim().toLowerCase();
      if (seenIds[key]) return false;
      seenIds[key] = true;
      return true;
    });
    if (!withUrl.length) return;
    var multiple = withUrl.length > 1;
    var linked = [];
    var carded = {};
    (cardProducts || []).forEach(function (c) {
      if (c && c.id != null) carded[String(c.id)] = true;
      if (c && c.title) carded['t:' + String(c.title).trim().toLowerCase()] = true;
    });
    var buttoned = {};

    // Longest names first so "Alphonso Mango Plant Grafted" claims its text
    // before the shorter "Alphonso Mango Plant" could.
    var ordered = withUrl.slice().sort(function (a, b) {
      return productHead(b.title).length - productHead(a.title).length;
    });

    // Who gets an inline Add. The buttons go in once every name is linked,
    // when it is known which list items name more than one product.
    var toButton = [];
    var linkItems = [];

    function attach(p, anchor) {
      linked.push(p);
      linkItems.push(anchor.closest('li'));
      var target = cartTargetOf(p);
      var idKey = p.id != null ? String(p.id) : '';
      // Only where this page is the store's (cartUsable).
      if (!multiple || !target.key || !cartUsable(p, target.platform)) return;
      if ((idKey && (carded[idKey] || buttoned[idKey]))
          || carded['t:' + String(p.title).trim().toLowerCase()]) return;
      if (idKey) buttoned[idKey] = true;
      toButton.push({ p: p, anchor: anchor, li: anchor.closest('li') });
    }

    function placeButtons() {
      toButton.forEach(function (t) {
        var btn = buildInlineCartButton(t.p);
        btn.setAttribute('data-product-id', t.p.id != null ? String(t.p.id) : '');
        // An item that names two products, with or without a card: the end
        // of the item would sit after the other one's name.
        var shared = t.li && linkItems.filter(function (li) { return li === t.li; }).length > 1;
        if (t.li && !shared) appendToItem(t.li, btn);
        else placeAfterMention(t.anchor, btn);
      });
    }

    // Pass 1: the product's own name (full title, then the part before the
    // SEO separator) appears in the text as a whole name.
    ordered.forEach(function (p) {
      // The name exactly as the answer wrote it (from the backend), the
      // catalog's own title, and its pre-SEO-suffix head -- longest first.
      // A name with its own parenthesis ("Chikoo (Sapota) Grafted Plant",
      // "Thai Guava Plant (Grafted)") must link as one whole unit even when
      // the backend's `mention` is only the part before that parenthesis
      // (the same trim productHead does, meant for a trailing qualifier
      // like "(4-8 Years)" that isn't part of the catalog name at all): try
      // the fullest variant that is actually written in the text first, so
      // a shorter one only wins when the longer ones are not there to find.
      var variants = [String(p.mention || '').trim(), String(p.title).trim(), productHead(p.title)].filter(function (v, i, arr) {
        return v.length >= 3 && arr.indexOf(v) === i;
      });
      variants.sort(function (a, b) { return b.length - a.length; });
      var nodes = collectTextNodes(bubble);
      for (var vi = 0; vi < variants.length; vi++) {
        var needle = variants[vi].toLowerCase();
        for (var ni = 0; ni < nodes.length; ni++) {
          var idx = wholeNameIndex(nodes[ni].nodeValue, needle);
          if (idx === -1) continue;
          var node = nodes[ni];
          var after = node.splitText(idx);
          after.splitText(needle.length);
          var anchor = buildProductLink(p, after.nodeValue);
          after.parentNode.replaceChild(anchor, after);
          attach(p, anchor);
          return;
        }
      }
    });

    // Pass 2: a list item that names a product loosely ("Bonsai Mango Tree
    // (4-8 Years)" for "Bonsai Mango Tree (Mangifera indica) 4 - 8 Years"):
    // same 80%-of-identifying-words rule the backend used to decide the
    // product was named, counting whole words only ("mango" is not in
    // "Mangosteen"). Links the leading name segment of the item.
    ordered.forEach(function (p) {
      if (linked.indexOf(p) !== -1) return;
      var tokens = productTokens(productHead(p.title));
      if (tokens.length < 2) return;
      var items = bubble.querySelectorAll('li');
      for (var i = 0; i < items.length; i++) {
        var li = items[i];
        if (li.querySelector('a.quynt-product-link')) continue;
        var text = li.textContent;
        var hits = tokens.filter(function (t) { return hasWholeWord(text, t); }).length;
        if (hits / tokens.length < 0.8) continue;
        var first = collectTextNodes(li)[0];
        if (!first) continue;
        var m = /\s+(?:at|for|@)\s+|\s*[:₹$€£]|\s+[–—-]\s+(?=[₹$€£\d])/.exec(first.nodeValue);
        var cut = m ? m.index : first.nodeValue.length;
        var lead = first.nodeValue.slice(0, cut);
        if (lead.trim().length < 3) continue;
        first.splitText(cut);
        var a = buildProductLink(p, first.nodeValue);
        first.parentNode.replaceChild(a, first);
        attach(p, a);
        return;
      }
    });

    placeButtons();
  }

  function restoreLater(btn, label, ms, then) {
    setTimeout(function () {
      btn.textContent = label;
      btn.style.background = '';
      btn.style.color = '';
      btn.disabled = false;
      if (then) then();
    }, ms);
  }

  /**
   * Add one unit of `p` to the shopper's real storefront cart (and the
   * widget's mirror of it), driving `btn`'s label through Adding/Added/Try
   * again. Shared by the product cards, their variation picker and the
   * inline buttons next to a product named in the written answer.
   *
   * `opt` (all optional):
   *   addId        -- what to add instead of the product's own id: the
   *                   variation a shopper picked on the card.
   *   lineTitle    -- the drawer line's title (a picked option names it).
   *   onNeedsOptions -- WooCommerce answered that a choice is still missing
   *                   (a parent id, or an "any" attribute): the caller shows
   *                   what can be chosen. Without it the button says so.
   *   onUseProductPage -- this can't be added from here, but the product
   *                   page may sell it: the store has no Store API to add
   *                   through, or WooCommerce answers that the product
   *                   isn't purchasable from a cart (an external/affiliate
   *                   or grouped product: not_purchasable) or doesn't know
   *                   the id (cart_invalid_product -- deleted since the
   *                   sync). The caller offers the product page instead.
   *   onAdded(platform, cartKey) -- the add landed and its "Added!" has
   *                   had its moment: the caller may put something in the
   *                   button's place (the card's quantity stepper) and
   *                   return the control focus should move to, if the
   *                   shopper was on the button.
   *
   * Returns a promise of what happened: 'added', 'options', 'max',
   * 'soldout', 'page' or 'failed' (Add all to cart reports from it).
   */
  /**
   * A line of text under a card's buttons (or beside an inline Add to cart):
   * the store's reason for refusing an add, or a price it changed. Announced
   * politely; replaced by the next one.
   */
  function cartNote(btn, text) {
    var card = btn.closest ? btn.closest('.quynt-product-card') : null;
    var host = card ? card.querySelector('.quynt-product-card__body') : null;
    var note = null;
    if (host) {
      note = host.querySelector('.quynt-product-card__note');
      if (!note) {
        note = document.createElement('div');
        note.className = 'quynt-product-card__note';
        note.setAttribute('role', 'status');
        host.appendChild(note);
      }
    } else if (btn.parentNode) {
      var next = btn.nextElementSibling;
      note = next && next.classList.contains('quynt-inline-cart__note') ? next : null;
      if (!note) {
        note = document.createElement('span');
        note.className = 'quynt-inline-cart__note';
        note.setAttribute('role', 'status');
        btn.parentNode.insertBefore(note, btn.nextSibling);
      }
    }
    if (!note) return;
    var changed = note.textContent !== text;
    note.textContent = text;
    if (changed && text) keepNoteInView(note, btn);
  }

  // The store's reason under the card the shopper just used could land
  // below the chat's visible area (the card was the last thing in it: the
  // button changed to "Add 2" in view, "only 2 remaining" 25 px under it).
  // The chat scrolls just enough to show it -- smoothly, or at once with
  // reduced motion (.quynt-chat's scroll-behavior) -- never so far that the
  // button it explains leaves the top.
  function keepNoteInView(note, btn) {
    if (!isOpen || !chatArea.contains(note)) return;
    requestAnimationFrame(function () {
      if (!document.contains(note)) return;
      var view = chatArea.getBoundingClientRect();
      var anchor = btn && document.contains(btn) && btn.getClientRects().length ? btn : note;
      var by = Math.min(note.getBoundingClientRect().bottom - view.bottom + 8,
        anchor.getBoundingClientRect().top - view.top);
      if (by > 0) chatArea.scrollTop += Math.ceil(by);
    });
  }

  /** The note cartNote(btn, text) put there goes, when it still says `text`. */
  function clearCartNote(btn, text) {
    var card = btn.closest ? btn.closest('.quynt-product-card') : null;
    var note = card ? card.querySelector('.quynt-product-card__note')
      : btn.nextElementSibling && btn.nextElementSibling.classList.contains('quynt-inline-cart__note') ? btn.nextElementSibling : null;
    if (note && note.textContent === text && note.parentNode) note.parentNode.removeChild(note);
  }

  /**
   * The store charged another price than the card showed (the catalogue's
   * copy was stale): the card shows the store's, and says so. The drawer
   * and checkout were at $44.99 beside a card at $39.99, with no word
   * (D-157).
   */
  function showPriceChange(btn, p, price) {
    var currency = p.currency || CONFIG.currency;
    p.price = String(price);   // a later add from this card compares with this
    var card = btn.closest ? btn.closest('.quynt-product-card') : null;
    if (card) {
      var cur = card.querySelector('.quynt-product-card__price-current');
      if (cur) cur.textContent = formatPrice(price, currency);
      var cmp = card.querySelector('.quynt-product-card__price-compare');
      if (cmp && !(Number(p.compare_at_price) > price)) cmp.hidden = true;
    }
    cartNote(btn, 'Price updated to ' + formatPrice(price, currency));
  }

  function runAddToCart(p, btn, idleLabel, opt) {
    opt = opt || {};
    var target = cartTargetOf(p);
    var cartPlatform = target.platform;
    // opt.liveKey: the id the store reports now for a product sold one way
    // (a Shopify product's single live variant), not a pick from options.
    var addId = opt.addId || opt.liveKey || target.key;
    var picked = !!opt.addId;
    var lineTitle = opt.lineTitle || p.title || 'Product';
    var imgSrc = p.image || p.image_url || '';
    var productId = p.id ? String(p.id) : '';
    // opt.quiet: "Add all to cart" says every outcome in one line at the
    // end; a line per product before it would be read over it.
    var say = opt.quiet ? function () {} : announce;
    // D-143: disabling the focused button drops focus to <body>. It waits on
    // the conversation meanwhile and comes back to the button once the
    // button is usable again -- unless the shopper has moved on.
    var hadFocus = document.activeElement === btn;
    btn.disabled = true;
    btn.textContent = 'Adding...';
    if (hadFocus) parkFocus(true);
    function refocus() {
      if (hadFocus && !btn.disabled && document.contains(btn) &&
          (document.activeElement === chatArea || document.activeElement === document.body)) {
        try { btn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
    }

    var addPromise;
    var priceNow = null;   // the store's price, when it isn't the card's (D-157)
    var partialNote = '';  // the store added fewer than asked, and said so
    var partialCount = 0;  // ...and how many
    var heldBefore = heldInCart(cartPlatform, addId);
    var heldKnown = cartPlatform === 'woocommerce' && wooCommerceConfirmed();   // the store's count, read
    // opt.qty: how many to add in one go ("add 3 of these": the answer's
    // cart_quantity); one otherwise.
    var qty = opt.qty > 1 ? Math.min(Math.floor(opt.qty), 99) : 1;
    if (cartPlatform === 'shopify') {
      shopSync.adding++;
      shopSync.writes++;
      var addLanded = function () {
        shopSync.adding--;
        shopSync.writes++;
      };
      addPromise = shopifyCartAdd(addId, qty).then(function (resp) {
        return resp.json().catch(function () { return null; }).then(function (body) {
          if (!body || typeof body !== 'object') {
            // A page, not the AJAX Cart API's JSON: this page has no Shopify
            // cart (a 404 page, a site's catch-all). A retry never helps; the
            // product page may. A 5xx page is the store having a bad moment.
            var none = shopifyCartError(resp.status, {});
            none.productPageOnly = resp.status < 500;
            throw none;
          }
          if (resp.ok) return body;
          // 422 with the store's reason: sold out, or all it has are in the cart.
          var refusal = shopifyCartError(resp.status, body);
          // "Only 3 items were added to your cart." (Shopify, 2025-03-04): a
          // partial add. What landed is read back from the store's cart.
          // Read back unanswered, the sentence's own count stands (the
          // store did add them): the next read brings the line's key.
          var partial = /were added to your cart/i.test(refusal.storeMessage) &&
            /(\d[\d,]*)/.exec(refusal.storeMessage);
          if (partial) {
            partialCount = Number(partial[1].replace(/,/g, ''));
            var guessed = { items: [{ id: addId, variant_id: addId, key: null, quantity: heldBefore + partialCount }] };
            partialNote = refusal.storeMessage;
            return fetch(shopifyRoot() + 'cart.js', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
              .then(function (res) { return res.json(); })
              .then(function (cart) {
                var line = cart && Array.isArray(cart.items) ? cart.items.filter(function (l) {
                  return l && String(l.variant_id != null ? l.variant_id : l.id) === String(addId);
                })[0] : null;
                return line ? { items: [line] } : guessed;
              }, function () { return guessed; });
          }
          // A refusal of a count in a language the widget does not read
          // (a /fr/ market's "Seuls 2 articles ont été ajoutés"): what the
          // store did add shows in the widget's count and drawer anyway.
          if (qty > 1 && resp.status < 500) syncShopifyCart(true);
          throw refusal;
        });
      }).then(function (data) {
        addLanded();
        // /cart/add.js answers with the line as the cart now holds it: its
        // key, its quantity -- units the theme's own button put there
        // included (the button said "Added! (1)" beside a line of 2, and
        // "+" then sent 2: D-067) -- and its price in cents as checkout
        // charges it (final_price), never our DB copy (a JSON string from
        // a Decimal, which can be stale).
        var line = (data && data.items && data.items[0]) || null;
        var unit = shopifyUnitPrice(line);
        var listed = Number(p.price);
        if (!picked && unit != null && p.price != null && !isNaN(listed) && Math.abs(unit - listed) >= 0.005) {
          priceNow = unit;
        }
        refreshShopifyTheme(line && line.key ? [{ id: String(line.key), quantity: line.quantity }] : []);
        syncShopifyCart(true);   // the rest of the store's cart, as it is now
        return {
          price: unit != null ? unit : (Number(p.price) || 0),
          cartItemKey: line && line.key ? String(line.key) : null,
          qty: line && typeof line.quantity === 'number' && line.quantity > 0 ? line.quantity : null,
          title: lineTitle
        };
      }, function (err) {
        addLanded();
        throw err;
      });
    } else {
      addPromise = wooCommerceCartAdd(addId, qty).then(function (resp) {
        if (resp.status === 404 || (resp.ok && !/json/i.test(resp.headers.get('Content-Type') || ''))) {
          // No Store API here at all (disabled, or a route the site does
          // not serve): a page, not JSON. Retrying can never work.
          var missing = new Error('woocommerce store api not found (' + resp.status + ')');
          missing.storeApiMissing = true;
          throw missing;
        }
        if (resp.ok) return resp.json();
        if (resp.status === 400) {
          // A variable product answers 400 until a variation is chosen, an
          // out-of-stock one for good, and one the cart holds all of until
          // the cart changes (see wooCommerceAddError).
          return resp.json().catch(function () { return {}; }).then(function (err) {
            throw wooCommerceAddError(err);
          });
        }
        throw new Error('woocommerce cart add returned ' + resp.status);
      }).then(function (data) {
        // The add-item response is the whole cart. The line just added is
        // the one with this id (a variation's own id for a variable
        // product): its `key` is what later +/- and Remove address, and its
        // price is the store's, never our DB copy of it.
        var items = (data && data.items) || [];
        var line = null;
        for (var li = items.length - 1; li >= 0; li--) {
          if (String(items[li].id) === String(addId)) { line = items[li]; break; }
        }
        var price = Number(p.price) || 0;
        if (line && line.prices && line.prices.price != null) {
          var minor = typeof line.prices.currency_minor_unit === 'number' ? line.prices.currency_minor_unit : 2;
          price = Number(line.prices.price) / Math.pow(10, minor);
        }
        // The store's quantity for the line, not a count of taps: it may
        // already have held some from the storefront's own button.
        var qty = line && typeof line.quantity === 'number' ? line.quantity : null;
        // A product that carries one variation's id (ea0dfe5's sync) adds
        // that variation: name it in the drawer line, the way the store's
        // /cart/ does, so "Bonsai Mango Tree" reads as the "Totapuri" it
        // is. A pick from the card's options already says so.
        var options = picked ? '' : wooCommerceLineOptions(line);
        refreshStorefrontCart();
        var steps = wooCommerceLineSteps(line);
        return { price: price, cartItemKey: line ? line.key : null, qty: qty, max: wooCommerceLineMax(line),
          step: steps.step, min: steps.min, title: options ? lineTitle + ' — ' + options : lineTitle };
      });
    }

    return addPromise.then(function (added) {
      var newQty = addToCart({
        title: added.title,
        price: added.price,
        currency: p.currency || CONFIG.currency,
        image_url: imgSrc,
        cart_platform: cartPlatform,
        cart_key: String(addId),
        cart_item_key: added.cartItemKey,
        qty: added.qty,
        added: qty,
        max: added.max,
        step: added.step,
        min: added.min
      });
      // The store answers again after a read of its cart failed: read it,
      // so the drawer's other lines are confirmed too.
      if (cartPlatform === 'woocommerce' && wcSync.failed) syncWooCommerceCart(true);
      logEvent('add_to_cart', productId ? { product_id: productId } : null);
      faceCheer();
      if (priceNow != null) showPriceChange(btn, p, priceNow);
      // How many this add put in: the count asked, or what the store took.
      // A partial add says so in the store's words; WooCommerce takes
      // another count without a word (a tray sold in 6s given 1 is 6, a
      // maximum of 2 given 3 is 2), and the card now says that too. Only
      // once the store's cart has been read: before, the line may hold
      // units the widget has not seen.
      var landed = partialCount || qty;
      if (heldKnown && added.qty != null && added.qty - heldBefore >= 1) {
        landed = added.qty - heldBefore;
      }
      if (partialNote) cartNote(btn, partialNote);   // fewer than asked were left
      else if (landed !== qty) cartNote(btn, 'The store added ' + landed + '.');
      btn.textContent = 'Added! (' + newQty + ')';
      var inCart = getCartCount();
      say('Added to cart: ' + (landed > 1 ? landed + ' of ' : '') + added.title +
        ' (' + inCart + (inCart === 1 ? ' item' : ' items') + ' in cart)');
      if (picked) {
        btn.classList.add('quynt-product-card__option--added');
        setTimeout(function () { btn.classList.remove('quynt-product-card__option--added'); }, 1500);
      } else {
        // White on the success and error greens/reds whatever the brand's
        // on-brand text is (black on a light brand read at 3.8:1).
        btn.style.background = 'var(--quynt-success)';
        btn.style.color = '#fff';
      }
      restoreLater(btn, idleLabel, 1500, function () {
        var into = opt.onAdded ? opt.onAdded(cartPlatform, String(addId)) : null;
        if (into && hadFocus && (document.activeElement === chatArea || document.activeElement === document.body)) {
          try { into.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        } else {
          refocus();
        }
      });
      return 'added';
    }).catch(function (err) {
      if (err && err.needsOptions) {
        btn.textContent = idleLabel;
        btn.disabled = false;
        refocus();
        if (opt.onNeedsOptions) opt.onNeedsOptions();
        else btn.textContent = 'Choose options';
        return 'options';
      }
      if (err && err.maxInCart && qty > 1 && opt.onFewer && err.left != null &&
          err.left - heldInCart(cartPlatform, addId) >= 1 && err.left - heldInCart(cartPlatform, addId) < qty) {
        // Fewer left than this count ("Add 3", 2 left): the store took none
        // of them (WooCommerce refuses the whole count). The button offers
        // what is left, enabled -- it used to turn into a disabled "Only 2
        // left" with none of them in the cart, until the cart changed.
        var fewer = err.left - heldInCart(cartPlatform, addId);
        btn.textContent = opt.onFewer(fewer);
        btn.style.background = '';
        btn.disabled = false;
        if (err.storeMessage) cartNote(btn, err.storeMessage);
        say(lineTitle + ': only ' + fewer + ' left. ' + btn.textContent + ' adds ' + (fewer > 1 ? 'them' : 'it') + '.');
        refocus();
        return 'fewer';
      }
      if (err && err.maxInCart) {
        // The cart already holds every one the store has left. Say so --
        // with the count when the widget's cart doesn't show them all --
        // and offer the add again once the cart changes (the shopper takes
        // some out, here or on /cart/).
        var cap = err.left != null && heldInCart(cartPlatform, addId) < err.left
          ? 'Only ' + err.left + ' left' : 'Max in cart';
        btn.textContent = picked ? idleLabel + ' (' + cap.toLowerCase() + ')' : cap;
        if (err.storeMessage) cartNote(btn, err.storeMessage);
        say(lineTitle + ': ' + cap);
        onNextCartChange(function () {
          btn.textContent = idleLabel;
          btn.style.background = '';
          btn.disabled = false;
        });
        return 'max';   // disabled until then
      }
      if (err && err.soldOut) {
        // Sold out since the card (or its options) were listed.
        btn.textContent = picked ? idleLabel + ' (sold out)' : 'Sold out';
        say(lineTitle + ' is sold out');
        if (picked) btn.classList.add('quynt-product-card__option--soldout');
        if (err.storeMessage) cartNote(btn, err.storeMessage);
        return 'soldout';   // stays disabled: trying again cannot help
      }
      if (err && err.invalidQuantity) {
        // WooCommerce's quantity rules refused the line's new total: the
        // cart holds it already, in steps this add did not take (a
        // multiple of 6). Its stepper steps as the store sells it, so it
        // takes the button's place, with the store's reason under it. It
        // used to say "Try again", with no reason, however often it was
        // tapped. The line is read first: this card may not know of it.
        btn.textContent = idleLabel;
        btn.style.background = '';
        if (err.storeMessage) cartNote(btn, err.storeMessage);
        say(lineTitle + ': ' + (err.storeMessage || 'the store sells it in other quantities'));
        return new Promise(function (resolve) {
          wooCommerceAfterRead(function () {
            btn.disabled = false;
            var into = heldInCart(cartPlatform, addId) > 0 && opt.onAdded ? opt.onAdded(cartPlatform, String(addId)) : null;
            if (into && hadFocus && (document.activeElement === chatArea || document.activeElement === document.body)) {
              try { into.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
            } else {
              refocus();
            }
            resolve(into ? 'held' : 'refused');
          });
          syncWooCommerceCart(true);
        });
      }
      if (err && err.refused && !err.productPageOnly) {
        // The store said no, with its reason (a B2B minimum, "sold in
        // multiples of 6", a product that needs a subscription plan).
        // Asking again the same way cannot change that: its reason is
        // shown, and the product page -- where its own quantity picker
        // follows those rules -- is offered instead of "Try again".
        cartNote(btn, err.storeMessage);
        say(lineTitle + ': ' + err.storeMessage);
        btn.textContent = idleLabel;
        btn.style.background = '';
        btn.disabled = false;
        if (heldInCart(cartPlatform, addId) > 0 && opt.onAdded) {
          // Its line is in the cart already: the stepper for it, where the
          // store's answer to each change is shown (its B2B increments).
          var held = opt.onAdded(cartPlatform, String(addId));
          if (held && hadFocus && (document.activeElement === chatArea || document.activeElement === document.body)) {
            try { held.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
          } else {
            refocus();
          }
          return 'held';
        }
        if (opt.onUseProductPage) {
          refocus();
          opt.onUseProductPage(false, true);
          return 'refused';
        }
      }
      if (err && (err.storeApiMissing || err.productPageOnly)) {
        // No Store API is remembered for the rest of the session: later
        // cards start on "View Product" instead of failing the same way.
        // A product the cart can't take is this card's own matter. With no
        // cart on this site at all, the product page opens on this tap: it
        // is the only place the shopper can buy it.
        if (err.storeApiMissing) wcStoreApiMissing = true;
        if (opt.onUseProductPage) {
          btn.textContent = idleLabel;
          btn.style.background = '';
          btn.disabled = false;
          refocus();
          opt.onUseProductPage(!!err.storeApiMissing);
          return 'page';
        }
      }
      // Real failure (network, or the storefront rejected the item) --
      // do NOT fall back to the local-only cart, since that would show
      // the shopper an item that was never actually added to the real cart.
      // The store's own reason, when it gave one, is shown too.
      if (err && err.storeMessage) cartNote(btn, err.storeMessage);
      btn.textContent = 'Try again';
      btn.style.background = (overlay.classList.contains('quynt-theme-dark') || overlay.classList.contains('quynt-theme-glass--dark')) ? '#B91C1C' : 'var(--quynt-danger)';
      btn.style.color = '#fff';
      say('Couldn’t add ' + lineTitle + ' to the cart. Try again.');
      restoreLater(btn, idleLabel, 1800, refocus);
      return 'failed';
    });
  }

  var optionsSeq = 0;   // ids for each card's option group (aria-controls)
  var cardSeq = 0;      // ids for each card's title (aria-describedby)
  var leadFormSeq = 0;  // ids for each lead form's labels and status line

  /**
   * Render product cards inline in the chat. `cartQty`: the answer's
   * cart_quantity ({ product_id, qty }), when the shopper asked for a
   * number of one product ("add 3 of these"): that card's button adds
   * that many in one tap ("Add 3"). Nothing is added until the
   * shopper taps it.
   */
  function appendProducts(products, replayed, cartQty) {
    if (!products || !products.length) return;
    // Service-only merchants have no catalogue to show.
    if (CONFIG.show_products === false) return;

    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai';

    var grid = document.createElement('div');
    grid.className = 'quynt-products';
    // Each card's quiet add, for "Add all to cart" (below).
    var addAlls = [];

    products.forEach(function (p) {
      var card = document.createElement('div');
      card.className = 'quynt-product-card';

      var imgSrc = p.image || p.image_url || '';
      var title = escapeHtml(p.title || p.name || 'Product');
      // price_max: the catalogue knows this product's options differ in price
      // (price is the cheapest in stock), so say "From" now, not only once the
      // options have loaded -- and not beside the cheapest option's was-price.
      var ranged = p.price != null && p.price_max != null && Number(p.price_max) > Number(p.price);
      var price = p.price != null ? (ranged ? 'From ' : '') + formatPrice(p.price, p.currency) : '';
      // A "was" price only when it really was more (D-115): an equal or lower
      // compare-at is catalogue noise, not a discount.
      var comparePrice = !ranged && p.compare_at_price != null && p.price != null &&
        Number(p.compare_at_price) > Number(p.price) ? formatPrice(p.compare_at_price, p.currency) : '';
      var titleId = 'quynt-card-title-' + (++cardSeq);
      var rating = p.rating || 0;
      var productUrl = p.url || p.product_url || '';
      var productId = escapeHtml(p.id ? String(p.id) : '');
      // "Add to Cart" is only true when there's a real platform id to add
      // for real -- see the click handler below. A product comes from
      // exactly one sync source, so at most one of these is ever set.
      // Anything else (a manually bulk-uploaded product) gets an honest
      // "View Product" instead of a button that claims to add to a cart
      // it can't actually reach.
      // No cart at all for a merchant with show_cart off (D-114): a services
      // business's "checkout" went to a /cart page that doesn't exist.
      var cartPlatform = CONFIG.show_cart === false ? null
        : p.shopify_variant_id ? 'shopify' : (p.woocommerce_product_id ? 'woocommerce' : null);
      // Only where this page is the store's (cartUsable): a Shopify
      // catalogue on a page that is not the storefront said "Try again" to
      // every tap.
      var cartKey = !cartUsable(p, cartPlatform) ? null
        : cartPlatform === 'shopify' ? p.shopify_variant_id : p.woocommerce_product_id;
      // Stock, as the catalogue last synced it (D-068): sold out, or only a
      // few left. The store has the last word when the shopper adds.
      var soldOut = p.is_available === false || p.stock_status === 'out_of_stock';
      var stockLeft = !soldOut && p.stock_status === 'low_stock' && typeof p.stock_left === 'number' && p.stock_left > 0
        ? Math.floor(p.stock_left) : null;
      // "add 3 of these": this card adds 3 in one tap. Not for a product
      // with options (the count goes with the option picked) or a sold-out one.
      var wantQty = cartKey && !soldOut && !ranged && cartQty && p.id != null &&
        String(cartQty.product_id) === String(p.id) && cartQty.qty > 1 ? Math.min(Math.floor(cartQty.qty), 20) : 1;
      // Never more than the card says is left: "Add 3" beside "Only 2 left"
      // is "Add 2", and with one left, "Add to Cart".
      if (stockLeft != null && wantQty > stockLeft) wantQty = stockLeft;
      // "Add 3", not "Add 3 to Cart": that is cut to "Add 3 to C..." beside
      // View on a phone's card. Its name starts with its visible label
      // (WCAG 2.5.3), and the card's title describes it (D-146).
      var addLabel = wantQty > 1 ? 'Add ' + wantQty : 'Add to Cart';
      // No cart here: the one button opens the product's page; with no
      // page to open, it asks about the product (never a dead control).
      var pageHref = webPageUrl(productUrl) || isThisPage(productUrl);
      var cartBtnLabel = cartKey ? (soldOut ? 'Sold out' : addLabel) : (pageHref ? 'View Product' : 'Tell me more');

      var html = '';
      if (!imgSrc) {
        // The same image slot with a placeholder (D-117), so an imageless
        // card lines up with its neighbours.
        html += '<img class="quynt-product-card__img quynt-product-card__img--none" src="' + IMG_FALLBACK_SVG + '" alt="" />';
      } else {
        html += '<img class="quynt-product-card__img" src="' + escapeHtml(imgSrc) + '" alt="' + title + '" loading="lazy" onerror="this.onerror=null;this.style.background=\'linear-gradient(135deg,#e2e8f0,#cbd5e1)\';this.style.display=\'flex\';this.style.alignItems=\'center\';this.style.justifyContent=\'center\';this.src=\'data:image/svg+xml,' + encodeURIComponent('<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 200 160\" fill=\"none\"><rect width=\"200\" height=\"160\" fill=\"%23e2e8f0\"/><text x=\"100\" y=\"85\" text-anchor=\"middle\" font-family=\"Arial\" font-size=\"14\" fill=\"%2394a3b8\">No Image</text></svg>') + '\'" />';
      }
      html += '<div class="quynt-product-card__body">';
      // Why this product is shown: one line the server built from the
      // catalogue row and the shopper's budget (card_facts.card_reason),
      // never the model's words. Plain text, capped like the contract says.
      if (typeof p.reason === 'string' && p.reason.trim()) {
        html += '<div class="quynt-product-card__reason">' + escapeHtml(p.reason.trim().slice(0, 70)) + '</div>';
      }
      // Linked like View opens it (webPageUrl); the page the shopper is on
      // already, or no web page at all, leaves the title as text.
      var titleHref = webPageUrl(productUrl);
      html += '<div class="quynt-product-card__title" id="' + titleId + '">' +
        (titleHref
          ? '<a class="quynt-product-card__title-link" href="' + escapeHtml(titleHref) + '" target="_blank" rel="noopener noreferrer">' + title + '</a>'
          : title) +
        '</div>';

      if (price) {
        html += '<div class="quynt-product-card__price">';
        html += '<span class="quynt-product-card__price-current">' + price + '</span>';
        if (comparePrice) {
          // Struck through, and read as "was" (D-146): two bare prices in a
          // row said nothing about which one applies.
          html += '<s class="quynt-product-card__price-compare"><span class="quynt-sr-only">was </span>' + comparePrice + '</s>';
        }
        html += '</div>';
      }

      if (rating > 0) {
        html += '<div class="quynt-product-card__rating">' + renderStars(rating) + '</div>';
      }

      if (soldOut) {
        html += '<div class="quynt-product-card__stock quynt-product-card__stock--out">Sold out</div>';
      } else if (stockLeft != null) {
        html += '<div class="quynt-product-card__stock">Only ' + stockLeft + ' left</div>';
      }

      html += '<div class="quynt-product-card__actions">';
      // Every card's buttons read the same, so each says which product it is for (D-146).
      html += '<button type="button" class="quynt-product-card__btn quynt-product-card__btn--cart" aria-describedby="' + titleId + '" data-product-id="' + productId + '"' +
        (cartKey && soldOut ? ' disabled' : '') + '>' + cartBtnLabel + '</button>';
      // View, beside a cart button. A card with no cart has one button, which
      // is its View: two that did the same thing ("View Product", "View")
      // was every card on a site with no cart.
      if (cartKey) {
        html += '<button type="button" class="quynt-product-card__btn quynt-product-card__btn--view" aria-describedby="' + titleId + '" data-product-title="' + title + '" data-product-id="' + productId + '">View</button>';
      }
      html += '</div>';
      // Lead-and-call: ask the team about THIS plant, beside the cart (never
      // instead of it).
      html += cardTalkHtml(p, titleId);
      html += '</div>';

      card.innerHTML = html;
      grid.appendChild(card);
      var talk = card.querySelector('.quynt-product-card__talk');
      if (talk) talk.addEventListener('click', function () {
        logEvent('contact_channel_clicked', { metadata: { channel: talk.getAttribute('data-channel'), source: 'card' } });
      });

      // Add to Cart / View Product — attached here, inside the loop, so
      // the handler closes over THIS product's own data (variant id,
      // real price, product URL) instead of re-scraping it back out of
      // the DOM the way the old implementation did.
      var cartBtn = card.querySelector('.quynt-product-card__btn--cart');

      // The real product page, for View and for View Product. Another page
      // opens in a new tab. When it is the page the shopper is already on,
      // the chat closes so the product is in view -- opening it again in a
      // new tab helps no one, and doing nothing looks broken. Returns false
      // when the product has no web page at all (none, or javascript:).
      function openProductPage() {
        var page = webPageUrl(productUrl);
        if (page) { window.open(page, '_blank', 'noopener'); return true; }
        if (isThisPage(productUrl)) { closeOverlay(); return true; }
        return false;
      }

      var optionsBox = null;

      // The product page at the end of optionsBox, for the choices this
      // card can't offer: a link when it is another page, or -- when the
      // shopper is on that page already -- a button that closes the chat so
      // the page's own options are in view. Once per card; nothing when the
      // product has no web page (product_url is catalogue data, not
      // something to execute).
      var pageLink = null;
      function productPageLink(text, hereText) {
        if (!optionsBox) return null;
        var href = webPageUrl(productUrl);
        if (!href && !isThisPage(productUrl)) return null;
        if (!pageLink) {
          pageLink = document.createElement(href ? 'a' : 'button');
          pageLink.className = 'quynt-product-card__option';
          if (href) {
            pageLink.href = href;
            pageLink.target = '_blank';
            pageLink.rel = 'noopener';
          } else {
            pageLink.type = 'button';
            pageLink.addEventListener('click', function () { closeOverlay(); });
          }
          optionsBox.appendChild(pageLink);
        }
        pageLink.textContent = href ? text : hereText;
        return pageLink;
      }

      // The choices for a variable product, fetched from the storefront's
      // own Store API so prices and stock are the live ones.
      function showOptions() {
        if (optionsBox) {
          optionsBox.hidden = !optionsBox.hidden;
          cartBtn.setAttribute('aria-expanded', String(!optionsBox.hidden));
          return;
        }
        optionsBox = document.createElement('div');
        optionsBox.className = 'quynt-product-card__options';
        optionsBox.id = 'quynt-options-' + (++optionsSeq);
        optionsBox.setAttribute('role', 'group');
        var heading = document.createElement('div');
        heading.className = 'quynt-product-card__options-label';
        heading.id = optionsBox.id + '-label';
        // Announced: a screen-reader user hears what appeared, and when.
        heading.setAttribute('aria-live', 'polite');
        heading.textContent = 'Loading options...';
        optionsBox.setAttribute('aria-labelledby', heading.id);
        optionsBox.appendChild(heading);
        cartBtn.setAttribute('aria-controls', optionsBox.id);
        cartBtn.setAttribute('aria-expanded', 'true');
        var actions = card.querySelector('.quynt-product-card__actions');
        actions.parentNode.insertBefore(optionsBox, actions);

        (cartPlatform === 'shopify' ? shopifyVariants(productUrl) : wooCommerceVariations(cartKey)).then(function (result) {
          if (!result) throw new Error('no options source');
          var variations = result.options;
          if (!variations.length) throw new Error('no variations');
          // The card showed one price for a product whose options differ
          // (Soursop: ₹399 / ₹899 / ₹1,499). Say it's a starting price --
          // of what can actually be bought.
          var buyable = variations.filter(function (v) { return v.inStock && v.price != null; });
          var priceEl = card.querySelector('.quynt-product-card__price-current');
          if (priceEl && buyable.length > 1 && buyable[0].price !== buyable[buyable.length - 1].price) {
            priceEl.textContent = 'From ' + formatPrice(buyable[0].price, p.currency || CONFIG.currency);
            var compareEl = card.querySelector('.quynt-product-card__price-compare');
            if (compareEl) compareEl.hidden = true;
          } else if (priceEl && ranged) {
            // The catalogue said "From"; the live options no longer make a
            // range (sold out since the sync, or one price left).
            priceEl.textContent = formatPrice(buyable.length ? buyable[0].price : p.price, p.currency || CONFIG.currency);
          }
          var names = result.attributes.map(function (n) { return n.toLowerCase(); });
          // "add 3 of these": the option picked goes in 3 at a time.
          var forQty = wantQty > 1 ? ' (adds ' + wantQty + ')' : '';
          if (!variations.some(function (v) { return v.inStock; })) {
            heading.textContent = 'Every option is sold out.';
          } else if (names.length) {
            // "Choose plant size:", "Choose plant size and pot:"
            heading.textContent = 'Choose ' + (names.length > 1
              ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0]) + forQty + ':';
          } else {
            heading.textContent = 'Choose an option' + forQty + ':';
          }
          var firstAvailable = null;
          variations.forEach(function (v) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'quynt-product-card__option';
            var label = v.label + (v.price != null ? ' · ' + formatPrice(v.price, p.currency || CONFIG.currency) : '');
            btn.textContent = v.inStock ? label : label + ' (sold out)';
            btn.disabled = !v.inStock;
            if (!v.inStock) btn.classList.add('quynt-product-card__option--soldout');
            if (v.inStock && !firstAvailable) firstAvailable = btn;
            var optQty = wantQty;   // fewer once the store says fewer are left
            btn.addEventListener('click', function () {
              if (btn.disabled) return;
              runAddToCart(p, btn, label, {
                addId: v.id,
                qty: optQty,
                onFewer: function (n) {
                  optQty = n;
                  return n > 1 ? label + ' (add ' + n + ')' : label;
                },
                lineTitle: (p.title || 'Product') + ' — ' + v.label,
                // Its line's stepper under the options, named for the
                // option ("Mango — 2 ft"): each tap used to add one more
                // unit, silently.
                onAdded: optionStepperAfterAdd(v, (p.title || 'Product') + ' — ' + v.label, btn),
                // A variation that still leaves an attribute open ("any"):
                // WooCommerce wants that choice too, and only the product
                // page offers it.
                onNeedsOptions: function () {
                  var finish = productPageLink('Finish choosing on the product page', 'Choose the rest on this page');
                  if (finish && document.activeElement === document.body) finish.focus();
                },
                // This option can't go in a cart from here (see runAddToCart).
                // Refused by the store with its reason ("You must add at least
                // 6"), it is sold here -- on the product page, whose own
                // quantity picker follows that rule -- so it says only that.
                // Disabling the focused option dropped focus to <body>: a
                // keyboard user goes on to the product page link, or else
                // the next option they can still pick.
                onUseProductPage: function (openNow, refused) {
                  var hadFocus = document.activeElement === btn;
                  if (!refused) btn.textContent = label + ' (not sold here)';
                  btn.disabled = true;
                  btn.classList.add('quynt-product-card__option--soldout');   // dimmed, as a disabled option is
                  var link = productPageLink('Buy on the product page', 'Buy on this page');
                  if (!hadFocus) return;
                  var next = link;
                  if (!next) {
                    var opts = [].slice.call(optionsBox.querySelectorAll('.quynt-product-card__option'));
                    var after = opts.slice(opts.indexOf(btn) + 1).concat(opts.slice(0, opts.indexOf(btn)));
                    next = after.filter(function (o) { return !o.disabled; })[0] || cartBtn;
                  }
                  try { next.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
                }
              });
            });
            optionsBox.insertBefore(btn, pageLink);
          });
          // More than one Store API page: never drop the rest silently.
          if (result.truncated) productPageLink('More options on the product page', 'More options on this page');
          // The options sit BEFORE Add to Cart in tab order, so a keyboard
          // user who pressed it would Tab away from them. Take them there --
          // unless they have already moved on to something else.
          if (firstAvailable && focusOptionsOnLoad &&
              (document.activeElement === cartBtn || document.activeElement === document.body)) {
            firstAvailable.focus();
          }
        }).catch(function () {
          // Can't list the options here -- the product page can.
          heading.textContent = 'This product has options.';
          productPageLink('Choose on the product page', 'Choose on this page');
        });
      }

      // A picked option's stepper, one row per option in the cart, under
      // the options: "2 ft  [- 1 +]". The row goes when its line leaves the
      // cart, and focus on it goes back to the option.
      var optLines = null;
      var optSteppers = {};
      function optionStepperAfterAdd(v, lineTitle, optionBtn) {
        return function (platform, key) {
          var had = optSteppers[key];
          if (had && document.contains(had.el)) return had.plus;
          if (!optLines) {
            optLines = document.createElement('div');
            optLines.className = 'quynt-product-card__optlines';
            optionsBox.parentNode.insertBefore(optLines, optionsBox.nextSibling);
          }
          var row = document.createElement('div');
          row.className = 'quynt-product-card__optline';
          var name = document.createElement('span');
          name.className = 'quynt-product-card__optline-name';
          name.textContent = v.label;
          name.setAttribute('aria-hidden', 'true');   // the stepper's own name says it
          var st = buildCardStepper(platform, key, lineTitle, function (hadFocus) {
            if (row.parentNode) row.parentNode.removeChild(row);
            delete optSteppers[key];
            if (hadFocus && document.contains(optionBtn)) {
              try { optionBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
            }
          });
          if (!st) return null;
          row.appendChild(name);
          row.appendChild(st.el);
          optLines.appendChild(row);
          optSteppers[key] = st;
          return st.plus;
        };
      }

      // The card's stepper (buildCardStepper), in Add to Cart's place while
      // the line it added is in the cart.
      var stepper = null;
      var actionsEl = card.querySelector('.quynt-product-card__actions');
      function stepperAfterAdd(platform, key) {
        if (stepper && document.contains(stepper.el)) return stepper.plus;
        stepper = buildCardStepper(platform, key, p.title || 'Product', function (hadFocus) {
          stepper = null;
          actionsEl.classList.remove('quynt-product-card__actions--stepper');
          cartBtn.style.display = '';
          if (hadFocus) { try { cartBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
        });
        if (!stepper) return null;   // taken out again during its "Added!"
        cartBtn.style.display = 'none';
        actionsEl.classList.add('quynt-product-card__actions--stepper');
        actionsEl.insertBefore(stepper.el, cartBtn);
        return stepper.plus;
      }
      // Add all to cart found this product has options: its next tap goes
      // straight to them.
      var needsPick = false;
      // This card's own Add is under way (the store has not answered yet):
      // "Add all" reports it as in progress, not as a failure.
      var addRunning = false;
      // The store's last word on this card's add: every one it has is in the
      // cart (partially_out_of_stock and the like) -- until the cart changes.
      var maxed = false;
      // The id this card's last add went in under: a Shopify product's live
      // variant (liveKey) can differ from the synced one, and its line is
      // found by the id it was added with.
      var addedKey = null;
      function held() {
        return !!cartKey && heldInCart(cartPlatform, cartKey) > 0 ||
          !!addedKey && heldInCart(cartPlatform, addedKey) > 0;
      }

      function addNow(liveKey, onNeedsOptions, quiet) {
        addRunning = true;
        // The store's refusals are remembered, so "Add all" stops counting
        // the product as still to add: a second press said "Couldn't add X.
        // Try again." for one sold out or held in full (PR #53 follow-up).
        var settled = function (outcome) {
          addRunning = false;
          if (outcome === 'added') addedKey = String(liveKey || cartKey);
          if (outcome === 'soldout') soldOut = true;
          if (outcome === 'max') {
            maxed = true;
            onNextCartChange(function unmax() {
              // "Add all"'s own adds after this one are not the change the
              // store's refusal waits for.
              if (addAllRuns) onNextCartChange(unmax); else maxed = false;
            });
          }
          // "Add all" looks again: a refusal changes no cart line, so
          // nothing else would (it read "Add all to cart" with nothing left
          // to add), and a Shopify add's addedKey is only known now, after
          // the cart was drawn for it.
          renderAddAllChips();
        };
        var run = runAddToCart(p, cartBtn, cartBtnLabel, {
          liveKey: liveKey,
          // "Add all to cart" adds one of each; this card's own Add, the
          // count the shopper asked for.
          qty: quiet ? 1 : wantQty,
          quiet: !!quiet,
          // Fewer left than asked: this card's next tap adds what is left.
          onFewer: function (n) {
            wantQty = n;
            cartBtnLabel = n > 1 ? 'Add ' + n : 'Add to Cart';
            return cartBtnLabel;
          },
          onNeedsOptions: onNeedsOptions || showOptions,
          // Same honest fallback as a product with no cart id: the next
          // tap opens the product page -- or, with no cart on this site at
          // all, this one does.
          onUseProductPage: function (openNow) {
            noCartHere();
            if (openNow) openProductPage();
          },
          onAdded: stepperAfterAdd
        });
        run.then(settled, function () { addRunning = false; });
        return run;
      }

      // The card has no cart after all (the store refused it, or this site
      // has no cart): its one button is View Product, and the View beside
      // it, which did the same, goes.
      function noCartHere() {
        cartKey = null;
        cartBtnLabel = webPageUrl(productUrl) || isThisPage(productUrl) ? 'View Product' : 'Tell me more';
        cartBtn.textContent = cartBtnLabel;
        var view = card.querySelector('.quynt-product-card__btn--view');
        if (view) {
          var hadFocus = document.activeElement === view;
          view.parentNode.removeChild(view);
          if (hadFocus) { try { cartBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
        }
      }

      // What View does, and the one button of a card with no cart: the
      // product's page, or -- a product with no web page -- a question
      // about it in the chat (never a button that does nothing).
      function viewProduct(btn) {
        logEvent('product_click', productId ? { product_id: productId } : null);
        if (openProductPage()) return;
        var label = btn.textContent;
        btn.textContent = 'Asking…';
        // While an answer is still coming in, the question waits for it
        // (askAfterAnswer): sent then, it was dropped, and "Asking…" asked
        // nothing.
        askWhenFree('Tell me more about ' + (p.title || 'this product'), function () {
          setTimeout(function () { btn.textContent = label; }, 1500);
        });
      }

      var focusOptionsOnLoad = false;
      cartBtn.addEventListener('click', function () {
        if (cartBtn.disabled) return;
        focusOptionsOnLoad = document.activeElement === cartBtn;

        if (!cartKey) {
          // No real cart to add to (a manually bulk-uploaded product, a
          // store that isn't this page, or synced before this platform's
          // ids were captured) -- send the shopper to the real product page
          // rather than pretending something landed in a cart.
          viewProduct(cartBtn);
          return;
        }
        if (optionsBox || needsPick) {
          showOptions();
          return;
        }
        if (cartPlatform === 'shopify' && !shopifyChecked) {
          shopifyChecked = true;
          // D-143: disabling the focused button drops focus to <body>; it
          // waits on the conversation and comes back for the add itself.
          var focusedBtn = document.activeElement === cartBtn;
          cartBtn.disabled = true;
          addRunning = true;   // reading its options is part of the add
          if (focusedBtn) parkFocus(true);
          var backToBtn = function () {
            if (focusedBtn && (document.activeElement === chatArea || document.activeElement === document.body)) {
              try { cartBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
            }
          };
          shopifyVariants(productUrl).then(function (result) {
            addRunning = false;
            var opts = result ? result.options : [];
            if (opts.length === 1 && !opts[0].inStock) {
              // Its only variant is sold out now: say so, and send nothing.
              // "Add all" stops counting it: it counted it still, and its
              // press said "Couldn't add Neem Soap. Try again." on every
              // press (review of the PR #53 follow-ups). Said as
              // runAddToCart's own sold out is: focus waits on the
              // conversation, and a screen reader heard nothing.
              cartBtn.textContent = 'Sold out';
              soldOut = true;
              announce((p.title || 'Product') + ' is sold out');
              renderAddAllChips();
              return;   // stays disabled
            }
            // Re-enabled only past the sold-out check, so 'Sold out' stays disabled (D-068).
            cartBtn.disabled = false;
            backToBtn();
            if (opts.length > 1) { showOptions(); return; }
            // One variant: add it by its live id (the synced one can be stale).
            addNow(opts.length === 1 ? opts[0].id : null);
          }, function () {
            addRunning = false;
            // Can't read the product JSON -- add what the catalogue has, as before.
            cartBtn.disabled = false;
            backToBtn();
            addNow(null);
          });
          return;
        }
        addNow(null);
      });
      var shopifyChecked = false;

      // A replayed answer (appendTurns: another tab, or after a page change)
      // whose product is in the cart: the stepper for its line, as the live
      // card showed after its Add. Release review: the replayed card offered
      // "Add to Cart" again, and a tap put in another unit. Only for a
      // replay: a NEW answer's card still offers Add to Cart for a line the
      // store's own button filled ("Added! (2)", shopify_cart.spec.js). Not
      // for a product with options (the line may be another option; its Add
      // to Cart is how the shopper reaches the others) or a sold-out one.
      if (replayed && cartKey && !soldOut && !ranged && heldInCart(cartPlatform, cartKey) > 0) {
        stepperAfterAdd(cartPlatform, String(cartKey));
      }

      // This card's part in "Add all to cart": add ONE unit when the
      // product is sold one way and in stock, and say why not otherwise --
      // never pick an option for the shopper. A product whose options differ
      // in price (price_max) is known to have options without asking; a
      // Shopify product's options are read from its page as a tap reads
      // them; a WooCommerce one that turns out to need a choice is refused
      // by the store (missing_attributes) and nothing is added. Resolves to
      // the outcome runAddToCart reports, or why nothing was sent.
      addAlls.push({
        name: productHead(p.title || 'Product') || 'Product',
        // Counted towards the chip only where Add all can really add it: a
        // cart to add to, in stock, and not known to need a choice (a price
        // range, or options this card has shown or found), and not already
        // in the cart. Review: a simple product and two with options showed
        // "Add all" for one add; a replayed answer whose three products were
        // all in the cart still offered it (release review).
        canAdd: function () {
          return !!cartKey && !soldOut && !ranged && !optionsBox && !needsPick && !maxed &&
            !stepper && !held();
        },
        // In the cart: its stepper, the widget's line for it, or the store's
        // "every one we have is in your cart".
        inCart: function () {
          return !!stepper || maxed || held();
        },
        // In the cart already: its line, or (a product with options) a line
        // of an option picked on this card.
        held: function () {
          return !!cartKey && (!!stepper || heldInCart(cartPlatform, cartKey) > 0 ||
            Object.keys(optSteppers).some(function (k) { return heldInCart(cartPlatform, k) > 0; }));
        },
        add: function () {
          if (!cartKey) return Promise.resolve('page');
          if (soldOut) return Promise.resolve('soldout');
          if (stepper || maxed || held()) return Promise.resolve('held');
          if (ranged || optionsBox || needsPick) { needsPick = true; return Promise.resolve('options'); }
          if (addRunning) return Promise.resolve('adding');   // its own Add, still with the store
          if (cartBtn.disabled) return Promise.resolve('busy');   // the store's last word
          var pick = function () { needsPick = true; };
          if (cartPlatform === 'shopify' && !shopifyChecked) {
            return shopifyVariants(productUrl).then(function (result) {
              var opts = result ? result.options : [];
              if (opts.length > 1) { needsPick = true; return 'options'; }
              if (opts.length === 1 && !opts[0].inStock) {
                // Its only variant is sold out now: the card says so, as its
                // own tap would, and "Add all" stops counting it.
                shopifyChecked = true;
                soldOut = true;
                cartBtn.textContent = 'Sold out';
                cartBtn.disabled = true;
                return 'soldout';
              }
              shopifyChecked = true;
              return addNow(opts.length === 1 ? opts[0].id : null, pick, true);
            }, function () {
              shopifyChecked = true;
              return addNow(null, pick, true);
            });
          }
          return addNow(null, pick, true);
        }
      });

      var viewBtn = card.querySelector('.quynt-product-card__btn--view');
      if (viewBtn) viewBtn.addEventListener('click', function () {
        logEvent('product_click', productId ? { product_id: productId } : null);
        // Opens the real product page -- a merchant asked for exactly this
        // ("view product link"), and it matches the Add to Cart button's
        // own no-cart-key fallback a few lines up, which already opens
        // productUrl the same way. Previously sent a chat follow-up
        // ("Tell me more about X") instead of navigating anywhere, which
        // read as the widget repeating information already on screen
        // rather than taking the shopper to the actual product. Falls
        // back to the old chat-question behavior only when a product
        // genuinely has no URL (e.g. a manually bulk-uploaded item).
        // The URL goes through webPageUrl first (see openProductPage):
        // product_url is catalogue data, so a javascript: one never opens,
        // and a relative one opens on this site.
        if (openProductPage()) return;
        viewBtn.textContent = 'Viewing...';
        // While an answer is still coming in, the question waits for it
        // (askWhenFree), as the no-cart card's "Tell me more" does.
        askWhenFree('Tell me more about ' + (p.title || 'this product'), function () {
          setTimeout(function () { viewBtn.textContent = 'View'; }, 1500);
        });
      });
    });

    // A strip wider than the panel is a list to scroll: name it for screen
    // readers, let the keyboard scroll it, and say how many cards it holds.
    grid.setAttribute('role', 'list');
    grid.setAttribute('aria-label', products.length + (products.length === 1 ? ' product' : ' products'));
    Array.prototype.forEach.call(grid.children, function (c) { c.setAttribute('role', 'listitem'); });
    wrapper.appendChild(grid);
    chatArea.appendChild(wrapper);
    if (grid.scrollWidth > grid.clientWidth + 4) {
      grid.tabIndex = 0;
      grid.classList.add('quynt-products--more');
      // One card has no more to scroll to: "1 products -- scroll for more"
      // showed above a single card on a phone.
      if (products.length > 1) {
        var count = document.createElement('div');
        count.className = 'quynt-products__count';
        count.textContent = products.length + ' products \u2014 scroll for more';
        wrapper.insertBefore(count, grid);
      }
      grid.addEventListener('scroll', function () {
        var atEnd = grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 4;
        grid.classList.toggle('quynt-products--end', atEnd);
      }, { passive: true });
    }
    appendAddAll(wrapper, addAlls);
    scrollToBottom();
  }

  /**
   * "Add all to cart" under an answer with two or more products that can go
   * in a cart. It adds each one sold one way and in stock, once, one after
   * another through the card's own Add (so each card shows "Added!" and
   * turns into its stepper, and the cart's one-write-at-a-time rules hold),
   * then says in one line what it added and what it left: products with
   * options are listed for the shopper to choose, never given a guessed
   * option; ones already in the cart are not added twice.
   *
   * The chip follows the cart (renderAddAllChips, on every change: this
   * tab, the drawer, another tab, a read of the store's cart):
   *   idle  -- something it can add is not in the cart: "Add all to cart";
   *   done  -- nothing left to add and some of it in the cart: "All added ·
   *            View cart" (every product of the answer is in), else "Added
   *            · View cart". A press opens the cart drawer, and closing the
   *            drawer brings focus back to the chip. It used to stay "Add all
   *            to cart" after everything was in, and a second press only
   *            said "Already in your cart" (PR #53 follow-up);
   *   spent -- nothing to add and none of it in the cart (each needs a
   *            choice, is sold out, or is sold on its page only): hidden.
   * A line that leaves the cart turns it back to idle. The note under it
   * answers the last press and is cleared, silently, when the chip changes
   * for any other reason. Only a press is said (announce, once), and only a
   * press moves focus. A replayed answer follows the same rules.
   */
  var addAllChips = [];
  var addAllRuns = 0;   // presses of "Add all" still adding (see the card's `maxed`)

  /** Each "Add all to cart" on screen follows the cart (renderCartItems). */
  function renderAddAllChips() {
    if (!addAllChips.length) return;
    addAllChips = addAllChips.filter(function (c) {
      if (!document.contains(c.btn)) return false;   // the chat was cleared
      c.refresh();
      return true;
    });
  }

  function appendAddAll(wrapper, addAlls) {
    if (CONFIG.show_cart === false) return;
    if (addAlls.filter(function (a) { return a.canAdd(); }).length < 2) return;
    var addable = addAlls;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quynt-products__addall';
    btn.textContent = 'Add all to cart';
    // The result line is plain text: it is said once, through announce()
    // (D-041's one persistent status node). A role=status of its own made a
    // screen reader read it twice.
    var note = document.createElement('div');
    note.className = 'quynt-products__addall-note';
    wrapper.appendChild(btn);
    wrapper.appendChild(note);
    var busy = false;      // its own press is adding
    var shown = 'idle';    // idle | all | some | spent (all and some are "done")

    function stateNow() {
      var pending = addable.filter(function (a) { return a.canAdd(); }).length;
      if (pending) return 'idle';
      var holding = addable.filter(function (a) { return a.inCart(); }).length;
      if (!holding) return 'spent';
      return holding === addable.length ? 'all' : 'some';
    }

    function show(state) {
      shown = state;
      btn.hidden = state === 'spent';
      if (state === 'idle' || state === 'spent') {
        btn.textContent = 'Add all to cart';
        btn.removeAttribute('aria-haspopup');
        if (state === 'idle') btn.removeAttribute('data-state');
        else btn.setAttribute('data-state', 'spent');
        return;
      }
      btn.setAttribute('data-state', 'done');
      // A press opens the cart drawer, as the header's cart button does.
      btn.setAttribute('aria-haspopup', 'dialog');
      // Static markup only (no product text). The name is "All added, View
      // cart": the visible words in order (WCAG 2.5.3), the dot unread.
      btn.innerHTML = '<svg class="quynt-products__addall-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' +
        '<span>' + (state === 'all' ? 'All added' : 'Added') + '</span>' +
        '<span aria-hidden="true">\u00b7</span><span class="quynt-sr-only">, </span><span>View cart</span>';
    }

    function refresh() {
      if (busy) return;
      var state = stateNow();
      if (state === shown) return;
      note.textContent = '';   // it answered a press, and the cart has moved on
      show(state);
    }
    addAllChips.push({ btn: btn, refresh: refresh });

    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      if (shown === 'all' || shown === 'some') { openCartDrawer(btn); return; }
      // D-143, as runAddToCart: disabling the focused chip drops focus to
      // <body>. It waits on the conversation and comes back to the chip
      // once the chip is usable again -- unless the shopper has moved on.
      var hadFocus = document.activeElement === btn;
      busy = true;
      addAllRuns++;
      btn.disabled = true;
      if (hadFocus) parkFocus(true);
      btn.textContent = 'Adding\u2026';
      note.textContent = '';
      var results = [];
      var chain = Promise.resolve();
      addable.forEach(function (a) {
        chain = chain.then(function () {
          return a.add().then(function (o) { return o; }, function () { return 'failed'; }).then(function (o) {
            results.push({ a: a, o: o });
          });
        });
      });
      chain.then(function () {
        var outcomes = { added: [], adding: [], options: [], held: [], soldout: [], page: [], refused: [], failed: [] };
        results.forEach(function (r) {
          var o = r.o === 'max' ? 'held' : r.o === 'busy' ? 'failed' : r.o;
          // A card's own Add that was with the store when its turn came, and
          // has landed since (the store takes one write at a time, so the
          // adds after it waited for it): in the cart now, not still going
          // -- "Still being added" beside "All added" said two things.
          if (o === 'adding' && r.a.inCart()) o = 'added';
          (outcomes[o] || outcomes.failed).push(r.a.name);
        });
        var parts = [];
        var names = function (l) {
          return l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0];
        };
        if (outcomes.added.length) parts.push('Added to your cart: ' + names(outcomes.added) + '.');
        if (outcomes.held.length) parts.push('Already in your cart: ' + names(outcomes.held) + '.');
        // A card's own Add that was still with the store: in progress, and
        // its card says how it ends -- not "Couldn't add" (review).
        if (outcomes.adding.length) parts.push('Still being added: ' + names(outcomes.adding) + '.');
        if (outcomes.options.length) {
          parts.push('Choose an option for ' + names(outcomes.options) + ': tap ' +
            (outcomes.options.length > 1 ? 'each one’s' : 'its') + ' Add to Cart.');
        }
        if (outcomes.soldout.length) parts.push('Sold out: ' + names(outcomes.soldout) + '.');
        if (outcomes.page.length) parts.push('Only on the product page: ' + names(outcomes.page) + '.');
        // The store said no, with its reason (under the card).
        if (outcomes.refused.length) parts.push('The store didn’t take ' + names(outcomes.refused) + ': see ' +
          (outcomes.refused.length > 1 ? 'each card' : 'its card') + '.');
        if (outcomes.failed.length) parts.push('Couldn’t add ' + names(outcomes.failed) + '. Try again.');
        busy = false;
        addAllRuns--;
        btn.disabled = false;
        show(stateNow());
        note.textContent = parts.join(' ');
        announce(note.textContent);
        // Back to the chip, now "All added · View cart" or "Add all to cart"
        // again. Hidden (nothing it could add), to the first card's Add to
        // Cart the note points to; else focus stays on the conversation.
        if (hadFocus && document.contains(btn) &&
            (document.activeElement === chatArea || document.activeElement === document.body)) {
          var to = !btn.hidden ? btn : Array.prototype.filter.call(
            wrapper.querySelectorAll('.quynt-product-card__btn--cart'), function (b) {
              return !b.disabled && b.style.display !== 'none' && b.offsetParent !== null;
            })[0];
          if (to) { try { to.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
        }
      });
    });

  }

  /**
   * Show the "get in touch" invitation when the backend signals buying
   * intent (see contact_cta in the chat API response). Shown at most once
   * per browser session — tracked via sessionStorage rather than asking
   * the backend to remember, since suggested_questions/contact_cta are
   * both recomputed fresh on every response with no server-side state.
   * A visitor who's already seen the invite doesn't need it repeated just
   * because a later message also happens to qualify.
   *
   * show_contact_cta=false means no banner (it used to be read nowhere). With
   * no channel configured (cta.url null) the button opens the lead form.
   * Returns whether it rendered -- see planHandoff().
   */
  function contactCtaAllowed() {
    if (CONFIG.show_contact_cta === false) return false;
    try {
      if (sessionStorage.getItem(STORAGE_CONTACT_CTA_SHOWN_KEY)) return false;
    } catch (e) { /* storage unavailable -- can't dedupe, show it */ }
    return true;
  }

  function appendContactCta(cta) {
    if (!cta || !contactCtaAllowed()) return false;
    // sessionStorage can throw (Safari private browsing, quota exceeded) --
    // an uncaught throw here interrupts whatever response-rendering flow
    // called this, wedging the widget mid-render. Fails open (shows the
    // CTA) rather than silently dropping a real invitation.
    try {
      sessionStorage.setItem(STORAGE_CONTACT_CTA_SHOWN_KEY, '1');
    } catch (e) { /* storage unavailable -- proceed, just can't dedupe */ }

    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai';

    var banner = document.createElement('div');
    banner.className = 'quynt-contact-cta';
    banner.innerHTML =
      '<div class="quynt-contact-cta__text">' + escapeHtml(cta.message) + '</div>' +
      (cta.url
        ? '<a class="quynt-contact-cta__btn" href="' + escapeHtml(safeUrl(cta.url)) + '" target="_blank" rel="noopener noreferrer">' +
            escapeHtml(cta.label) + '</a>'
        : '<button class="quynt-contact-cta__btn" type="button">' + escapeHtml(cta.label || 'Leave your details') + '</button>');

    var btn = banner.querySelector('.quynt-contact-cta__btn');
    btn.addEventListener('click', function () {
      logEvent('contact_channel_clicked', { metadata: { channel: cta.channel || 'link' } });
      if (cta.url) return;
      if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
      maybeOfferLeadCapture(true, cta);
    });

    wrapper.appendChild(banner);
    chatArea.appendChild(wrapper);
    scrollToBottom();
    return true;
  }

  /* ---------------------------------------------------------------
   * 6b. LEADING THE CONVERSATION
   *
   * The agent used to be purely reactive: it answered, then waited. That
   * makes it indistinguishable from every other storefront chatbot, and it
   * puts the whole burden of knowing what to ask on a shopper who by
   * definition does not know the catalog.
   *
   * Three things below change that, in the order a shopper meets them:
   * a time-aware opening that asks the first question itself, choices to
   * click instead of a blank box, and — after each answer — offers in the
   * agent's own voice for what it could do next.
   * --------------------------------------------------------------- */

  /**
   * "Good morning" / "Good afternoon" / "Good evening", from the visitor's
   * own clock.
   *
   * Deliberately NOT the Geolocation API: that throws a browser permission
   * prompt as the shopper's first interaction, which is a terrible opening
   * move and gets denied most of the time anyway. The device clock is
   * already local to them, needs no permission, and is exactly as accurate
   * for this purpose.
   */
  function greetingPrefix() {
    var h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  /**
   * Pool volume calculator, offered when a shopper is clearly being asked to
   * know something they do not know.
   *
   * "How many gallons is your pool?" is the question every sizing guide opens
   * with, and almost nobody can answer it. They CAN answer "how long is it" --
   * so ask for that instead and do the arithmetic ourselves.
   *
   * Deliberately computed in the browser, not by the model: volume is a fixed
   * formula, and a number a shopper is about to spend $900 against should not
   * depend on a language model doing multiplication correctly.
   */
  // Phrases that are unambiguously about a pool's size, regardless of what
  // else is in the sentence.
  var VOLUME_TRIGGER_POOL = /(how many gallons|pool volume|size pump|size heater|size filter)/i;
  // "what size" / "which size" / "how big" are ordinary English in any
  // vertical (clothing, electronics, furniture...) -- only treat them as a
  // pool question when the word "pool" is actually in the message. Without
  // this a shopper on a completely unrelated storefront asking "what size
  // should I get?" would be shown a rectangular/round pool-gallon form.
  var VOLUME_TRIGGER_GENERIC = /(what size|which size|how big)/i;

  function isPoolSizeQuestion(message) {
    if (!message) return false;
    if (VOLUME_TRIGGER_POOL.test(message)) return true;
    return VOLUME_TRIGGER_GENERIC.test(message) && /pool/i.test(message);
  }

  function poolVolume(shape, l, w, d) {
    // US gallons. 7.48 gal per cubic foot; round pools use pi*r^2.
    if (shape === 'round') return Math.PI * Math.pow(l / 2, 2) * d * 7.48;
    return l * w * d * 7.48;
  }

  function appendVolumeCalculator() {
    if (!CONFIG.sizing_calculator) return;   // opt-in; see widget_config DEFAULTS
    if (chatArea.querySelector('.quynt-calc')) return;   // one at a time

    var wrap = document.createElement('div');
    wrap.className = 'quynt-msg quynt-msg-ai';
    var box = document.createElement('div');
    box.className = 'quynt-calc';
    box.innerHTML =
      '<div class="quynt-calc__title">Not sure of your pool size? I can work it out.</div>' +
      '<div class="quynt-calc__shape">' +
        '<button type="button" class="quynt-calc__tab quynt-calc__tab--on" data-shape="rect">Rectangular</button>' +
        '<button type="button" class="quynt-calc__tab" data-shape="round">Round</button>' +
      '</div>' +
      '<div class="quynt-calc__row">' +
        '<label class="quynt-calc__f"><span data-dim="l">Length (ft)</span><input type="number" min="1" inputmode="decimal" data-in="l"></label>' +
        '<label class="quynt-calc__f" data-wrap="w"><span>Width (ft)</span><input type="number" min="1" inputmode="decimal" data-in="w"></label>' +
        '<label class="quynt-calc__f"><span>Avg depth (ft)</span><input type="number" min="1" inputmode="decimal" data-in="d"></label>' +
      '</div>' +
      '<div class="quynt-calc__out" role="status"></div>' +
      '<button type="button" class="quynt-calc__go" disabled>Find what fits</button>';

    wrap.appendChild(box);
    chatArea.appendChild(wrap);
    scrollToBottom();

    var shape = 'rect';
    var out = box.querySelector('.quynt-calc__out');
    var go = box.querySelector('.quynt-calc__go');
    var inputs = { l: box.querySelector('[data-in=l]'), w: box.querySelector('[data-in=w]'), d: box.querySelector('[data-in=d]') };

    function recompute() {
      var l = parseFloat(inputs.l.value), w = parseFloat(inputs.w.value), d = parseFloat(inputs.d.value);
      var needW = shape === 'rect';
      var ok = l > 0 && d > 0 && (!needW || w > 0);
      if (!ok) { out.textContent = ''; go.disabled = true; return; }
      var gal = Math.round(poolVolume(shape, l, w, d) / 100) * 100;
      out.innerHTML = '<b>' + gal.toLocaleString() + ' gallons</b> — I\'ll size from this.';
      go.disabled = false;
      go.dataset.gal = gal;
    }

    [].forEach.call(box.querySelectorAll('.quynt-calc__tab'), function (t) {
      t.addEventListener('click', function () {
        shape = t.dataset.shape;
        [].forEach.call(box.querySelectorAll('.quynt-calc__tab'), function (o) {
          o.classList.toggle('quynt-calc__tab--on', o === t);
        });
        // A round pool has one diameter, not a length and a width.
        box.querySelector('[data-wrap=w]').style.display = shape === 'round' ? 'none' : '';
        box.querySelector('[data-dim=l]').textContent = shape === 'round' ? 'Diameter (ft)' : 'Length (ft)';
        recompute();
      });
    });
    Object.keys(inputs).forEach(function (k) { inputs[k].addEventListener('input', recompute); });

    go.addEventListener('click', function () {
      var gal = go.dataset.gal;
      logEvent('sizing_calculator_used', { metadata: { gallons: gal } });
      wrap.parentNode && wrap.parentNode.removeChild(wrap);
      sendMessage('My pool is about ' + Number(gal).toLocaleString() + ' gallons. What do you recommend?', false);
    });
  }

  /**
   * What the visitor is looking at, read from the page itself.
   *
   * Uses schema.org Product / Open Graph markup, which virtually every
   * storefront platform already emits -- so this works on Shopify, Woo and a
   * hand-rolled site with the merchant wiring up nothing. A merchant who wants
   * to be explicit can set data-hollou-product / data-hollou-price and that
   * wins.
   *
   * Why it matters: a shopper on a product page has already told us what they
   * mean. Making them retype it is the most common way a storefront assistant
   * throws away the intent it was handed.
   */
  function pageContext() {
    function meta(sel, attr) {
      var el = document.querySelector(sel);
      return el ? (el.getAttribute(attr || 'content') || '').trim() : '';
    }
    var explicitName  = meta('[data-hollou-product]', 'data-hollou-product');
    var explicitPrice = meta('[data-hollou-price]', 'data-hollou-price');
    // Many WooCommerce themes (agrico's among them) say "Product" only in
    // JSON-LD, with og:type "article" -- so read that too (D-063).
    var ld = jsonLdProduct();
    var wooTitle = document.body && /(^|\s)single-product(\s|$)/.test(document.body.className || '')
      ? ((document.querySelector('h1.product_title') || {}).textContent || '').trim() : '';

    var name = explicitName
      || (ld && ld.name)
      || wooTitle
      || meta('meta[property="og:title"]')
      || meta('[itemprop="name"]', 'content')
      || (document.querySelector('[itemprop="name"]') || {}).textContent
      || '';
    var price = explicitPrice
      || meta('meta[property="product:price:amount"]')
      || meta('[itemprop="price"]', 'content')
      || (ld && ld.price)
      || '';

    // og:title is also present on non-product pages, so only treat it as a
    // product when the page actually says it is one. Otherwise a homepage
    // would have the agent open with "Questions about Bluewave Pool Supply?".
    var looksProduct = !!explicitName
      || !!ld
      || !!wooTitle
      || meta('meta[property="og:type"]') === 'product'
      || !!document.querySelector('[itemtype*="schema.org/Product"]');

    var ctx = { url: pageUrlForServer(), title: (document.title || '').slice(0, 300) };
    if (looksProduct && name) {
      ctx.product_title = String(name).slice(0, 300);
      if (price) ctx.product_price = String(price).slice(0, 64);
    }
    var cart = cartForServer();
    if (cart) ctx.cart = cart;
    return ctx;
  }

  /**
   * The cart the widget shows (the store's, as last read), for the
   * assistant: titles, quantities and the subtotal, ten lines at most --
   * nothing about the shopper. With it, "what's in my cart?" is answered
   * from the cart (the answer rules allow it only when the cart is in the
   * context) instead of "I can't see your cart from here" beside a header
   * that shows it. Only once the store's cart has been read on this page
   * (cartReadHere), so an empty or stale saved copy is never passed off as
   * the store's; and never for a merchant with no cart.
   */
  var cartReadHere = false;
  function cartForServer() {
    if (CONFIG.show_cart === false) return null;
    // A WooCommerce store keeps its cart cookie while the cart holds
    // anything: without it (and with no line here), the cart is empty.
    var knownEmpty = !loadCart().length && wooCommercePage() && !wooCommerceCartInUse();
    if (!cartReadHere && !knownEmpty) return null;
    var cart = loadCart();
    var lines = cart.slice(0, 10).map(function (it) {
      return { title: String(it.title).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 120), qty: it.qty };
    });
    return {
      lines: lines,
      item_count: getCartCount(),
      subtotal: cart.length ? formatPrice(getCartSubtotal(), cartCurrency(cart)).slice(0, 32) : null
    };
  }

  /**
   * The page's schema.org Product from JSON-LD, as { name, price }, or null.
   * Looks at top-level nodes, arrays and @graph; a Product's price comes
   * from its first offer (Offer or AggregateOffer's lowPrice).
   */
  function jsonLdProduct() {
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < scripts.length && i < 20; i++) {
      var data;
      try { data = JSON.parse(scripts[i].textContent || ''); } catch (e) { continue; }
      var found = findLdProduct(data, 0);
      if (found) return found;
    }
    return null;
  }
  function findLdProduct(node, depth) {
    if (!node || typeof node !== 'object' || depth > 4) return null;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        var hit = findLdProduct(node[i], depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    var type = node['@type'];
    var isProduct = type === 'Product' || (Array.isArray(type) && type.indexOf('Product') >= 0);
    if (isProduct && typeof node.name === 'string' && node.name.trim()) {
      var offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      var price = offer && (offer.price != null ? offer.price : offer.lowPrice);
      return { name: node.name.trim(), price: price != null ? String(price) : '' };
    }
    return node['@graph'] ? findLdProduct(node['@graph'], depth + 1) : null;
  }

  /**
   * Thumbs up / down under an answer (Sparky teardown, lane C): the shopper
   * says whether it helped, and the merchant's console lists the misses
   * (GET /merchants/me/feedback) -- the questions the catalogue or the site
   * did not answer well, in the shopper's words.
   *
   * Two toggle buttons (aria-pressed) in a named group, reachable by Tab.
   * One tap sets or changes the rating; tapping the pressed one again
   * leaves it (there is no "unrate" on the server). The request goes out
   * after the one in flight, so the server's "latest rating wins" is the
   * shopper's latest tap, not whichever request landed last. A rating that
   * did not save goes back to what was saved, and says so.
   *
   * `rating`: the one already saved, for an answer replayed from the server
   * (appendTurns), shown pressed. Release review: a replayed answer had no
   * thumbs at all.
   */
  var ICON_THUMB_UP = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>';
  var ICON_THUMB_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zM17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>';
  function appendFeedback(wrapper, messageId, cid, rating) {
    if (!wrapper || !messageId || !cid) return;
    var group = document.createElement('div');
    group.className = 'quynt-feedback';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Was this answer helpful?');
    var saved = rating === 'up' || rating === 'down' ? rating : null;   // what the server has
    var wanted = saved;    // the shopper's latest tap
    var inFlight = false;
    var buttons = {};
    [['up', 'Helpful', ICON_THUMB_UP], ['down', 'Not helpful', ICON_THUMB_DOWN]].forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quynt-feedback__btn';
      btn.setAttribute('data-rating', b[0]);
      btn.setAttribute('aria-label', b[1]);
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = b[2];
      btn.addEventListener('click', function () {
        if (wanted === b[0]) return;
        wanted = b[0];
        show(wanted);
        send();
      });
      buttons[b[0]] = btn;
      group.appendChild(btn);
    });
    if (saved) buttons[saved].setAttribute('aria-pressed', 'true');
    function show(rating) {
      Object.keys(buttons).forEach(function (k) {
        buttons[k].setAttribute('aria-pressed', k === rating ? 'true' : 'false');
      });
    }
    function send() {
      if (inFlight || wanted === saved) return;
      inFlight = true;
      var rating = wanted;
      fetch(API_BASE + '/api/chat/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ merchant_api_key: MERCHANT_KEY, conversation_id: cid,
                               message_id: messageId, rating: rating }),
        // A shopper who rates and then leaves the page is still counted.
        keepalive: true
      }).then(function (res) {
        if (!res.ok) throw new Error('feedback ' + res.status);
        saved = rating;
        if (wanted === rating) announce('Thanks for the feedback.');
      }).catch(function () {
        if (wanted === rating) {
          wanted = saved;
          show(saved);
          announce('Your rating didn\u2019t save. Please try again.');
        }
      }).then(function () {
        inFlight = false;
        send();
      });
    }
    wrapper.appendChild(group);
  }

  /**
   * Render where an answer came from, as links back to the merchant's own
   * pages. "Catalog-grounded" is the claim the product rests on, and this is
   * the only version of it a shopper can check for themselves.
   *
   * A product source's URL is the card's product_url, so it goes through the
   * same webPageUrl(): '/products/x' links the page the card's View opens
   * (safeUrl turned it into '#', this page), and a source that would only
   * reopen this page, or isn't a web page, is its label with no link.
   */
  function appendSources(sources) {
    if (CONFIG.show_sources === false) return;
    if (!sources || !sources.length) return;
    var wrap = document.createElement('div');
    wrap.className = 'quynt-msg quynt-msg-ai';
    var box = document.createElement('div');
    box.className = 'quynt-src';
    var lead = document.createElement('span');
    lead.className = 'quynt-src__lead';
    lead.textContent = 'From ';
    box.appendChild(lead);
    sources.forEach(function (src, i) {
      var href = webPageUrl(src.url);
      var a = document.createElement(href ? 'a' : 'span');
      a.className = 'quynt-src__item';
      a.textContent = src.label;
      if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      box.appendChild(a);
      if (i < sources.length - 1) {
        var sep = document.createElement('span');
        sep.className = 'quynt-src__sep';
        sep.textContent = '·';
        box.appendChild(sep);
      }
    });
    wrap.appendChild(box);
    chatArea.appendChild(wrap);
    scrollToBottom();
  }

  /** The assistant's display name, or a neutral fallback. */
  function assistantName() {
    return (CONFIG.assistant_name || '').trim();
  }

  /**
   * Header identity: avatar (or monogram), name, role, and an AI badge that
   * cannot be switched off.
   *
   * The badge is the whole reason a merchant can safely put a name -- or their
   * own salesperson's photograph -- on this. It is the difference between
   * personalising an assistant and impersonating a colleague.
   */
  function renderPersona() {
    var host = overlay.querySelector('.quynt-header__brand');
    if (!host) return;
    var name = assistantName();
    if (!name) return;                        // no persona set: leave the brand lockup alone

    host.innerHTML = '';
    var av = document.createElement('span');
    av.className = 'quynt-persona__av';
    if (CONFIG.assistant_avatar_url) {
      var img = document.createElement('img');
      img.src = CONFIG.assistant_avatar_url;
      img.alt = '';                            // decorative; the name is beside it
      img.loading = 'lazy';
      // A broken avatar must degrade to the monogram, never to a torn-image icon.
      img.addEventListener('error', function () {
        av.textContent = name.charAt(0).toUpperCase();
        img.remove();
      });
      av.appendChild(img);
    } else {
      av.textContent = name.charAt(0).toUpperCase();
    }

    var col = document.createElement('span');
    col.className = 'quynt-persona__col';
    var top = document.createElement('span');
    top.className = 'quynt-persona__name';
    // Its own box, not the name row's anonymous text: a flex row's bare text
    // never shrinks below its longest word, so one word longer than the
    // panel ran out of the header.
    var said = document.createElement('span');
    said.className = 'quynt-persona__said';
    said.textContent = name;
    top.appendChild(said);
    var badge = document.createElement('span');
    badge.className = 'quynt-persona__ai';
    badge.textContent = 'AI';
    badge.title = 'You are chatting with an AI assistant, not a person.';
    top.appendChild(badge);
    var sub = document.createElement('span');
    sub.className = 'quynt-persona__role';
    // 'Assistant', not 'AI assistant': the badge before it says AI, and a
    // screen reader read the header as "Priya AI AI assistant".
    sub.textContent = (CONFIG.assistant_role || 'Assistant')
      + (merchantName ? ' · ' + merchantName : '');
    col.appendChild(top); col.appendChild(sub);
    host.appendChild(av); host.appendChild(col);
  }

  /**
   * What the page is, for the invitation and the first greeting: a product
   * page (its product), a search page, a category page (its name, when the
   * page gives a usable one) or anything else. Read from the page the way
   * pageContext() is -- the store's own markup, nothing to set up.
   */
  function pageSubject() {
    if (onProductPage()) {
      var title = displayName(pageContext().product_title || '', 60);
      return { kind: 'product', product: title };
    }
    if (CONFIG.merchant_type === 'service') return { kind: 'other' };
    if (onSearchPage()) return { kind: 'search' };
    var cat = categoryPage();
    if (cat) return { kind: 'category', category: cat.name };
    return { kind: 'other' };
  }

  function bodyClassHas(re) {
    return re.test(' ' + String((document.body && document.body.className) || '') + ' ');
  }

  /** The store's search results: WordPress/WooCommerce (?s=), Shopify and most others (/search). */
  function onSearchPage() {
    if (bodyClassHas(/\s(search|search-results|search-no-results)\s/)) return true;
    return /(^|\/)search(\/|$)/i.test(location.pathname || '');
  }

  /**
   * A category (collection) page, as { name } -- name '' when the page's
   * own heading is not a usable one ("Shop", "All products"). null when
   * this is not a category page.
   */
  function categoryPage() {
    var shopify = false;
    try {
      var sa = window.ShopifyAnalytics;
      shopify = !!(sa && sa.meta && sa.meta.page && sa.meta.page.pageType === 'collection');
    } catch (_) { /* a theme's own global */ }
    var woo = bodyClassHas(/\s(tax-product_cat|tax-product_tag|post-type-archive-product|woocommerce-shop)\s/);
    shopify = shopify || bodyClassHas(/\stemplate-collection\s/)
      || /(^|\/)collections(\/|$)/i.test(location.pathname || '');
    if (!woo && !shopify && !/(^|\/)(product-category|product-tag)(\/|$)/i.test(location.pathname || '')) return null;
    // In this order (one selector list would take whichever comes first on
    // the page -- a theme's site-title h1 in its header).
    var heading = null;
    ['.woocommerce-products-header__title', 'h1.page-title', '.collection-hero__title', 'main h1', 'h1']
      .some(function (sel) { heading = document.querySelector(sel); return !!heading; });
    var og = document.querySelector('meta[property="og:title"]');
    var fromHeading = heading ? heading.textContent : '';
    var fromOg = og ? og.getAttribute('content') : '';
    // A Shopify theme's heading can carry a visually hidden "Collection: "
    // prefix; its og:title is the collection's own title.
    var raw = shopify ? (fromOg || fromHeading) : (fromHeading || fromOg);
    return { name: categoryName(raw) };
  }

  // Headings that name the page type, not a category: "Browsing Shop?".
  // WooCommerce's default category too: products land in "Uncategorized"
  // until the merchant files them.
  var GENERIC_CATEGORY = /^(shop|store|products?|all|all products|all items|all collections|collections?|catalog|catalogue|categories|category|search|search results|results|sale|new|new arrivals|home|browse|archives?|uncategori[sz]ed)$/i;

  function categoryName(raw) {
    // The label a theme's archive title puts before the name
    // ("Category: Roses", "Product tag: Gifts").
    var name = String(raw || '').replace(/^\s*(collection|category|product category|tag|product tag)\s*:\s*/i, '');
    name = displayName(name, 0);
    // Too long to read as one, or one that says nothing: the unnamed line.
    if (!name || Array.from(name).length > 40 || GENERIC_CATEGORY.test(name)) return '';
    if (merchantName && name.toLowerCase() === merchantName.trim().toLowerCase()) return '';
    return name;
  }

  /**
   * A product's or category's name as the shopper would say it: the page's
   * own title without the store's name after it ("Mango Plant – Demo
   * Nursery"), whitespace tidied, and at most `max` characters (0: no
   * limit), cut at a word with an ellipsis. Text only; the caller sets it
   * with textContent.
   */
  function displayName(raw, max) {
    var s = String(raw || '');
    // A name escaped twice on the way ("Rose &amp; Co", "Tea &#8211;
    // Assam" in a WooCommerce JSON-LD) reads as the store wrote it. A
    // textarea parses its content as text: no element is ever made.
    if (/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(s)) {
      var decode = document.createElement('textarea');
      decode.innerHTML = s;
      s = decode.value;
    }
    s = s.replace(/\s+/g, ' ').trim();
    var site = document.querySelector('meta[property="og:site_name"]');
    var stores = [merchantName, site && site.getAttribute('content')]
      .map(function (x) { return String(x || '').trim().toLowerCase(); })
      .filter(Boolean);
    var parts = s.split(/\s+[|\u2013\u2014\u00b7:-]\s+/);
    if (parts.length > 1 && stores.indexOf(parts[parts.length - 1].toLowerCase()) >= 0) {
      s = s.slice(0, s.length - parts[parts.length - 1].length).replace(/\s+[|\u2013\u2014\u00b7:-]\s*$/, '').trim();
    }
    var chars = Array.from(s);
    if (max && chars.length > max) {
      var cut = chars.slice(0, max - 1).join('');
      var space = cut.lastIndexOf(' ');
      if (space > max * 0.6) cut = cut.slice(0, space);
      s = cut.replace(/[\s,;:(\u2013\u2014-]+$/, '') + '\u2026';
    }
    return s;
  }

  /** "the Mango Plant", but "The Ordinary ..." and "A Little Life" as they are, not "the The Ordinary". */
  function theName(name) {
    return /^(the|a|an)\s/i.test(name) ? name : 'the ' + name;
  }

  /**
   * A name closed with `mark`, unless it closes itself: not "Why Not??",
   * "Browsing Clearance!?" or "welcome to Yum!!". A question still follows
   * "Rose & Co." or a name cut short with an ellipsis.
   */
  function endWith(s, mark) {
    return (mark === '?' ? /[?!]$/ : /[.!?\u2026]$/).test(s) ? s : s + mark;
  }

  /**
   * What the proactive nudge says: an invitation, the way someone in the
   * shop would put it (team feedback, September 2026) -- a greeting, and one
   * question about what the shopper is looking at:
   *
   *   product    Good evening! Any questions about the Mango Plant?
   *   category   Good evening! Browsing Fruit plants? Tell me what you need
   *              and I'll help you pick.
   *   search     Good evening! Not finding it? Tell me what you need and
   *              I'll help.
   *   elsewhere  Good evening, welcome to Demo Nursery! Looking for
   *              anything in particular?
   *
   * Never a sentence about the tool ("I'm an AI chatbot", "I know the
   * catalog", "I'll be down here"): the panel says plainly that it is an AI
   * assistant (see the header's disclosure), so the invitation need not.
   * Deterministic -- the page's own markup and the config's store name and
   * type, never a model. The greeting is said once a visit (`greet`); a
   * later invitation is just the question. A shopper with a conversation
   * from an earlier visit is welcomed back, not met again. A phone gets the
   * short form: it sits over the store (D-062), and on a product page it
   * is only the question, "Questions about the Mango Plant?", with no
   * greeting (invitationGreets).
   *
   * Composed here rather than stored in CONFIG because CONFIG is evaluated
   * once when the script loads: a tab left open from afternoon into evening
   * would otherwise greet with a stale time of day.
   */
  function proactiveText(greet, topic, nameMax) {
    if (CONFIG.proactive_text) return CONFIG.proactive_text;   // explicit override wins

    topic = topic || invitationTopic();
    var ask = invitationQuestion(topic, nameMax);
    if (!greet) return ask;

    var phone = isPhoneNudge();
    var who = assistantName();
    var store = (merchantName || '').trim();
    var hello = greetingPrefix();
    // Met before: welcomed back, not introduced again.
    if (readThread()) return hello + ', welcome back! ' + ask;
    if (who) return hello + '! I\u2019m ' + who + '. ' + ask;
    // In the store's voice where the page has no subject of its own; a
    // phone keeps to one short line.
    if (!phone && topic.kind === 'other' && store) return hello + ', welcome to ' + endWith(store, '!') + ' ' + ask;
    return hello + '! ' + ask;
  }

  // A product's name on a phone's invitation, at most: fitPhoneNudge cuts
  // it further to keep the question to two lines as drawn.
  var PHONE_NAME_MAX = 28;

  /**
   * Whether an invitation about `topic` may carry the visit's greeting. Not
   * a product's on a phone: there it sits over the product's own title,
   * price and buy button, and the greeting with a store's full product
   * title made it three to five lines (review; the overlap audit's OV-10).
   * The chat's first line greets them instead (showNudge).
   */
  function invitationGreets(topic) {
    return !(topic && topic.kind === 'product' && isPhoneNudge());
  }

  /**
   * A phone's invitation, `el`, fitted to the bubble as drawn: a product's
   * question in two lines, its name cut a few characters at a time; a
   * category's line in three, or without the category's name. A count of
   * characters cannot tell "MIYAZAKI MANGO PLANT" from "Miyazaki Mango
   * Plant", nor a 320px screen from a 390px one: 28 characters made three
   * lines of either on a 360px screen.
   */
  function fitPhoneNudge(el, greet, topic) {
    if (!isPhoneNudge() || CONFIG.proactive_text || !topic) return;
    var lh = parseFloat(getComputedStyle(el).lineHeight);
    if (!(lh > 0)) return;
    var over = function (lines) { return el.offsetHeight > lh * lines + 1; };
    if (topic.kind === 'product' && topic.product) {
      for (var max = PHONE_NAME_MAX - 4; max >= 12 && over(2); max -= 4) {
        el.textContent = proactiveText(greet, topic, max);
      }
    } else if (topic.kind === 'category' && topic.category && over(3)) {
      el.textContent = proactiveText(greet, { kind: 'category', category: '' });
    }
  }

  /**
   * What the invitation asks about: the page's subject (pageSubject), or
   * 'returning' -- on a page with no subject of its own -- for a shopper
   * with a conversation from an earlier visit. showNudge() keeps the one it
   * asked, so the chat carries on from that question (openingMessage), not
   * from the page read again.
   */
  function invitationTopic() {
    var page = pageSubject();
    // visitAnswered() is false here (requestNudge), so a pointer is from an earlier visit.
    if (page.kind === 'other' && readThread()) return { kind: 'returning' };
    return page;
  }

  /**
   * The invitation's question, without its greeting (see proactiveText). A
   * phone's names its product in at most `nameMax` characters (default
   * PHONE_NAME_MAX).
   */
  function invitationQuestion(topic, nameMax) {
    var phone = isPhoneNudge();
    var page = topic || invitationTopic();
    var service = CONFIG.merchant_type === 'service';

    var ask;
    if (page.kind === 'product') {
      // A phone's is at most two lines: the name cut to PHONE_NAME_MAX, or
      // shorter (fitPhoneNudge). pageSubject cuts it at 60 for the desktop
      // line and the chat.
      var product = phone ? displayName(page.product, nameMax || PHONE_NAME_MAX) : page.product;
      ask = (phone ? 'Questions about ' : 'Any questions about ')
        + (product ? endWith(theName(product), '?') : 'this one?');
    } else if (page.kind === 'search') {
      // Not "Searching for something specific?": the results page shows they are.
      ask = phone ? 'Need a hand finding it?'
        : 'Not finding it? Tell me what you need and I\u2019ll help.';
    } else if (page.kind === 'category') {
      if (page.category) {
        ask = 'Browsing ' + endWith(page.category, '?') + ' ' + (phone ? 'I can help you pick.'
          : 'Tell me what you need and I\u2019ll help you pick.');
      } else {
        ask = phone ? 'Need a hand choosing?'
          : 'Not sure which one to pick? Tell me what you need and I\u2019ll narrow it down.';
      }
    } else if (page.kind === 'returning') {
      ask = phone ? 'Need a hand today?'
        : service ? 'Anything I can help with today?' : 'Anything I can help you find today?';
    } else if (service) {
      ask = 'Have a question? Happy to help.';
    } else if (CONFIG.merchant_type === 'hybrid') {
      ask = 'Looking for something, or have a question?';
    } else {
      ask = 'Looking for anything in particular?';
    }
    return ask;
  }

  /**
   * The opener. Asks a question rather than announcing itself — "I'm your
   * AI assistant, ask me anything" describes the tool; "what are you
   * working on?" starts the conversation.
   *
   * Right after the invitation on this page it carries on from the question
   * the invitation asked (nudgeTopic) instead of greeting again
   * (greetAfterNudge): "Sure! What would you like to know about the Mango
   * Plant?" when the shopper tapped it, just the question when the chat was
   * opened another way with the invitation still on screen. One dismissed
   * or gone from view is not carried on from: the full greeting.
   */
  function openingMessage() {
    if (CONFIG.greeting) return CONFIG.greeting;   // explicit merchant override wins

    var who = assistantName();
    var lead = greetingPrefix() + (who ? ", I'm " + who + "." : "");
    var aboutProduct = function (name) {
      return 'What would you like to know about ' + (name ? endWith(theName(name), '?') : 'this product?');
    };

    // merchantName arrives from /widget-config; the lookup covers the
    // first paint before that request lands (null -> 'service' below).
    var store = (merchantName || '').trim();
    var CLOSING_QUESTIONS = {
      service: 'How can I help you today?',
      retail: 'What are you shopping for today?',
      hybrid: 'What can I help you find or do today?'
    };
    var closingQuestion = CLOSING_QUESTIONS[CONFIG.merchant_type] || CLOSING_QUESTIONS.service;

    var asked = greetAfterNudge ? nudgeTopic : null;
    if (asked) {
      // The invitation's own subject: a category it named, a product; a
      // search or anything else asked what they are after, which the
      // closing question asks again in its words.
      var next = asked.kind === 'product' ? aboutProduct(asked.product)
        : asked.kind === 'category' && asked.category ? 'What are you looking for in ' + endWith(asked.category, '?')
        : asked.kind === 'search' ? 'What are you looking for?'
        : closingQuestion;
      return (greetAfterNudge === 'accepted' ? 'Sure! ' : '') + next;
    }

    // A visitor who navigated straight to a product page already knows what
    // they are looking at. Opening with "what are you shopping for?" there
    // makes them repeat themselves, which reads as not paying attention --
    // so ask about the thing in front of them instead. The same test as the
    // product-page chips (onProductPage): review found a /products/ page
    // with no product markup got the product chips under a generic
    // greeting, and an og:type product page the reverse.
    if (onProductPage()) {
      // "Good evening. What would you like..." -- the full stop was missing
      // when no assistant name is set (D-135).
      return (who ? lead : greetingPrefix() + '.') + ' ' + aboutProduct(displayName(pageContext().product_title || '', 60));
    }

    return (who ? lead : greetingPrefix() + (store ? ' — welcome to ' + endWith(store, '.') : '.')) +
      ' ' + closingQuestion;
  }

  /**
   * First-turn choices. Intents, not questions: a shopper who does not know
   * the catalog cannot phrase a good question yet, but they do know which
   * of these describes them. Each maps to a message we send on their behalf.
   *
   * Split by merchant_type because "Compare options" and "Delivery & returns"
   * only make sense where there is a catalog to compare and ship from -- a
   * service business with no products would have these read as generic,
   * catalog-flavoured filler rather than something they can actually click.
   */
  var OPENING_CHOICES_RETAIL = [
    { label: 'Help me choose', send: 'Help me choose the right product for my needs.' },
    { label: 'Compare options', send: 'Can you compare a couple of options for me?' },
    { label: 'Delivery & returns', send: 'What are your delivery times and returns policy?' },
    { label: 'Just browsing', send: "I'm just browsing — what do you recommend?" }
  ];
  var OPENING_CHOICES_SERVICE = [
    { label: 'What do you offer', send: 'What services do you offer?' },
    { label: 'Pricing', send: 'Can you help me understand pricing, or get a quote?' },
    { label: 'Talk to the team', send: 'I would like to talk to someone from the team.' },
    { label: 'Just exploring', send: "I'm just exploring — what should I know about you?" }
  ];
  // Hybrid: a blend, not a third independent set -- "Help me choose" only
  // makes sense with a catalog (retail), "What do you offer" only makes
  // sense when there's more than the catalog to ask about (service).
  var OPENING_CHOICES_HYBRID = [
    { label: 'Help me choose', send: 'Help me choose the right product for my needs.' },
    { label: 'What do you offer', send: 'What products and services do you offer?' },
    { label: 'Pricing', send: 'Can you help me understand pricing, or get a quote?' },
    { label: 'Just exploring', send: "I'm just exploring — what should I know about you?" }
  ];
  // On a product page the shopper's job is about THIS product (Sparky
  // teardown, lane C): generic "Help me choose" there makes them explain
  // what is already on their screen. Each chip sends its own text; the
  // server already has the page (page_context).
  var OPENING_CHOICES_PRODUCT = [
    { label: 'Is this right for me?', send: 'Is this right for me?' },
    { label: 'Compare with similar', send: 'Compare with similar' },
    { label: 'Delivery and returns', send: 'Delivery and returns' }
  ];
  function openingChoicesFor() {
    var productPage = onProductPage();
    // The merchant's own chips win (widget_config, validated server-side;
    // re-checked here because a cached or hand-set config is not).
    var own = textList(productPage ? CONFIG.product_page_chips : CONFIG.starter_chips, 5, 40);
    if (own) return own.map(function (t) { return { label: t, send: t }; });
    if (productPage) return OPENING_CHOICES_PRODUCT;
    if (CONFIG.merchant_type === 'service') return OPENING_CHOICES_SERVICE;
    if (CONFIG.merchant_type === 'hybrid') return OPENING_CHOICES_HYBRID;
    return OPENING_CHOICES_RETAIL;
  }

  /** `value` as a list of 1..most trimmed strings of 1..longest chars, or null. */
  function textList(value, most, longest) {
    if (!Array.isArray(value) || !value.length || value.length > most) return null;
    var out = [];
    for (var i = 0; i < value.length; i++) {
      var t = typeof value[i] === 'string' ? value[i].trim() : '';
      if (!t || t.length > longest) return null;
      out.push(t);
    }
    return out;
  }

  /**
   * The shopper is on one product's page: the opening greeting and chips
   * ask about "this" product there (and the panel is a compact card on a
   * desktop). One test for all of them -- isProductPage() -- and never for
   * a services business, which has no product pages to ask about.
   */
  function onProductPage() {
    try {
      return CONFIG.merchant_type !== 'service' && isProductPage();
    } catch (e) {
      return false;
    }
  }

  /**
   * What the waiting indicator says, in turn (sendMessage). Each line has to
   * be TRUE of what is happening: a services business has no catalogue or
   * stock to check, so it gets its own lines. A merchant's own
   * progress_lines win.
   */
  function progressLines() {
    var own = textList(CONFIG.progress_lines, 4, 50);
    if (own) return own;
    if (CONFIG.merchant_type === 'service' || CONFIG.show_products === false) {
      return ['Looking through our site\u2026', 'Finding the right details\u2026',
              'Putting your answer together\u2026'];
    }
    return ['Looking through the catalogue\u2026', 'Checking what\u2019s in stock\u2026',
            'Putting your picks together\u2026'];
  }

  /**
   * What the agent offers to do next, chosen from what actually just
   * happened rather than asked of the LLM.
   *
   * Deterministic on purpose. These are promises — "I can compare these two"
   * has to be true, and an LLM inventing an offer it cannot honour is worse
   * than no offer at all. Driving them off the payload means the offer and
   * the capability can never drift apart, and it costs no extra latency.
   */
  function agentOffersFor(data) {
    var products = (data && data.products) || [];
    // A services business gets service offers whatever came back: "Delivery
    // time" and "Cheaper option?" read as a shop's chips on a clinic's or
    // an agency's site (D-129).
    if (CONFIG.merchant_type === 'service') products = [];
    if (products.length >= 2) {
      return {
        lead: 'I can compare these for you —',
        chips: [
          { label: 'Compare the top two', send: 'Compare the first two options for me.' },
          { label: 'Cheaper option?', send: 'Is there a cheaper option that still does the job?' },
          { label: 'Which suits me?', send: 'Which of these would suit me best?' }
        ]
      };
    }
    if (products.length === 1) {
      return {
        lead: 'Want me to —',
        chips: [
          { label: 'Show alternatives', send: 'Show me some alternatives to this.' },
          { label: 'Tell me more', send: 'Tell me more about this one.' },
          { label: 'Delivery time', send: 'How soon can this be delivered?' }
        ]
      };
    }
    // Nothing matched. Offering product actions here would be pretending --
    // and for a service merchant there is no catalog to fall back to at all.
    if (CONFIG.merchant_type === 'service') {
      return {
        lead: 'I can try —',
        chips: [
          { label: 'Tell me more', send: 'Can you tell me more about what you do?' },
          { label: 'Talk to the team', send: 'Can someone from the team follow up with me?', team: true }
        ]
      };
    }
    // Hybrid: no product matched this time, but there IS a catalog, so
    // "something similar" (retail) still makes sense -- paired with the
    // team offer rather than assuming a product-only follow-up.
    if (CONFIG.merchant_type === 'hybrid') {
      return {
        lead: 'I can try —',
        chips: [
          { label: 'Something similar', send: 'What do you have that is closest to this?' },
          { label: 'Talk to the team', send: 'Can someone from the team follow up with me?', team: true }
        ]
      };
    }
    return {
      lead: 'I can try —',
      chips: [
        { label: 'Something similar', send: 'What do you have that is closest to this?' },
        { label: 'Ask the team', send: 'Can someone from the team help me with this?', team: true }
      ]
    };
  }

  /**
   * Render an agent offer as a row of actions the shopper can accept.
   * Replaced on each turn so stale offers never accumulate.
   *
   * `handedOff`: the turn already shows the banner or the lead form, so the
   * team chip is dropped -- one way to reach the team per turn.
   *
   * A lead-mode turn (data.lead_mode) keeps only the team chip: "Compare the
   * top two" or "Cheaper option?" would get the same no-AI reply back.
   */
  function renderAgentOffer(data, handedOff) {
    if (CONFIG.agent_offers === false) return;
    var old = chatArea.querySelector('.quynt-offer');
    if (old && old.parentNode) old.parentNode.removeChild(old);

    var offer = agentOffersFor(data);
    if (data && data.lead_mode) {
      offer.chips = offer.chips.filter(function (c) { return c.team; });
    }
    if (handedOff) {
      offer.chips = offer.chips.filter(function (c) { return !c.team; });
    }
    if (!offer.chips.length) return;
    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai quynt-offer';

    var box = document.createElement('div');
    box.className = 'quynt-offer__box';

    var lead = document.createElement('div');
    lead.className = 'quynt-offer__lead';
    lead.textContent = offer.lead;
    box.appendChild(lead);

    var row = document.createElement('div');
    row.className = 'quynt-offer__row';
    offer.chips.forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'quynt-offer__chip';
      b.textContent = c.label;
      b.addEventListener('click', function () {
        logEvent('agent_offer_accepted', { metadata: { label: c.label } });
        sendMessage(c.send, false);
      });
      row.appendChild(b);
    });
    box.appendChild(row);
    wrapper.appendChild(box);
    chatArea.appendChild(wrapper);
    scrollToBottom();
  }

  // Contact-intent: did the visitor ask how to reach a human? Drives an early,
  // channel-first lead hand-off (see finalize / maybeOfferLeadCapture).
  // A bare 'contact' marker used to match "contact lens", "contact paper",
  // or any other unrelated product mention -- every entry here is a phrase
  // that means asking to REACH the merchant, not just using the word.
  // The backend decides this (contact_cta.reason 'asked', lead_signals.py),
  // and its reading is the finer one; this list is only the fallback for a
  // turn where it sent no contact_cta at all (see planHandoff). "talk to"
  // and "speak to" count only with a person after them ("Does the speaker
  // talk to Alexa?" is not an ask), and "email address" is gone ("Do I need
  // an email address to place an order?" opened the form).
  var _CONTACT_MARKERS = [
    'contact you', 'contact us', 'contact info', 'contact details',
    'your contact', 'how do i contact', 'how can i contact',
    'reach you', 'reach out to', 'get in touch', 'connect with your', 'connect me with',
    'call you', 'your number', 'phone number',
    'whatsapp', 'email you', 'sales team', 'book a demo', 'schedule a demo',
    'request a demo', 'get a quote', 'site visit', 'come and visit',
    'book a call', 'book a consultation', 'book a meeting', 'schedule a call',
    'schedule a meeting', 'call me', 'call back', 'callback', 'consultation',
    'your email'
  ];
  // "Talk to human", "Speak to agent", "connect to agent": the person noun
  // without an article counts too (round-4 review), as do the Kannada and
  // Hindi call-back asks the backend reads (lead_signals._INDIC_ASK).
  var _TALK_TO_PERSON = /\b(?:talk|speak|chat|connect)\s+(?:to|with)\s+(?:someone|somebody|anyone|a\s+(?:real\s+|live\s+)?(?:person|human|rep|representative|agent|manager)|an?\s+(?:expert|agent|specialist|advisor|human)|(?:your|the)\s+(?:team|sales|staff|manager|owner|experts?|support)|sales|support|(?:real\s+|live\s+)?(?:human|agent|person|representative|executive|operator)s?)\b|^\W*(?:(?:real|live)\s+)?(?:human|agent)(?:\s+please)?\W*$/i;
  var _INDIC_CALL_ASK = /\bcall\s+(?:maadi|madi|maadu|maadbeku|madbeku)\b|ಕರೆ\s*ಮಾಡಿ|ಮಾತನಾಡಬೇಕು|(?:कॉल|काल)\s*बैक|मुझे\s*कॉल\s*(?:करें|कीजिए|करो)/i;
  // Round-5 review: the asks the backend reads (lead_signals._BULK,
  // _INDIC_ASK, the person-reaching-me rule) are markers too -- bulk supply,
  // "call me about my order" in Hinglish, Hindi, Tamil and Kannada, "how
  // soon can your team reach me", any role after aapke/kisi.
  var _MORE_ASKS = new RegExp([
    '\\bbulk\\s+(?:order|orders|pricing|rates?|discounts?|quote|supply|purchase|deal)\\b',
    '\\bsupply\\b[^.?!]*\\bin\\s+bulk\\b', '\\bdiscounts?\\b[^.?!]*\\bin\\s+bulk\\b',
    '\\bin\\s+bulk\\b[\\s\\S]{0,80}?\\b\\d+\\s*(?:kg|kgs|tons?|tonnes?|bags|units|pcs|pieces)\\b',
    '\\b(?:you|your\\s+(?:\\w+\\s+)?team|someone|somebody|anyone|the\\s+team|sales)\\s+(?:please\\s+)?reach\\s+(?:me|us)\\b',
    '\\b(?:call|phone|fone)\\s+(?:back\\s+)?(?:karo|kijiye|kijie|karein|karen|kariye|kar\\s+do|kardo)\\b',
    '\\b(?:aapke|aapki|aapka|apke|apki|kisi)\\s+(?:[\\w-]+\\s+){1,2}?se\\s+baat\\s+(?:karni|karna|karw|karv|kara|kar\\s+sakt|ho\\s+sakt)',
    '(?:कॉल|फोन|फ़ोन)\\s*(?:करें|कीजिए|कीजिये|करो|करिए)', '(?:किसी|आपके|आपकी|आपका)\\s+\\S+(?:\\s+\\S+)?\\s*से\\s*बात\\s*(?:करनी|करना|करवा|करा|कर\\s*सक|हो\\s*सक)',
    '(?:கால்|போன்)\\s*பண்ணுங்க', 'பேசணும்',
    '\\b(?:need|want|require|chahiye)\\s+(?:about\\s+|around\\s+|at\\s+least\\s+)?(?:(?:[5-9]\\d|\\d{3,})\\s*(?:kg|kgs|kilos?)|\\d+\\s*(?:tons?|tonnes?|quintals?))\\b'
  ].join('|'), 'i');
  // ...and the store questions the backend does not read as asks are not
  // markers either: directions ("How do I reach your store?"), a WhatsApp
  // notification ("WhatsApp pe message aayega?"), the courier's call at
  // delivery ("Delivery mundhe call maadi", "Delivery ke time call karo"),
  // and a device that connects or talks to people. Removed before the markers
  // are read.
  var _NOT_AN_ASK = new RegExp([
    '\\breach\\s+(?:your|the)\\s+(?:shop|store|nursery|farm|outlet|showroom|warehouse)\\b',
    '\\breach\\s+(?:your|the)\\s+office\\s+(?:from|by|via|using|through|near)\\b',
    '\\bwhats?app\\s+(?:pe|par|pr|me|mein)\\s+(?:[\\w-]+\\s+){0,2}?(?:aayega|aayegi|aata|aati|aate|milega|milegi|bhejoge|bhejenge|bhejte)\\b',
    '\\b(?:delivery|courier|parcel|dispatch|shipment|order)\\w*\\s+(?:ke\\s+(?:time|waqt|samay|pehle|baad)|se\\s+pehle|hone\\s+(?:se\\s+pehle|ke\\s+baad|par|pe)|pe|par|time|ge\\s+(?:munche|mundhe)|munche|mundhe|ku\\s+munnadi|munnadi)\\b[^.?!]*',
    '\\b(?:delivery|courier|parcel|order)\\w*(?:\\s+\\S+){0,4}?\\s+(?:call|phone)\\s+(?:kar(?:ega|egi|enge|oge|ta|ti|te)\\b|kar\\s+(?:dena|denge|dega|degi)\\b|maad(?:thira|tira|thare|tare|thane|tane)\\w*|pannuv\\w*)',
    '(?:डिलीवरी|डिलिवरी|कूरियर|पार्सल|ऑर्डर)\\S*(?:\\s+\\S+){0,4}?\\s*(?:कॉल|फोन|फ़ोन)\\s*(?:करेगा|करेगी|करेंगे|करते|करता|करती)',
    '\\b(?:does|do|can|will|would|could|is|are)\\s+(?:this|the|that|these|those|it|your)\\s+(?:[\\w-]+\\s+){0,3}?(?:connect|talk|speak|chat|link)\\s+(?:to|with)\\s+(?:an?\\s+|other\\s+)?(?:person|persons|human|humans|people|someone|somebody|anyone)\\b'
  ].join('|'), 'gi');
  function contactIntent(text) {
    var t = (text || '').toLowerCase().replace(_NOT_AN_ASK, ' ');
    if (_TALK_TO_PERSON.test(t) || _INDIC_CALL_ASK.test(t) || _MORE_ASKS.test(t)) return true;
    for (var i = 0; i < _CONTACT_MARKERS.length; i++) {
      if (t.indexOf(_CONTACT_MARKERS[i]) > -1) return true;
    }
    return false;
  }

  /**
   * This turn's ONE hand-off (live stores stacked the banner, the lead form
   * and an "Ask the team" chip under one answer):
   *  - asked for a person / typed their details (contact_cta.reason 'asked' /
   *    'details'): the form, pre-filled, every time they ask;
   *  - no contact_cta at all, but the message reads as an ask to our own
   *    markers (contactIntent): the form, once per session. The backend's
   *    reason is trusted whenever it sent one: the markers reopened the form
   *    on every turn (1,1,1 after three "No thanks") and on ordinary
   *    questions the backend had read correctly;
   *  - lead mode (pooled cell: the store's AI is off, or a cap or budget is
   *    reached): the answer says "leave your details", so the form, on every
   *    such turn, with no wait for the turn count -- unless lead capture is
   *    off or they already sent one this session;
   *  - the form is due anyway: the form, titled with the backend's question --
   *    it carries the banner's channels AND takes their details;
   *  - otherwise the backend's offer: the banner.
   */
  function planHandoff(doneData) {
    var cta = (doneData && doneData.contact_cta) || null;
    var asked = !!(cta && (cta.reason === 'asked' || cta.reason === 'details' || cta.prefill));
    if (asked && leadFormAllowed(true)) return { form: true, force: true, cta: cta };
    if (doneData && doneData.lead_mode && !leadSentThisSession() && leadFormAllowed(true)) {
      return { form: true, force: true, cta: cta };
    }
    // Lead-and-call: a shopper who is choosing (the backend's 'intent') gets
    // the phone-first form once per session, without waiting for the turn
    // count; after that, the banner.
    if (leadCallMode() && cta && cta.reason === 'intent' && leadFormAllowed('marker')) {
      return { form: true, force: 'marker', cta: cta };
    }
    if (!cta && contactIntent(lastUserMessage || '') && leadFormAllowed('marker')) {
      return { form: true, force: 'marker', cta: null };
    }
    if (leadFormAllowed(false)) return { form: true, force: false, cta: cta };
    if (cta) return { banner: true, cta: cta };
    return {};
  }

  var _WHATSAPP_ICON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' +
    '<path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>' +
    '<path d="M12.03 2C6.505 2 2 6.477 2 12c0 1.75.457 3.463 1.324 4.976L2 22l5.146-1.317A9.965 9.965 0 0012.03 22C17.557 22 22 17.523 22 12S17.557 2 12.03 2zm5.914 15.848a8.269 8.269 0 01-4.1 1.104 8.35 8.35 0 01-4.263-1.163l-.306-.181-3.056.782.816-2.98-.199-.306A8.263 8.263 0 013.75 12c0-4.582 3.742-8.313 8.35-8.313 4.6 0 8.336 3.73 8.336 8.313 0 4.582-3.737 8.313-8.336 8.313z"/>' +
    '</svg>';
  var _PHONE_ICON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' +
    '<path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.02-.24 11.36 11.36 0 003.56.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.49a1 1 0 011 1 11.36 11.36 0 00.57 3.56 1 1 0 01-.25 1.02z"/>' +
    '</svg>';

  // Digits + a leading '+' only -- both wa.me and tel: URIs take a plain
  // international number, and widget_config.py documents whatsapp_number/
  // phone_number as digits-only already; this just tolerates a merchant
  // who pasted one in with spaces, dashes or parens anyway.
  function _digitsOnly(str) {
    return (str || '').replace(/[^\d+]/g, '');
  }

  // Basic, deliberately permissive shape checks for the lead form's single
  // "email or phone" field -- not full RFC validation, just enough to catch
  // an obvious typo before it reaches the team as an unreachable contact.
  // The lengths are the server's own caps (LeadCaptureRequest in
  // schemas.py; test_widget_lead_send.py holds them equal): a phone line
  // over 64 characters or an email over 255 passed here, the server said
  // 422, and the shopper got "That didn't send" on every retry.
  var _LEAD_NAME_MAX = 255;
  var _LEAD_EMAIL_MAX = 255;
  var _LEAD_PHONE_MAX = 64;
  function _validEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }
  // Digits and the punctuation numbers are written with, after an optional
  // "+": "98765abcde43210" has 10 digits but is not a number anyone can
  // dial. capture_lead's _LEAD_PHONE_SHAPE is this same pattern.
  function _validPhone(v) {
    if (!/^\+?[0-9\s().-]+$/.test(v)) return false;
    var digits = _digitsOnly(v).replace(/^\+/, '');
    return digits.length >= 7 && digits.length <= 15;
  }

  // "Dynamic" per the ask: not a fixed string, but built from what THIS
  // visitor was actually doing -- the merchant's name (so the team knows
  // which storefront) and, when available, the question they just asked
  // (so the team opens the chat already knowing why). Falls back to a
  // plain intro when there's no question yet (e.g. clicked before sending
  // any message).
  function _buildWhatsappMessage() {
    var who = merchantName ? ('your ' + merchantName + ' AI assistant') : 'your AI assistant';
    if (lastUserMessage) {
      return 'Hi! I was chatting with ' + who + ' about "' + lastUserMessage + '" and would like to talk to your team.';
    }
    return 'Hi! I was chatting with ' + who + ' and would like to talk to your team.';
  }

  // A configured number as '+<country code><number>', or null. '919876543210',
  // '+91 98765 43210' and '0091 ...' are the same; a lone leading 0 is a
  // national number, so no country is invented -- nor for a bare number of
  // 10 digits or fewer: '9480740038' is an Indian mobile without its 91, and
  // tel:+9480740038 is no number. Those are dialled as stored. Same rule as
  // chat.py's _international_number.
  function _intlNumber(str) {
    var s = _digitsOnly(str);
    var digits;
    if (s.charAt(0) === '+') digits = s.slice(1);
    else if (s.slice(0, 2) === '00') digits = s.slice(2);
    else if (s.charAt(0) === '0') return null;
    else {
      digits = s;
      // An Indian toll-free number (1800/1860 ...) is national too:
      // '18004253800' is not +1 800 425 3800 (round-4 review).
      if (digits.length <= 10 || /^1(?:800|860)/.test(digits)) return null;
    }
    digits = digits.replace(/\+/g, '');
    return digits.length >= 7 && digits.length <= 15 ? '+' + digits : null;
  }

  // null for a number without its country code: wa.me reads every number as
  // international, so wa.me/7084957433 is Russia, not the merchant (round-4
  // review). The WhatsApp block is left out then, as the backend's
  // _whatsapp_url does.
  function _buildWhatsappUrl() {
    var intl = _intlNumber(CONFIG.whatsapp_number);
    if (!intl) return null;
    return 'https://wa.me/' + intl.slice(1) + '?text=' + encodeURIComponent(_buildWhatsappMessage());
  }

  // tel:919480740038 (as stored) dials a local number; tel:+91... reaches them.
  function _buildTelUrl() {
    return 'tel:' + (_intlNumber(CONFIG.phone_number) || _digitsOnly(CONFIG.phone_number));
  }

  // --- Lead-and-call mode (sales_mode 'lead_and_call') ----------------------
  // Bangalore Agrico, September 2026: live plants sell after a call or a
  // WhatsApp chat (size, age, live photos). With the assistant answering and
  // the phone out of sight, calls dropped; Agrico took the widget off and
  // the calls came back. In this mode the team is one tap away everywhere:
  // on every card, in a bar above the message box, and in a phone-first
  // lead form. Online checkout stays exactly as it is.
  function leadCallMode() {
    return CONFIG.sales_mode === 'lead_and_call';
  }

  // Is this lead-and-call button on for the store (lead_call_buttons)?
  // Off unless listed: a store switches on what it offers.
  function leadButtonOn(name) {
    var chosen = CONFIG.lead_call_buttons;
    return Array.isArray(chosen) && chosen.indexOf(name) >= 0;
  }

  // A wa.me link with this text, or null without a usable WhatsApp number.
  function _waLink(textMsg) {
    var intl = _intlNumber(CONFIG.whatsapp_number);
    return intl ? 'https://wa.me/' + intl.slice(1) + '?text=' + encodeURIComponent(textMsg) : null;
  }

  // Ask the team about one product: its name and page, so they reply with
  // its live photos and details.
  function _productWhatsappText(p) {
    var name = String(p.title || p.name || 'this product').slice(0, 120);
    var page = webPageUrl(p.url || p.product_url || '');
    return 'Hi! I\'m interested in ' + name + (page ? ' (' + page + ')' : '') +
      (leadButtonOn('photos') ? '. Can you share live photos, the details and the price?'
        : '. Can you share the details and the price?');
  }

  // WhatsApp and Call are greyed out while the store's month is used up or
  // its plan isn't active (CONFIG.contact_paused). Shown, never tappable.
  function contactPaused() {
    return !!(CONFIG.contact_paused && typeof CONFIG.contact_paused === 'object');
  }
  var _PAUSED_NOTE = 'Not available right now';

  // The card's "Ask on WhatsApp" (or "Call about this") line: '' outside the
  // mode, without a number, or while the buttons are paused.
  function cardTalkHtml(p, titleId) {
    if (!leadCallMode() || contactPaused()) return '';
    var wa = CONFIG.whatsapp_number && leadButtonOn('whatsapp') ? _waLink(_productWhatsappText(p)) : null;
    if (wa) {
      return '<a class="quynt-product-card__talk" href="' + escapeHtml(safeUrl(wa)) + '" target="_blank" rel="noopener noreferrer" ' +
        'data-channel="whatsapp" aria-describedby="' + titleId + '">' + _WHATSAPP_ICON_SVG +
        '<span>' + (leadButtonOn('photos') ? 'Live photos on WhatsApp' : 'Ask on WhatsApp') + '</span></a>';
    }
    if (CONFIG.phone_number && leadButtonOn('call')) {
      return '<a class="quynt-product-card__talk quynt-product-card__talk--phone" href="' + escapeHtml(safeUrl(_buildTelUrl())) + '" ' +
        'data-channel="phone" aria-describedby="' + titleId + '">' + _PHONE_ICON_SVG + '<span>Call about this</span></a>';
    }
    return '';
  }

  var _LIST_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>';
  var _PHOTO_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3.2"/><path d="M8 5l1.5-2h5L16 5"/></svg>';

  // The bar above the message box: WhatsApp, Call, Price list, Live photos.
  // Price list and Live photos are the merchant's links when set; otherwise
  // a WhatsApp message asking for them (how Agrico shares both today), and
  // left out without a WhatsApp number. Each one shows only if the store has
  // it on (lead_call_buttons).
  function renderCallBar() {
    var bar = overlay && overlay.querySelector('.quynt-callbar');
    if (!bar) return;
    var wa = leadCallMode() && CONFIG.whatsapp_number && _intlNumber(CONFIG.whatsapp_number);
    var buttons = [];
    if (leadCallMode()) {
      var paused = contactPaused();
      if (wa && leadButtonOn('whatsapp')) buttons.push({ ch: 'whatsapp', cls: ' quynt-callbar__btn--whatsapp', icon: _WHATSAPP_ICON_SVG, label: 'WhatsApp', live: !paused, paused: paused });
      if (CONFIG.phone_number && leadButtonOn('call')) buttons.push({ ch: 'phone', icon: _PHONE_ICON_SVG, label: 'Call', href: _buildTelUrl(), paused: paused });
      var list = webPageUrl(CONFIG.price_list_url || '') || (wa && _waLink('Hi! Please send me your price list.'));
      if (list && leadButtonOn('price_list')) buttons.push({ ch: 'price_list', icon: _LIST_ICON_SVG, label: 'Price list', href: list, blank: true });
      var photos = webPageUrl(CONFIG.photo_gallery_url || '') ||
        (wa && _waLink('Hi! Can you share live photos of what you have now?'));
      // "Photos", not "Live photos": all four fit a phone and the docked column.
      if (photos && leadButtonOn('photos')) buttons.push({ ch: 'live_photos', icon: _PHOTO_ICON_SVG, label: 'Photos', href: photos, blank: true });
    }
    bar.innerHTML = buttons.map(function (b) {
      if (b.paused) {
        return '<span class="quynt-callbar__btn' + (b.cls || '') + ' quynt-contact--paused" aria-disabled="true" title="' +
          _PAUSED_NOTE + '">' + b.icon + '<span>' + escapeHtml(b.label) + '</span></span>';
      }
      var href = b.live ? (_buildWhatsappUrl() || '#') : b.href;
      return '<a class="quynt-callbar__btn' + (b.cls || '') + '" href="' + escapeHtml(safeUrl(href)) + '"' +
        (b.live || b.blank ? ' target="_blank" rel="noopener noreferrer"' : '') +
        ' data-channel="' + b.ch + '"' + (b.live ? ' data-live="1"' : '') + '>' + b.icon + '<span>' + escapeHtml(b.label) + '</span></a>';
    }).join('');
    bar.hidden = !buttons.length;
    var links = bar.querySelectorAll('.quynt-callbar__btn');
    for (var i = 0; i < links.length; i++) {
      links[i].addEventListener('click', function (e) {
        var a = e.currentTarget;
        // WhatsApp carries the question they asked last, as it is when tapped.
        if (a.getAttribute('data-live')) {
          var now = _buildWhatsappUrl();
          if (now) a.setAttribute('href', now);
        }
        logEvent('contact_channel_clicked', { metadata: { channel: a.getAttribute('data-channel'), source: 'bar' } });
      });
    }
  }

  // Renders the dedicated WhatsApp/phone blocks when either number is
  // configured (the better version of "message us now" -- one tap into a
  // pre-filled chat or a real call, not just a link to a page), falling
  // back to the older single contact_url button for a merchant who hasn't
  // set a number yet. Returns { html, hasChannels } so the caller knows
  // which click-handler wiring to attach afterward. With no channel in the
  // config, the backend's resolved cta.url (CONTACT_URL) is the button.
  function _buildContactChannelsHtml(cta, channelsOnly) {
    var fallbackUrl = CONFIG.contact_url || (cta && cta.url) || null;
    var fallbackLabel = CONFIG.contact_url ? (CONFIG.contact_label || 'Message the team')
      : ((cta && cta.label) || 'Message the team');
    var blocks = '';
    // In lead-and-call mode, only the buttons the store has on.
    var waUrl = CONFIG.whatsapp_number && (!leadCallMode() || leadButtonOn('whatsapp')) ? _buildWhatsappUrl() : null;
    if (contactPaused()) {
      // Greyed out, not hidden: the shopper sees the store has them, and the
      // lead form below still takes their details.
      var pausedBlock = function (kind, icon, label) {
        return '<span class="quynt-lead__channel-block quynt-lead__channel-block--' + kind + ' quynt-contact--paused" ' +
          'aria-disabled="true" title="' + _PAUSED_NOTE + '">' +
          '<span class="quynt-lead__channel-icon">' + icon + '</span>' +
          '<span class="quynt-lead__channel-label">' + label + '</span></span>';
      };
      if (waUrl) blocks += pausedBlock('whatsapp', _WHATSAPP_ICON_SVG, 'WhatsApp');
      if (CONFIG.phone_number && (!leadCallMode() || leadButtonOn('call'))) blocks += pausedBlock('phone', _PHONE_ICON_SVG, 'Call us');
      if (blocks) blocks += '<p class="quynt-contact__paused-note">' + _PAUSED_NOTE + '</p>';
      waUrl = null;
      var pausedHtml = blocks ? '<div class="quynt-lead__channels">' + blocks + '</div>' : '';
      if (channelsOnly) {
        return { html: pausedHtml || (fallbackUrl ? '<a class="quynt-lead__channel" href="' + escapeHtml(safeUrl(fallbackUrl)) +
          '" target="_blank" rel="noopener noreferrer">' + escapeHtml(fallbackLabel) + '</a>' : ''), hasChannels: false };
      }
      blocks = '';
      if (pausedHtml) {
        return { html: pausedHtml + '<div class="quynt-lead__sub">Leave your details and we\'ll reach out — you can keep chatting either way.</div>',
                 hasChannels: false };
      }
    }
    if (waUrl) {
      blocks += '<a class="quynt-lead__channel-block quynt-lead__channel-block--whatsapp" ' +
        'href="' + escapeHtml(safeUrl(waUrl)) + '" target="_blank" rel="noopener noreferrer" data-channel="whatsapp">' +
        '<span class="quynt-lead__channel-icon">' + _WHATSAPP_ICON_SVG + '</span>' +
        '<span class="quynt-lead__channel-label">WhatsApp</span>' +
        '</a>';
    }
    if (CONFIG.phone_number && (!leadCallMode() || leadButtonOn('call'))) {
      blocks += '<a class="quynt-lead__channel-block quynt-lead__channel-block--phone" ' +
        'href="' + escapeHtml(safeUrl(_buildTelUrl())) + '" data-channel="phone">' +
        '<span class="quynt-lead__channel-icon">' + _PHONE_ICON_SVG + '</span>' +
        '<span class="quynt-lead__channel-label">Call us</span>' +
        '</a>';
    }
    if (channelsOnly) {
      // Just the ways to reach the team, for a shopper whose details we have.
      return {
        html: blocks ? '<div class="quynt-lead__channels">' + blocks + '</div>'
          : (fallbackUrl ? '<a class="quynt-lead__channel" href="' + escapeHtml(safeUrl(fallbackUrl)) +
              '" target="_blank" rel="noopener noreferrer">' + escapeHtml(fallbackLabel) + '</a>' : ''),
        hasChannels: !!blocks
      };
    }
    if (blocks) {
      return {
        html: '<div class="quynt-lead__channels">' + blocks + '</div>' +
          '<div class="quynt-lead__sub">Or leave your details and we\'ll reach out — you can keep chatting either way.</div>',
        hasChannels: true
      };
    }
    return {
      html: fallbackUrl
        ? '<a class="quynt-lead__channel" href="' + escapeHtml(safeUrl(fallbackUrl)) + '" target="_blank" rel="noopener noreferrer">' +
            escapeHtml(fallbackLabel) + '</a>' +
          '<div class="quynt-lead__sub">Or leave your details and we\'ll reach out — you can keep chatting either way.</div>'
        : '<div class="quynt-lead__sub">Leave a way to reach you and we\'ll pick this up where you left off. Optional — you can keep chatting either way.</div>',
      hasChannels: false
    };
  }

  /**
   * Ask whether the shopper wants a human to follow up, and if so collect
   * enough to make that possible.
   *
   * Timing is the whole design. Asked too early this is the pop-up everyone
   * closes; asked after the agent has actually helped a couple of times, it
   * reads as a service. So an OFFERED form waits for `lead_capture_after_turns`
   * and is shown once per session — a form that reappears after being
   * dismissed is nagging. A shopper who ASKS for a person (force === true)
   * gets it every time they ask; one our own markers read as asking
   * (force === 'marker', see planHandoff) gets it once per session, with no
   * wait for the turn count.
   */
  function leadFormAllowed(force) {
    if (CONFIG.lead_capture === false) return false;
    if (force === true) return true;
    if (leadCaptureShown) return false;
    if (force !== 'marker' && answeredExchangeCount < (CONFIG.lead_capture_after_turns || 2)) return false;
    try {
      if (sessionStorage.getItem(STORAGE_LEAD_KEY)) return false;
    } catch (e) { /* private browsing — the in-memory flag still guards */ }
    return true;
  }

  function leadSentThisSession() {
    if (leadSent) return true;
    try {
      return !!sessionStorage.getItem(STORAGE_LEAD_SENT_KEY);
    } catch (e) { return false; }
  }

  /**
   * A later ask from a shopper who already sent the form this session: the
   * team's channels and a line saying we have their details -- not a blank
   * form under the "Thanks — got it" (round-3 review). They can still send
   * different details.
   */
  function appendLeadAlreadySent(cta) {
    var earlier = chatArea.querySelectorAll('.quynt-lead--sent-note');
    for (var ei = 0; ei < earlier.length; ei++) {
      var old = earlier[ei].parentNode;
      if (old && old.parentNode) old.parentNode.removeChild(old);
    }
    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai';
    var box = document.createElement('div');
    box.className = 'quynt-lead quynt-lead--sent-note';
    box.innerHTML =
      '<div class="quynt-lead__title">We already have your details — the team will be in touch.</div>' +
      _buildContactChannelsHtml(cta, true).html +
      '<div class="quynt-lead__actions">' +
        '<button class="quynt-lead__skip quynt-lead__again" type="button">Send different details</button>' +
      '</div>';
    wrapper.appendChild(box);
    chatArea.appendChild(wrapper);
    var links = box.querySelectorAll('.quynt-lead__channel, .quynt-lead__channel-block');
    for (var li = 0; li < links.length; li++) {
      links[li].addEventListener('click', function (e) {
        logEvent('contact_channel_clicked', { metadata: { channel: e.currentTarget.getAttribute('data-channel') || 'link' } });
      });
    }
    box.querySelector('.quynt-lead__again').addEventListener('click', function () {
      if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
      maybeOfferLeadCapture(true, cta, { again: true });
    });
    scrollToBottom();
    return true;
  }

  /**
   * Render the lead form if leadFormAllowed(force); returns whether it did.
   * `cta.message` titles it and `cta.prefill` (what the shopper typed into
   * the chat) fills it in, for one-tap confirmation. Nothing is sent until then.
   */
  function maybeOfferLeadCapture(force, cta, opts) {
    if (!leadFormAllowed(force)) return false;
    // Already sent this session: no blank form, unless they typed new
    // details (a pre-fill) or asked to send different ones.
    if (leadSentThisSession() && !(cta && cta.prefill) && !(opts && opts.again)) {
      return appendLeadAlreadySent(cta);
    }
    try {
      sessionStorage.setItem(STORAGE_LEAD_KEY, '1');
    } catch (e) { /* private browsing — fall through, in-memory flag still guards */ }
    leadCaptureShown = true;

    // One form on screen: an unsent earlier one gives way, keeping what was typed.
    var typed = ['', ''];
    var earlier = chatArea.querySelectorAll('.quynt-lead');
    for (var ei = 0; ei < earlier.length; ei++) {
      var ins = earlier[ei].querySelectorAll('.quynt-lead__in');
      if (!ins.length) continue;   // already sent: the thank-you stays
      typed = [ins[0].value, ins[1].value];
      var old = earlier[ei].parentNode;
      if (old && old.parentNode) old.parentNode.removeChild(old);
    }

    var prefill = (cta && cta.prefill) || {};
    var nameValue = prefill.name || typed[0];
    var contactValue = prefill.phone || prefill.email || typed[1];
    // Never type=email (every phone was :invalid). A phone keyboard for a
    // phone they gave, else the email one, which still reaches digits.
    // Lead-and-call: a mobile number is what the team needs (they call or
    // WhatsApp back); the name is optional.
    var phoneOnly = leadCallMode();
    var phoneFirst = phoneOnly || !!prefill.phone || /^[+(\d]/.test(contactValue || '');
    var title = (cta && cta.message) || 'Want someone from the team to follow up?';
    var privacy = 'We’ll use these details to get back to you about this chat.' +
      (prefill.phone || prefill.email ? ' Nothing is sent until you tap Send.' : '') +
      (CONFIG.privacy_url
        ? ' <a href="' + escapeHtml(safeUrl(CONFIG.privacy_url)) + '" target="_blank" rel="noopener noreferrer">Privacy policy</a>'
        : '');

    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai';
    var box = document.createElement('div');
    box.className = 'quynt-lead';
    var channels = _buildContactChannelsHtml(cta);
    var channelHtml = channels.html;
    // D-147: visible labels (a placeholder vanishes as soon as they type),
    // errors tied to their field.
    var fid = 'quynt-lead-' + (++leadFormSeq);
    box.innerHTML =
      '<form class="quynt-lead__form" novalidate aria-labelledby="' + fid + '-title">' +
      '<div class="quynt-lead__title" id="' + fid + '-title">' + escapeHtml(title) + '</div>' +
      channelHtml +
      '<div class="quynt-lead__fields">' +
        '<div><label class="quynt-lead__label" for="' + fid + '-name">' +
          (phoneOnly ? 'Your name (optional)' : 'Your name <span aria-hidden="true">*</span>') + '</label>' +
        '<input class="quynt-lead__in" id="' + fid + '-name" type="text" name="name"' + (phoneOnly ? '' : ' aria-required="true"') +
          ' autocomplete="name" enterkeyhint="next"></div>' +
        '<div><label class="quynt-lead__label" for="' + fid + '-contact">' +
          (phoneOnly ? 'Mobile number' : 'Email or phone') + ' <span aria-hidden="true">*</span></label>' +
        '<input class="quynt-lead__in" id="' + fid + '-contact" type="text" name="contact" inputmode="' + (phoneFirst ? 'tel' : 'email') + '" ' +
          'aria-required="true" ' +
          'autocomplete="' + (phoneFirst ? 'tel' : 'email') + '" autocapitalize="off" spellcheck="false" enterkeyhint="send"></div>' +
      '</div>' +
      '<div class="quynt-lead__privacy">' + privacy + '</div>' +
      '<div class="quynt-lead__actions">' +
        '<button class="quynt-lead__send" type="submit">Send</button>' +
        '<button class="quynt-lead__skip" type="button">' + (cta && cta.reason === 'start' ? 'Just chat' : 'No thanks') + '</button>' +
      '</div>' +
      '<div class="quynt-lead__msg" id="' + fid + '-msg" role="status"></div>' +
      '</form>';

    wrapper.appendChild(box);
    chatArea.appendChild(wrapper);
    scrollToBottom();

    var formEl = box.querySelector('.quynt-lead__form');
    var inputs = box.querySelectorAll('.quynt-lead__in');
    var msg = box.querySelector('.quynt-lead__msg');
    inputs[0].value = nameValue || '';
    inputs[1].value = contactValue || '';

    var channelBtn = box.querySelector('.quynt-lead__channel');
    if (channelBtn) channelBtn.addEventListener('click', function () {
      logEvent('contact_channel_clicked');
    });
    var channelBlocks = box.querySelectorAll('.quynt-lead__channel-block');
    for (var ci = 0; ci < channelBlocks.length; ci++) {
      channelBlocks[ci].addEventListener('click', function (e) {
        logEvent('contact_channel_clicked', { metadata: { channel: e.currentTarget.getAttribute('data-channel') } });
      });
    }

    box.querySelector('.quynt-lead__skip').addEventListener('click', function () {
      logEvent('lead_capture_dismissed');
      wrapper.parentNode && wrapper.parentNode.removeChild(wrapper);
      parkFocus();   // the button went with the form (D-143)
    });

    // An error clears once the field is being fixed.
    for (var ii = 0; ii < inputs.length; ii++) {
      inputs[ii].addEventListener('input', function () {
        if (msg.className.indexOf('--err') > -1) {
          msg.textContent = '';
          msg.className = 'quynt-lead__msg';
        }
        for (var k = 0; k < inputs.length; k++) {
          inputs[k].removeAttribute('aria-invalid');
          inputs[k].removeAttribute('aria-describedby');
        }
      });
    }
    // Error text on the status line, and on the field it is about.
    function fieldError(input, text) {
      msg.textContent = text;
      msg.className = 'quynt-lead__msg quynt-lead__msg--err';
      for (var k = 0; k < inputs.length; k++) {
        inputs[k].removeAttribute('aria-invalid');
        inputs[k].removeAttribute('aria-describedby');
      }
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', msg.id);
      input.focus();
    }

    // Enter / Go on the name moves on while the contact field is empty --
    // but not an Enter that confirms an IME candidate (a name typed on a
    // Hindi, Tamil or CJK keyboard): that one belongs to the keyboard, as in
    // the chat input.
    inputs[0].addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && inputs[0].value.trim() && !inputs[1].value.trim()) {
        e.preventDefault();
        inputs[1].focus();
      }
    });

    // A real <form>, so Enter / Go sends it.
    formEl.addEventListener('submit', function (e) {
      e.preventDefault();
      var sendBtn = box.querySelector('.quynt-lead__send');
      if (sendBtn && sendBtn.disabled) return;   // already in flight
      var name = inputs[0].value.trim();
      var contact = inputs[1].value.trim();
      if (!name && !phoneOnly) {
        fieldError(inputs[0], 'Add your name so the team knows who they’re reaching.');
        return;
      }
      if (!contact) {
        fieldError(inputs[1], phoneOnly ? 'Add your mobile number so the team can call or WhatsApp you.'
          : 'Add an email or phone number so the team can reach you.');
        return;
      }
      if (phoneOnly && contact.indexOf('@') > -1) {
        fieldError(inputs[1], 'Add a mobile number: the team calls or WhatsApps you back.');
        return;
      }
      if (name.length > _LEAD_NAME_MAX) {
        fieldError(inputs[0], 'That name is too long — a shorter one is fine.');
        return;
      }
      // Let the shopper type either; deciding which field it is here saves
      // asking them to pick, and the backend accepts both.
      var looksEmail = contact.indexOf('@') > -1;
      if (contact.length > (looksEmail ? _LEAD_EMAIL_MAX : _LEAD_PHONE_MAX)) {
        fieldError(inputs[1], looksEmail
          ? 'That email is too long — check it and try again.'
          : 'That’s too long for a phone number — just the number, please.');
        return;
      }
      if (looksEmail ? !_validEmail(contact) : !_validPhone(contact)) {
        fieldError(inputs[1], looksEmail
          ? 'That email doesn’t look right — check it and try again.'
          : 'Enter a valid email or phone number.');
        return;
      }
      submitLead(name, looksEmail ? contact : '', looksEmail ? '' : contact, msg, box);
    });
    return true;
  }

  function submitLead(name, email, phone, msg, box) {
    // Held down while the request is in flight: a double-click on Send
    // posted the lead twice, and the merchant got two "New Lead" alerts.
    var sendBtn = box.querySelector('.quynt-lead__send');
    var hadFocus = box.contains(document.activeElement);
    if (sendBtn) sendBtn.disabled = true;
    msg.textContent = 'Sending…';
    msg.className = 'quynt-lead__msg';
    fetch(API_BASE + '/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchant_api_key: MERCHANT_KEY,
        visitor_id: visitorId,
        conversation_id: conversationId || null,
        name: name || null,
        email: email || null,
        phone: phone || null
      })
    }).then(function (r) {
      if (r.ok) return;
      // Say what the server said (D-149): a 422 names the field it could
      // not accept, and a 429 means wait -- or reach the team directly.
      return r.json().catch(function () { return null; }).then(function (body) {
        var d = body && body.detail;
        if (Array.isArray(d)) d = d[0] && (d[0].msg || d[0].message);
        var err = new Error('lead POST ' + r.status);
        if (r.status === 429) {
          var wait = retryAfterSeconds(r.headers.get('Retry-After'));
          err.shopperMessage = 'Too many tries just now. Please try again in ' + wait + ' seconds' +
            (CONFIG.whatsapp_number || CONFIG.phone_number || CONFIG.contact_url
              ? ', or reach the team directly.' : '.');
        } else if (typeof d === 'string' && d) {
          err.shopperMessage = d.slice(0, 200);
        }
        throw err;
      });
    }).then(function () {
      // The lead_captured event is not logged from here: POST /api/chat/lead
      // records the one event itself, for the lead it stored. Logging a
      // second from the browser counted every lead twice.
      leadSent = true;
      try {
        sessionStorage.setItem(STORAGE_LEAD_SENT_KEY, '1');
      } catch (e) { /* private browsing — the in-memory flag still guards */ }
      box.innerHTML =
        '<div class="quynt-lead__title">Thanks' + (name ? ', ' + escapeHtml(name) : '') + ' — got it.</div>' +
        '<div class="quynt-lead__sub">Someone will be in touch. Carry on asking me anything in the meantime.</div>';
      scrollToBottom();
      // Said once through the persistent status node (D-041/D-147), and
      // focus leaves the form that just went away (D-143).
      announce('Thanks' + (name ? ', ' + name : '') + ', your details were sent. Someone will be in touch.');
      if (hadFocus || document.activeElement === document.body) parkFocus();
    }).catch(function (err) {
      if (sendBtn) sendBtn.disabled = false;
      if (hadFocus && document.activeElement === document.body && sendBtn) {
        try { sendBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
      msg.textContent = (err && err.shopperMessage) || 'That didn\'t send. Try again, or carry on chatting.';
      msg.className = 'quynt-lead__msg quynt-lead__msg--err';
    });
  }

  /**
   * Render structured comparison tables.
   */
  function appendComparisons(comparisons) {
    if (!comparisons || !comparisons.length) return;

    var wrapper = document.createElement('div');
    wrapper.className = 'quynt-msg quynt-msg-ai';

    comparisons.forEach(function (group) {
      var section = document.createElement('div');
      section.className = 'quynt-compare';

      // Category header
      var header = document.createElement('div');
      header.className = 'quynt-compare__header';
      header.textContent = group.category;
      section.appendChild(header);

      // Side-by-side items
      var grid = document.createElement('div');
      grid.className = 'quynt-compare__grid';

      (group.items || []).forEach(function (item) {
        var card = document.createElement('div');
        card.className = 'quynt-compare__card';

        var html = '';
        if (item.image_url) {
          html += '<img class="quynt-compare__img" src="' + escapeHtml(item.image_url) + '" alt="' + escapeHtml(item.title) + '" loading="lazy" onerror="this.onerror=null;this.src=\'data:image/svg+xml,' + encodeURIComponent('<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 200 100\" fill=\"none\"><rect width=\"200\" height=\"100\" fill=\"%23f1f5f9\"/><text x=\"100\" y=\"55\" text-anchor=\"middle\" font-family=\"Arial\" font-size=\"12\" fill=\"%2394a3b8\">No Image</text></svg>') + '\'" />';
        }
        html += '<div class="quynt-compare__title">' + escapeHtml(item.title) + '</div>';
        // No price in the catalogue: none printed (formatPrice would say 0).
        if (item.price != null) {
          html += '<div class="quynt-compare__price">' + formatPrice(item.price, item.currency) + '</div>';
        }

        // Specs table
        if (item.specs && Object.keys(item.specs).length) {
          html += '<div class="quynt-compare__specs">';
          for (var key in item.specs) {
            html += '<div class="quynt-compare__spec-row">';
            // The label and value sit apart on screen (flex); read aloud
            // they ran together ("Rating4.6"). A separator only a screen
            // reader (and a copy) gets.
            html += '<span class="quynt-compare__spec-label">' + escapeHtml(key) + '</span>';
            html += '<span class="quynt-sr-only">: </span>';
            html += '<span class="quynt-compare__spec-value">' + escapeHtml(item.specs[key]) + '</span>';
            html += '</div>';
          }
          html += '</div>';
        }

        // Pros
        if (item.pros && item.pros.length) {
          html += '<div class="quynt-compare__pros">';
          item.pros.forEach(function (pro) {
            html += '<div class="quynt-compare__pro-item">' + escapeHtml(pro) + '</div>';
          });
          html += '</div>';
        }

        // Cons
        if (item.cons && item.cons.length) {
          html += '<div class="quynt-compare__cons">';
          item.cons.forEach(function (con) {
            html += '<div class="quynt-compare__con-item">' + escapeHtml(con) + '</div>';
          });
          html += '</div>';
        }

        // Best for
        if (item.best_for) {
          html += '<div class="quynt-compare__bestfor">' + escapeHtml(item.best_for) + '</div>';
        }

        card.innerHTML = html;
        grid.appendChild(card);
      });

      section.appendChild(grid);

      // Verdict
      if (group.verdict) {
        var verdict = document.createElement('div');
        verdict.className = 'quynt-compare__verdict';
        verdict.innerHTML = '<strong>Verdict:</strong> ' + escapeHtml(group.verdict);
        section.appendChild(verdict);
      }

      wrapper.appendChild(section);
    });

    chatArea.appendChild(wrapper);
    scrollToBottom();
  }

  /* ---------------------------------------------------------------
   * 6b. CART UI FUNCTIONS
   * --------------------------------------------------------------- */

  var IMG_FALLBACK_SVG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60" fill="none"><rect width="60" height="60" fill="#e2e8f0"/><text x="30" y="34" text-anchor="middle" font-family="Arial" font-size="10" fill="#94a3b8">No Img</text></svg>');

  /**
   * The quantity steppers on product cards: once a card's Add lands, its
   * button becomes "- qty +" for that cart line (the teardown's Walmart
   * cards do this; ours said "Added! (1)" and went back to "Add to Cart",
   * so a second tap was the only way to a second unit, and the only way
   * back down was the drawer).
   *
   * A stepper is a view of the widget's cart line, like the drawer's row:
   * it shows the line's quantity and sends its changes through the drawer's
   * own path -- cartStepQty() for the next quantity (from what the store
   * last confirmed; nothing while a WooCommerce read is out or a Shopify
   * change is unanswered) and updateCartQty() for the write (WooCommerce's
   * one-write-at-a-time queue and whole-cart answer; Shopify's
   * store-answers-first change). renderCartItems() runs after every cart
   * change and every read, and redraws the steppers too. When the line
   * leaves the cart -- "-" at 1, Remove in the drawer, the store's /cart/,
   * checkout -- the card's Add to Cart comes back.
   *
   * Controls are updated in place, never rebuilt, so a keyboard user on
   * "+" keeps focus through the change.
   */
  var cardSteppers = [];

  function cartLine(cartPlatform, cartKey) {
    var cart = loadCart();
    for (var i = 0; i < cart.length; i++) {
      if (cart[i].cart_platform === cartPlatform && cart[i].cart_key === cartKey) return cart[i];
    }
    return null;
  }

  function renderCardSteppers() {
    if (!cardSteppers.length) return;
    cardSteppers = cardSteppers.filter(function (st) {
      if (!document.contains(st.el)) return false;   // the card has gone (a cleared chat)
      var line = cartLine(st.platform, st.key);
      if (!line) {
        st.gone();
        return false;
      }
      st.show(line);
      return true;
    });
  }

  /**
   * A stepper for the cart line (`cartPlatform`, `cartKey`), named for
   * `title`. `onGone` runs once when the line leaves the cart, with whether
   * focus was inside the stepper. Returns the stepper, or null when the
   * line is not in the cart (then nothing was built).
   */
  function buildCardStepper(cartPlatform, cartKey, title, onGone, opts) {
    if (!cartLine(cartPlatform, cartKey)) return null;
    // opts.inline: in a line of text (an inline Add's place), phrasing content.
    var inline = !!(opts && opts.inline);
    var el = document.createElement(inline ? 'span' : 'div');
    el.className = inline ? 'quynt-stepper quynt-stepper--inline' : 'quynt-stepper';
    el.setAttribute('role', 'group');
    var minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'quynt-stepper__btn';
    minus.setAttribute('data-action', 'minus');
    minus.textContent = '\u2212';
    var qty = document.createElement('span');
    qty.className = 'quynt-stepper__qty';
    var plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'quynt-stepper__btn';
    plus.setAttribute('data-action', 'plus');
    plus.textContent = '+';
    el.appendChild(minus);
    el.appendChild(qty);
    el.appendChild(plus);

    // WCAG 4.1.3: "+" and "-" keep focus and their names, so a screen
    // reader hears nothing when the count changes unless it is said. The
    // new count is announced (the D-041 status node) when this stepper
    // asked for the change, or focus is in it; a change from the drawer or
    // a store re-read, with the shopper elsewhere, is not.
    var shownQty = null;
    var asked = false;
    // A WooCommerce change shows at once and is answered later: a refusal
    // (the store's reason, wcNotice) can come after `asked` has gone. Said
    // when this stepper asked for a change in the last few seconds.
    var askedAt = 0;
    var saidNotice = null;
    var shownNotice = '';   // the store's reason this stepper put under its card
    // D-143: a Shopify change disables both buttons until the store
    // answers, and disabling the focused one drops focus to <body>. Focus
    // waits on the conversation and comes back when the button does.
    var parked = null;

    function step(delta) {
      var line = cartLine(cartPlatform, cartKey);
      if (!line) return;
      var next = cartStepQty(line, delta);
      if (next !== null) {
        asked = true;
        askedAt = Date.now();
        updateCartQty(cartPlatform, cartKey, next);
      }
    }
    minus.addEventListener('click', function () { if (!minus.disabled) step(-1); });
    plus.addEventListener('click', function () { if (!plus.disabled) step(1); });

    function focusIfLost(b) {
      var now = document.activeElement;
      if (b.disabled || (now !== chatArea && now !== document.body && now !== null)) return false;
      try { b.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      return true;
    }

    var st = {
      el: el, platform: cartPlatform, key: cartKey, plus: plus,
      show: function (line) {
        var woo = cartPlatform === 'woocommerce';
        // The drawer's rules (renderCartLines): wait for the store, and
        // stop "+" at the store's stock for the line.
        var waiting = (woo && !wooCommerceConfirmed()) || (cartPlatform === 'shopify' && !!shopPending[cartKey]);
        var atMax = woo && typeof line.max === 'number' && line.qty >= line.max;
        var focused = document.activeElement === plus ? plus : document.activeElement === minus ? minus : null;
        var changed = shownQty !== null && line.qty !== shownQty;
        var tell = changed && (asked || !!focused || !!parked);
        qty.textContent = String(line.qty);
        el.setAttribute('aria-label', title + ': ' + line.qty + ' in cart');
        minus.disabled = waiting;
        plus.disabled = waiting || atMax;
        // A line sold in 6s steps by 6: its buttons say so ("Add 6 more").
        var step = cartLineStep(line);
        minus.setAttribute('aria-label', cartMinusRemoves(line) ? 'Remove ' + title + ' from cart'
          : step > 1 ? 'Remove ' + step + ' ' + title : 'Remove one ' + title);
        plus.setAttribute('aria-label', atMax ? 'No more ' + title + ' in stock'
          : step > 1 ? 'Add ' + step + ' more ' + title : 'Add one more ' + title);
        plus.title = atMax ? 'No more in stock' : '';
        if (focused && focused.disabled) {
          // "+" at the store's stock stays disabled: "-" is the way on.
          if (focused === plus && !waiting) {
            try { minus.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
          } else {
            parked = focused;
            parkFocus(true);
          }
        } else if (parked && !waiting) {
          focusIfLost(parked.disabled ? minus : parked);   // unless the shopper moved on
          parked = null;
        }
        // The store's reason for a change it refused shows under the card
        // too, not only said: a "+" that snapped back looked dead. It goes
        // with the next change of the line.
        var notice = woo ? wcNotice : cartPlatform === 'shopify' ? shopNotice : null;
        var noticeText = notice && notice.key === cartKey ? notice.text : '';
        if (!noticeText && shownNotice) {
          clearCartNote(el, shownNotice);
          shownNotice = '';
        } else if (noticeText && noticeText !== shownNotice && !waiting &&
            (asked || focused || parked || Date.now() - askedAt < 15000)) {
          cartNote(el, noticeText);
          shownNotice = noticeText;
        }
        if (!waiting && woo && wcNotice && wcNotice.key === cartKey && wcNotice !== saidNotice &&
            (asked || focused || parked || Date.now() - askedAt < 15000)) {
          // The store refused the change, and its count is back: why, then
          // the count.
          saidNotice = wcNotice;
          announce(title + ': ' + wcNotice.text.replace(/[.!\s]+$/, '') + '. ' + line.qty + ' in cart');
        } else if (tell) {
          announce(title + ': ' + line.qty + ' in cart' + (atMax ? ', no more in stock' : ''));
        } else if (asked && !waiting && cartPlatform === 'shopify' && shopNotice && shopNotice.key === cartKey) {
          // The store refused the change (its stock, a line gone): the
          // drawer shows why under the line; a stepper user hears it.
          announce(title + ': ' + shopNotice.text);
        }
        if (changed || !waiting) asked = false;
        shownQty = line.qty;
      },
      gone: function () {
        var hadFocus = el.contains(document.activeElement) || !!parked;
        var said = asked || hadFocus;
        if (shownNotice) clearCartNote(el, shownNotice);   // the line's reason goes with it
        if (el.parentNode) el.parentNode.removeChild(el);
        onGone(hadFocus);
        if (said) announce(title + ' removed from cart');
      }
    };
    st.show(cartLine(cartPlatform, cartKey));
    cardSteppers.push(st);
    return st;
  }

  /**
   * Update the cart badge count, and the cart icon's own visibility.
   * The icon stays hidden until there is actually something in the cart
   * -- an empty cart icon just clutters the header for the (common) case
   * of a shopper who hasn't bought anything yet -- and never shows at all
   * for a services merchant (CONFIG.show_cart === false).
   */
  function updateCartBadge() {
    var count = getCartCount();
    cartBadge.textContent = count > 0 ? count : '';
    cartBadge.setAttribute('data-count', count);
    // The total beside the icon, in the lines' own currency (the store's,
    // as the drawer's subtotal: D-152), live with every change -- the
    // Walmart teardown's header kept a running total in view; ours made a
    // shopper open the drawer to see what they were spending.
    var total = count > 0 ? formatPrice(getCartSubtotal(), cartCurrency(loadCart())) : '';
    cartTotalEl.textContent = total;
    cartBtn.classList.toggle('quynt-header__cart--total', !!total);
    // D-146: the count is part of the button's name, not a bare number.
    cartBtn.setAttribute('aria-label', 'Cart, ' + count + (count === 1 ? ' item' : ' items') +
      (total ? ', ' + total : ''));
    // 'flex', not '' -- the base .quynt-header__cart rule is display:none
    // (hidden until JS says otherwise), so clearing the inline override
    // with '' falls straight back to that CSS default instead of showing
    // the icon. Must match the CSS rule's own display mode (flex, for
    // centering the icon inside the circular button) exactly.
    cartBtn.style.display = (count > 0 && CONFIG.show_cart !== false) ? 'flex' : 'none';
    // The host page's own cart count (#cart-count) is the store's, not
    // ours: it used to be overwritten with the widget's count (D-035).
  }

  /**
   * Render cart items in the drawer. The lines are updated in place
   * (renderCartLines), so a keyboard user on one of their buttons keeps
   * it through the change. When it goes -- its line was removed -- or is
   * disabled (waiting for the store, "+" at the store's stock), focus
   * moves to the drawer's Close instead of dropping to <body> (D-143).
   */
  function renderCartItems() {
    renderCardSteppers();
    // After the steppers: a line that left the cart has just given its card
    // back its Add to Cart, which "Add all" counts again.
    renderAddAllChips();
    var hadFocus = cartItemsEl.contains(document.activeElement);
    try { renderCartLines(loadCart()); } finally {
      var now = document.activeElement;
      if (hadFocus && (!now || now === document.body || now.disabled) && !cartDrawer.hasAttribute('inert')) {
        try { cartCloseBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
    }
  }

  /**
   * The drawer's rows, by cart line (platform + cart key). A line keeps
   * its row, and its buttons, for as long as it is in the cart; each
   * change updates them in place, the way the card steppers do. They were
   * rebuilt on every change -- each store answer (a round trip after every
   * "+"), each read, another tab's save -- so a "+" pressed as one came in
   * was released over a new button: the click went to the drawer, not to
   * "+", and the press was lost with nothing sent. A quick second click is
   * released just as the first one's answer lands.
   */
  var cartRows = {};
  var cartEmptyEl = null;
  var cartNoticeEl = null;
  var shownExits = null;   // what the drawer's checkout buttons say (cartExits)

  /** Set `el`'s text, leaving it alone when it already says that. */
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function renderCartLines(cart) {
    var want = [];
    if (cart.length === 0) {
      if (!cartEmptyEl) {
        cartEmptyEl = document.createElement('div');
        cartEmptyEl.className = 'quynt-cart-drawer__empty';
        cartEmptyEl.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 002 1.61h9.72a2 2 0 002-1.61L23 6H6"/></svg>' +
          '<div>Your cart is empty</div>' +
          '<div style="font-size:12px;margin-top:4px;color:#94a3b8;">Browse products and add items to get started</div>';
      }
      want.push(cartEmptyEl);
      cartRows = {};
      cartFooterEl.style.display = 'none';
    } else {
      cartFooterEl.style.display = '';
      shownExits = cartExits(cart);
      setText(cartCheckoutBtn, shownExits.label);
      cartViewLink.hidden = !shownExits.cartPage;
      if (shownExits.cartPage) cartViewLink.setAttribute('href', shownExits.cartPage);
      // The last read of the store's cart failed: its lines here are the
      // saved ones, which the store may no longer hold (see syncWooCommerceCart).
      if (wcSync.failed && cart.some(function (it) { return it.cart_platform === 'woocommerce'; })) {
        want.push(cartStoreNotice());
      }
      var rows = {};
      cart.forEach(function (item) {
        var key = item.cart_platform + '\n' + item.cart_key;
        var row = (!rows[key] && cartRows[key]) || buildCartRow(item.cart_platform, item.cart_key);
        if (!rows[key]) rows[key] = row;
        showCartRow(row, item);
        want.push(row.el);
      });
      cartRows = rows;
      // Update subtotal -- in the lines' own currency (the store's), not the
      // merchant default: with widget-config down that default is USD, and
      // an INR cart read "₹1,499.00" per line over a "$1,499.00" subtotal (D-152).
      cartSubtotalEl.textContent = formatPrice(getCartSubtotal(), cartCurrency(cart));
    }
    // Only what changed is taken out or put in: a row that stays is never
    // detached, not even to be moved.
    Array.prototype.slice.call(cartItemsEl.children).forEach(function (n) {
      if (want.indexOf(n) < 0) cartItemsEl.removeChild(n);
    });
    want.forEach(function (n, i) {
      if (cartItemsEl.children[i] !== n) cartItemsEl.insertBefore(n, cartItemsEl.children[i] || null);
    });
  }

  /** "Couldn't reach the store", with a Retry that reads it again at once. */
  function cartStoreNotice() {
    if (!cartNoticeEl) {
      cartNoticeEl = document.createElement('div');
      cartNoticeEl.className = 'quynt-cart-drawer__notice';
      cartNoticeEl.setAttribute('role', 'status');
      cartNoticeEl.innerHTML = '<span>Couldn’t reach the store. Quantities can be changed once it answers.</span>' +
        '<button type="button" class="quynt-cart-drawer__retry">Retry</button>';
      cartNoticeEl.querySelector('button').addEventListener('click', function () {
        wcSync.retries = 0;   // the shopper asked: a fresh round of retries
        syncWooCommerceCart(true);
      });
    }
    var retry = cartNoticeEl.querySelector('button');
    retry.disabled = wooCommerceReading();
    setText(retry, retry.disabled ? 'Checking…' : 'Retry');
    return cartNoticeEl;
  }

  /**
   * A drawer row for the cart line (`cartPlatform`, `cartKey`), empty
   * until showCartRow fills it. Its "-", "+" and Remove mirror the change
   * to the real storefront cart: updateCartQty() -> shopifyChangeLine() /
   * wooCommerceCartUpdate().
   */
  function buildCartRow(cartPlatform, cartKey) {
    var el = document.createElement('div');
    el.className = 'quynt-cart-item';
    el.innerHTML = '<img class="quynt-cart-item__img" alt="" />' +
      '<div class="quynt-cart-item__info">' +
        '<div class="quynt-cart-item__title"></div>' +
        '<div class="quynt-cart-item__price"></div>' +
        '<div class="quynt-cart-item__controls">' +
          '<button type="button" class="quynt-cart-item__qty-btn" data-action="minus">-</button>' +
          '<span class="quynt-cart-item__qty"></span>' +
          '<button type="button" class="quynt-cart-item__qty-btn" data-action="plus">+</button>' +
          '<button type="button" class="quynt-cart-item__remove">Remove</button>' +
        '</div>' +
      '</div>';
    var row = {
      el: el, src: null, notice: null,
      img: el.querySelector('.quynt-cart-item__img'),
      info: el.querySelector('.quynt-cart-item__info'),
      name: el.querySelector('.quynt-cart-item__title'),
      price: el.querySelector('.quynt-cart-item__price'),
      qty: el.querySelector('.quynt-cart-item__qty'),
      minus: el.querySelector('[data-action="minus"]'),
      plus: el.querySelector('[data-action="plus"]'),
      remove: el.querySelector('.quynt-cart-item__remove')
    };
    [row.minus, row.plus, row.remove].forEach(function (b) {
      b.setAttribute('data-cart-platform', cartPlatform);
      b.setAttribute('data-cart-key', cartKey);
    });
    function step(delta) {
      var line = cartLine(cartPlatform, cartKey);
      if (!line) return;
      var next = cartStepQty(line, delta);
      if (next !== null) updateCartQty(cartPlatform, cartKey, next);
    }
    row.minus.addEventListener('click', function () { if (!row.minus.disabled) step(-1); });
    row.plus.addEventListener('click', function () { if (!row.plus.disabled) step(1); });
    row.remove.addEventListener('click', function () {
      if (!row.remove.disabled) removeFromCart(cartPlatform, cartKey);
    });
    row.img.addEventListener('error', function () {
      if (row.img.getAttribute('src') !== IMG_FALLBACK_SVG) row.img.src = IMG_FALLBACK_SVG;
    });
    return row;
  }

  /** Show cart line `item` in its drawer row. */
  function showCartRow(row, item) {
    var woo = item.cart_platform === 'woocommerce';
    var shop = item.cart_platform === 'shopify';
    // The store lets the cart hold no more than this (its stock).
    var atMax = woo && typeof item.max === 'number' && item.qty >= item.max;
    // Until the store's cart has been read, a change could be sent from a
    // count or a key it doesn't hold (see syncWooCommerceCart). A Shopify
    // line waits for the store's answer to its last change.
    var waiting = (woo && !wooCommerceConfirmed()) || (shop && !!shopPending[item.cart_key]);
    var lineNotice = shop && shopNotice && shopNotice.key === item.cart_key ? shopNotice.text
      : woo && wcNotice && wcNotice.key === item.cart_key ? wcNotice.text : '';
    var src = item.image_url || IMG_FALLBACK_SVG;
    if (row.src !== src) {
      row.src = src;
      row.img.src = src;
    }
    // D-122: "-", "+" and Remove name the product they act on. A line
    // sold in 6s says so; a "-" that takes it out of the cart says that.
    var named = item.title == null ? '' : String(item.title);
    var step = cartLineStep(item);
    setText(row.name, named);
    row.name.title = named;
    setText(row.price, formatPrice(item.price, item.currency));
    setText(row.qty, String(item.qty));
    row.minus.disabled = waiting;
    row.minus.setAttribute('aria-label', cartMinusRemoves(item) ? 'Remove ' + named + ' from cart'
      : 'Decrease quantity of ' + named + (step > 1 ? ' by ' + step : ''));
    row.plus.disabled = waiting || atMax;
    row.plus.setAttribute('aria-label', atMax && !waiting ? 'No more ' + named + ' in stock'
      : 'Increase quantity of ' + named + (step > 1 ? ' by ' + step : ''));
    if (atMax && !waiting) row.plus.title = 'No more in stock';
    else row.plus.removeAttribute('title');
    row.remove.disabled = waiting;
    row.remove.setAttribute('aria-label', 'Remove ' + named);
    if (lineNotice && !row.notice) {
      row.notice = document.createElement('div');
      row.notice.className = 'quynt-cart-item__notice';
      row.notice.setAttribute('role', 'status');
      row.info.appendChild(row.notice);
    }
    if (lineNotice) {
      setText(row.notice, lineNotice);
    } else if (row.notice) {
      row.info.removeChild(row.notice);
      row.notice = null;
    }
  }

  /** The currency the cart's lines are priced in (the first line's), or null for the default. */
  function cartCurrency(cart) {
    for (var i = 0; i < cart.length; i++) {
      if (typeof cart[i].currency === 'string' && cart[i].currency) return cart[i].currency;
    }
    return null;
  }

  /**
   * Open cart drawer. `opener`: the control that opened it, when it is not
   * the header's cart button ("Add all"'s "View cart"); focus goes back to
   * it when the drawer closes, while it is still there to take it.
   */
  var cartOpener = null;
  function openCartDrawer(opener) {
    cartOpener = opener && opener.nodeType === 1 ? opener : null;
    isCartOpen = true;
    cartDrawer.removeAttribute('inert');
    cartDrawer.removeAttribute('aria-hidden');
    cartDrawer.classList.add('quynt-cart-drawer--open');
    underDrawer(true);
    cartBtn.setAttribute('aria-expanded', 'true');
    // The rows come in afresh (their entrance) as the drawer opens; while
    // it is open they are updated in place (renderCartLines).
    cartItemsEl.innerHTML = '';
    cartRows = {};
    renderCartItems();
    syncWooCommerceCart();
    syncShopifyCart();
    // D-122: focus moves into the drawer, and back to the cart button on close.
    try { cartCloseBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
  }

  /**
   * The rest of the panel is under the open drawer (all of it on a phone,
   * the header's New chat, cart and close on a desktop): out of the tab
   * order and the accessibility tree while it is open, so Tab stays in the
   * drawer rather than landing on controls it hides (WCAG 2.4.11; the
   * drawer is a dialog). Back when it closes.
   */
  function underDrawer(on) {
    Array.prototype.forEach.call(container.children, function (el) {
      if (el !== cartDrawer) setInert(el, on);
    });
  }

  /** Close cart drawer. `quiet`: the whole chat is closing, focus goes elsewhere. */
  function closeCartDrawer(quiet) {
    var hadFocus = cartDrawer.contains(document.activeElement);
    var opener = cartOpener;
    cartOpener = null;
    isCartOpen = false;
    cartDrawer.classList.remove('quynt-cart-drawer--open');
    cartDrawer.setAttribute('inert', '');
    cartDrawer.setAttribute('aria-hidden', 'true');
    underDrawer(false);
    cartBtn.setAttribute('aria-expanded', 'false');
    if (quiet === true) return;
    if (hadFocus || document.activeElement === document.body) {
      var back = opener && document.contains(opener) && !opener.hidden && !opener.disabled ? opener
        : cartBtn.style.display !== 'none' ? cartBtn : inputField;
      try { back.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }
  }

  /** Render suggestion chips. */
  /**
   * Opening choices, where the button label and the message we send differ:
   * "Help me choose" is what a shopper wants to click, but a bare three-word
   * message gives the model nothing to work with, so we send the fuller
   * sentence on their behalf.
   */
  function renderChoices(choices) {
    suggestions.innerHTML = '';
    if (!choices || !choices.length) return;
    choices.forEach(function (c) {
      var btn = document.createElement('button');
      btn.className = 'quynt-suggestions__chip';
      btn.textContent = c.label;
      btn.addEventListener('click', function () {
        logEvent('opening_choice', { metadata: { label: c.label } });
        sendMessage(c.send, false);
      });
      suggestions.appendChild(btn);
    });
  }

  function renderSuggestions(chips) {
    suggestions.innerHTML = '';
    if (CONFIG.show_suggested_questions === false) return;
    if (!chips || !chips.length) return;
    chips.forEach(function (text) {
      var btn = document.createElement('button');
      btn.className = 'quynt-suggestions__chip';
      btn.textContent = text;
      btn.addEventListener('click', function () {
        sendMessage(text, false);
      });
      suggestions.appendChild(btn);
    });
  }

  /* ---------------------------------------------------------------
   * 7. API COMMUNICATION
   * --------------------------------------------------------------- */

  /**
   * Parse a Server-Sent Events byte stream and invoke onEvent(payloadString)
   * for each "data: ..." line as it completes. Handles chunk boundaries
   * landing mid-event by holding back the last (possibly incomplete)
   * "\n\n"-delimited segment until more bytes arrive.
   */
  // No bytes for this long mid-answer means the connection is gone; say so
  // instead of leaving a spinner until nginx's 120s read timeout.
  // 25 s, not 45 (D-029): the slowest healthy answer finishes well inside
  // it, and a shopper waiting longer than that has given up anyway.
  var STREAM_IDLE_MS = 25000;
  // When the progress lines give way to "Still working on it" (D-029).
  var SLOW_ANSWER_MS = 8000;
  // How long each progress line stays before the next (progressLines). Long
  // enough to read on a phone; three lines take about as long as a typical
  // answer's first token on a slow turn.
  var PROGRESS_LINE_MS = 2200;

  function pumpSseStream(body, onEvent) {
    var reader = body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';

    function processBuffer(flush) {
      var events = buffer.split('\n\n');
      buffer = flush ? '' : events.pop();
      events.forEach(function (rawEvent) {
        rawEvent.split('\n').forEach(function (line) {
          if (line.indexOf('data:') === 0) {
            onEvent(line.slice(5).trim());
          }
        });
      });
    }

    function readWithIdleTimeout() {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          try { reader.cancel(); } catch (_) { /* already closed */ }
          reject(new Error('stream stalled'));
        }, STREAM_IDLE_MS);
        reader.read().then(
          function (r) { clearTimeout(timer); resolve(r); },
          function (e) { clearTimeout(timer); reject(e); }
        );
      });
    }

    function pump() {
      return readWithIdleTimeout().then(function (result) {
        if (result.done) {
          buffer += decoder.decode();
          processBuffer(true);
          return;
        }
        buffer += decoder.decode(result.value, { stream: true });
        processBuffer(false);
        return pump();
      });
    }

    return pump();
  }

  /**
   * Matches a message that's purely a closing "thanks" — e.g. "thanks",
   * "thank you so much", "ok great, thanks!" — with nothing else to answer.
   * Anchored to the whole (trimmed) message, so "Thanks, but what about
   * pricing?" correctly falls through to a real API call.
   */
  var THANKS_ONLY_PATTERN = /^(?:ok(?:ay)?|great|perfect|awesome|cool|alright|got it|sounds good)?[,!.\s]*(?:thanks?|thank\s*(?:you|u)|thankyou|thanku|thx|ty|tysm|cheers|much appreciated|appreciate it|many thanks)(?:\s+(?:so much|a lot|very much))?[!.,\s]*$/i;

  var THANKS_REPLIES = [
    'You\'re welcome! Let me know if there\'s anything else I can help with.',
    'Happy to help! Feel free to reach out anytime.',
    'Glad I could help! Let me know if you have any other questions.'
  ];

  /**
   * Keep the launcher clear of the storefront's own floating buttons.
   *
   * Found live on bangaloreagrico.in: a WhatsApp chat button sits in the
   * same corner at a higher z-index, so a shopper tapping our launcher
   * tapped WhatsApp instead -- on a phone, where the overlay no longer
   * auto-opens, the agent was effectively unreachable. If any fixed-position
   * element that isn't ours sits under or over the launcher, lift the
   * launcher (and the nudge) above it. Re-run after late-loading widgets,
   * on resize, after scrolling (back-to-top buttons appear then) and after
   * clicks (a dismissed cookie bar leaves); a no-op when the corner is
   * clear, and each run starts from the corner, so the launcher comes back
   * down once whatever it dodged is gone.
   *
   * launcher_position 'center' on a phone held upright has its own pass
   * (placeCentered, section 8c); every call site here reaches it too.
   *
   * Otherwise, it takes the lowest spot, from its own up, that covers none
   * of what it must not (clearLift): anything of the store's pinned to the
   * screen, and the store's links and buttons that scrolling can never move
   * out from under it -- at the end of the page (the footer's "Terms" or
   * "Subscribe" in that corner was out of everyone's reach, OV-08) or inside
   * a pinned panel (a cart drawer's Check out). The whole of its box is
   * looked at, on a grid (scanBlockers), not five points: a back-to-top
   * button that missed the centre and the four corners had the launcher
   * land right on it (OV-09). Half the screen up at most, as ever; at the
   * end of the page, or for a store control that has keyboard focus
   * (keepFocusClear), as high as the screen goes below the store's pinned
   * top bar -- on a short screen (a desktop at 200% zoom) the footer's
   * newsletter form was otherwise under it for good.
   *
   * Then the nudge and the "Continue your chat" pill go above the launcher
   * as it is now, whatever its height (placeBubble): at a fixed 96px a
   * label that wrapped to three lines left the bubble on the launcher, its
   * x under it (OV-04).
   */
  var launcherLift = 0;          // px the launcher is lifted above its own spot
  var bubbleLift = [0, 0];       // px the nudge / the pill are lifted above theirs (placeBubble)
  var focusedHost = null;        // a store control with keyboard focus that the launcher must clear
  function avoidLauncherCollision() {
    if (isCenterLauncher()) return placeCentered();
    if (!mounted) return;
    try {
      // Only a centred merchant needs this: the phone rotated, or a tablet
      // grew, out from under CENTER_MQ while quynt-yield (or a lift) was
      // still on the trigger from the pass before. A "right" merchant's
      // trigger, or anything else that ever sets quynt-yield (Face 2.0's
      // idle life treats it as a generic "out of sight"), is left alone --
      // review, face_life.spec.js's own yield fixture.
      if (CONFIG.launcher_position === 'center') leaveCenter();
      launcherLift = 0;
      bubbleLift = [0, 0];
      placeFloating();
      if (trigger.hidden || getComputedStyle(trigger).display === 'none' || !document.elementsFromPoint) return;
      var screen = shopperScreen();
      var box = floatingBox(trigger);
      var atEnd = pageAtEnd();
      var focus = focusedHostBlocker(box);
      var max = atEnd || focus ? box.top - screen.top - 8
        : Math.floor(screen.height * 0.5 - (screen.bottom - box.bottom));
      launcherLift = clearLift(box, max, atEnd, 12, 'reach', focus);
      if (launcherLift) placeFloating();
      settleBubble(nudge, 0);
      settleBubble(continuePill, 1);
      // An offer that had nowhere to go gets another look now the page has
      // moved (placeBubble).
      if (nudgeHeld) showHeldNudge();
      if (continueHeld) showContinuePill();
    } catch (_) { /* never let layout probing break the widget */ }
  }

  /**
   * The box fixed elements are laid out in ({w, h}): the layout viewport
   * less any classic scrollbar. Measured, not worked out from innerWidth:
   * innerWidth counts a classic scrollbar (Windows, a Mac with a mouse, a
   * store's ::-webkit-scrollbar), so the comparison below took every such
   * desktop for a page wider than its screen and moved the launcher 15px in
   * (review). An empty, hidden fixed element the size of that box, made once.
   */
  var frameProbe = null;
  function fixedFrame() {
    try {
      if (mounted && (!frameProbe || !frameProbe.isConnected)) {
        frameProbe = document.createElement('div');
        frameProbe.setAttribute('aria-hidden', 'true');
        frameProbe.className = 'quynt-frame';
        ['position:fixed', 'left:0', 'top:0', 'right:0', 'bottom:0', 'width:auto', 'height:auto',
          'min-width:0', 'min-height:0', 'max-width:none', 'max-height:none', 'margin:0', 'padding:0',
          'border:0', 'transform:none', 'display:block', 'visibility:hidden', 'pointer-events:none', 'z-index:-1'
        ].forEach(function (d) {
          var p = d.split(':');
          frameProbe.style.setProperty(p[0], p[1], 'important');
        });
        document.body.appendChild(frameProbe);
      }
      var r = frameProbe && frameProbe.isConnected ? frameProbe.getBoundingClientRect() : null;
      if (r && r.width > 0 && r.height > 0) return { w: r.width, h: r.height };
    } catch (_) { /* no body yet */ }
    return { w: document.documentElement.clientWidth || window.innerWidth, h: document.documentElement.clientHeight || window.innerHeight };
  }

  /**
   * A store page wider than the phone (one element past the edge: a promo
   * table, a carousel) makes Chrome on Android lay fixed elements out in a
   * layout viewport as wide as the page, while the shopper sees its left
   * part. The launcher sat off the screen's right edge, and the open chat
   * was as wide as the page, its close and Send buttons out of reach
   * (overlap audit OV-18). This is the visual viewport's place in the layout
   * viewport then ({left, top, right, bottom} insets, width, height), and
   * null otherwise -- including while the shopper is pinch-zoomed in, where
   * everything stays where the page puts it, and on a desktop whose classic
   * scrollbar makes innerWidth wider than the page (fixedFrame).
   */
  function visualInset() {
    var vv = window.visualViewport;
    if (!vv || vv.scale > 1.01) return null;
    var f = fixedFrame();
    if (f.w <= vv.width + 1) return null;
    return {
      left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height,
      right: Math.max(0, f.w - vv.offsetLeft - vv.width),
      bottom: Math.max(0, f.h - vv.offsetTop - vv.height)
    };
  }

  /** The part of the page the shopper sees, in client coordinates ({top, bottom, height}). */
  function shopperScreen() {
    var v = visualInset();
    if (v) return { top: v.top, bottom: v.top + v.height, height: v.height };
    var h = fixedFrame().h;
    return { top: 0, bottom: h, height: h };
  }

  /**
   * Put the launcher, the nudge, the pill and the open panel where their
   * lifts (launcherLift, bubbleLift) and the shopper's screen (visualInset)
   * say: offsets on top of each one's own CSS place. No hit testing, so it
   * can follow the visual viewport as it moves.
   */
  var insetShown = false;      // the open panel is sized to the shopper's screen
  var floatingInset = false;   // the launcher and bubbles are moved onto it
  var placedHere = [false, false, false];   // offsets this function set, and only those, it clears
  function placeFloating() {
    var v = visualInset();
    floatingInset = !!v;
    [trigger, nudge, continuePill].forEach(function (el, i) {
      var lift = i === 0 ? launcherLift : bubbleLift[i - 1];
      if (!v && !lift && !placedHere[i]) return;
      el.style.bottom = '';
      el.style.right = '';
      el.style.left = '';
      placedHere[i] = !!(v || lift);
      if (!placedHere[i]) return;
      var cs = getComputedStyle(el);
      el.style.bottom = (parseFloat(cs.bottom) || 0) + (v ? v.bottom : 0) + lift + 'px';
      if (!v) return;
      if (el.classList.contains('quynt-pos-left')) el.style.left = (parseFloat(cs.left) || 0) + v.left + 'px';
      else el.style.right = (parseFloat(cs.right) || 0) + v.right + 'px';
    });
    var s = overlay.style;
    if (v && isOpen) {
      s.left = v.left + 'px'; s.top = v.top + 'px'; s.width = v.width + 'px'; s.height = v.height + 'px';
      s.right = 'auto'; s.bottom = 'auto';
    } else if (insetShown) {
      s.left = s.top = s.width = s.height = s.right = s.bottom = '';
    }
    insetShown = !!(v && isOpen);
  }

  /**
   * The nudge or the pill (`i` 0 / 1), from just above the launcher as it
   * is now (its offsetHeight, so a hover or pulse scale does not count) up
   * to a quarter of the screen higher: the lowest spot on the screen that
   * covers none of the store's pinned elements (its sticky header included:
   * at 200% zoom a nudge above a lifted launcher sat on the header's Search
   * and Cart) and, on a phone or at the end of the page, none of its links
   * and buttons either (OV-10: on the team's demo theme the nudge sat on the
   * hero's "Help me choose"). Never below its own spot. 1px above the
   * launcher: the gap the default launcher (71px with its white mark) has
   * always had, so beside that one a bubble stays exactly where it was.
   * `force`: with no such spot, the lowest one clear of the pinned elements
   * will do -- for a bubble held back HOLD_MS already, or one showing.
   * Returns false when there is nowhere (the caller holds it back, or sets
   * it aside).
   */
  function placeBubble(b, i, force) {
    if (b.hidden || trigger.hidden) return true;
    bubbleLift[i] = 0;
    placeFloating();
    var own = parseFloat(getComputedStyle(b).bottom) || 0;   // its own spot on the shopper's screen
    var launcherTop = (parseFloat(getComputedStyle(trigger).bottom) || 0) + trigger.offsetHeight;
    var start = Math.max(launcherLift, Math.ceil(launcherTop + 1 - own));
    bubbleLift[i] = start;
    placeFloating();
    var screen = shopperScreen();
    var box = floatingBox(b);
    var room = box.top - screen.top - 8;
    if (room < 0) return false;   // the launcher is so high it leaves no room above it
    var lift = clearLift(box, Math.min(Math.floor(screen.height * 0.25), room),
      isPhoneNudge() || pageAtEnd(), 8, force ? 'pinned' : '');
    if (lift < 0) return false;
    if (lift) {
      bubbleLift[i] = start + lift;
      placeFloating();
      b.style.setProperty('--quynt-rise', lift + 'px');
    } else {
      b.style.removeProperty('--quynt-rise');
    }
    return true;
  }

  /**
   * A bubble already showing, placed again as the launcher moves: set aside
   * (hidden, still counted as shown) while it has nowhere to go, back once
   * it has.
   */
  function settleBubble(b, i) {
    if (b.hidden) return;
    var ok = placeBubble(b, i, true);
    if (ok) b.classList.remove('quynt-nudge--aside');
    else b.classList.add('quynt-nudge--aside');
  }

  /**
   * Held back: a bubble whose turn came with nowhere to go (placeBubble) is
   * not shown, counted or logged. It gets another look whenever the page
   * moves (avoidLauncherCollision), and after HOLD_MS it may cover the
   * store's ordinary links and buttons (never its pinned ones): held until
   * the page moved, a Dawn-style product grid (every card a link) held the
   * phone's nudge on every page for good (review). `retry` shows it again.
   */
  var HOLD_MS = 3000;
  var heldSince = [0, 0];
  var holdTimer = [null, null];
  function holdBubble(i, retry) {
    if (heldSince[i]) return;
    heldSince[i] = Date.now();
    holdTimer[i] = setTimeout(retry, HOLD_MS + 50);
  }
  function heldLong(i) {
    return !!heldSince[i] && Date.now() - heldSince[i] >= HOLD_MS;
  }
  function releaseBubble(i) {
    heldSince[i] = 0;
    clearTimeout(holdTimer[i]);
  }

  /**
   * The launcher's or a bubble's box as laid out, in client coordinates:
   * without a hover, pulse or show/hide transform (offsetLeft/offsetTop of
   * a fixed element ignore transforms), and wherever a classic scrollbar
   * puts the page's right edge.
   */
  function floatingBox(el) {
    var w = el.offsetWidth, h = el.offsetHeight, left, top;
    if (el.offsetParent === null && getComputedStyle(el).position === 'fixed') {
      left = el.offsetLeft;
      top = el.offsetTop;
    } else {
      var r = el.getBoundingClientRect();
      left = r.left;
      top = r.top;
    }
    return { left: left, top: top, right: left + w, bottom: top + h, width: w, height: h };
  }

  /**
   * How far above its spot `box` goes (px, 0 to `max`): the lowest spot
   * where it covers none of the store's pinned elements and -- with
   * `controls` -- none of its links and buttons (scanBlockers), `gap` px
   * above whatever it clears. `extra`: one more blocker (a focused control).
   * With no such spot, `fallback` 'pinned': the lowest spot clear of the
   * pinned elements alone; 'reach' (the launcher): that, or else as far
   * above the pinned elements as `max` allows, a step at a time; otherwise
   * -1. The spot the box is in is looked at first: when it is clear, that
   * is all (the usual case, and the cheapest).
   */
  function clearLift(box, max, controls, gap, fallback, extra) {
    var found = scanBlockers(box.left, box.right, box.top, box.bottom, controls, box.height);
    var onIt = extra && extra.top < box.bottom - 0.5 && extra.bottom > box.top + 0.5;
    if (!found.length && !onIt) return 0;
    if (extra) found.push(extra);   // under it or not, it limits the spots above
    max = Math.floor(max);
    if (max > 0) {
      found = found.concat(scanBlockers(box.left, box.right, box.top - max, box.top, controls, box.height));
    }
    var tries = [0];
    found.forEach(function (b) {
      var d = Math.ceil(box.bottom - b.top + gap);
      if (d > 0 && d <= max && tries.indexOf(d) < 0) tries.push(d);
    });
    tries.sort(function (a, b) { return a - b; });
    function firstClear(all) {
      for (var t = 0; t < tries.length; t++) {
        var top = box.top - tries[t], bottom = box.bottom - tries[t], clear = true;
        for (var k = 0; k < found.length && clear; k++) {
          if ((all || found[k].pinned) && found[k].top < bottom - 0.5 && found[k].bottom > top + 0.5) clear = false;
        }
        if (clear) return tries[t];
      }
      return -1;
    }
    var lift = firstClear(true);
    if (lift < 0 && fallback) lift = firstClear(false);
    if (lift >= 0 || fallback !== 'reach') return lift;
    // Nowhere clear: step above the highest pinned element under it, a few
    // times, while that stays within `max` (a back-to-top arrow stacked over
    // a WhatsApp bubble).
    lift = 0;
    for (var pass = 0; pass < 3; pass++) {
      var next = lift;
      found.forEach(function (b) {
        if (b.pinned && b.top < box.bottom - lift && b.bottom > box.top - lift) next = Math.max(next, Math.ceil(box.bottom - b.top + gap));
      });
      if (next <= lift || next > max) break;
      lift = next;
    }
    return lift;
  }

  var HOST_CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';

  /** One of the widget's own floating pieces (not an inline entry in the page). */
  function isFloatingOurs(el) {
    return trigger.contains(el) || nudge.contains(el) || continuePill.contains(el) || overlay.contains(el);
  }

  /** The page is scrolled as far down as it goes (or does not scroll). */
  function pageAtEnd() {
    var de = document.scrollingElement || document.documentElement;
    return (window.pageYOffset || de.scrollTop || 0) + window.innerHeight >= de.scrollHeight - 2;
  }

  /**
   * The store's elements in a column of the screen (left..right,
   * top..bottom) that something floating there must not cover, as
   * {top, bottom, pinned}: anything pinned to the screen (fixed, or sticky
   * and stuck; under 40% of the screen tall: a full-height drawer is not in
   * the way, its controls are), and the store's own link or button that a
   * tap there would reach, where scrolling cannot move it away -- anywhere
   * with `controls` (the end of the page, a phone's bubbles), and inside a
   * pinned panel unless it scrolls in there -- and that `boxH` could hide
   * (under twice its height: a link the size of a product card stays in
   * reach around it; hitArea). Sampled over the whole column, its edges
   * included: every 24px across, and down every 24px for pinned things
   * (bars and buttons) or every 12px when the store's links count (a line
   * of text is short).
   */
  function scanBlockers(left, right, top, bottom, controls, boxH) {
    var out = [], keys = [];
    if (bottom - top < 1 || right - left < 1) return out;
    var xs = gridSteps(left, right, 24), ys = gridSteps(top, bottom, controls ? 12 : 24);
    var nodes = [], pins = [];   // elements already looked at, and the pinned element each is in (or null)
    var roomy = [];              // controls in reach around us (a stretched link's card): not looked at again
    var tall = fixedFrame().h * 0.4;
    function add(key, r, pinned) {
      var k = keys.indexOf(key);
      if (k < 0) { keys.push(key); out.push({ top: r.top, bottom: r.bottom, pinned: pinned }); return; }
      out[k].top = Math.min(out[k].top, r.top);
      out[k].bottom = Math.max(out[k].bottom, r.bottom);
      out[k].pinned = out[k].pinned || pinned;   // a pinned button (a WhatsApp bubble) is both
    }
    for (var xi = 0; xi < xs.length; xi++) for (var yi = 0; yi < ys.length; yi++) {
      var x = xs[xi], y = ys[yi];
      var stack = document.elementsFromPoint(x, y);
      var first = true;
      for (var s = 0; s < stack.length; s++) {
        var el = stack[s];
        if (el === document.documentElement || el === document.body || isFloatingOurs(el)) continue;
        var pin = pinnedAround(el, nodes, pins);
        if (first) {
          first = false;
          var c = (controls || pin) && el.closest(HOST_CONTROLS);
          if (c && roomy.indexOf(c) < 0 && !isFloatingOurs(c) && (controls || !scrollsIn(c, pin))) {
            var area = hitArea(c, el, x, y);
            if (area.bottom - area.top < boxH * 2) add(c, area, false);
            else roomy.push(c);
          }
        }
        if (pin) {
          var pr = pin.getBoundingClientRect();
          // A pinned wrapper can be smaller than what it holds (a zero-height
          // bar with the buttons hanging out of it): what was hit counts too.
          if (!inside(pr, x, y)) pr = union(pr, el.getBoundingClientRect());
          if (pr.bottom - pr.top < tall) add(pin, pr, true);
        }
      }
    }
    return out;
  }

  /**
   * `c` scrolls inside its pinned ancestor `pin` (a drawer's list of lines,
   * an app shell that is one fixed scroller): the shopper can scroll it out
   * from under us, so it is not a blocker the way the drawer's Check out is.
   */
  function scrollsIn(c, pin) {
    for (var n = c; n; n = n.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return true;
      if (n === pin) break;
    }
    return false;
  }

  /** `el`'s pinned ancestor (itself included), or null; `nodes`/`pins` remember the ones already looked at. */
  function pinnedAround(el, nodes, pins) {
    var path = [], pin = null;
    for (var n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      var seen = nodes.indexOf(n);
      if (seen >= 0) { pin = pins[seen]; break; }
      path.push(n);
      var cs = getComputedStyle(n);
      if (cs.position === 'fixed' || (cs.position === 'sticky' && stuckSticky(n, cs))) { pin = n; break; }
    }
    for (var k = 0; k < path.length; k++) { nodes.push(path[k]); pins.push(pin); }
    return pin;
  }

  /**
   * What a tap on the store's control `c` reaches, where `el` (in it) was
   * hit at (x, y), as {top, bottom}: its own box, or -- for a stretched link
   * (Shopify Dawn's card heading, Bootstrap's .stretched-link: an absolutely
   * placed ::after over the whole card) -- the box that ::after fills, the
   * whole card: the card is in reach around anything on it. Before this, a
   * card's title (the link's own box) counted as a small control, the phone
   * nudge was held on every such grid and, where the title sat below the
   * nudge, lifted DOWN off the screen (review). Never less than the point
   * hit.
   */
  function hitArea(c, el, x, y) {
    var r = c.getBoundingClientRect();
    var a = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    if (stretchedLink(c)) {
      var n = c;
      for (; n && n !== document.body; n = n.parentElement) {
        var cs = getComputedStyle(n);
        if (cs.position !== 'static' || cs.transform !== 'none') break;
      }
      if (!n || n === document.body) return { top: -1e6, bottom: 1e6 };   // the page's own box: the whole page
      if (n !== c) a = union(a, n.getBoundingClientRect());
    }
    if (!inside(a, x, y)) {
      var er = el.getBoundingClientRect();
      a = union(a, inside(er, x, y) ? er : { top: y, bottom: y, left: x, right: x });
    }
    return a;
  }

  /** The control has an absolutely placed ::before or ::after (the stretched-link pattern). */
  function stretchedLink(c) {
    try {
      var sides = ['::after', '::before'];
      for (var i = 0; i < sides.length; i++) {
        var ps = getComputedStyle(c, sides[i]);
        if ((ps.position === 'absolute' || ps.position === 'fixed') && ps.content && ps.content !== 'none' && ps.content !== 'normal') return true;
      }
    } catch (_) { /* no pseudo-element styles */ }
    return false;
  }

  function inside(r, x, y) {
    return x >= r.left - 0.5 && x <= r.right + 0.5 && y >= r.top - 0.5 && y <= r.bottom + 0.5;
  }
  function union(a, b) {
    return { top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
      left: Math.min(a.left, b.left), right: Math.max(a.right, b.right) };
  }

  /** Points every `step` px from `a` to `b`, 1px in from both ends. */
  function gridSteps(a, b, step) {
    var out = [];
    for (var p = a + 1; p < b - 1; p += step) out.push(p);
    out.push(b - 1);
    return out;
  }

  /**
   * A sticky element stuck where it is: resting on its `bottom` offset from
   * the viewport's bottom edge, or on its `top` one from the top (a sticky
   * header: pinned there for as long as the shopper scrolls on).
   */
  function stuckSticky(node, cs) {
    return stuckToBottom(node, cs) || stuckToTop(node, cs);
  }

  /** One collision check per burst of events (resize, scroll, clicks...), `ms` after the last. */
  var collisionTimer = null;
  function recheckLauncher(ms) {
    clearTimeout(collisionTimer);
    collisionTimer = setTimeout(avoidLauncherCollision, ms);
  }

  /** A sticky element resting on its `bottom` offset from the viewport's bottom edge. */
  function stuckToBottom(node, cs) {
    var offset = parseFloat(cs.bottom);
    return !isNaN(offset) && Math.abs(node.getBoundingClientRect().bottom - (window.innerHeight - offset)) < 2;
  }

  /** A sticky element resting on its `top` offset from the viewport's top edge. */
  function stuckToTop(node, cs) {
    var offset = parseFloat(cs.top);
    return !isNaN(offset) && Math.abs(node.getBoundingClientRect().top - offset) < 2;
  }

  /**
   * WCAG 2.4.11 (focus not obscured): a store control that has keyboard
   * focus is never under the launcher, the nudge or the pill (overlap audit
   * OV-08). The browser scrolls a focused control only just into view -- to
   * the bottom edge, where the launcher is. The nudge and the pill step
   * aside (offers, not controls); the page scrolls the control clear of the
   * launcher where it can, and where it cannot -- at the end of the page,
   * or inside the store's own pinned panel (a cart drawer: scrolling the
   * page behind it moves nothing) -- the launcher moves up above it
   * (focusedHost, avoidLauncherCollision). Keyboard focus only: a tap or
   * click moves nothing, the text fields included (they match
   * :focus-visible on a tap too, and a tap on one scrolled the page).
   */
  var pointerAt = 0;
  function notePointer() { pointerAt = Date.now(); }
  function keepFocusClear(e) {
    var t = e.target;
    if (!mounted || isOpen || !t || t.nodeType !== 1 || isFloatingOurs(t)) return;
    if (Date.now() - pointerAt < 800) return;
    try { if (!t.matches(':focus-visible')) return; } catch (_) { /* no :focus-visible: treat it as the keyboard */ }
    // After the browser has scrolled it into view.
    setTimeout(function () {
      try {
        if (document.activeElement !== t) return;
        var r = t.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        if (meets(r, nudge)) autoHideNudge('host_focus');
        if (continueShownAt && meets(r, continuePill)) hideContinuePill();
        if (trigger.hidden || !meets(r, trigger)) return;
        if (!pinnedAround(t, [], [])) {
          var de = document.scrollingElement || document.documentElement;
          var room = de.scrollHeight - window.innerHeight - (window.pageYOffset || de.scrollTop || 0);
          var by = Math.min(Math.ceil(r.bottom - trigger.getBoundingClientRect().top + 12), room, Math.floor(r.top));
          if (by > 0) {
            try { window.scrollBy({ top: by, left: 0, behavior: 'instant' }); } catch (_) { window.scrollBy(0, by); }
          }
        }
        focusedHost = t;
        avoidLauncherCollision();
      } catch (_) { /* never let layout probing break the widget */ }
    }, 0);
  }
  /** The launcher comes back down once the control it cleared has lost focus. */
  function focusLeft(e) {
    if (!focusedHost || e.target !== focusedHost) return;
    setTimeout(function () {
      if (document.activeElement === focusedHost) return;
      focusedHost = null;
      avoidLauncherCollision();
    }, 0);
  }

  /**
   * The focused store control (focusedHost) as a blocker for the launcher
   * at `box` ({top, bottom, pinned}), while it still has focus and is in
   * the launcher's column; null otherwise.
   */
  function focusedHostBlocker(box) {
    if (!focusedHost) return null;
    if (document.activeElement !== focusedHost || !focusedHost.isConnected) { focusedHost = null; return null; }
    var r = focusedHost.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= box.left || r.left >= box.right) return null;
    return { top: r.top, bottom: r.bottom, pinned: true };
  }

  /** The element is shown and its box meets `r`. */
  function meets(r, el) {
    if (el.hidden) return false;
    var b = el.getBoundingClientRect();
    return b.width > 0 && Math.min(r.right, b.right) - Math.max(r.left, b.left) > 0.5 &&
      Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 0.5;
  }

  /**
   * Apply per-merchant display settings from /api/widget-config.
   *
   * Every key the server sends is optional here: an older widget simply
   * ignores settings it does not know about, so the server can add a toggle
   * without a coordinated widget release.
   */
  /** The launcher's accessible name: its visible label first (D-144). */
  function launcherName() {
    var label = String(CONFIG.launcher_label || '').trim();
    return label ? label + ', open chat' : 'Open AI assistant';
  }

  /**
   * The merchant's placeholder, as much of it as the message field shows:
   * cut at a word with an ellipsis when the field is narrower than the
   * whole. "Ask about plants, pots, delivery, care or anything else…" needs
   * 398px at 16px, and a phone's field has 270 (overlap audit OV-16); the
   * font cannot shrink (under 16px iOS zooms the page on focus). Measured
   * with the field's own font as it is laid out now: on open, on resize,
   * after an answer. Not while an answer is on its way ("One moment…").
   */
  var measureCtx = null;
  function showPlaceholder() {
    if (isSending) return;
    inputField.placeholder = fitToField(CONFIG.placeholder || 'Ask me anything...');
  }
  function fitToField(text) {
    try {
      var cs = getComputedStyle(inputField);
      var room = inputField.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 1;
      if (!(room > 0)) return text;
      measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
      measureCtx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      var spacing = parseFloat(cs.letterSpacing) || 0;
      var width = function (t) { return measureCtx.measureText(t).width + spacing * t.length; };
      if (width(text) <= room) return text;
      var words = String(text).split(/\s+/);
      while (words.length > 1) {
        words.pop();
        var cut = words.join(' ').replace(/[\s,;:.\u2013\u2014-]+$/, '') + '\u2026';
        if (width(cut) <= room) return cut;
      }
      return text;
    } catch (_) { return text; }
  }

  // CONFIG as the widget ships it, before any config was applied: a key a
  // later config no longer sets (null, or absent) goes back to this, not to
  // whatever an earlier config on the same page had set (a fresh config
  // re-applied over a stale one, see applyFreshConfig).
  function parseHostColor(bg) {
    if (!bg || bg === 'transparent') return null;
    var ok = /oklch\(\s*([\d.]+%?)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:deg|rad|turn)?(?:\s*\/\s*([\d.]+%?))?\s*\)/i.exec(bg);
    if (ok) {
      var L = ok[1].indexOf('%') !== -1 ? parseFloat(ok[1]) / 100 : parseFloat(ok[1]);
      var C = parseFloat(ok[2]);
      var H = parseFloat(ok[3]) * Math.PI / 180;
      var a = ok[4] ? (ok[4].indexOf('%') !== -1 ? parseFloat(ok[4]) / 100 : parseFloat(ok[4])) : 1;
      var oa = C * Math.cos(H), ob = C * Math.sin(H);
      var l_ = L + 0.3963377774 * oa + 0.2158037573 * ob;
      var m_ = L - 0.1055613458 * oa - 0.0638541728 * ob;
      var s_ = L - 0.0894841775 * oa - 1.2914855480 * ob;
      var l3 = l_ * l_ * l_, m3 = m_ * m_ * m_, s3 = s_ * s_ * s_;
      var toSrgb = function (c) {
        c = Math.max(0, Math.min(1, c));
        return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
      };
      return [
        toSrgb(+4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
        toSrgb(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
        toSrgb(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3),
        a
      ];
    }
    var srgb = /color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i.exec(bg);
    if (srgb) {
      return [Math.round(+srgb[1] * 255), Math.round(+srgb[2] * 255), Math.round(+srgb[3] * 255), srgb[4] !== undefined ? +srgb[4] : 1];
    }
    var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i.exec(bg);
    if (!m) return null;
    return [+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1];
  }

  function isHostPageDark() {
    try {
      var layers = [document.body, document.documentElement];
      if (typeof document.elementsFromPoint === 'function') {
        var x = (CONFIG.position === 'bottom-left' || CONFIG.launcher_position === 'left')
          ? 80 : Math.max(40, window.innerWidth - 80);
        var y = Math.max(40, window.innerHeight - 120);
        var pts = document.elementsFromPoint(x, y) || [];
        var hostEls = [];
        for (var p = 0; p < pts.length; p++) {
          var node = pts[p];
          if (node && node.closest && node.closest('.quynt-overlay, .quynt-trigger, .quynt-nudge')) continue;
          hostEls.push(node);
        }
        if (hostEls.length) {
          if (hostEls.indexOf(document.body) === -1 && document.body) hostEls.push(document.body);
          if (hostEls.indexOf(document.documentElement) === -1 && document.documentElement) hostEls.push(document.documentElement);
          layers = hostEls;
        }
      }
      var acc = [255, 255, 255];
      for (var i = layers.length - 1; i >= 0; i--) {
        if (!layers[i]) continue;
        var parsed = parseHostColor(getComputedStyle(layers[i]).backgroundColor);
        if (!parsed || parsed[3] <= 0) continue;
        var a = parsed[3];
        acc = [
          parsed[0] * a + acc[0] * (1 - a),
          parsed[1] * a + acc[1] * (1 - a),
          parsed[2] * a + acc[2] * (1 - a)
        ];
      }
      return luminance(acc) < 0.25;
    } catch (_) { return false; }
  }

  var lastPalette = null;
  function syncThemeTokens() {
    var theme = CONFIG.widget_theme;
    if (theme !== 'classic' && theme !== 'warm' && theme !== 'dark' && theme !== 'glass') theme = 'classic';
    var compactMqMatch = compactQuery ? compactQuery.matches
      : (typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 641px) and (min-height: 401px)').matches);
    var compactGlassActive = theme === 'glass' && compactMqMatch
      && overlay.classList.contains('quynt-overlay--compact')
      && !overlay.classList.contains('quynt-overlay--docked');
    var glassDark = compactGlassActive && isHostPageDark();
    overlay.classList.toggle('quynt-theme-warm', theme === 'warm');
    overlay.classList.toggle('quynt-theme-dark', theme === 'dark');
    overlay.classList.toggle('quynt-theme-glass', theme === 'glass');
    overlay.classList.toggle('quynt-theme-glass--dark', glassDark);

    var useDarkAccent = theme === 'dark' || glassDark;
    var darkAccentVal = lastPalette ? lastPalette.darkAccent : '#F2703A';
    var darkOnMarkVal = lastPalette ? lastPalette.darkOnMark : '#000000';
    if (useDarkAccent) {
      overlay.style.setProperty('--quynt-brand-text', darkAccentVal);
      overlay.style.setProperty('--quynt-accent-text', darkAccentVal);
      overlay.style.setProperty('--quynt-brand-dark', darkAccentVal);
      overlay.style.setProperty('--quynt-mark', darkAccentVal);
      overlay.style.setProperty('--quynt-on-mark', darkOnMarkVal);
    } else if (lastPalette) {
      overlay.style.setProperty('--quynt-brand-text', lastPalette.text);
      overlay.style.setProperty('--quynt-accent-text', lastPalette.text);
      overlay.style.setProperty('--quynt-brand-dark', lastPalette.text);
      overlay.style.setProperty('--quynt-mark', lastPalette.mark);
      overlay.style.setProperty('--quynt-on-mark', lastPalette.onMark);
    } else {
      ['--quynt-brand-text', '--quynt-accent-text', '--quynt-brand-dark', '--quynt-mark', '--quynt-on-mark'].forEach(function (prop) {
        overlay.style.removeProperty(prop);
      });
    }
  }

  var shippedConfig = null;
  function applyConfig(data) {
    if (!data) return;
    if (!shippedConfig) shippedConfig = JSON.parse(JSON.stringify(CONFIG));
    Object.keys(CONFIG).forEach(function (k) {
      if (data[k] !== undefined && data[k] !== null) CONFIG[k] = data[k];
      else CONFIG[k] = shippedConfig[k];
    });

    var brand = CONFIG.brand_color;
    if (brand && String(brand).trim().toLowerCase() === SERVED_DEFAULT_BRAND) brand = null;
    var palette = brand ? brandPalette(brand) : null;
    lastPalette = palette;
    // The launcher and nudge are siblings of the overlay, not inside it,
    // so setting this on the overlay alone left the most visible element
    // in the default colour. Every brand token is derived (D-124): the
    // accent is the brand itself (nothing stays orange), text on it is
    // black or white by contrast, and the brand as text on the light
    // surfaces is a shade of it dark enough to read. With no brand of its
    // own the merchant gets the default palette -- including after a saved
    // config had themed it (the tokens are removed, not left behind).
    var themed = [overlay, trigger, nudge].concat(
      Array.prototype.slice.call(document.querySelectorAll('.quynt-inline')));
    var tokens = palette ? {
      '--quynt-brand': palette.brand, '--quynt-accent': palette.brand,
      '--quynt-accent-light': palette.brand, '--quynt-on-brand': palette.onBrand,
      '--quynt-brand-text': palette.text, '--quynt-accent-text': palette.text,
      '--quynt-brand-dark': palette.text, '--quynt-dark-accent': palette.darkAccent,
      '--quynt-mark': palette.mark, '--quynt-on-mark': palette.onMark,
      // The face's rim, for the face launcher only: the icon launcher has none.
      '--quynt-face-rim': isFaceLauncher() ? palette.rim : '',
      '--quynt-brand-scrim': palette.onBrand === '#FFFFFF' ? 'rgba(0, 0, 0, 0.28)' : 'rgba(255, 255, 255, 0.6)',
    } : null;
    themed.forEach(function (el) {
      ['--quynt-brand', '--quynt-accent', '--quynt-accent-light', '--quynt-on-brand',
       '--quynt-brand-text', '--quynt-accent-text', '--quynt-brand-dark', '--quynt-dark-accent',
       '--quynt-mark', '--quynt-on-mark', '--quynt-face-rim', '--quynt-brand-scrim'].forEach(function (prop) {
        if (tokens && tokens[prop]) el.style.setProperty(prop, tokens[prop]);
        else el.style.removeProperty(prop);
      });
    });
    syncThemeTokens();

    // Mirrored to the left corner by the box-owned position: "bottom-left"
    // (desktop and phones) OR the control-plane-owned launcher_position:
    // "left" (same effect, either source wins).
    var left = CONFIG.position === 'bottom-left' || CONFIG.launcher_position === 'left';
    trigger.classList.toggle('quynt-pos-left', left);
    nudge.classList.toggle('quynt-pos-left', left);
    continuePill.classList.toggle('quynt-pos-left', left);
    // launcher_position 'center' (section 8c): the CSS applies it only to a
    // phone held upright, where isCenterLauncher() is true.
    var center = CONFIG.launcher_position === 'center';
    [trigger, nudge, continuePill, overlay].forEach(function (el) {
      el.classList.toggle('quynt-pos-center', center);
    });
    watchCenterLauncher();
    // The bubbles sit a little higher over the bigger face (see the CSS).
    nudge.classList.toggle('quynt-nudge--face', isFaceLauncher());
    continuePill.classList.toggle('quynt-nudge--face', isFaceLauncher());
    avoidLauncherCollision();

    // Re-evaluate cart icon visibility now that show_cart is known --
    // updateCartBadge() already encodes "count > 0 AND show_cart !== false"
    // as the single rule, so this also covers a services merchant
    // (show_cart: false) whose returning visitor had cart items from
    // before this config response came back.
    updateCartBadge();

    var input = overlay.querySelector('.quynt-input-area__field');
    if (input && CONFIG.placeholder) showPlaceholder();

    // White-label (non-negotiable #9). Default is OFF: the merchant's
    // storefront shows the merchant's name, never the platform's.
    var triggerLabel = trigger.querySelector('.quynt-trigger__label');
    if (triggerLabel) triggerLabel.textContent = CONFIG.launcher_label || 'Ask AI';
    trigger.setAttribute('aria-label', launcherName());

    renderMarks();

    var logoEl = overlay.querySelector('.quynt-header__logo');
    var poweredEl = overlay.querySelector('.quynt-poweredby');
    if (CONFIG.show_platform_branding) {
      if (logoEl) { logoEl.textContent = 'Hollou'; logoEl.hidden = false; }
      if (poweredEl) {
        poweredEl.innerHTML =
          'Powered by <a href="https://hollou.ai" target="_blank" rel="noopener">Hollou.ai</a>';
      }
    } else {
      if (logoEl) { logoEl.textContent = ''; logoEl.hidden = true; }
      if (poweredEl) renderPoweredBy(poweredEl);
    }

    renderCallBar();
    updateLauncherPresence();
    updateCompactPanel();
    startFaceIdle();
    // The layout may have changed (a fresh config after a saved one).
    reflowPanel();
  }

  /**
   * The launcher's and the header's mark (D-036, D-109). The platform's
   * spark only for a merchant that opted in to platform branding: in the
   * header, and on the launcher too unless the launcher is the face (an
   * explicit launcher_style 'face' always keeps the face). Otherwise the
   * header shows the merchant's own logo (logo_url), then the assistant's
   * avatar, then a monogram of the merchant's name, and the launcher the
   * face or a plain chat icon.
   */
  function renderMarks() {
    var tMark = trigger.querySelector('.quynt-trigger__mark');
    var hMark = overlay.querySelector('.quynt-header__mark');
    trigger.classList.toggle('quynt-trigger--face', isFaceLauncher());
    trigger.classList.toggle('quynt-trigger--peek', isPeekLauncher());
    nudge.classList.toggle('quynt-nudge--peek', isPeekLauncher());
    if (!isPeekLauncher()) {
      trigger.style.removeProperty('--quynt-peek-gap');
      nudge.style.removeProperty('--quynt-peek-gap');
      ['quynt-peek--centred', 'quynt-peek--lifted', 'quynt-peek--talking'].forEach(function (c) { trigger.classList.remove(c); });
      nudge.classList.remove('quynt-peek--lifted');
      // A live config change away from "peek" (control_plane_sync) must stop
      // the rotation too -- otherwise it keeps swapping the bubble's text
      // and answering taps as a question to ask, under a trigger that no
      // longer renders as peek at all.
      stopNudgeQuestions();
      peekAsk = null;
    }
    if (!isFaceLauncher()) {
      // A saved face config, then the icon: where its eyes looked goes too.
      trigger.style.removeProperty('--quynt-gx');
      trigger.style.removeProperty('--quynt-gy');
    }
    renderSendMark();
    if (tMark && isFaceLauncher()) {
      var peekShape = !!tMark.querySelector('.quynt-face--peekshape');
      if (!tMark.querySelector('.quynt-face') || peekShape !== isPeekLauncher()) {
        tMark.className = 'quynt-trigger__mark';
        tMark.innerHTML = faceSvg();
      }
      placePeek();
      watchPeek();
    } else if (tMark && CONFIG.show_platform_branding) {
      tMark.className = 'quynt-trigger__mark';
      tMark.innerHTML = '<span class="quynt-trigger__spin"><img src="' + HOLLOU_MARK_SRC + '" alt="" /></span>';
    } else if (tMark) {
      tMark.className = 'quynt-trigger__mark quynt-mark--neutral';
      tMark.innerHTML = ICON_CHAT;
    }
    if (CONFIG.show_platform_branding) {
      if (hMark) {
        hMark.className = 'quynt-header__mark';
        hMark.innerHTML = '<img src="' + HOLLOU_MARK_SRC + '" alt="" />';
      }
      return;
    }
    if (!hMark) return;
    var src = CONFIG.logo_url || CONFIG.assistant_avatar_url;
    var initial = ((merchantName || '').trim().charAt(0) || '').toUpperCase();
    hMark.innerHTML = '';
    // The peek character is the assistant's face in the header too, unless
    // the store has its own logo or avatar there.
    if (isPeekLauncher() && !(src && safeUrl(src) !== '#')) {
      hMark.className = 'quynt-header__mark quynt-mark--peek';
      hMark.innerHTML = PEEK_SVG;
      return;
    }
    if (src && safeUrl(src) !== '#') {
      hMark.className = 'quynt-header__mark quynt-mark--logo';
      var img = document.createElement('img');
      img.src = safeUrl(src);
      img.alt = '';
      img.addEventListener('error', function () {
        img.remove();
        hMark.className = 'quynt-header__mark quynt-mark--mono';
        hMark.textContent = initial;
        if (!initial) { hMark.className = 'quynt-header__mark quynt-mark--neutral'; hMark.innerHTML = ICON_CHAT; }
      });
      hMark.appendChild(img);
    } else if (initial) {
      hMark.className = 'quynt-header__mark quynt-mark--mono';
      hMark.textContent = initial;
    } else {
      hMark.className = 'quynt-header__mark quynt-mark--neutral';
      hMark.innerHTML = ICON_CHAT;
    }
  }

  /**
   * Fire-and-forget analytics event (widget open/close, product click,
   * add to cart) so the merchant dashboard can show a full session
   * timeline, not just the chat messages. Never blocks or surfaces
   * errors to the visitor — same "swallow and move on" approach as the
   * widget-config fetch in init().
   * Endpoint: POST {API_BASE}/api/analytics/event
   */
  function logEvent(eventType, extra, opts) {
    var payload = {
      merchant_api_key: MERCHANT_KEY,
      visitor_id: visitorId,
      conversation_id: conversationId || null,
      event_type: eventType
    };
    if (extra) {
      if (extra.product_id) payload.product_id = extra.product_id;
      if (extra.metadata) payload.metadata = extra.metadata;
    }
    // keepalive: the request outlives the page (an event sent just before
    // navigating away, such as checkout_redirect).
    fetch(API_BASE + '/api/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: !!(opts && opts.keepalive)
    }).catch(function () { /* silently ignore — analytics is best-effort */ });
  }

  /**
   * Send a message to the QUYNT API and stream the response in as it's
   * generated, appending text token-by-token instead of waiting for the
   * full reply — keeps latency feeling responsive on slower LLM turns.
   * Endpoint: POST {API_BASE}/api/chat/stream (SSE)
   */
  /**
   * A question the widget asks for the shopper (a card's "Tell me more"):
   * now, or -- while an answer is still coming in, when sendMessage drops
   * a message -- as soon as that answer is done. The last one asked wins.
   * `sent` runs once it has gone.
   */
  var askAfterAnswer = null;
  function askWhenFree(text, sent) {
    if (isSending) {
      askAfterAnswer = { text: text, sent: sent };
      return;
    }
    sendMessage(text, false);
    if (sent) sent();
  }

  /** Its cards went (clearChat): a question waiting for the answer is not
      sent after all; its button says what it said. */
  function dropAskAfterAnswer() {
    var asked = askAfterAnswer;
    askAfterAnswer = null;
    if (asked && asked.sent) asked.sent();
  }

  function sendMessage(text, keepFocus, isRetry) {
    if (!text || !text.trim() || isSending || Date.now() < rateLimitedUntil) return;
    if (!isRetry) sendFaceWink();
    // The earlier turns are still on their way (HOLLOU.ask, a
    // [data-hollou-ask] button, or a quick shopper): send once they are on
    // screen, so the question comes after them, not above them.
    //
    // Review: the waiting message used to do nothing visible -- the text
    // stayed in the box, no bubble, Send still enabled -- for up to
    // THREAD_FETCH_MS. Now it shows at once (faded, "queued") and Send waits;
    // a second message stays in the box until the first has gone.
    if (threadLoading) {
      if (sendAfterThread) return;
      sendAfterThread = [text, keepFocus, isRetry];
      if (!isRetry) {
        appendUserMessage(text.trim());
        if (chatArea.lastChild) chatArea.lastChild.classList.add('quynt-msg--queued');
        inputField.value = '';
      }
      sendBtn.disabled = true;
      return;
    }
    text = text.trim();
    var focusedBefore = document.activeElement;

    // Clear suggestion chips after first interaction
    suggestions.innerHTML = '';

    // Show user message (a Retry resends the one already on screen)
    if (!isRetry) appendUserMessage(text);
    inputField.value = '';
    // Only re-focus when the send genuinely came from the keyboard already
    // being open (typed + Enter/Send). A chip/card/calculator send passes
    // keepFocus:false -- forcing focus there pops the mobile keyboard the
    // visitor never asked for, shrinking the visible viewport just as the
    // answer streams in and leaving it scrolled out of view above the
    // fold (reported: tapping a suggestion "does nothing" on mobile).
    if (keepFocus !== false) inputField.focus();

    // A pure "thanks" close has nothing to look up — reply instantly with
    // a canned response instead of hitting the API (and skip the "still
    // working on it" filler entirely, since there's no wait to fill here).
    if (!isRetry && THANKS_ONLY_PATTERN.test(text)) {
      appendAiMessage(THANKS_REPLIES[Math.floor(Math.random() * THANKS_REPLIES.length)]);
      if (focusLost(focusedBefore)) parkFocus();
      return;
    }

    // Disable input while waiting
    isSending = true;
    sendBtn.disabled = true;
    setFaceThinking(true);
    updateFreshBtn();
    // A chip that was just cleared, or Send that was just disabled, took the
    // keyboard focus with it (D-143).
    if (keepFocus === false && focusLost(focusedBefore)) parkFocus();
    else if (focusedBefore === sendBtn) parkFocus();

    lastUserMessage = text;
    // The pointer as this send found it: another tab that starts fresh or
    // moves to a new conversation meanwhile changes it (noteCompletedTurn).
    sendPtrRaw = safeGet('local', STORAGE_THREAD_KEY);
    threadMovedDuringSend = false;
    var payload = {
      merchant_api_key: MERCHANT_KEY,
      visitor_id: visitorId,
      conversation_id: conversationId,
      // The server continues a conversation only for the browser holding
      // its token (resume_token.may_continue); without it, a new one.
      resume_token: (threadAuth && threadAuth.cid === conversationId) ? threadAuth.token : undefined,
      message: text,
      // Path only (D-132): a query string or fragment can carry a search
      // term, an email from a newsletter link or a session token.
      page_url: pageUrlForServer(),
      page_title: document.title,
      // What they are looking at, so "will it fit?" is not answered with
      // "which product do you mean?" while they stare at it.
      page_context: pageContext()
    };

    var aiBubble = null;
    var accumulated = '';
    var doneData = null;
    // Set when the answer did not arrive whole (D-141): the stream closed
    // without its `done` event, stalled, or sent an error after some text.
    var interrupted = false;
    // Set when the request failed outright and a notice (not an answer) is
    // on screen: rate limited, unavailable, refused (D-030).
    var failedNotice = null;
    var retried503 = false;

    // The waiting indicator, shown until the first real token arrives. It
    // says what is actually happening, a few short TRUE lines in turn
    // (progressLines), instead of a bare "Thinking..." (Sparky teardown,
    // lane C: a spinner with no words reads as a hung page within seconds).
    // Lives entirely in this closure since only one send is ever in flight
    // at a time (isSending above).
    var fillerWrapperEl = null;
    var progressTimer = null;

    function stopEngagementFiller() {
      clearInterval(progressTimer);
      progressTimer = null;
      if (fillerWrapperEl && fillerWrapperEl.parentNode) {
        fillerWrapperEl.parentNode.removeChild(fillerWrapperEl);
      }
      fillerWrapperEl = null;
    }

    function showProgressLine(text) {
      var label = fillerWrapperEl && fillerWrapperEl.querySelector('.quynt-filler-text');
      if (!label) return;
      var line = document.createElement('span');
      line.className = 'quynt-filler-line';
      line.textContent = text;
      label.innerHTML = '';
      label.appendChild(line);
    }

    function startEngagementFiller() {
      var lines = progressLines();
      fillerWrapperEl = document.createElement('div');
      fillerWrapperEl.className = 'quynt-msg quynt-msg-ai quynt-msg-filler';
      fillerWrapperEl.innerHTML =
        '<div class="quynt-msg__bubble" dir="auto">' +
          // The platform's mark only where the merchant opted in (D-036).
          (CONFIG.show_platform_branding
            ? '<span class="quynt-filler-mark"><span class="quynt-filler-spin"><img src="' + HOLLOU_MARK_SRC + '" alt="" /></span></span>'
            : '') +
          // aria-hidden: the lines change every couple of seconds, and a
          // screen reader would read out each one. The status node says the
          // first line once instead (below), and the answer when it lands.
          '<span class="quynt-filler-text" aria-hidden="true"></span>' +
        '</div>';
      chatArea.appendChild(fillerWrapperEl);
      showProgressLine(lines[0]);
      announce(lines[0]);
      // Forward through the lines, then hold on the last: going round again
      // would say "Looking through the catalogue" a second time, which is
      // no longer true.
      var at = 0;
      progressTimer = setInterval(function () {
        if (at >= lines.length - 1) { clearInterval(progressTimer); progressTimer = null; return; }
        at++;
        showProgressLine(lines[at]);
      }, PROGRESS_LINE_MS);
      // The input says the answer is on its way too, greyed, where the
      // shopper is looking (their next question).
      inputField.placeholder = 'One moment\u2026';
      inputField.classList.add('quynt-input-area__field--busy');
      scrollToBottom();
    }

    startEngagementFiller();

    // A slow answer says so (D-029): at about 8 s with nothing on screen,
    // the indicator says it is still working, so a shopper waiting on a
    // slow model does not take it for a hung page. Said once to a screen
    // reader too; the lines before it were not.
    var slowTimer = setTimeout(function () {
      if (!fillerWrapperEl) return;
      clearInterval(progressTimer);
      progressTimer = null;
      showProgressLine('Still working on it\u2026');
      announce('Still working on it');
    }, SLOW_ANSWER_MS);

    function ensureBubble() {
      if (aiBubble) return;
      stopEngagementFiller();
      var wrapper = document.createElement('div');
      wrapper.className = 'quynt-msg quynt-msg-ai quynt-msg--said';
      wrapper.innerHTML = '<div class="quynt-msg__bubble" dir="auto"></div>';
      chatArea.appendChild(wrapper);
      aiBubble = wrapper.querySelector('.quynt-msg__bubble');
      scrollToBottom();
    }

    // Reveals the real answer as typing, rather than jumping by whatever-
    // sized chunk the network happened to deliver. Runs on its own timer,
    // decoupled from how fast SSE chunks arrive, and waits (briefly, then
    // re-checks) if it catches up before the network delivers more.
    //
    // It reveals a SHARE of what is still pending per tick, not one
    // character. One-character-per-tick at 12-24ms made the reveal, not the
    // model, the thing the shopper waited on: measured 2026-09-22, the
    // server streams a full answer in 2.6-3.8s end to end, but a 600-char
    // answer then took ~11s to finish typing, and a long one ~20s. Worse,
    // every tick re-rendered the WHOLE accumulated string, so cost grew
    // with the square of the answer's length and long answers visibly
    // laboured. Revealing a share keeps short answers typing at a readable
    // pace while long ones catch up instead of falling further behind.
    var revealedLength = 0;
    var revealTimer = null;
    var revealStarted = false;
    var streamFinished = false;
    var streamFinishedAt = 0;
    var finalized = false;

    function startRevealLoop() {
      if (revealStarted) return;
      revealStarted = true;
      revealTick();
    }

    // Roughly how many ticks the reveal should take to drain whatever is
    // pending. At ~16ms a tick that is about a third of a second of lag
    // behind the stream, whatever the answer's length.
    var REVEAL_TICKS_TO_DRAIN = 20;
    // Once the stream has ended, the rest is on screen within this (D-120):
    // the share-per-tick reveal alone trailed the last chunk by 0.6-1.4 s.
    var REVEAL_FINISH_MS = 300;

    // D-120: the bubble is two parts while it types. Finished blocks (text up
    // to the last blank line) are rendered once and appended; only the block
    // still being typed is re-rendered each frame. The whole answer is
    // rendered once more at the end, so a construct across a block boundary
    // still comes out right.
    var doneEl = null, tailEl = null, doneLength = 0;
    function paintReveal() {
      if (!doneEl) {
        aiBubble.innerHTML = '<div class="quynt-md-done"></div><div class="quynt-md-tail"></div>';
        doneEl = aiBubble.firstChild;
        tailEl = aiBubble.lastChild;
      }
      var shown = accumulated.slice(0, revealedLength);
      var cut = shown.lastIndexOf('\n\n');
      if (cut > doneLength) {
        doneEl.insertAdjacentHTML('beforeend', renderAiText(shown.slice(doneLength, cut)));
        doneLength = cut;
      }
      var tail = shown.slice(doneLength).replace(/^\n+/, '');
      tailEl.innerHTML = (tail ? renderAiText(tail, true) : '') +
        (prefersReducedMotion() ? '' : '<span class="quynt-filler-cursor"></span>');
    }

    // requestAnimationFrame while the page is on screen; a hidden tab gets
    // the whole text at once (it has nothing to animate for, and rAF waits).
    function nextReveal(delay) {
      if (document.visibilityState === 'hidden' || typeof requestAnimationFrame !== 'function') {
        revealTimer = setTimeout(revealTick, delay || 16);
      } else if (delay) {
        revealTimer = setTimeout(function () { requestAnimationFrame(revealTick); }, delay);
      } else {
        requestAnimationFrame(revealTick);
      }
    }

    function revealTick() {
      if (revealedLength < accumulated.length) {
        var pending = accumulated.length - revealedLength;
        var step = Math.max(1, Math.ceil(pending / REVEAL_TICKS_TO_DRAIN));
        if (streamFinished) {
          var framesLeft = Math.max(1, Math.floor((streamFinishedAt + REVEAL_FINISH_MS - Date.now()) / 16));
          step = Math.max(step, Math.ceil(pending / framesLeft));
        }
        // Reduce Motion (D-127), or a hidden tab: no typing, the text as it comes.
        if (prefersReducedMotion() || document.visibilityState === 'hidden') step = pending;
        revealedLength += step;
        paintReveal();
        scrollToBottom();
        nextReveal(0);
      } else if (!streamFinished) {
        // Caught up to what's arrived so far, but the network may still be
        // sending more — check back shortly rather than stalling.
        nextReveal(25);
      } else {
        aiBubble.innerHTML = renderAiText(accumulated);
        doneEl = tailEl = null;
        scrollToBottom();
        finalize();
      }
    }

    // Wraps up the exchange: applies the server's conversation_id/products
    // and re-enables the input. Called once the stream is fully finished
    // AND (if any real text arrived) the reveal has caught up to it — so
    // the customer sees the typing animation actually finish before the
    // product cards appear or they can send another message.
    function finalize() {
      if (finalized) return;
      finalized = true;
      clearTimeout(slowTimer);
      var focusedAtEnd = document.activeElement;
      // Whatever goes wrong while rendering the turn, the input comes back
      // (D-031): a throw in here used to leave Send disabled for good.
      try {
        finalizeTurn();
      } catch (e) {
        console.error('[chat widget] rendering the answer failed:', e);
      } finally {
        isSending = false;
        if (askAfterAnswer) {
          var asked = askAfterAnswer;
          askAfterAnswer = null;
          // Not into a chat the shopper has closed meanwhile.
          if (isOpen) setTimeout(function () { askWhenFree(asked.text, asked.sent); }, 0);
          else if (asked.sent) asked.sent();
        }
        setFaceThinking(false);
        sendBtn.disabled = Date.now() < rateLimitedUntil;
        try { updateFreshBtn(); if (threadCheckAfterSend || threadStale) recheckThreadAfterSend(); } catch (_) { /* ignore */ }
        showPlaceholder();
        inputField.classList.remove('quynt-input-area__field--busy');
        // The earlier offer's chips were replaced; a keyboard user on one
        // of them keeps a place in the chat (D-143).
        try { if (focusLost(focusedAtEnd)) parkFocus(); } catch (_) { /* ignore */ }
      }
    }

    function finalizeTurn() {
      if (accumulated) announce(plainAnswer(accumulated));

      // A turn that did not finish leaves the server with a question (and
      // perhaps part of an answer) this page cannot line up with what it
      // shows: the next refresh redraws the thread instead of appending.
      if (failedNotice || !aiBubble || !doneData || interrupted) shownTurns = null;

      if (failedNotice) {
        // The request failed before any answer: the notice says why, and a
        // Retry resends the question, unless the limit says wait.
        appendAiMessage(failedNotice.text);
        if (failedNotice.retry) appendRetry(text);
        return;
      }

      if (!aiBubble) {
        // Stream produced no text and no error event (e.g. connection cut).
        appendAiMessage('I apologize, but I\'m having trouble connecting right now. Please try again in a moment.');
        appendRetry(text);
        return;
      }

      if (!doneData || interrupted) {
        // A cut-off answer is not a finished one (D-141/D-142): keep what
        // arrived, say it is incomplete, offer Retry -- and none of the
        // end-of-turn extras (offers, cards, the turn-gated lead form),
        // and the turn does not count as an exchange.
        var note = document.createElement('div');
        note.className = 'quynt-notice';
        note.textContent = 'The connection dropped before I finished, so this answer is incomplete.';
        aiBubble.appendChild(note);
        appendRetry(text);
        return;
      }

      if (doneData) {
        if (doneData.conversation_id) conversationId = doneData.conversation_id;
        noteCompletedTurn(doneData, text, accumulated);
        // Under the answer itself, before its cards: what the rating is of.
        appendFeedback(aiBubble.parentNode, doneData.message_id, doneData.conversation_id || conversationId);
        if (doneData.degraded && !doneData.lead_mode) {
          // Retrieval ran in a reduced mode for this turn (D-030); say so
          // rather than pass a thinner answer off as the full one. Not in
          // lead mode (pooled cell, AI off on purpose): search ran in full,
          // and the answer's own words point to the lead form below.
          var dn = document.createElement('div');
          dn.className = 'quynt-notice';
          dn.textContent = 'I couldn\'t search everything just now, so this answer may be incomplete.';
          aiBubble.appendChild(dn);
        }
        // Names in the written answer become links (+ inline Add to cart
        // when several are listed). Skipped for a service-only merchant,
        // same as the cards.
        if (aiBubble && CONFIG.show_products !== false) {
          linkifyProductNames(aiBubble, doneData.listed_products || doneData.products, doneData.products);
        }
        if (doneData.products && doneData.products.length) {
          appendProducts(doneData.products, false, doneData.cart_quantity);
        }
        // The carded products side by side, when the shopper asked to
        // compare (card_facts.build_comparisons: catalogue rows, and a
        // verdict built from them, never the model's words). The renderer
        // existed; nothing called it, and the server sent none.
        if (doneData.comparisons && doneData.comparisons.length && CONFIG.show_products !== false) {
          appendComparisons(doneData.comparisons);
        }
        // Replace the quick-reply chips with this answer's grounded
        // follow-ups (or clear them if none) — each one traces back to a
        // real indexed page (see suggest_related_topics on the backend),
        // so unlike the generic starter prompts these are guaranteed to
        // lead to a real answer, not "I don't have that information."
        renderSuggestions(doneData.suggested_questions);
      }

      // One way to reach the team per turn (planHandoff): the banner here,
      // the form last, below the offers.
      exchangeCount++;
      // This turn's OWN verdict only (doneData.contact_cta.reason), never a
      // carried-over one: an earlier "no match" turn must not make the next,
      // answered turn look like the second of "a couple of helpful turns".
      if (!(doneData && doneData.contact_cta && doneData.contact_cta.reason === 'unanswered')) {
        answeredExchangeCount++;
      }
      var handoff = planHandoff(doneData);
      if (handoff.banner) handoff.shown = appendContactCta(handoff.cta);

      if (doneData) appendSources(doneData.sources);
      // If they were asked to know a size they almost certainly do not know,
      // offer to work it out rather than leaving them to guess.
      if (isPoolSizeQuestion(lastUserMessage || '')) appendVolumeCalculator();

      // The agent now proposes what it could do next, and — once it has
      // actually been useful a couple of times — asks whether a human
      // should follow up. Order matters: offers first, so the last thing
      // on screen is help rather than a form.
      //
      // Skipped for an informational turn (policy/company/support question,
      // already fully answered — same signal that gates product cards, see
      // recommendations.is_informational_query): nudging "want help finding
      // something?" under a complete answer to "what's your return policy?"
      // reads as a non-sequitur, not a helpful offer (regression finding:
      // unnecessary escalation CTAs after the AI had already answered).
      if (!doneData || !doneData.informational) {
        renderAgentOffer(doneData, !!(handoff.form || handoff.shown));
      }
      // A visitor who asked how to reach the team gets the hand-off now
      // (channel button + capture), rather than waiting for the turn gate.
      if (handoff.form) maybeOfferLeadCapture(handoff.force, handoff.cta);

      // Everything for this turn is on screen now (cards, suggestions,
      // contact CTA, sources, agent offer, lead capture) — every helper
      // above scrolled to ITS OWN bottom as it was appended, so the final
      // resting position is past all of it. Re-anchor on the answer itself
      // so the shopper sees what the AI actually said first, and scrolls
      // down deliberately for the rest (regression finding: cards pushing
      // the primary AI answer out of the viewport).
      //
      // scrollToBottom() (see above) defers its own write via a single
      // requestAnimationFrame, so a plain synchronous call here loses the
      // race: it runs first, then a QUEUED scrollToBottom() from
      // renderAgentOffer()/appendContactCta()/etc. fires on the next frame
      // and silently snaps back to the bottom, undoing this entirely
      // (confirmed live: chatArea.scrollTop stayed pinned at its max value
      // no matter how this was set, until this was found). A double rAF
      // guarantees this runs on a LATER frame than every single-rAF
      // scrollToBottom() queued above, so it always has the last word.
      if (aiBubble) {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            // getBoundingClientRect(), not offsetTop -- aiBubble's
            // offsetParent is its own wrapper, not chatArea, so
            // aiBubble.offsetTop is ~0 regardless of where the wrapper
            // actually sits in chatArea's content.
            var target = aiBubble.getBoundingClientRect().top -
              chatArea.getBoundingClientRect().top + chatArea.scrollTop - 12;
            var prevBehavior = chatArea.style.scrollBehavior;
            chatArea.style.scrollBehavior = 'auto';
            chatArea.scrollTop = target;
            chatArea.style.scrollBehavior = prevBehavior;
          });
        });
      }
    }

    // Marks the network side as done. If the reveal never had anything to
    // type (no text/error content ever arrived), finalize immediately;
    // otherwise the in-flight reveal loop finalizes itself once it catches
    // up to the now-final `accumulated` text.
    function settle() {
      stopEngagementFiller();
      streamFinished = true;
      streamFinishedAt = Date.now();
      if (!revealStarted) finalize();
    }

    function handleEvent(payloadStr) {
      if (!payloadStr) return;
      var evt;
      try {
        evt = JSON.parse(payloadStr);
      } catch (e) {
        return;
      }
      if (evt.text) {
        ensureBubble();
        accumulated += evt.text;
        startRevealLoop();
      } else if (evt.error) {
        if (!accumulated) {
          failedNotice = { text: 'I apologize, but I\'m having trouble connecting right now. Please try again in a moment.', retry: true };
        } else {
          interrupted = true;   // an error after some text: the answer is cut off
        }
      } else if (evt.done) {
        doneData = evt;
      }
    }

    // The same limit before the first byte: a request the server never
    // answers must not leave the shopper watching a spinner indefinitely.
    var headTimer = null;
    function postChat() {
      var abortCtl = typeof AbortController === 'function' ? new AbortController() : null;
      headTimer = setTimeout(function () { if (abortCtl) abortCtl.abort(); }, STREAM_IDLE_MS);
      return fetch(API_BASE + '/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: abortCtl ? abortCtl.signal : undefined
      });
    }
    function readDetail(res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        var d = body && body.detail;
        if (Array.isArray(d)) d = d[0] && (d[0].msg || d[0].message);
        return typeof d === 'string' ? d.slice(0, 300) : '';
      });
    }
    postChat()
      .then(function handle(res) {
        clearTimeout(headTimer);
        // What the server said, not "trouble connecting" for everything
        // (D-030). 429: wait as long as it asks, then Send comes back.
        // 503: overloaded or restarting, so one quiet retry after 2 s,
        // then say so. 422: the message itself was refused; show why.
        if (res.status === 429) {
          var wait = retryAfterSeconds(res.headers.get('Retry-After'));
          startRateLimit(wait);
          failedNotice = { text: 'Lots of questions are coming in right now. Please ask again in ' +
            wait + ' seconds.', retry: false };
          return null;
        }
        if (res.status === 503 && !retried503) {
          retried503 = true;
          return new Promise(function (resolve) { setTimeout(resolve, 2000); })
            .then(postChat).then(handle);
        }
        if (res.status === 503) {
          failedNotice = { text: 'The assistant is unavailable for a moment. Please try again shortly' +
            (CONFIG.whatsapp_number || CONFIG.phone_number || CONFIG.contact_url
              ? ', or reach the team directly.' : '.'), retry: true };
          return null;
        }
        if (res.status === 422) {
          return readDetail(res).then(function (detail) {
            failedNotice = { text: detail || 'I couldn\'t read that message. Could you rephrase it?', retry: false };
            return null;
          });
        }
        // 403 means this merchant key is not authorised for the site the
        // widget is running on — almost always a snippet copied onto a
        // website it was not issued for. Surface the server's explanation
        // rather than "trouble connecting", which sends a site owner
        // debugging their network instead of their domain registration.
        if (res.status === 403) {
          // Promise chain, not await: this callback is a plain function and
          // the file is served as a classic script, so `await` here is a
          // SyntaxError that stops the WHOLE widget from parsing.
          return res.json()
            .catch(function () { return null; })
            .then(function (body) {
              var refused = new Error('API returned 403');
              refused.shopperMessage = (body && typeof body.detail === 'string' && body.detail) ||
                'This assistant is not enabled for this website.';
              throw refused;
            });
        }
        if (!res.ok || !res.body) throw new Error('API returned ' + res.status);
        return pumpSseStream(res.body, handleEvent);
      })
      .then(function () {
        // The stream closed. Without its `done` event the answer was cut
        // off, however final the last sentence looks (D-141).
        if (!failedNotice && accumulated && !doneData) interrupted = true;
        settle();
      })
      .catch(function (err) {
        clearTimeout(headTimer);
        console.error('[chat widget] Chat API error:', err);
        if (!accumulated) {
          if (!failedNotice) {
            failedNotice = (err && err.shopperMessage)
              ? { text: err.shopperMessage, retry: false }
              : { text: 'I apologize, but I\'m having trouble connecting right now. Please try again in a moment.', retry: true };
          }
        } else {
          // Part of an answer arrived, then the connection dropped: finish
          // what we have and say it's incomplete (finalize adds the note and
          // Retry), rather than let a cut-off sentence pass as the whole answer.
          interrupted = true;
        }
        settle();
      });
  }

  /** Seconds to wait from a Retry-After header (seconds or an HTTP date), 5..300. */
  function retryAfterSeconds(header) {
    var n = parseInt(header, 10);
    if (isNaN(n) && header) {
      var at = Date.parse(header);
      if (!isNaN(at)) n = Math.ceil((at - Date.now()) / 1000);
    }
    if (isNaN(n) || n < 1) n = 20;
    return Math.min(Math.max(n, 1), 300);
  }

  /**
   * Hold Send for a 429's Retry-After, counting down on the button's label,
   * then give it back. A message sent meanwhile would only be refused again.
   */
  var rateLimitedUntil = 0;
  var rateLimitTimer = null;
  function startRateLimit(seconds) {
    rateLimitedUntil = Date.now() + seconds * 1000;
    sendBtn.disabled = true;
    clearInterval(rateLimitTimer);
    rateLimitTimer = setInterval(function () {
      var left = Math.ceil((rateLimitedUntil - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(rateLimitTimer);
        rateLimitedUntil = 0;
        sendBtn.removeAttribute('data-wait');
        if (!isSending) sendBtn.disabled = false;
        return;
      }
      sendBtn.setAttribute('data-wait', String(left));
    }, 250);
  }

  /** A "Try again" under a failed or cut-off answer, resending that question. */
  function appendRetry(question) {
    var old = chatArea.querySelectorAll('.quynt-retry');
    for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
    var wrap = document.createElement('div');
    wrap.className = 'quynt-msg quynt-msg-ai quynt-retry';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quynt-retry__btn';
    btn.textContent = 'Try again';
    btn.addEventListener('click', function () {
      if (isSending) return;
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      logEvent('chat_retry');
      sendMessage(question, false, true);
    });
    wrap.appendChild(btn);
    chatArea.appendChild(wrap);
    scrollToBottom();
  }

  /**
   * The page address sent with a message: origin and path, plus the few
   * query keys that name a product (Shopify's ?variant=, WordPress's ?p= /
   * ?page_id= / ?product_id=, WooCommerce's plain-permalink ?product= /
   * ?post_type=). No fragment and no other parameters (D-132).
   */
  var PAGE_URL_KEEP_PARAMS = ['variant', 'p', 'page_id', 'product_id', 'product', 'post_type'];
  function pageUrlForServer() {
    try {
      var u = new URL(location.href);
      var kept = new URLSearchParams();
      PAGE_URL_KEEP_PARAMS.forEach(function (k) {
        var v = u.searchParams.get(k);
        if (v && /^[\w-]{1,64}$/.test(v)) kept.set(k, v);
      });
      var q = kept.toString();
      return (u.origin + u.pathname + (q ? '?' + q : '')).slice(0, 2000);
    } catch (e) {
      return (location.origin || '') + (location.pathname || '');
    }
  }

  /* ---------------------------------------------------------------
   * 7b. THE CONVERSATION ACROSS PAGES, TABS AND VISITS
   * ---------------------------------------------------------------
   * Founder's brief: the shopper's conversation follows them for the whole
   * shopping journey, so they never have to start again. D-028 kept it
   * across a page change in the same tab only -- a new tab or a browser
   * restart greeted them afresh, and the replayed turns were words without
   * their product cards. Now the pointer (STORAGE_THREAD_KEY) is shared by
   * every tab, the turns and their cards come from the server, and another
   * tab's turn or fresh start reaches this one through the `storage` event.
   */
  var sendAfterThread = null;   // a send that waited for the turns (sendMessage)
  var THREAD_FETCH_MS = 8000;
  // What this send found in the pointer, and whether another tab moved the
  // pointer off this tab's conversation while it was sending (see below).
  var sendPtrRaw = null;
  var threadMovedDuringSend = false;
  // The turns this page shows, as the server keys them ("u:"/"a:" + text),
  // so a refresh can append another tab's new turns instead of redrawing
  // the chat. null: not known (a failed send), the next refresh redraws.
  var shownTurns = [];
  // A refresh that would have redrawn the chat while the shopper was using
  // it (typing in the lead form, focus in the chat): done once they leave it.
  var threadRefreshDeferred = false;
  // A pointer was read or saved in this page: storage works here, so a
  // missing pointer means another page removed it (the pageshow check).
  var pointerStored = !!thread;

  function turnKey(role, text) {
    return (role === 'assistant' ? 'a:' : 'u:') + String(text || '').replace(/\s+/g, ' ').trim();
  }

  /**
   * A turn finished: remember the conversation for every tab (D).
   *
   * Review of the first cut: a tab that was mid-send wrote the pointer back
   * even after another tab had pressed "New chat" (and started a new
   * conversation) meanwhile -- with the revoked token -- which knocked the
   * other tab back to the greeting and sent its next message to a third
   * conversation. Now the pointer is written only when it still says what
   * it said when this send started, or already names this conversation. If
   * another tab moved it, that tab's choice stands and this one follows it
   * (recheckThreadAfterSend). The storage event can arrive after this
   * tab's answer, so the pointer itself is compared, not only the event.
   */
  function noteCompletedTurn(doneData, question, answer) {
    var created = typeof doneData.resume_token === 'string' && doneData.resume_token;
    // Returned once, by the turn that created the conversation.
    if (created) threadAuth = { cid: conversationId, token: doneData.resume_token };
    var rawNow = safeGet('local', STORAGE_THREAD_KEY);
    var now = parseThread(rawNow);
    var mine = !!(now && now.cid === conversationId);
    if (threadMovedDuringSend || (rawNow !== sendPtrRaw && !mine)) {
      threadMovedDuringSend = true;
      threadCheckAfterSend = true;
      return;
    }
    // Another tab finished a turn in this conversation while this one was
    // waiting: its turn is fetched once this answer is on screen.
    if (mine && now.at > threadAt) threadStale = true;
    if (created) {
      threadShown = true;       // this page holds it from its first turn
      shownTurns = [];
    }
    if (shownTurns) shownTurns.push(turnKey('user', question), turnKey('assistant', answer));
    if (threadAuth && threadAuth.cid === conversationId) {
      var t = writeThread(conversationId, threadAuth.token);
      threadAt = t.at;
      pointerStored = pointerStored || t.stored;
    }
  }

  /** "New chat" is there once there is a conversation to leave. */
  function updateFreshBtn() {
    freshBtn.hidden = !(exchangeCount > 0 || threadShown || chatArea.querySelector('.quynt-msg-user'));
    // While an answer is on its way "New chat" waits (startFresh: that
    // answer belongs to this conversation). Review: it looked enabled and a
    // click did nothing. aria-disabled, not disabled, so a keyboard user on
    // it keeps their place; the look says so, and the name says why.
    if (isSending) {
      freshBtn.setAttribute('aria-disabled', 'true');
      freshBtn.setAttribute('aria-label', 'Start a new chat (available when this answer finishes)');
    } else {
      freshBtn.removeAttribute('aria-disabled');
      freshBtn.setAttribute('aria-label', 'Start a new chat');
    }
  }

  /** The greeting and first-turn choices, as a first open shows them. */
  function showGreeting() {
    appendAiMessage(openingMessage());
    greetAfterNudge = '';            // it carries on from the invitation once
    renderChoices(openingChoicesFor());
    offerCallbackAtStart();
  }

  // lead_ask 'at_start' (lead-and-call only): under the greeting, a call-back
  // card the shopper can skip ("Just chat") and chat anyway -- shown, never
  // a gate (Najeem's ask, Mathew's rule). Once per session, like any form.
  function offerCallbackAtStart() {
    if (!leadCallMode() || CONFIG.lead_ask !== 'at_start' || leadSentThisSession()) return;
    maybeOfferLeadCapture('marker', {
      message: 'Want a call back from the ' + (merchantName || 'store') + ' team? Leave your mobile number, or just ask below.',
      reason: 'start'
    });
  }

  function clearChat() {
    dropAskAfterAnswer();
    chatArea.innerHTML = '';
    suggestions.innerHTML = '';
    exchangeCount = 0;
    answeredExchangeCount = 0;
  }

  /** A message waiting for the thread (sendMessage) will not be sent: its
      words go back in the box, Send comes back. */
  function dropQueuedSend() {
    var q = sendAfterThread;
    sendAfterThread = null;
    var shown = chatArea.querySelectorAll('.quynt-msg--queued');
    for (var i = 0; i < shown.length; i++) shown[i].parentNode.removeChild(shown[i]);
    if (q && !q[2] && !inputField.value) inputField.value = q[0];
    if (!isSending) sendBtn.disabled = Date.now() < rateLimitedUntil;
  }

  /** Append the server's turns (conversation `cid`), each answer with its
      thumbs and its product cards (Add/View work), as the live answer had. */
  function appendTurns(turns, cid) {
    var answers = 0;
    turns.forEach(function (turn) {
      if (!turn || typeof turn.text !== 'string') return;
      var cards = turn.role === 'assistant' && Array.isArray(turn.products) ? turn.products : [];
      if (turn.role === 'user' && turn.text) {
        appendUserMessage(turn.text);
      } else if (turn.role === 'assistant' && (turn.text || cards.length)) {
        // The server keeps an answer that showed cards even when it has no
        // words (chat_thread.get_thread): its cards, without an empty bubble.
        if (turn.text) appendFeedback(appendAiMessage(turn.text), turn.message_id, cid, turn.rating);
        answers++;
        // "Add 3" survives a page change: the thread keeps the quantity the
        // shopper already asked for on this card (still capped at today's
        // stock, same as appendProducts does for a live answer).
        if (cards.length) appendProducts(cards, true, turn.cart_quantity);
      }
    });
    return answers;
  }

  /** The whole thread, in place of whatever the chat showed. */
  function renderThread(turns, cid) {
    clearChat();
    exchangeCount = appendTurns(turns, cid);
    // A replayed turn carries no per-turn "unanswered" verdict to check (see
    // answeredExchangeCount above), so a resumed thread counts every one of
    // its own turns toward the lead-capture threshold, as it always has.
    answeredExchangeCount = exchangeCount;
    if (!chatArea.children.length) showGreeting();
    // Their conversation is what the panel shows, not a greeting: nothing is
    // left to carry on from the invitation. Review: "New chat" after it
    // opened on "Sure! What would you like to know about ...?", answering
    // nothing.
    else greetAfterNudge = '';
  }

  /**
   * The turns in `turns` (the server's latest) that this page does not show
   * yet, or null when that cannot be told -- then the thread is redrawn.
   * What is shown must line up with the server's list: from its start, or,
   * when the server sent its full window of the last 40 messages, from
   * wherever the older ones fell off.
   */
  function turnsNotShown(turns) {
    if (!shownTurns || !shownTurns.length) return null;
    var keys = turns.map(function (t) { return turnKey(t && t.role, t && t.text); });
    var lastStart = keys.length >= 40 ? shownTurns.length - 1 : 0;
    for (var o = 0; o <= lastStart; o++) {
      var n = shownTurns.length - o;
      if (n > keys.length) continue;
      var same = true;
      for (var i = 0; i < n && same; i++) same = shownTurns[o + i] === keys[i];
      if (same) return turns.slice(n);
    }
    return null;
  }

  /** The shopper is using the chat: focus in it, or words typed in a form in it. */
  function chatInUse() {
    var active = document.activeElement;
    if (active && active !== chatArea && chatArea.contains(active)) return true;
    var fields = chatArea.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.type !== 'hidden' && f.type !== 'checkbox' && f.type !== 'radio' && f.value) return true;
    }
    return false;
  }

  /** Keep the reader where they were, unless they were at the bottom. */
  function holdScroll() {
    var top = chatArea.scrollTop;
    var atBottom = chatArea.scrollHeight - top - chatArea.clientHeight < 40;
    return function () {
      if (atBottom) { scrollToBottom(); return; }
      // After scrollToBottom's own frame (the appends queued it first).
      requestAnimationFrame(function () { chatArea.scrollTop = top; });
    };
  }

  function showThreadLoading() {
    var el = document.createElement('div');
    // Not .quynt-msg-filler: that is the one answer being written (sendMessage).
    el.className = 'quynt-msg quynt-msg-ai quynt-thread-loading';
    el.setAttribute('role', 'status');
    el.innerHTML = '<div class="quynt-msg__bubble" dir="auto"><span class="quynt-filler-text">Loading your chat' +
      '<span class="quynt-filler-thinking-dot">.</span><span class="quynt-filler-thinking-dot">.</span>' +
      '<span class="quynt-filler-thinking-dot">.</span></span></div>';
    chatArea.appendChild(el);
  }

  function hideThreadLoading() {
    var el = chatArea.querySelector('.quynt-thread-loading');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  /**
   * Fetch the pointer's conversation and show it (E). 404 -- expired,
   * forgotten, or not this browser's -- drops the pointer and starts fresh,
   * quietly. Anything else that goes wrong keeps the pointer for another
   * try on the next open, and shows the greeting in a NEW conversation:
   * a message must not silently continue a server conversation the shopper
   * cannot see (D-028's rule; review: after a failed fetch the next message
   * went on in the pointer's conversation, whose last turns the model had).
   *
   * `refresh`: this page already shows that conversation and another tab
   * added to it (G). Then the chat stays as it is while the fetch runs, and
   * only the new turns are appended -- a half-filled lead form, the offer
   * chips, focus and the reading position all stay (review: the chat was
   * rebuilt from scratch). When the new turns cannot be told apart, the
   * thread is redrawn, but not while the shopper is using the chat.
   */
  function restoreThread(ptr, refresh) {
    var seq = ++threadSeq;
    threadLoading = true;
    chatArea.setAttribute('aria-busy', 'true');
    // A slow fetch shows that something is coming (review: an empty panel
    // for up to THREAD_FETCH_MS).
    if (!refresh) { clearChat(); showThreadLoading(); }
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, THREAD_FETCH_MS);
    // POST, token in the body: never in a URL, where it would land in logs.
    fetch(API_BASE + '/api/chat/thread', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchant_api_key: MERCHANT_KEY, conversation_id: ptr.cid, resume_token: ptr.token }),
      signal: ctl ? ctl.signal : undefined
    })
      .then(function (res) {
        if (res.status === 404) return null;
        if (!res.ok) throw new Error('thread ' + res.status);
        return res.json().then(function (body) {
          if (!body || !Array.isArray(body.turns)) throw new Error('thread: unexpected answer');
          return body;
        });
      })
      .then(function (body) {
        if (seq !== threadSeq) return;   // started fresh, or another tab moved on, meanwhile
        hideThreadLoading();
        if (!body) {
          var now = readThread();
          if (now && now.cid === ptr.cid) safeRemove('local', STORAGE_THREAD_KEY);
          if (conversationId === ptr.cid) { conversationId = uuid(); threadAuth = null; }
          threadShown = false;
          threadStale = false;
          shownTurns = [];
          clearChat();
          showGreeting();
          return;
        }
        var fresh = refresh ? turnsNotShown(body.turns) : null;
        if (fresh) {
          var keep = holdScroll();
          // See renderThread: a turn pulled in from another tab carries no
          // per-turn "unanswered" verdict either, so it counts the same way.
          var added = appendTurns(fresh, body.conversation_id || ptr.cid);
          exchangeCount += added;
          answeredExchangeCount += added;
          keep();
        } else if (refresh && chatInUse()) {
          // Redrawing now would take the form or the focus from under them.
          threadRefreshDeferred = true;
          return;
        } else if (refresh) {
          var hold = holdScroll();
          renderThread(body.turns, body.conversation_id || ptr.cid);
          hold();
        } else {
          renderThread(body.turns, body.conversation_id || ptr.cid);
        }
        threadRefreshDeferred = false;
        shownTurns = body.turns.map(function (t) { return turnKey(t && t.role, t && t.text); });
        threadShown = true;
        pointerStored = true;
        threadAt = ptr.at;
        // Another tab may have finished a turn while this one was loading.
        var latest = readThread();
        threadStale = !!(latest && latest.cid === ptr.cid && latest.at > ptr.at);
      })
      .catch(function (err) {
        if (seq !== threadSeq) return;
        hideThreadLoading();
        if (refresh) return;   // what is shown stays; threadStale: again on the next open
        console.warn('[chat widget] The earlier conversation could not be loaded; will try again next time.', err);
        threadShown = false;
        if (conversationId === ptr.cid) { conversationId = uuid(); threadAuth = null; }
        shownTurns = [];
        // The greeting first; a message that waited is sent below it.
        var waiting = chatArea.querySelectorAll('.quynt-msg--queued');
        for (var i = 0; i < waiting.length; i++) waiting[i].parentNode.removeChild(waiting[i]);
        if (!chatArea.children.length) showGreeting();
      })
      .then(function () {
        clearTimeout(timer);
        if (seq !== threadSeq) return;
        threadLoading = false;
        chatArea.removeAttribute('aria-busy');
        updateFreshBtn();
        var queued = sendAfterThread;
        var waiting = chatArea.querySelectorAll('.quynt-msg--queued');
        for (var i = 0; i < waiting.length; i++) waiting[i].parentNode.removeChild(waiting[i]);
        sendAfterThread = null;
        if (queued) {
          sendBtn.disabled = Date.now() < rateLimitedUntil;
          sendMessage(queued[0], queued[1], queued[2]);
        }
      });
  }

  /**
   * What the panel shows when it opens: the pointer's conversation if this
   * page does not show it yet (or another tab has added to it), otherwise
   * what is there, or the greeting.
   */
  function showThreadOnOpen() {
    if (threadLoading || isSending) return;
    var ptr = readThread();
    if (ptr && ptr.cid !== conversationId) {
      // Another tab moved to a different conversation (a missed event), or
      // the last fetch failed and this page is on the greeting.
      conversationId = ptr.cid;
      threadAuth = { cid: ptr.cid, token: ptr.token };
      threadShown = false;
    }
    if (ptr && (!threadShown || threadStale)) {
      restoreThread(ptr, threadShown);
      return;
    }
    if (!chatArea.children.length) showGreeting();
    else greetAfterNudge = '';   // what it showed before, not a greeting (renderThread)
  }

  /**
   * Another tab changed the pointer (G). Same conversation, newer turn: show
   * it now if the panel is open, or on the next open. A fresh start or a
   * different conversation: this tab lets go of the one it shows.
   */
  function onThreadChangedElsewhere(ptr) {
    if (isSending) {
      // Looked at once this tab's answer is on screen (noteCompletedTurn,
      // recheckThreadAfterSend): the answer on its way is for this
      // conversation, and the pointer must not be written back over the
      // other tab's choice.
      threadCheckAfterSend = true;
      if (!ptr || ptr.cid !== conversationId) threadMovedDuringSend = true;
      else if (ptr.at > threadAt) threadStale = true;
      return;
    }
    if (ptr && ptr.cid === conversationId) {
      threadAuth = { cid: ptr.cid, token: ptr.token };
      if (ptr.at <= threadAt && threadShown) return;
      threadStale = true;
      if (isOpen && !threadLoading) restoreThread(ptr, threadShown);
      return;
    }
    threadSeq++;   // an answer on its way is for the conversation being left
    threadLoading = false;
    dropQueuedSend();
    chatArea.removeAttribute('aria-busy');
    conversationId = ptr ? ptr.cid : uuid();
    threadAuth = ptr ? { cid: ptr.cid, token: ptr.token } : null;
    threadShown = false;
    threadStale = false;
    threadRefreshDeferred = false;
    threadAt = 0;
    shownTurns = [];
    var focusedBefore = document.activeElement;
    var focusInPanel = isOpen && focusedBefore && focusedBefore !== document.body && container.contains(focusedBefore);
    clearChat();
    if (isOpen) showThreadOnOpen();
    updateFreshBtn();
    // The control the shopper was on (a chip, a card's Add, "New chat" as
    // it went hidden) went with the old thread: keep the keyboard in the
    // panel, as startFresh does. Review: it fell to <body>. Checked on the
    // element itself: a browser moves focus off a hidden control only at its
    // next style update, so activeElement can still name it here.
    if (focusInPanel && (focusLost(focusedBefore) || controlGone(focusedBefore))) parkFocus();
  }

  /** `el` was removed, hidden or made unusable, whatever activeElement says. */
  function controlGone(el) {
    try {
      if (!document.contains(el) || el.hidden || el.disabled || el.closest('[hidden], [inert]')) return true;
      return getComputedStyle(el).visibility === 'hidden' || !el.getClientRects().length;
    } catch (_) {
      return false;
    }
  }

  /**
   * This tab's answer is on screen and something changed meanwhile: another
   * tab moved the pointer (follow it), or finished a turn in this
   * conversation (fetch it now -- review: it was left for "the next open",
   * which never re-fetched, while the model already had that turn).
   */
  function recheckThreadAfterSend() {
    var moved = threadMovedDuringSend;
    threadCheckAfterSend = false;
    threadMovedDuringSend = false;
    var ptr = readThread();
    if (ptr && ptr.cid === conversationId && !moved) {
      if (threadStale && isOpen && !threadLoading) restoreThread(ptr, true);
      return;
    }
    if (!moved && !ptr) return;   // nothing to follow (storage blocked, or nothing moved)
    onThreadChangedElsewhere(ptr);
  }

  /** A deferred redraw (restoreThread), once the shopper has left the chat. */
  chatArea.addEventListener('focusout', function () {
    if (!threadRefreshDeferred) return;
    setTimeout(function () {
      if (!threadRefreshDeferred || !isOpen || isSending || threadLoading || chatInUse()) return;
      var ptr = readThread();
      if (ptr && ptr.cid === conversationId) restoreThread(ptr, true);
      else threadRefreshDeferred = false;
    }, 0);
  });

  /**
   * "New chat" (H): forget the conversation on the server (best effort,
   * never waited on), drop the pointer, and greet as on a first visit.
   * Other tabs follow through the `storage` event.
   */
  function startFresh() {
    if (isSending) return;
    var ptr = readThread();
    var auth = threadAuth || (ptr ? { cid: ptr.cid, token: ptr.token } : null);
    if (auth) {
      try {
        fetch(API_BASE + '/api/chat/thread/forget', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ merchant_api_key: MERCHANT_KEY, conversation_id: auth.cid, resume_token: auth.token }),
          keepalive: true
        }).catch(function () { /* the pointer is gone either way */ });
      } catch (_) { /* ignore */ }
    }
    safeRemove('local', STORAGE_THREAD_KEY);
    threadSeq++;
    threadLoading = false;
    dropQueuedSend();
    chatArea.removeAttribute('aria-busy');
    conversationId = uuid();
    threadAuth = null;
    threadShown = false;
    threadStale = false;
    threadRefreshDeferred = false;
    threadAt = 0;
    shownTurns = [];
    clearChat();
    greetAfterNudge = '';   // a new conversation, not the invitation's: greeted in full
    showGreeting();
    updateFreshBtn();
    announce('Started a new chat.');
    // The button just went away (hidden); keep the keyboard in the chat.
    parkFocus();
  }

  freshBtn.addEventListener('click', startFresh);

  window.addEventListener('storage', function (e) {
    if (e.key !== STORAGE_THREAD_KEY && e.key !== null) return;
    // key null: the site's storage was cleared.
    var ptr = e.key === null ? readThread() : parseThread(e.newValue);
    try { onThreadChangedElsewhere(ptr); } catch (err) { console.error('[chat widget] thread sync failed:', err); }
  });

  /* ---------------------------------------------------------------
   * 8. OVERLAY OPEN / CLOSE
   * --------------------------------------------------------------- */

  var savedBodyOverflow = '';

  /* ---------------------------------------------------------------
   * 8a. PROACTIVE NUDGE
   * ---------------------------------------------------------------
   * The commercial argument, from the review call: a silent launcher gets
   * clicked by a small minority, so most visitors never discover the agent and
   * the merchant sees numbers that make the product look worthless. The nudge
   * is what turns "there is a chat bubble somewhere" into a conversation.
   *
   * The restraint that keeps it from being spam:
   *   - it never appears while the overlay is open
   *   - one tap dismisses it, and the control is a real button
   *   - at most once a page view, whichever trigger lands first
   *   - once the shopper has answered it -- opened the chat, dismissed it,
   *     or closed a panel that opened by itself -- nothing proactive again
   *     for the rest of the visit, on any page, in any tab (the auto-open
   *     included): the team's "on each URL it's coming 2 times" (September
   *     2026) was a shopper who had just chatted being invited again on the
   *     next page, in the next tab and by the 45 s dwell trigger
   *   - CONFIG.proactive_max_shows caps it across the visit's pages and
   *     tabs, and a later one is only ever the question about the page it
   *     is on (a product, a category, a search): never the same words twice
   *
   * A visit (STORAGE_VISIT_KEY) ends after VISIT_IDLE_MS without a page
   * view; the next one is invited again.
   */
  var nudgeTimer = null;
  var autoOpenTimer = null;
  var nudgeReason = 'timer';
  // Once dismissed (or auto-hidden on a phone, or the chat opened), the
  // nudge stays gone for this page view: no scroll-depth, exit-intent or
  // dwell trigger brings it back (D-061).
  var nudgeDismissed = false;
  // One invitation a page view. The timer and the first intent trigger both
  // used to run showNudge() -- the second over the visible bubble: two
  // nudge_shown for one page, the visit's cap spent on it, and the live
  // region's text rebuilt, so a screen reader heard it twice.
  var nudgeOnPage = false;
  // How the panel's first greeting follows the invitation on this page (see
  // openingMessage): '' none on screen, 'seen' on screen, 'accepted'
  // tapped. No second "Good evening" right under the first -- but no
  // carrying on from one the shopper waved away or no longer sees either:
  // the chat opened on "What's it for?" alone (review). nudgeTopic is what
  // it asked about (invitationTopic).
  var greetAfterNudge = '';
  var nudgeTopic = null;
  // This page view's visit write went through (false: storage blocked).
  var visitStored = false;
  var nudgeShownAt = 0;
  var nudgeScrollFrom = 0;
  // Its turn came while it had nowhere to go (placeBubble): held back,
  // not shown, counted or logged (holdBubble). While held, what it will
  // say ({greet, topic}, showNudge); false otherwise.
  var nudgeHeld = false;

  /**
   * This visit's invitation state (STORAGE_VISIT_KEY): a fresh one when
   * there is none, it cannot be read, or it has gone idle.
   *   shows     invitations shown this visit (CONFIG.proactive_max_shows)
   *   greeted   the time-of-day greeting has been said (proactiveText)
   *   asked     the visit's invitation questions (the last VISIT_ASKED_MAX),
   *             so none is asked twice
   *   engaged   the shopper opened the chat
   *   declined  the shopper said no to it
   *   auto      the panel has opened by itself (scheduleAutoOpen)
   *   claim     the tab about to open it by itself (scheduleAutoOpen)
   */
  function readVisit() {
    var now = Date.now();
    var v = null;
    try { v = JSON.parse(safeGet('local', STORAGE_VISIT_KEY) || 'null'); } catch (e) { v = null; }
    if (!v || typeof v !== 'object' || typeof v.at !== 'number' || !isFinite(v.at) ||
        now - v.at >= VISIT_IDLE_MS || v.at - now > 60000) {
      return { at: now, shows: 0, greeted: false, asked: [], engaged: false, declined: false, auto: false, claim: '' };
    }
    var asked = Array.isArray(v.asked) ? v.asked : [];
    return { at: v.at, shows: Math.max(0, Math.floor(+v.shows) || 0), greeted: v.greeted === true,
      asked: asked.filter(function (q) { return typeof q === 'string'; }).slice(-VISIT_ASKED_MAX)
        .map(function (q) { return q.slice(0, 300); }),
      engaged: v.engaged === true, declined: v.declined === true, auto: v.auto === true,
      claim: typeof v.claim === 'string' ? v.claim.slice(0, 16) : '' };
  }

  /** Change this visit's state with edit(v), or just mark it active; false when it cannot be stored. */
  function updateVisit(edit) {
    var v = readVisit();
    if (edit) edit(v);
    v.at = Date.now();
    return safeSet('local', STORAGE_VISIT_KEY, JSON.stringify(v));
  }

  /**
   * The shopper has answered the invitation this visit: opened the chat,
   * said no to it, or chatted (the conversation pointer is written after
   * every answer, in whichever tab it was asked).
   */
  function visitAnswered() {
    var v = readVisit();
    // The peek character keeps offering its questions on each page of the
    // visit, a chat or not: only an explicit "no" (its x) quiets it.
    if (isPeekLauncher()) return !!v.declined;
    if (v.engaged || v.declined) return true;
    var ptr = readThread();
    return !!(ptr && Date.now() - ptr.at < VISIT_IDLE_MS);
  }

  var nudgeWaitsForView = false;

  /** fn(), once this tab is in view: now, or when the shopper comes to it. */
  function whenInView(fn) {
    if (document.visibilityState !== 'hidden') { fn(); return; }
    document.addEventListener('visibilitychange', function onChange() {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', onChange);
      fn();
    });
  }

  /** The invitation is on screen (not hidden, nor on its way out). */
  function nudgeInView() {
    return !nudge.hidden && nudge.classList.contains('quynt-nudge--visible');
  }

  function hideNudge() {
    if (nudge.hidden) return;
    // A keyboard user on the invitation goes to the launcher beside it, not
    // back to the top of the page (WCAG 2.4.3).
    if (!isOpen && nudge.contains(document.activeElement)) {
      try { trigger.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }
    nudge.classList.remove('quynt-nudge--visible');
    setTimeout(function () { nudge.hidden = true; }, 300);
    stopNudgeQuestions();
    trigger.classList.remove('quynt-peek--talking');
    if (peekBubbleLift) { peekBubbleLift = 0; placeCenterBubbles(); }
  }

  /*
   * The peek character's questions (launcher_style 'peek'). After the
   * invitation's own question (proactiveText: about this page), the chips
   * the chat would open with take a turn each (openingChoicesFor: the
   * store's own starter_chips / product_page_chips, else the built-in
   * ones), round after round for as long as the bubble shows.
   * Tapping a store question asks it (peekAsk). A pointer or keyboard focus
   * on the bubble pauses the turns where they are, moving off resumes them,
   * and the x hides them (WCAG 2.2.2); Reduce Motion: the first only.
   * Screen readers hear the first; the turns are not re-announced.
   */
  var NUDGE_TURN_MS = 3400;
  var NUDGE_TURNS_MAX = 3;
  var peekAsk = null;
  var nudgeTurnTimer = null;
  var nudgeLiveWas = null;

  function stopNudgeQuestions() {
    clearTimeout(nudgeTurnTimer);
    nudgeTurnTimer = null;
    if (nudgeLiveWas !== null) { nudge.setAttribute('aria-live', nudgeLiveWas); nudgeLiveWas = null; }
  }

  function rotateNudgeQuestions(text) {
    stopNudgeQuestions();
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch (_) { /* ignore */ }
    var first = text.textContent;
    var turns = (openingChoicesFor() || []).filter(function (c) {
      return c && c.label && c.label !== first && !/browsing/i.test(c.label);
    }).slice(0, NUDGE_TURNS_MAX);
    if (!turns.length) return;
    // null: back to the invitation's own question, then round again, for as
    // long as the bubble shows (a pointer, focus or the x stops it).
    var order = turns.concat([null]);
    var i = 0;
    nudgeLiveWas = nudge.getAttribute('aria-live');
    // A pointer or keyboard focus on the bubble pauses the turns where they
    // are; moving off resumes them (the x hides them for the visit).
    var held = 0;
    function pause() {
      held++;
      clearTimeout(nudgeTurnTimer);
      nudgeTurnTimer = null;
      // A pause landing inside next()'s 220ms fade-out cancels the timeout
      // that would have faded the text back in -- without this, a pointer
      // reaching for the bubble mid-swap left it invisible until the next
      // full turn (NUDGE_TURN_MS later), on the one feature whose point is
      // to be read and tapped. Removing the class here instead makes a
      // pause always land on fully visible text, whichever turn it was.
      text.classList.remove('quynt-nudge__text--swap');
    }
    function resume() {
      held = Math.max(0, held - 1);
      if (held || nudgeLiveWas === null || !nudgeInView()) return;
      clearTimeout(nudgeTurnTimer);
      nudgeTurnTimer = setTimeout(next, NUDGE_TURN_MS);
    }
    text.addEventListener('mouseenter', pause);
    text.addEventListener('mouseleave', resume);
    text.addEventListener('focus', pause);
    text.addEventListener('blur', resume);
    function next() {
      var item = order[i++ % order.length];
      text.classList.add('quynt-nudge__text--swap');
      nudgeTurnTimer = setTimeout(function () {
        nudge.setAttribute('aria-live', 'off');
        peekAsk = item;
        text.textContent = item ? item.label : first;
        text.classList.remove('quynt-nudge__text--swap');
        if (!peekKeepRoom()) { hideNudge(); return; }
        if (!held) nudgeTurnTimer = setTimeout(next, NUDGE_TURN_MS);
      }, 220);
    }
    nudgeTurnTimer = setTimeout(next, NUDGE_TURN_MS);
  }

  /** Nothing more proactive on this page: no nudge, no auto-open. */
  function quietNudge() {
    nudgeDismissed = true;
    clearTimeout(nudgeTimer);
    clearTimeout(autoOpenTimer);
    hideNudge();
  }

  function dismissNudge() {
    logEvent('nudge_dismissed');
    greetAfterNudge = '';   // a "no": the chat, opened later, greets afresh
    // An explicit "no": for the rest of the visit, and the auto-open too.
    updateVisit(function (v) { v.declined = true; });
    quietNudge();
    faceRest(true);   // ...and the face's idle life for the visit (section 8b)
  }

  /**
   * The one way in for every trigger (the timer, scroll depth, exit intent,
   * dwell, a return visit): shows the invitation if this page view and this
   * visit still want one.
   */
  function requestNudge(reason) {
    if (nudgeOnPage || nudgeDismissed || isOpen || !mounted || !CONFIG.proactive_enabled || !CONFIG.show_nudge) return;
    if (isCommercePage()) return;
    // The nudge sits beside the launcher: none where the launcher steps
    // aside (the merchant's hide_on_paths too). Checked here, where every
    // trigger lands: an intent trigger armed on the home page of a
    // single-page store fired after a client-side move to such a page and
    // showed the nudge beside no launcher (review).
    if (isLauncherOffPage()) return;
    if (continueShownAt || continueHeld) return;   // "Continue your chat" is already offering it
    // The centred launcher has stepped aside for the store's own drawer,
    // modal or keyboard (section 8c): an invisible nudge is not shown, not
    // counted and not logged -- the shopper is busy with the store. Not at
    // the end of the page, where only the launcher goes see-through.
    if (nudge.classList.contains('quynt-yield')) return;
    // Answered in another tab since this page loaded.
    if (visitAnswered()) { quietNudge(); return; }
    var visit = readVisit();
    // The panel has already opened by itself this visit: that was the
    // louder second invitation, and it went unanswered.
    if (visit.auto) return;
    // proactive_max_shows and "never the same words twice" are this
    // system's shared rules for every OTHER launcher style -- deliberately
    // not for peek, whose whole premise is showing up again on each page
    // and after every close, rotating the same store questions, until the
    // shopper's own x says no (see the module docblock above and the PR
    // description: "only the x stops it").
    var max = CONFIG.proactive_max_shows;
    if (!isPeekLauncher() && typeof max === 'number' && max >= 0 && visit.shows >= max) return;
    // A later one in the visit says something new, or nothing: the question
    // about THIS page (its product, its category, a search), never words
    // already said this visit -- the merchant's own proactive_text included.
    var topic = invitationTopic();
    if (!isPeekLauncher() && visit.shows > 0 && (CONFIG.proactive_text || topic.kind === 'other' || topic.kind === 'returning' ||
        visit.asked.indexOf(invitationQuestion(topic).slice(0, 300)) >= 0)) return;
    // Not in a tab the shopper is not looking at: tabs opened in the
    // background from a category page used up the visit's invitations (and
    // logged a nudge_shown each) before any was seen (review). Asked again
    // once the tab is in view, after the delay a page in view waits.
    if (document.visibilityState === 'hidden') {
      if (!nudgeWaitsForView) {
        nudgeWaitsForView = true;
        whenInView(function () {
          nudgeWaitsForView = false;
          clearTimeout(nudgeTimer);
          nudgeTimer = setTimeout(function () { requestNudge(reason); }, CONFIG.proactive_delay_ms);
        });
      }
      return;
    }
    nudgeOnPage = true;
    nudgeReason = reason;          // rides along on nudge_shown
    clearTimeout(nudgeTimer);
    showNudge(!visit.greeted && invitationGreets(topic), topic);
  }

  function showNudge(greet, topic) {
    nudge.innerHTML = '';
    // The invitation is itself a button, so a keyboard or screen-reader
    // user can take it up too (the whole bubble takes a tap or a click).
    var text = document.createElement('button');
    text.type = 'button';
    text.className = 'quynt-nudge__text';
    // It opens the chat, as the launcher beside it does (and says so).
    text.setAttribute('aria-haspopup', 'dialog');
    text.textContent = proactiveText(greet, topic);
    peekAsk = null;
    text.addEventListener('click', function (e) {
      // A store question showing: tapping it asks it (the invitation's own
      // question, or any other launcher's bubble, just opens the chat).
      if (!peekAsk) return;
      e.stopPropagation();
      var q = peekAsk;
      logEvent('nudge_accepted', { metadata: { trigger: nudgeReason, question: q.label.slice(0, 120) } });
      greetAfterNudge = '';
      hideNudge();
      askQuestion(q.send);
    });
    var close = document.createElement('button');
    close.className = 'quynt-nudge__close';
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss');
    // The glyph is not read out with the invitation (the bubble is a live
    // region): "...I can help you pick. times" (review).
    close.innerHTML = '<span aria-hidden="true">&times;</span>';
    close.addEventListener('click', function (e) {
      e.stopPropagation();          // the bubble itself opens the chat
      dismissNudge();
    });
    nudge.appendChild(text);
    nudge.appendChild(close);

    // The peek character's label steps aside before the bubble is placed
    // beside the (now narrower) launcher.
    trigger.classList.toggle('quynt-peek--talking', isPeekLauncher());
    placeCenterBubbles();
    nudge.hidden = false;
    fitPhoneNudge(text, greet, topic);   // laid out now, still transparent
    nudge.classList.remove('quynt-nudge--aside');
    // The centred launcher already decided whether there is room (its own
    // yield, checked before this ever runs -- requestNudge) and keeps the
    // bubble placed on every pass (placeCentered -> placeCenterBubbles): the
    // corner's own held-bubble scan (clearLift/scanBlockers) is not its
    // pass to make, and running it here anyway looked at the page for no
    // reason on every nudge shown while centred (section E, review).
    if (!isCenterLauncher() && !placeBubble(nudge, 0, heldLong(0))) {
      nudge.hidden = true;
      trigger.classList.remove('quynt-peek--talking');
      nudgeHeld = { greet: greet, topic: topic };
      holdBubble(0, showHeldNudge);
      return;
    }
    // The peek invitation never sits on the store's own buttons: on a phone
    // moved up to a clear place, and otherwise (or in the desktop corner)
    // held and asked again a few times, then not shown on this page at all
    // (a store's call to action matters more).
    if (isPeekLauncher() && (peekTucked() || (isCenterLauncher() ? !peekFindRoom() : !!storeControlUnder(floatingBox(nudge))))) {
      nudge.hidden = true;
      trigger.classList.remove('quynt-peek--talking');
      releaseBubble(0);
      if (++peekRoomTries < PEEK_ROOM_TRIES) {
        nudgeHeld = { greet: greet, topic: topic };
        holdBubble(0, showHeldNudge);
      } else {
        nudgeHeld = false;
      }
      return;
    }
    peekRoomTries = 0;
    peekShy();
    if (isPeekLauncher()) watchPeekRoom();
    nudgeHeld = false;
    releaseBubble(0);
    // Counted, and what it asked remembered, only now it shows: a held
    // invitation is not shown, counted or logged (holdBubble).
    var said = CONFIG.proactive_text ? '' : invitationQuestion(topic);
    var greeted = greet;
    updateVisit(function (v) {
      v.shows += 1;
      // Greeted by this invitation or an earlier one; a phone's product
      // question alone leaves the greeting to the next.
      greeted = v.greeted = v.greeted || greet;
      if (said) v.asked = v.asked.concat(said.slice(0, 300)).slice(-VISIT_ASKED_MAX);
    });
    // A merchant's own proactive_text may say anything: the panel's
    // greeting then stays whole. So it does when nothing has greeted the
    // shopper yet (a phone's product question): "Good evening. What would
    // you like to know about the Mango Plant?" carries on from it anyway.
    greetAfterNudge = CONFIG.proactive_text || !greeted ? '' : 'seen';
    nudgeTopic = topic;
    // Force a synchronous reflow so the browser registers the hidden start
    // state and actually runs the transition. requestAnimationFrame would read
    // better, but it does NOT fire in a backgrounded tab -- which left the
    // bubble un-hidden yet permanently transparent for anyone whose timer
    // elapsed while they were on another tab. Found by testing exactly that.
    void nudge.offsetWidth;
    nudge.classList.add('quynt-nudge--visible');
    nudgeShownAt = Date.now();
    nudgeScrollFrom = window.pageYOffset || document.documentElement.scrollTop || 0;
    logEvent('nudge_shown', { metadata: { trigger: nudgeReason } });
    faceNudge();                  // the face smiles as it speaks (section 8b)
    if (isPeekLauncher()) rotateNudgeQuestions(text);
  }

  /**
   * The held invitation (nudgeHeld: its greet and topic), given another
   * look: not if the page has since said no to one (requestNudge's rules).
   */
  function showHeldNudge() {
    var held = nudgeHeld;
    if (!held) return;
    if (isOpen || nudgeDismissed || !mounted || isCommercePage() || isLauncherOffPage() ||
        continueShownAt || continueHeld || visitAnswered()) {
      nudgeHeld = false;
      releaseBubble(0);
      return;
    }
    showNudge(held.greet, held.topic);
  }

  // The shopper answered the invitation in another tab of the store: this
  // one stops inviting too (a bubble left showing here would be stale).
  window.addEventListener('storage', function (e) {
    if (e.key !== STORAGE_VISIT_KEY && e.key !== null) return;
    if (visitAnswered()) { greetAfterNudge = ''; quietNudge(); }
  });

  /**
   * On a phone the nudge gets out of the way by itself (D-062): once it has
   * been seen for a moment, scrolling on, or starting to type in the
   * store's own search or form, hides it for this page view. It sits over
   * the store's content there, and it must not stay over a button the
   * shopper is reaching for.
   */
  function isPhoneNudge() {
    // A centred nudge is over the middle of the page (section 8c), so it
    // gets out of the way at 521-640px too.
    if (isCenterLauncher()) return true;
    try { return window.matchMedia('(max-width: 520px)').matches; } catch (e) { return false; }
  }
  function autoHideNudge(reason) {
    if (!nudgeInView()) return;
    nudgeDismissed = true;
    greetAfterNudge = '';   // gone from view: nothing on screen to carry on from
    logEvent('nudge_auto_hidden', { metadata: { reason: reason } });
    hideNudge();
  }
  window.addEventListener('scroll', function () {
    if (!nudgeShownAt || !isPhoneNudge() || Date.now() - nudgeShownAt < 1500) return;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    if (Math.abs(y - nudgeScrollFrom) > 60) autoHideNudge('scroll');
  }, { passive: true });
  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (!nudgeShownAt || !isPhoneNudge() || !t || !t.tagName) return;
    if (overlay.contains(t) || nudge.contains(t)) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) autoHideNudge('host_input');
  }, true);

  /**
   * The store's cart, checkout, account and order pages (D-060). No nudge
   * and no auto-open there: the shopper is paying or managing an order,
   * and the nudge covered the page's own buttons.
   */
  var COMMERCE_PATH = /(^|\/)(cart|checkout|checkouts|my-account|account|order-received|orders|order-pay)(\/|$)/i;
  function isCommercePage() {
    if (COMMERCE_PATH.test(location.pathname || '')) return true;
    var cls = (document.body && document.body.className) || '';
    return /(^|\s)woocommerce-(cart|checkout|account|order-received|order-pay)(\s|$)/.test(cls);
  }

  nudge.addEventListener('click', function () {
    logEvent('nudge_accepted', { metadata: { trigger: nudgeReason } });  // before opening, so the funnel is
    if (greetAfterNudge) greetAfterNudge = 'accepted';                    // nudge_shown -> nudge_accepted -> widget_open
    hideNudge();
    openOverlay();
  });

  /* ---------------------------------------------------------------
   * 8b. KEEP-OPEN ACROSS PAGES (F)
   * ---------------------------------------------------------------
   * The chat closed on every page change: a shopper who opened a product
   * from a card, or clicked through the store while asking, had to find the
   * launcher and open it again on each page. Now a panel that was open when
   * the page went away comes back on the next page of this tab (within
   * KEEP_OPEN_MS): open again on a desktop, where it sits beside the page;
   * on a phone, where it would be the whole screen, a small "Continue your
   * chat" pill instead -- the page they navigated to is what they asked to
   * see. Neither is the auto-open: no auto-open or nudge cap is touched.
   * Not on the cart, checkout or account pages (D-060), and not after
   * Proceed to Checkout, which is the shopper leaving the chat for the cart.
   * The compact card beside a product page is not modal, so the store's own
   * links beside it are used with it open: a next page that is a product
   * page opens the card again; any other page gets the pill, on a desktop
   * too. It opened the modal full panel there, over the page they had just
   * asked the store for, and took focus (review of the PR #53 follow-ups).
   */
  var leavingForCheckout = false;
  var keptOpenHandled = false;
  var continueShownAt = 0;
  var continueScrollFrom = 0;
  var continueHeld = false;   // as nudgeHeld

  window.addEventListener('pagehide', function () {
    // Only the shopper's own open is carried over. A panel that opened by
    // itself and was never touched came back on the next page as a full
    // modal chat, focus in its input and a history entry pushed.
    var own = isOpen && !overlay.classList.contains('quynt-overlay--unprompted');
    if (own && mounted && !leavingForCheckout) {
      // The compact card specifically (its own CSS class), not
      // isModelessPanel(): that also covers the docked column, which is
      // not a "card" for opensAsCard()'s purposes below -- docking applies
      // on every page, not only a product page, so a kept-open dock must
      // not be downgraded to the pill just because the next page isn't one.
      safeSet('session', STORAGE_KEEP_OPEN_KEY, String(Date.now()) + (overlay.classList.contains('quynt-overlay--compact') ? ':card' : ''));
    } else {
      safeRemove('session', STORAGE_KEEP_OPEN_KEY);
    }
    // Gone within 3 s of a resize the docked panel dispatched: perhaps the
    // store reloads on resize -- or the shopper clicked on. The next page
    // tells which (dockResizeLoopCheck, 8c).
    if (dockResizedAt && Date.now() - dockResizedAt < 3000) {
      safeSet('session', DOCK_RESIZED_KEY, JSON.stringify({ t: dockResizedAt, href: String(location.href) }));
    } else {
      safeRemove('session', DOCK_RESIZED_KEY);
    }
  });
  window.addEventListener('pageshow', function (e) {
    // Back to this very page from the back/forward cache: it is as it was,
    // so there is nothing to carry over -- and a later load must not either.
    if (!e.persisted) return;
    safeRemove('session', STORAGE_KEEP_OPEN_KEY);
    // ...and an invitation it was showing is stale if the shopper has
    // answered it on the pages since (a frozen page gets no storage events),
    // and so is carrying the chat on from it. Review: the invitation went,
    // and the launcher then opened on "What are you looking for in Fruit
    // plants?" with no greeting.
    if (visitAnswered()) { greetAfterNudge = ''; quietNudge(); }
    // ...but the conversation may have moved on in the pages after it (a
    // frozen page gets no storage events): a newer turn, a fresh start or
    // another conversation. Review: it showed the stale thread and the next
    // message continued it.
    try {
      var ptr = readThread();
      var moved = ptr ? (ptr.cid !== conversationId || ptr.at > threadAt)
        : pointerStored && !!threadAuth;
      if (moved) onThreadChangedElsewhere(ptr);
    } catch (err) { console.error('[chat widget] thread sync failed:', err); }
  });

  /** A phone: the widget's touch detection, or narrower than a tablet. */
  function isPhoneLike() {
    return isTouchScreen() || (window.innerWidth || 0) < 768;
  }

  function resumeKeptOpen() {
    if (mounted) dockNoteSkips();
    if (keptOpenHandled || !mounted) return;
    keptOpenHandled = true;
    if (!keptOpen || isOpen || isCommercePage() || isLauncherOffPage()) { releaseReservation(); return; }
    if (isPhoneLike() || (keptOpen.card && !opensAsCard())) {
      releaseReservation();
      showContinuePill();
      return;
    }
    // Docked (section 8c): the snippet kept the column from the first
    // frame, and the panel claims it. Without one (an older snippet, or the
    // page had already painted) the page the shopper is looking at would
    // move under them: the pill instead, and a click docks. If this page
    // will not dock after all, openOverlay gives the column back.
    if (dockBlocker() === '' && !reservationPending()) {
      showContinuePill();
      return;
    }
    openOverlay({ kept: true });
  }

  function showContinuePill() {
    // Beside the launcher, like the nudge: not where it steps aside.
    if (isOpen || !mounted || isLauncherOffPage()) return;
    clearTimeout(nudgeTimer);
    hideNudge();
    placeCenterBubbles();
    continuePill.hidden = false;
    continuePill.classList.remove('quynt-nudge--aside');
    // See showNudge: the centred launcher's own pass already places this
    // bubble and decides when there is no room (its yield); the corner's
    // held-bubble scan is not run for it.
    if (!isCenterLauncher() && !placeBubble(continuePill, 1, heldLong(1))) {
      continuePill.hidden = true;
      continueHeld = true;
      holdBubble(1, function () { if (continueHeld) showContinuePill(); });
      return;
    }
    continueHeld = false;
    releaseBubble(1);
    void continuePill.offsetWidth;   // start from the hidden state (see showNudge)
    continuePill.classList.add('quynt-nudge--visible');
    continueShownAt = Date.now();
    continueScrollFrom = window.pageYOffset || document.documentElement.scrollTop || 0;
  }

  function hideContinuePill() {
    continueShownAt = 0;
    continueHeld = false;
    releaseBubble(1);
    if (continuePill.hidden) return;
    if (!isOpen && continuePill.contains(document.activeElement)) {
      try { trigger.focus({ preventScroll: true }); } catch (_) { /* ignore */ }   // as hideNudge
    }
    continuePill.classList.remove('quynt-nudge--visible');
    setTimeout(function () { if (!continueShownAt) continuePill.hidden = true; }, 300);
  }

  continuePill.querySelector('.quynt-continue__open').addEventListener('click', function (e) {
    e.stopPropagation();
    hideContinuePill();
    openOverlay();
  });
  continuePill.querySelector('.quynt-nudge__close').addEventListener('click', function (e) {
    e.stopPropagation();
    hideContinuePill();
    // "Not now": no nudge for the rest of the visit either (as dismissNudge).
    updateVisit(function (v) { v.declined = true; });
    quietNudge();
  });
  continuePill.addEventListener('click', function () {
    hideContinuePill();
    openOverlay();
  });
  // Like the phone nudge (D-062): scrolling on means they are reading the
  // page; the pill gets out of the way (the launcher still continues it).
  window.addEventListener('scroll', function () {
    if (!continueShownAt || Date.now() - continueShownAt < 1500) return;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    if (Math.abs(y - continueScrollFrom) > 60) hideContinuePill();
  }, { passive: true });

  /* ---------------------------------------------------------------
   * Intent triggers
   * ---------------------------------------------------------------
   * The timer alone fires at one arbitrary moment. These fire at moments the
   * shopper has actually shown interest, which converts better AND sits
   * further from Google's concern -- the guidance is about obscuring content,
   * and a prompt earned by scroll depth or exit intent is not that.
   *
   * Whichever signal lands first wins (the timer included): each goes
   * through requestNudge(), which shows at most one invitation a page view
   * and none once the shopper has answered it.
   */
  function armIntentTriggers() {
    // Exit intent: pointer leaves through the top of the viewport. Desktop
    // only -- there is no equivalent gesture on touch, and firing on any
    // touch-out would be indistinguishable from a scroll.
    if (!('ontouchstart' in window)) {
      document.addEventListener('mouseout', function (e) {
        if (!e.relatedTarget && e.clientY <= 0) requestNudge('exit_intent');
      });
    }

    // Read most of a page without engaging: they are looking for something.
    var scrollArmed = true;
    window.addEventListener('scroll', function () {
      if (!scrollArmed) return;
      var h = document.documentElement;
      var pct = (h.scrollTop + window.innerHeight) / (h.scrollHeight || 1);
      if (pct >= 0.55) { scrollArmed = false; requestNudge('scroll_depth'); }
    }, { passive: true });

    // Long dwell without a click is the classic stuck shopper.
    setTimeout(function () { requestNudge('dwell'); }, 45000);

    // Returning within the same browsing session -- they came back.
    try {
      var seen = +(sessionStorage.getItem(STORAGE_PAGEVIEWS_KEY) || 0) + 1;
      sessionStorage.setItem(STORAGE_PAGEVIEWS_KEY, String(seen));
      if (seen >= 2) setTimeout(function () { requestNudge('return_visit'); }, 1200);
    } catch (e) { /* private browsing */ }
  }

  /**
   * Turn every [data-hollou-ask] in the merchant's page into an entry point.
   *
   * Deliberately opt-in per element rather than auto-injected: the merchant
   * decides where it belongs in their layout, which is the difference between
   * this and something that fights their design. Placement in the hero, under
   * a category heading and beside the buy button are the three that matter.
   */
  function mountInlineEntryPoints() {
    var nodes = document.querySelectorAll('[data-hollou-ask]');
    if (!nodes.length) return;
    [].forEach.call(nodes, function (host) {
      // A non-empty data-hollou-ask is the question itself (D-130): the
      // button shows it and asks it. Empty: the default label, and the
      // button just opens the chat.
      var question = (host.getAttribute('data-hollou-ask') || '').trim();
      var label = question || CONFIG.inline_label;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quynt-inline';
      btn.dir = 'ltr';   // the widget's own words, on any page (OV-14)
      btn.innerHTML =
        '<span class="quynt-inline__mark">' + ICON_CHAT + '</span>' +
        '<span class="quynt-inline__text"></span>' +
        '<span class="quynt-inline__go">Ask &rarr;</span>';
      btn.querySelector('.quynt-inline__text').textContent = label;
      btn.addEventListener('click', function () {
        // Logged separately from the nudge so the console can show which
        // placement actually earns conversations.
        logEvent('inline_entry_click', { metadata: { label: label } });
        if (question) askQuestion(question.slice(0, 500));
        else openOverlay();
      });
      host.appendChild(btn);
      logEvent('inline_entry_shown', { metadata: { label: label } });
    });
  }

  /* ---------------------------------------------------------------
   * 8b. ENTRY AND PRESENCE
   * ---------------------------------------------------------------
   * How the assistant shows itself and how a shopper gets into it, from a
   * hands-on teardown of a large retailer's assistant (September 2026):
   * a launcher with a bit of character (the face), a launcher that steps
   * aside where the shopper is paying, a panel that leaves a product page's
   * buy box in view, and a way for the store's own buttons to open it.
   * All white-label: the store's colour and label; the platform's name only
   * when the merchant turns it on.
   * --------------------------------------------------------------- */

  // The face (launcher_style 'face'), Face 2.0. viewBox 64, solid shapes on
  // the 64-unit grid (exact at 64 px, still legible at 24): a rounded bubble
  // with its tail at the bottom left (mirrored when the launcher is on the
  // left, so it points at the page) and, in __look (the head, which turns
  // and tilts): the cheeks (shown only while it smiles), two pill eyes with
  // a glint (a highlight in a dark eye, nothing in a white one), the happy
  // squint (two arcs, hidden until an add to cart), a small solid mouth
  // with a tongue (shown as it smiles), an "o" (curious) and the thinking
  // dots in the mouth's place (hidden until an answer is on its way). Drawn
  // from --quynt-brand / --quynt-on-brand, so a light brand gets dark eyes,
  // exactly as its launcher text would.
  var FACE_SVG =
    '<svg class="quynt-face" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      '<path class="quynt-face__bubble" d="M24 4H40A20 20 0 0 1 60 24V34A20 20 0 0 1 40 54H28L11 62L14 51.3A20 20 0 0 1 4 34V24A20 20 0 0 1 24 4Z"/>' +
      '<g class="quynt-face__look">' +
        '<g class="quynt-face__cheeks"><ellipse cx="14.5" cy="33" rx="3.6" ry="2.2"/><ellipse cx="49.5" cy="33" rx="3.6" ry="2.2"/></g>' +
        '<g class="quynt-face__eyes">' +
          '<g class="quynt-face__eye quynt-face__eye--l"><rect x="19" y="16" width="8" height="12" rx="4"/><circle class="quynt-face__glint" cx="24.8" cy="19.3" r="1.6"/></g>' +
          '<g class="quynt-face__eye quynt-face__eye--r"><rect x="37" y="16" width="8" height="12" rx="4"/><circle class="quynt-face__glint" cx="42.8" cy="19.3" r="1.6"/></g>' +
        '</g>' +
        '<g class="quynt-face__happy"><path d="M18.5 24q4.5-6 9 0"/><path d="M36.5 24q4.5-6 9 0"/></g>' +
        '<g class="quynt-face__mouth"><path d="M27 36h10a5 4 0 0 1-10 0z"/><ellipse class="quynt-face__tongue" cx="32" cy="38.8" rx="2.3" ry="1.1"/></g>' +
        '<ellipse class="quynt-face__o" cx="32" cy="38" rx="2.6" ry="3"/>' +
        '<g class="quynt-face__dots"><circle cx="24" cy="38.5" r="3"/><circle cx="32" cy="38.5" r="3"/><circle cx="40" cy="38.5" r="3"/></g>' +
      '</g>' +
    '</svg>';

  // The peek character (launcher_style 'peek'): a round body, white eyes
  // with dark pupils (the pupils glance, the eyes blink), and the face's
  // squint, mouth, "o" and thinking dots below them, so every face state
  // works unchanged. Eyes high on the body: the top 60% shows as it peeks.
  var PEEK_SVG =
    '<svg class="quynt-face quynt-face--peekshape" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      '<g class="quynt-face__spark"><path class="quynt-face__stem" d="M32 8.5v-3"/>' +
        '<path class="quynt-face__star" d="M32-1.2l1.5 3.4 3.4 1.5-3.4 1.5L32 8.6l-1.5-3.4-3.4-1.5 3.4-1.5z"/></g>' +
      '<circle class="quynt-face__bubble" cx="32" cy="35" r="27"/>' +
      '<g class="quynt-face__look">' +
        '<g class="quynt-face__cheeks"><ellipse cx="13" cy="40" rx="4.3" ry="2.7"/><ellipse cx="51" cy="40" rx="4.3" ry="2.7"/></g>' +
        '<g class="quynt-face__eyes">' +
          '<g class="quynt-face__eye quynt-face__eye--l"><ellipse class="quynt-face__sclera" cx="23" cy="30" rx="7.6" ry="8.6"/>' +
            '<g class="quynt-face__pupils"><circle class="quynt-face__pupil" cx="23.8" cy="31.6" r="4.8"/>' +
            '<circle class="quynt-face__glint" cx="25.4" cy="29.4" r="1.7"/><circle class="quynt-face__glint" cx="22.4" cy="33.6" r="0.8"/></g></g>' +
          '<g class="quynt-face__eye quynt-face__eye--r"><ellipse class="quynt-face__sclera" cx="41" cy="30" rx="7.6" ry="8.6"/>' +
            '<g class="quynt-face__pupils"><circle class="quynt-face__pupil" cx="41.8" cy="31.6" r="4.8"/>' +
            '<circle class="quynt-face__glint" cx="43.4" cy="29.4" r="1.7"/><circle class="quynt-face__glint" cx="40.4" cy="33.6" r="0.8"/></g></g>' +
        '</g>' +
        '<g class="quynt-face__happy"><path d="M16 31q7-8 14 0"/><path d="M34 31q7-8 14 0"/></g>' +
        '<g class="quynt-face__mouth"><path d="M28 42h8a4 3.4 0 0 1-8 0z"/><ellipse class="quynt-face__tongue" cx="32" cy="44.2" rx="1.9" ry="0.9"/></g>' +
        '<ellipse class="quynt-face__o" cx="32" cy="43.5" rx="2.4" ry="2.8"/>' +
        '<g class="quynt-face__dots"><circle cx="24" cy="44" r="2.6"/><circle cx="32" cy="44" r="2.6"/><circle cx="40" cy="44" r="2.6"/></g>' +
      '</g>' +
    '</svg>';

  function isPeekLauncher() { return CONFIG.launcher_style === 'peek'; }
  /** The character's drawing: the peek character, or Face 2.0. */
  function faceSvg() { return isPeekLauncher() ? PEEK_SVG : FACE_SVG; }

  /**
   * The peek character's drop (--quynt-peek-gap): the launcher's own offset
   * from the bottom edge, so the top of the character shows at the edge.
   * Only where the launcher sits at its usual spot: the placement passes
   * (placeCentered, liftAboveStuck, the corner's lifts and visualInset) set
   * an inline bottom when they move it, and then there is no edge to peek
   * from -- it would sink behind the bar it was lifted over -- so it shows
   * whole (quynt-peek--lifted). Watched on the launcher's style, so every
   * pass is followed; a no-op when nothing changed.
   */
  function placePeek() {
    if (!isPeekLauncher()) return;
    trigger.classList.toggle('quynt-peek--centred', isCenterLauncher());
    var lifted = !!trigger.style.bottom;
    trigger.classList.toggle('quynt-peek--lifted', lifted);
    nudge.classList.toggle('quynt-peek--lifted', lifted);
    if (lifted) return;
    var gap;
    try { gap = Math.round(parseFloat(getComputedStyle(trigger).bottom)); } catch (_) { return; }
    if (!(gap >= 0)) return;
    var v = gap + 'px';
    if (trigger.style.getPropertyValue('--quynt-peek-gap') !== v) trigger.style.setProperty('--quynt-peek-gap', v);
    if (nudge.style.getPropertyValue('--quynt-peek-gap') !== v) nudge.style.setProperty('--quynt-peek-gap', v);
  }
  /* The pupils follow the pointer (a fine pointer only, not under Reduce
     Motion): at most 2.2 of the drawing's 64 units, toward it. */
  var pupilsFrame = 0, pupilsAt = null, pupilsPoint = { x: 0, y: 0 };
  function placePupils() {
    pupilsFrame = 0;
    if (!isPeekLauncher() || isOpen || !pupilsAt) return;
    var r = trigger.querySelector('.quynt-trigger__mark');
    r = r && r.getBoundingClientRect();
    if (!r || !r.width) return;
    var dx = pupilsAt.x - (r.left + r.width / 2), dy = pupilsAt.y - (r.top + r.height * 0.45);
    var len = Math.sqrt(dx * dx + dy * dy) || 1, k = Math.min(1, len / 240) * 2.2 / len;
    trigger.style.setProperty('--quynt-px', (dx * k).toFixed(2) + 'px');
    trigger.style.setProperty('--quynt-py', (dy * k).toFixed(2) + 'px');
  }
  try {
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.addEventListener('pointermove', function (e) {
        if (!isPeekLauncher()) return;
        // One shared point, not a fresh object per event: raw pointermove
        // can fire well above 60Hz (a high-polling-rate mouse), far more
        // often than the rAF-throttled placePupils below ever reads it.
        pupilsPoint.x = e.clientX; pupilsPoint.y = e.clientY; pupilsAt = pupilsPoint;
        if (!pupilsFrame) pupilsFrame = (window.requestAnimationFrame || setTimeout)(placePupils);
      }, { passive: true });
    }
  } catch (_) { /* no matchMedia */ }

  /**
   * A store button or link the box `b` would sit over (its visible middle
   * inside `b`, or a third of it covered), or null. Sampled every 12px, as
   * storeControlStuckUnder samples the launcher.
   */
  function storeControlUnder(b) {
    if (!b || b.width <= 0 || b.height <= 0) return null;
    var cols = Math.max(2, Math.ceil((b.width - 4) / 12) + 1);
    var rows = Math.max(2, Math.ceil((b.height - 4) / 12) + 1);
    var seen = [];
    for (var i = 0; i < cols; i++) {
      for (var j = 0; j < rows; j++) {
        var x = b.left + 2 + i * (b.width - 4) / (cols - 1), y = b.top + 2 + j * (b.height - 4) / (rows - 1);
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
        var el = topStoreElement(centerHits(x, y));
        var c = el && controlOf(el);
        if (!c || seen.indexOf(c) >= 0) continue;
        seen.push(c);
        var cr = c.getBoundingClientRect();
        var mx = (cr.left + cr.right) / 2, my = (cr.top + cr.bottom) / 2;
        var ix = Math.max(0, Math.min(cr.right, b.right) - Math.max(cr.left, b.left));
        var iy = Math.max(0, Math.min(cr.bottom, b.bottom) - Math.max(cr.top, b.top));
        var area = Math.max(1, cr.width * cr.height);
        // Under it when it covers the control's middle, a tenth of it, or a
        // point a finger would tap on its label line (near either end). A
        // third was the rule: Spark then sat on 32% of hollou.ai's "See it in
        // action" on an iPhone, the word "See" under it, and a tap there
        // opened our chat instead of the demo (release check, 5 Oct).
        var inset = Math.min(12, cr.width * 0.15);
        var tapX = [cr.left + inset, mx, cr.right - inset];
        var tapped = my >= b.top && my <= b.bottom && tapX.some(function (x) { return x >= b.left && x <= b.right; });
        if ((mx >= b.left && mx <= b.right && my >= b.top && my <= b.bottom) || ix * iy / area >= 0.1 || tapped) return c;
      }
    }
    return null;
  }

  /** The peek character goes shy (only its eyes peek, no rising to ask)
   *  where rising would sit on a store button or link. */
  function peekShy() {
    if (!isPeekLauncher() || isOpen || trigger.classList.contains('quynt-peek--lifted')) {
      trigger.classList.remove('quynt-peek--shy');
      trigger.classList.remove('quynt-peek--tucked');
      return;
    }
    var mark = trigger.querySelector('.quynt-trigger__mark');
    if (!mark) return;
    // Where the character is when it has risen: the mark's box without its
    // peek offset (offset* ignore transforms).
    // Everywhere it can be: from its risen top (the mark's box without its
    // peek offset; offset* ignore transforms) down to the screen's edge,
    // where it peeks from.
    var tb = floatingBox(trigger);
    var b = { left: tb.left + mark.offsetLeft, top: tb.top + mark.offsetTop, width: mark.offsetWidth };
    b.right = b.left + b.width;
    b.bottom = Math.max(b.top + mark.offsetHeight, window.innerHeight);
    b.height = b.bottom - b.top;
    var under = storeControlUnder(b);
    trigger.classList.toggle('quynt-peek--shy', !!under);
    // Even its eyes would sit on one: a store's control along the bottom
    // edge it peeks from (blay-oh.in's quantity steppers on a phone, with
    // Spark between a "+" and a "-", 5 Oct). It tucks below the edge and
    // takes no taps until the page moves (scroll and resize look again).
    // Shy shows the mark from gap + 58% of its height below where it rises
    // to (the CSS below): the bottom 42% of it, at the screen's edge.
    var tucked = false;
    if (under) {
      var gapVar = trigger.style.getPropertyValue('--quynt-peek-gap');
      var gap = gapVar ? parseFloat(gapVar) || 0 : 24;   // the CSS default
      var eyes = { left: b.left, right: b.right, width: b.width, top: b.top + gap + mark.offsetHeight * 0.58, bottom: window.innerHeight };
      eyes.height = eyes.bottom - eyes.top;
      tucked = eyes.height > 0 && !!storeControlUnder(eyes);
    }
    trigger.classList.toggle('quynt-peek--tucked', tucked);
  }
  /** Tucked away for a store's control at the edge (peekShy, looked at now). */
  function peekTucked() {
    peekShy();
    return trigger.classList.contains('quynt-peek--tucked');
  }
  var peekShyFrame = 0;
  window.addEventListener('scroll', function () {
    if (!isPeekLauncher() || peekShyFrame) return;
    peekShyFrame = (window.requestAnimationFrame || setTimeout)(function () { peekShyFrame = 0; peekShy(); });
  }, { passive: true });

  /**
   * The peek invitation on a phone: moved up, 16px at a time and at most
   * 45% of the screen, until it covers no store button or link. False if
   * there is no such place (the caller holds it and asks again later).
   */
  function peekFindRoom() {
    peekBubbleLift = 0;
    placeCenterBubbles();
    if (!storeControlUnder(floatingBox(nudge))) return true;
    var most = Math.round(window.innerHeight * 0.45);
    for (var lift = 16; lift <= most; lift += 16) {
      peekBubbleLift = lift;
      placeCenterBubbles();
      if (!storeControlUnder(floatingBox(nudge))) return true;
    }
    peekBubbleLift = 0;
    placeCenterBubbles();
    return false;
  }
  var PEEK_ROOM_TRIES = 3;
  var peekRoomTries = 0;
  /** Still clear where it is? If not: a phone's bubble looks for room again;
   *  anywhere else (or with no room) it steps aside. */
  function peekKeepRoom() {
    if (!storeControlUnder(floatingBox(nudge))) return true;
    return isCenterLauncher() ? peekFindRoom() : false;
  }
  /* While the invitation shows, a look every second: a store's page changes
     under it (a hero carousel's next slide brings its buttons, as on
     hollou.ai's phone page, 30 Sep). */
  var peekRoomTimer = null;
  function watchPeekRoom() {
    clearInterval(peekRoomTimer);
    peekRoomTimer = setInterval(function () {
      if (!isPeekLauncher() || !nudgeInView()) { clearInterval(peekRoomTimer); peekRoomTimer = null; return; }
      if (peekTucked() || !peekKeepRoom()) hideNudge();
    }, 1000);
  }

  var peekWatch = null;
  function watchPeek() {
    if (peekWatch || !window.MutationObserver) return;
    var queued = false;
    peekWatch = new MutationObserver(function () {
      if (queued) return;
      queued = true;
      setTimeout(function () { queued = false; placePeek(); peekShy(); }, 0);
    });
    peekWatch.observe(trigger, { attributes: true, attributeFilter: ['style'] });
    // The store's page settles after the widget (fonts, hero images, a
    // button that slides in): look again while it does.
    [400, 1200, 2500, 5000].forEach(function (ms) { setTimeout(peekShy, ms); });
    window.addEventListener('load', function () { peekShy(); });
    // ...and keeps looking, once a second while the page is in view: a store
    // control can reach the edge with no scroll or resize at all (content
    // loading below it shifts the page: blay-oh.in's quantity steppers came
    // to rest under Spark a moment after the scroll ended, 5 Oct). About 50
    // hit tests a look.
    setInterval(function () {
      if (document.visibilityState !== 'hidden' && isPeekLauncher() && !isOpen) peekShy();
    }, 1000);
  }
  var peekResizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(peekResizeTimer);
    peekResizeTimer = setTimeout(placePeek, 150);
  }, { passive: true });

  // The idle life: a few short moments, the face still in between, then
  // rest. A page view opens with the hello, a look at the page (at the
  // shopper's pointer, if there has been one) and on a visit's first page a
  // nod: "come in", without a word. Then a moment every FACE_GAP_MS, at most
  // FACE_PAGE_MOMENTS and none after FACE_PAGE_WINDOW_MS on screen; the
  // face smiles as the nudge appears (faceNudge). At most FACE_IDLE_MAX page
  // views a visit get one (counted in FACE_IDLE_KEY before the hello; none
  // if the count can't be kept), and none once the shopper has opened the
  // chat or dismissed the nudge (FACE_REST_KEY). Pointing at or focusing the
  // face ends it for the page. A moment waits while the page scrolls, the
  // shopper types in the store's own fields, an answer is on its way or the
  // launcher is out of sight; a hidden tab stops the clock; Reduce Motion
  // stops it all. WCAG 2.2.2: each moment is under 2.5 s with at least 7 s
  // of stillness after it, it all ends by itself, and the shopper can stop it.
  var FACE_IDLE_MAX = 3;
  var FACE_IDLE_KEY = 'quynt_face_idle_count';
  var FACE_REST_KEY = 'quynt_face_rest';
  var FACE_HELLO_AFTER_MS = 2000;
  var FACE_GAP_MS = [7000, 12000];
  var FACE_PAGE_MOMENTS = 5;
  var FACE_PAGE_WINDOW_MS = 45000;
  var FACE_QUIET_MS = 1200;       // after a scroll, or while typing in the store's fields
  var FACE_BACK_MS = 3500;        // back on the tab, or the launcher back in sight
  var FACE_GLANCE = 4.5;          // viewBox units the eyes travel
  // [moment, weight]: never the same twice running; one wink and one
  // curious look a page.
  var FACE_MOMENTS = [['blink', 30], ['scan', 20], ['smile', 20], ['curious', 15], ['wink', 15]];
  var faceIdleTimer = null;
  var faceStateTimers = {};
  var faceMomentTimers = [];
  var faceHappyPending = false;
  var faceWatching = false;
  var facePointer = null;
  var faceListeners = [];         // [target, type, handler] while the idle life runs
  // This page view. seenMs/since: time on screen; quietUntil: no moment
  // before; busyUntil: the moment playing ends; first: the visit's first
  // page; nudged: the nudge came before the hello.
  var facePage = { moments: 0, seenMs: 0, since: 0, last: '', once: {}, quietUntil: 0, busyUntil: 0,
    first: false, nudged: false, done: false, rested: false };

  /** The face launcher is on: asked for. An explicit 'face' always wins
   *  over show_platform_branding, which then marks the panel header only. */
  function isFaceLauncher() {
    return CONFIG.launcher_style === 'face' || CONFIG.launcher_style === 'peek';
  }

  /** Show a face state for `ms` (0: until cleared). */
  function faceState(name, on, ms) {
    clearTimeout(faceStateTimers[name]);
    trigger.classList.toggle('quynt-face--' + name, !!on);
    if (on && ms) {
      faceStateTimers[name] = setTimeout(function () { trigger.classList.remove('quynt-face--' + name); }, ms);
    }
  }

  function faceIdleUsed() { return +(safeGet('session', FACE_IDLE_KEY) || 0) || 0; }

  /** Time on screen this page view (the clock stops while the tab is hidden). */
  function faceSeen() {
    var now = Date.now();
    if (facePage.since) facePage.seenMs += now - facePage.since;
    facePage.since = document.hidden ? 0 : now;
    return facePage.seenMs;
  }

  /** Eyes toward the middle of the page (dir 1) or along the edge (-1), or
      at `at`. A launcher in the middle of the screen looks up to one side,
      the next time the other. */
  function faceAim(dir, at) {
    var r = trigger.getBoundingClientRect();
    var dx = (at ? at.x : window.innerWidth / 2) - (r.left + r.width / 2);
    var dy = (at ? at.y : window.innerHeight / 2) - (r.top + r.height / 2);
    if (!at && Math.abs(dx) < r.width / 2) { dx = (facePage.moments % 2 ? 1 : -1) * r.width; dy = -r.height; }
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    trigger.style.setProperty('--quynt-gx', (dir * dx / len * FACE_GLANCE).toFixed(2) + 'px');
    trigger.style.setProperty('--quynt-gy', (dir > 0 ? dy / len * FACE_GLANCE : 0).toFixed(2) + 'px');
  }

  function faceLater(name, at, ms) {
    faceMomentTimers.push(setTimeout(function () { faceState(name, true, ms); }, at));
  }

  /** One idle moment; returns how long it lasts (ms). */
  function faceMoment(kind) {
    var t = 1150;
    if (kind === 'hello') {
      faceAim(1, facePointer);
      faceState('glance', true, 1100);
      if (facePage.first) { faceLater('nod', t, 500); t += 100; }
      if (facePage.nudged) { faceLater('smile', t, 1100); return t + 1100; }   // the nudge came first
      if (facePage.first) t += 500;
      faceLater('blink', t, 200);
      return t + 200;
    }
    if (kind === 'scan') {                     // toward the page, then along it, then a blink
      faceAim(1);
      faceState('glance', true, 1500);
      faceMomentTimers.push(setTimeout(function () { faceAim(-1); }, 800));
      faceLater('blink', 1500, 200);
      return 1700;
    }
    if (kind === 'blink') {
      faceState('blink', true, 200);
      if (Math.random() >= 0.25) return 200;
      faceLater('blink', 320, 200);            // now and then, twice
      return 520;
    }
    t = { smile: 1200, wink: 800, curious: 1500 }[kind];
    faceState(kind, true, t);
    return t;
  }

  /** Play `kind`, then the next moment after it and a pause. */
  function faceIdlePlay(kind) {
    facePage.moments++;
    facePage.last = kind;
    if (kind === 'wink' || kind === 'curious') facePage.once[kind] = true;
    var ms = faceMoment(kind);
    facePage.busyUntil = Date.now() + ms;
    clearTimeout(faceIdleTimer);
    faceIdleTimer = setTimeout(faceIdleTick, ms + FACE_GAP_MS[0] + Math.random() * (FACE_GAP_MS[1] - FACE_GAP_MS[0]));
  }

  /** The idle life goes on: this page and visit are not done, and it has
      not settled (FACE_PAGE_MOMENTS, FACE_PAGE_WINDOW_MS). Reduce Motion
      turned on while it runs, or the face gone, ends it, listeners and all. */
  function faceIdleLive() {
    if (!startFaceIdle.started || facePage.done || !mounted) return false;
    if (!isFaceLauncher() || prefersReducedMotion() || safeGet('session', FACE_REST_KEY)
        || facePage.moments >= FACE_PAGE_MOMENTS || faceSeen() >= FACE_PAGE_WINDOW_MS) { faceRest(); return false; }
    return true;
  }

  /** How long the next moment must wait (0: now). Not counted meanwhile. */
  function faceIdleWait() {
    var a = document.activeElement;
    var typing = !!a && !overlay.contains(a) && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    var wait = Math.max(facePage.quietUntil - Date.now(), typing ? FACE_QUIET_MS : 0);
    // Out of sight: hidden, or stepped aside (quynt-yield, which only goes
    // transparent for keyboard focus, so visibility alone would miss it).
    if (document.hidden || isOpen || isLauncherOffPage() || trigger.classList.contains('quynt-trigger--hidden')
        || trigger.classList.contains('quynt-yield') || trigger.classList.contains('quynt-face--thinking')
        || getComputedStyle(trigger).visibility === 'hidden') {
      wait = Math.max(wait, FACE_BACK_MS);
    }
    return wait;
  }

  /** The next idle moment, if this page and this visit have any left. */
  function faceIdleTick() {
    faceIdleTimer = null;
    if (!faceIdleLive() || document.hidden) return;            // visibilitychange picks it up
    var wait = faceIdleWait();
    if (wait > 0) { faceIdleTimer = setTimeout(faceIdleTick, wait); return; }
    if (facePage.moments) { faceIdlePlay(facePick()); return; }
    // Counted before it plays, and not played at all when the count can't
    // be kept (storage blocked): the cap is the promise, not the face.
    var used = faceIdleUsed();
    if (used >= FACE_IDLE_MAX || !safeSet('session', FACE_IDLE_KEY, String(used + 1))) { faceRest(); return; }
    facePage.first = !used;
    faceIdlePlay('hello');
  }

  /** The next moment: weighted, never the last one again. */
  function facePick() {
    var pool = FACE_MOMENTS.filter(function (m) { return m[0] !== facePage.last && !facePage.once[m[0]]; });
    var r = Math.random() * pool.reduce(function (s, m) { return s + m[1]; }, 0);
    for (var i = 0; i < pool.length - 1; i++) { r -= pool[i][1]; if (r < 0) break; }
    return pool[i][0];
  }

  /** The nudge is the face talking (showNudge): a smile as it appears, one
      of the page's moments -- the hello's last beat if it comes first. */
  function faceNudge() {
    if (!faceIdleLive()) return;
    if (!facePage.moments) { facePage.nudged = true; return; }
    if (document.hidden) return;              // no timer on a hidden tab; visibilitychange resumes it
    clearTimeout(faceIdleTimer);
    faceIdleTimer = setTimeout(function () {
      faceIdleTimer = null;
      if (!faceIdleLive()) return;
      if (faceIdleWait() > 0) faceIdleTimer = setTimeout(faceIdleTick, FACE_BACK_MS);
      else faceIdlePlay('smile');
    }, Math.max(0, facePage.busyUntil - Date.now()) + 250);
  }

  /** The idle life is over for this page view, and with `visit` for the
      visit (the chat opened, the nudge dismissed). What answers the
      shopper still shows: thinking, happy, the hover smile. Its timers and
      listeners go with it; with the icon launcher (never started) it does
      nothing at all. */
  function faceRest(visit) {
    if (visit && !facePage.rested && isFaceLauncher()) {
      facePage.rested = true;
      safeSet('session', FACE_REST_KEY, '1');
    }
    if (facePage.done || !startFaceIdle.started) return;
    facePage.done = true;
    clearTimeout(faceIdleTimer);
    faceIdleTimer = null;
    faceMomentStop();
    faceListeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2]); });
    faceListeners = [];
  }

  function faceListen(target, type, handler, opts) {
    target.addEventListener(type, handler, opts);
    faceListeners.push([target, type, handler]);
  }

  /** Stop the moment in progress, its timers and its states. */
  function faceMomentStop() {
    faceMomentTimers.forEach(clearTimeout);
    faceMomentTimers = [];
    ['glance', 'blink', 'nod', 'smile', 'wink', 'curious'].forEach(function (n) { faceState(n, false); });
  }

  /** Start the face's idle life once per page view (applyConfig runs twice
      when a saved config mounts first). */
  function startFaceIdle() {
    if (!isFaceLauncher()) { faceRest(); return; }   // a saved face config, then the icon
    watchLauncherReturn();
    if (faceIdleTimer || startFaceIdle.started) return;
    // No idle life on this page view (Reduce Motion, the shopper has found
    // the chat, the visit's page views are used up): no timer and no
    // listener either.
    if (prefersReducedMotion() || safeGet('session', FACE_REST_KEY) || faceIdleUsed() >= FACE_IDLE_MAX) return;
    startFaceIdle.started = true;
    faceSeen();
    faceListen(document, 'visibilitychange', function () {
      faceSeen();
      clearTimeout(faceIdleTimer);
      faceMomentStop();
      // Back on the tab: after a fresh pause, not at once.
      faceIdleTimer = document.hidden ? null
        : setTimeout(faceIdleTick, facePage.moments ? FACE_BACK_MS : FACE_HELLO_AFTER_MS);
    });
    faceListen(window, 'scroll', function () { facePage.quietUntil = Date.now() + FACE_QUIET_MS; }, { passive: true });
    faceListen(document, 'pointermove', function (e) {
      if (e.pointerType === 'mouse') facePointer = { x: e.clientX, y: e.clientY };
    }, { passive: true });
    // Found: it smiles back (the hover and focus styles) and stops performing.
    faceListen(trigger, 'pointerenter', function () { faceRest(); });
    faceListen(trigger, 'focus', function () { faceRest(); });
    faceIdleTimer = setTimeout(faceIdleTick, FACE_HELLO_AFTER_MS);
  }

  /** Eyes up and dots while an answer is on its way (sendMessage). */
  function setFaceThinking(on) {
    sendFace('thinking', on, 0);
    if (!isFaceLauncher()) return;
    faceState('thinking', on, 0);
  }

  /**
   * A brief happy squint after an add to cart. The add happens in the open
   * panel, where the launcher is hidden, so it plays when the launcher
   * comes back (watchLauncherReturn) -- the shopper closes the chat and
   * the face is pleased for them.
   */
  function faceCheer() {
    sendFace('happy', true, 1200);     // the add happened right beside it
    if (!isFaceLauncher() || prefersReducedMotion()) return;
    if (isOpen || trigger.classList.contains('quynt-trigger--hidden')) { faceHappyPending = true; return; }
    faceState('happy', true, 1200);
  }

  /* The face as the Send button (launcher_style 'face', founder request
   * 25 Sep 2026: "in the pop-up too"). The face in place of the paper
   * plane, whatever show_platform_branding does to the header's mark.
   * Still Send: the same accessible name and disabled states, plus a "Send"
   * tooltip. It reuses the launcher's state classes, never its idle timers
   * or FACE_IDLE_KEY: it glances toward the field while the shopper types,
   * winks on send, thinks while the answer streams, squints after an add to
   * cart; otherwise it is still. Under Reduce Motion only the thinking dots
   * show (static, as on the launcher). */
  var SEND_GLANCE_HOLD_MS = 1100;
  var SEND_WINK_MS = 450;
  var sendFaceTimers = {};

  function isFaceSend() { return CONFIG.launcher_style === 'face' || CONFIG.launcher_style === 'peek'; }

  /** The paper plane or the face, with the tooltip that goes with it. */
  function renderSendMark() {
    var face = isFaceSend();
    var shapeOk = !face || !!sendBtn.querySelector('.quynt-face--peekshape') === isPeekLauncher();
    if (face === sendBtn.classList.contains('quynt-input-area__send--face') && shapeOk) return;
    ['glance', 'wink', 'thinking', 'happy'].forEach(function (n) { sendFace(n, false); });
    sendBtn.classList.toggle('quynt-input-area__send--face', face);
    sendBtn.innerHTML = face ? faceSvg() : ICON_SEND;
    if (face) sendBtn.title = 'Send';
    else {
      sendBtn.removeAttribute('title');
      sendBtn.style.removeProperty('--quynt-gx');
      sendBtn.style.removeProperty('--quynt-gy');
      if (!sendBtn.getAttribute('style')) sendBtn.removeAttribute('style');
    }
  }

  /** A face state on the Send button for `ms` (0: until cleared). Only the
      thinking dots show under Reduce Motion. */
  function sendFace(name, on, ms) {
    clearTimeout(sendFaceTimers[name]);
    if (on && (!sendBtn.classList.contains('quynt-input-area__send--face')
        || (name !== 'thinking' && prefersReducedMotion()))) return;
    sendBtn.classList.toggle('quynt-face--' + name, !!on);
    if (on && ms) {
      sendFaceTimers[name] = setTimeout(function () { sendBtn.classList.remove('quynt-face--' + name); }, ms);
    }
  }

  /** While the shopper types: the eyes go to the field and stay there until
      the typing pauses. Aimed once per burst, not per key. The paper plane
      (launcher_style icon) is left alone: no layout read, no inline style. */
  function sendFaceTyping() {
    if (!sendBtn.classList.contains('quynt-input-area__send--face')) return;
    if (isSending || !inputField.value.trim()) { sendFace('glance', false); return; }
    if (!sendBtn.classList.contains('quynt-face--glance')) {
      var f = inputField.getBoundingClientRect(), b = sendBtn.getBoundingClientRect();
      var dx = (f.left + f.width / 2) - (b.left + b.width / 2);
      var dy = (f.top + f.height / 2) - (b.top + b.height / 2);
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      sendBtn.style.setProperty('--quynt-gx', (dx / len * 3.5).toFixed(2) + 'px');
      sendBtn.style.setProperty('--quynt-gy', (dy / len * 3.5).toFixed(2) + 'px');
    }
    sendFace('glance', true, SEND_GLANCE_HOLD_MS);
  }

  /** A message is on its way: a wink. */
  function sendFaceWink() {
    sendFace('glance', false);
    sendFace('wink', true, SEND_WINK_MS);
  }

  /** Plays a pending squint when the launcher reappears, and ends the idle
      life for the visit when it goes (the chat opened: the shopper has found
      it). Watches the launcher's own class rather than hooking the panel's
      open and close. */
  function watchLauncherReturn() {
    if (faceWatching || typeof MutationObserver !== 'function') return;
    faceWatching = true;
    new MutationObserver(function () {
      if (trigger.classList.contains('quynt-trigger--hidden')) { faceRest(true); return; }
      if (!faceHappyPending) return;
      faceHappyPending = false;
      setTimeout(function () { faceState('happy', true, 1200); }, 250);
    }).observe(trigger, { attributes: true, attributeFilter: ['class'] });
  }

  /**
   * show_powered_by: a "Powered by HOLLOU" link in the open panel's footer
   * of a white-label store (on unless the config says false). The campaign
   * is the store's domain, so the platform can see which stores send
   * visitors -- never the embed key.
   */
  function renderPoweredBy(el) {
    el.textContent = '';
    if (CONFIG.show_powered_by !== true) return;
    var badge = CONFIG.pool_badge || {};
    var signup = badgeUrl(badge.signup_url);
    var a = document.createElement('a');
    a.className = 'quynt-poweredby__link';
    a.href = signup || ('https://hollou.ai/?utm_source=widget&utm_medium=referral&utm_campaign=' +
      encodeURIComponent(String(location.hostname || 'store').slice(0, 100)));
    a.target = '_blank';
    // The badge's links carry the store in ?ref / ?store: no Referer, so a
    // store page's own URL (an order, an email) never reaches the website.
    a.rel = signup ? 'noopener noreferrer' : 'noopener';
    a.textContent = signup ? 'Powered by HOLLOU \u00b7 Get one free' : 'Powered by HOLLOU';
    el.appendChild(a);
    // Free plan: shoppers can report the store to us (guardrails §8.4).
    var report = badgeUrl(badge.report_url);
    el.classList.toggle('quynt-poweredby--badge', !!(signup || report));
    if (report) {
      var r = document.createElement('a');
      r.className = 'quynt-poweredby__link quynt-poweredby__report';
      r.href = report;
      r.target = '_blank';
      r.rel = 'noopener noreferrer';
      r.textContent = 'Report';
      r.setAttribute('aria-label', 'Report this store to HOLLOU');
      el.appendChild(r);
    }
  }

  // A badge link from the cell: only a plain http(s) URL, else none.
  function badgeUrl(u) {
    return (typeof u === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(u)) ? u : null;
  }

  /**
   * The store's cart and checkout pages, where the launcher steps aside:
   * Shopify's /cart and /checkouts/, WooCommerce's cart and checkout body
   * classes (its slugs are translated, so the path is not enough) and
   * /cart/ /checkout/ paths. A merchant's hide_on_paths replaces this
   * detection. Narrower than isCommercePage (D-060), which also keeps the
   * nudge off the account pages -- the launcher stays there.
   */
  var CART_CHECKOUT_PATH = /(^|\/)(cart|checkout|checkouts)(\/|$)/i;
  function isLauncherOffPage() {
    var path = location.pathname || '/';
    var custom = CONFIG.hide_on_paths;
    if (Array.isArray(custom)) {
      return custom.some(function (p) { return typeof p === 'string' && p.charAt(0) === '/' && path.indexOf(p) === 0; });
    }
    if (CART_CHECKOUT_PATH.test(path)) return true;
    var cls = (document.body && document.body.className) || '';
    return /(^|\s)woocommerce-(cart|checkout)(\s|$)/.test(String(cls));
  }

  function updateLauncherPresence() {
    var off = isLauncherOffPage();
    trigger.classList.toggle('quynt-trigger--offpage', off);
    if (off) {
      // The nudge sits beside the launcher: no launcher, no nudge (and no
      // "Continue your chat" pill either) -- nor, once it is gone, a chat
      // that carries on from it.
      clearTimeout(nudgeTimer);
      greetAfterNudge = '';
      hideNudge();
      hideContinuePill();
    }
  }

  /**
   * A product page: WooCommerce's single-product body class, a Shopify
   * product template (template-product, og:type product, the theme's
   * ShopifyAnalytics page type), a /products/ path, or the merchant's own
   * [data-hollou-product]. The open panel is a compact card there on a
   * desktop-sized screen (the CSS decides the size), so the store's buy box
   * stays in view; the greeting and chips ask about it (onProductPage).
   * Not a schema.org Product alone, which a category page listing products
   * can carry: "this product" needs exactly one.
   */
  function isProductPage() {
    if (document.querySelector('[data-hollou-product]')) return true;
    var cls = String((document.body && document.body.className) || '');
    if (/(^|\s)(single-product|template-product)(\s|$)/.test(cls)) return true;
    var og = document.querySelector('meta[property="og:type"]');
    if (og && (og.getAttribute('content') || '').trim().toLowerCase() === 'product') return true;
    try {
      var sa = window.ShopifyAnalytics;
      if (sa && sa.meta && sa.meta.page && sa.meta.page.pageType === 'product') return true;
    } catch (_) { /* a theme's own global */ }
    return /(^|\/)products\/[^\/]+/.test(location.pathname || '');
  }

  /**
   * `route`: a single-page store's own navigation (onRouteChange). From the
   * card to a page that is not a product page, the card closes to the
   * "Continue your chat" pill, focus left where the store has it -- as a
   * multi-page store's link does (resumeKeptOpen). It became the modal full
   * panel over the page the shopper had just asked the store for, and took
   * focus (review of the PR #53 follow-ups). A window narrowed past the
   * card still makes it the full panel (applyPanelMode).
   */
  function updateCompactPanel(route) {
    var wasCard = route === true && isOpen && isModelessPanel();
    // Docked, the product page reflows beside the column instead: the buy
    // box stays in view and usable, nothing covers it (section 8c). The
    // shopper's own Float choice means today's floating panel, modal, even
    // on a product page (section 6.5) -- not the compact card.
    var floatedByChoice = CONFIG.panel_layout === 'docked' && safeGet('local', DOCK_FLOAT_KEY) === '1';
    var compact = !panelDocked && !floatedByChoice && isProductPage();
    // Same left-corner mirroring as the config-apply function above:
    // position: "bottom-left" or launcher_position: "left".
    var left = !panelDocked && (CONFIG.position === 'bottom-left' || CONFIG.launcher_position === 'left');
    overlay.classList.toggle('quynt-overlay--compact', compact);
    overlay.classList.toggle('quynt-overlay--left', compact ? compactOnLeft(left) : left);
    syncThemeTokens();
    if (!isOpen) return;
    if (wasCard && !isModelessPanel()) {
      closeOverlay(false, true);
      showContinuePill();
      return;
    }
    // A route change while open can turn the full panel into the card.
    applyPanelMode();
  }

  // The compact card's query: the CSS block for .quynt-overlay--compact uses the same one.
  var COMPACT_MEDIA = '(min-width: 641px) and (min-height: 401px)';
  var compactQuery = null;
  try { compactQuery = window.matchMedia(COMPACT_MEDIA); } catch (_) { /* no matchMedia: always modal */ }

  /**
   * The open panel sits beside the store's page, not over it: the compact
   * card on a product page (PR #53 follow-up), or the docked column beside
   * it (section 8c). Not modal -- no backdrop, no scroll lock, no Tab wrap,
   * aria-modal="false" -- so the buy box (or the rest of the page) it keeps
   * in view can be used. Everywhere else (a phone, under 641px wide or 401px
   * tall, 400% zoom, a page that is not a product page, or docking that
   * cannot dock this page) the panel is modal, as it always was.
   */
  function isModelessPanel() {
    return panelDocked
      || (!!compactQuery && compactQuery.matches && overlay.classList.contains('quynt-overlay--compact'));
  }

  /** This page, as it is now, opens the panel as the compact card. */
  function opensAsCard() {
    return !!compactQuery && compactQuery.matches && isProductPage();
  }

  var scrollLocked = false;   // this panel set the page's overflow (and restores it)
  var panelModal = null;      // the mode last applied while open; null when closed

  /**
   * Modal (the full panel) or not (the compact card), for the panel as it is
   * now: on open, on a route change and when the window crosses
   * COMPACT_MEDIA. History (D-027): the full panel pushes one entry when it
   * opens, and Back closes it; the card pushes none, and Back is the page's
   * (see openOverlay). A full panel that becomes the card while open (a
   * wider window, a single-page store's route to a product page) drops its
   * entry; a card that becomes the full panel (a narrower window) adds none.
   */
  function applyPanelMode() {
    syncThemeTokens();
    var modal = !isModelessPanel();
    overlay.setAttribute('aria-modal', modal ? 'true' : 'false');
    if (!isOpen) { panelModal = null; return; }
    var was = panelModal;
    panelModal = modal;
    if (!modal) dropChatEntry();
    if (modal && !scrollLocked) {
      // Prevent body scroll while the panel is modal (save the page's own value to restore later)
      savedBodyOverflow = document.body.style.overflow || '';
      document.body.style.overflow = 'hidden';
      scrollLocked = true;
    } else if (!modal && scrollLocked) {
      document.body.style.overflow = savedBodyOverflow;
      scrollLocked = false;
    }
    if (modal) {
      clearCardPlace();
      // The card became the full panel (a narrower window, 400% zoom)
      // while the shopper was on the page: a modal leaves nothing behind it
      // to be on.
      if (was === false && !overlay.contains(document.activeElement) &&
          !overlay.classList.contains('quynt-overlay--unprompted')) {
        try { container.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
    } else if (!asideForLayer && !panelDocked) {
      // What is under the card's place now (a cookie bar, a store's own
      // sidebar, a single-page store's fixed shell) never hides it; only a
      // layer that opens later does. Once the card has finished coming in,
      // and again on the next page of a single-page store. Not for the
      // docked column (also non-modal, isModelessPanel): it is not placed
      // near the launcher and has no "corner" to keep clear of a layer --
      // its own guard (section 6.4) is the only placement check it needs.
      cardBaseline = null;
      clearTimeout(cardBaselineTimer);
      cardBaselineTimer = setTimeout(function () {
        if (!isOpen || !isModelessPanel() || panelDocked) return;
        cardBaseline = storeLayersOverCard();
        checkCardPlace();
      }, 400);
    }
  }
  // The window crossing the query while open: the card becomes the full panel, or back.
  try {
    var onCompactQuery = function () { if (isOpen) applyPanelMode(); };
    if (compactQuery.addEventListener) compactQuery.addEventListener('change', onCompactQuery);
    else if (compactQuery.addListener) compactQuery.addListener(onCompactQuery);
  } catch (_) { /* no matchMedia: the panel is modal, as ever */ }

  /*
   * The compact card and the store's own layers. The page beside the card
   * is usable now, so the store's own cart drawer or dialog can open in the
   * card's corner (Dawn's cart drawer after its Add to cart): the card steps
   * aside -- hidden and inert -- while that layer covers its place, and
   * comes back when it goes. Never while focus is in the card (a newsletter
   * popup on a timer does not take the card from a shopper typing in it).
   * And a store bar pinned to the bottom under the card (a sticky Add to
   * cart, a cookie bar) lifts the card above it, as avoidLauncherCollision
   * lifts the launcher. No MutationObserver: those layers open on the
   * shopper's own clicks, keys and scrolling, and the card looks again on
   * the next frame after one, and once things have settled -- and, while it
   * is aside, every 800ms, for a layer that goes by itself (an "Added to
   * cart" popup on a timer) with nothing else happening on the page. The
   * card also steps aside while keyboard focus is on a page control it
   * covers entirely (focusUnderCard).
   */
  var cardBaseline = null;         // the store's layers already over the card when it opened
  var cardBaselineTimer = null;
  var cardPlaceFrame = 0;
  var cardPlaceTimers = [];
  var asideForLayer = false;       // aside: a store layer opened over the card's place
  var asideForFocus = false;       // aside: keyboard focus is on a page control under it
  var asideWatch = 0;              // the re-check while aside
  var clearedFor = null;           // the page control the page was last scrolled for (focusUnderCard)

  /** One of the widget's own elements (the panel, the launcher, the nudge, the pill). */
  function isWidgetNode(el) {
    return overlay.contains(el) || trigger.contains(el) || nudge.contains(el) || continuePill.contains(el);
  }

  function rectsMeet(a, b) {
    return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
  }

  /** Shown on screen: not hidden, and not faded out (the product of the opacities up the tree). */
  function layerShown(el) {
    var cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    var opacity = 1;
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    return opacity > 0.05;
  }

  /**
   * The store's layers over the card's place: its dialogs (dialog[open],
   * aria-modal, role=dialog or alertdialog) that are shown and meet the
   * card, and -- for a side cart with no ARIA at all -- a fixed element
   * taller than 40% of the window found under the card.
   */
  function storeLayersOverCard() {
    var c = container.getBoundingClientRect();
    if (!c.width || !c.height) return [];
    var found = [];
    var dialogs = document.querySelectorAll('dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]');
    for (var i = 0; i < dialogs.length; i++) {
      var d = dialogs[i];
      if (isWidgetNode(d)) continue;
      var r = d.getBoundingClientRect();
      if (r.width && r.height && rectsMeet(r, c) && layerShown(d)) found.push(d);
    }
    if (!document.elementsFromPoint) return found;
    [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]].forEach(function (f) {
      var stack = document.elementsFromPoint(c.left + c.width * f[0], c.top + c.height * f[1]);
      for (var s = 0; s < stack.length; s++) {
        var el = stack[s];
        if (el === document.documentElement || el === document.body || isWidgetNode(el)) continue;
        // The first of the store's elements under the card: part of a fixed layer?
        for (var node = el; node && node !== document.body; node = node.parentElement) {
          if (getComputedStyle(node).position === 'fixed') {
            if (node.getBoundingClientRect().height > window.innerHeight * 0.4 && found.indexOf(node) < 0) found.push(node);
            break;
          }
        }
        break;
      }
    });
    return found;
  }

  /** The top of the highest store bar pinned to the bottom edge under the card, or null. */
  function bottomBarTop() {
    var c = container.getBoundingClientRect();
    if (!c.width || !document.elementsFromPoint) return null;
    var vh = window.innerHeight;
    var top = null;
    [c.left + 8, c.left + c.width / 2, c.right - 8].forEach(function (x) {
      [vh - 2, vh - 30].forEach(function (y) {
        var stack = document.elementsFromPoint(x, y);
        for (var s = 0; s < stack.length; s++) {
          var el = stack[s];
          if (el === document.documentElement || el === document.body || isWidgetNode(el)) continue;
          for (var node = el; node && node !== document.body; node = node.parentElement) {
            var cs = getComputedStyle(node);
            if (cs.position === 'fixed' || (cs.position === 'sticky' && stuckToBottom(node, cs))) {
              var r = node.getBoundingClientRect();
              if (r.height < vh * 0.4 && r.bottom >= vh - 2 && (top === null || r.top < top)) top = r.top;
              break;
            }
          }
          break;
        }
      });
    });
    return top;
  }

  /** `el` lies entirely inside the card's place. */
  function cardCovers(el) {
    var r = el.getBoundingClientRect(), c = container.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom;
  }

  /** In a layer of the store's own (a dialog, anything fixed or sticky): not under the card, whatever its place. */
  function inStoreLayer(el) {
    for (var n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      if (n.matches('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
      var pos = getComputedStyle(n).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }

  /**
   * Keyboard focus on a page control that the card covers entirely (WCAG
   * 2.4.11). The page is scrolled to clear it of the card, once each time
   * focus lands there; still covered -- the end of the page, a page too
   * short to scroll -- the card steps aside while focus is there, and comes
   * back when focus moves on: into the card by Tab (see the Tab listener),
   * or to a control it does not cover. Scrolling alone left the bottom of
   * every product page (its footer links, a newsletter field) hidden under
   * the card (review of the PR #53 follow-ups). Only focus a keyboard user
   * follows (:focus-visible): a clicked button scrolled under the card is
   * not a reason. Wherever focus came from: the store's own focus moves
   * too, a field its button focuses included.
   */
  function focusUnderCard() {
    var f = document.activeElement;
    if (asideForLayer || !f || f === document.body || f === document.documentElement || !f.getBoundingClientRect ||
        isWidgetNode(f)) return false;
    var seen = true;
    try { seen = f.matches(':focus-visible'); } catch (_) { /* an engine without it: every focus counts */ }
    if (!seen || !cardCovers(f) || inStoreLayer(f)) return false;
    if (clearedFor !== f) {
      clearedFor = f;
      var by = Math.ceil(f.getBoundingClientRect().bottom - container.getBoundingClientRect().top + 16);
      // At once, whatever the page's scroll-behavior: it is measured again now.
      try { window.scrollBy({ top: by, behavior: 'instant' }); } catch (_) { window.scrollBy(0, by); }
      return cardCovers(f);
    }
    return true;
  }

  /** Hidden and inert, or back: at once, with no transition (and never half-seen from a Tab's peek). */
  function setCardAside(on) {
    var peeking = overlay.classList.contains('quynt-overlay--peek');
    if (on === overlay.classList.contains('quynt-overlay--aside') && !peeking) return;
    container.style.transition = 'none';
    overlay.classList.remove('quynt-overlay--peek');
    overlay.classList.toggle('quynt-overlay--aside', on);
    setInert(container, on);
    void container.offsetWidth;
    container.style.transition = '';
    clearInterval(asideWatch);
    asideWatch = on ? setInterval(checkCardPlace, 800) : 0;
  }

  /** Step aside for the store's layer or the page's focus, or come back; lift above a bottom bar. */
  function checkCardPlace() {
    cardPlaceFrame = 0;
    if (!isOpen || !isModelessPanel() || panelDocked) { clearCardPlace(); return; }
    try {
      if (cardBaseline) {
        var over = storeLayersOverCard().some(function (l) { return cardBaseline.indexOf(l) < 0; });
        // Never steps aside for one while focus is in the card.
        asideForLayer = over && (asideForLayer || !container.contains(document.activeElement));
      }
      // The card's own 24px gap already counts; a bar over 30% of the
      // window is a panel, not a bar, and the card stays where it is.
      var top = bottomBarTop();
      var lift = top === null ? 0 : Math.ceil(window.innerHeight - top + 12 - 24);
      if (lift > 0 && lift <= window.innerHeight * 0.3) container.style.setProperty('--quynt-card-lift', lift + 'px');
      else container.style.removeProperty('--quynt-card-lift');
      // After the lift: it moves the card's place.
      asideForFocus = focusUnderCard();
      setCardAside(asideForLayer || asideForFocus);
    } catch (_) { /* never let layout probing break the widget */ }
  }

  /** A check on the next frame (one per frame), and again once things have settled. */
  function checkCardPlaceSoon() {
    if (!cardPlaceFrame) cardPlaceFrame = requestAnimationFrame(checkCardPlace);
    cardPlaceTimers.forEach(clearTimeout);
    cardPlaceTimers = [setTimeout(checkCardPlace, 300), setTimeout(checkCardPlace, 900)];
  }

  /** The card back in its place: not aside, not lifted, nothing pending. */
  function clearCardPlace() {
    if (cardPlaceFrame) { cancelAnimationFrame(cardPlaceFrame); cardPlaceFrame = 0; }
    cardPlaceTimers.forEach(clearTimeout);
    cardPlaceTimers = [];
    clearTimeout(cardBaselineTimer);
    cardBaseline = null;
    asideForLayer = false;
    asideForFocus = false;
    clearedFor = null;
    setCardAside(false);
    container.style.removeProperty('--quynt-card-lift');
  }

  ['click', 'keydown', 'focusin', 'transitionend', 'animationend', 'scroll'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      // Focus that lands on a control (again) is scrolled for afresh.
      if (type === 'focusin') clearedFor = null;
      // The docked column is also modeless (isModelessPanel), but it is not
      // placed near the launcher and has no "corner" to keep clear of a
      // layer or a bottom bar -- section 6.4's own guard and rescans are
      // its only placement check. Card placement is for the compact card.
      if (!isOpen || !isModelessPanel() || panelDocked) return;
      // The card's own animations, focus moves and chat scrolling are not the store's.
      var t = e.target;
      if (t && t.nodeType === 1 && isWidgetNode(t)) return;
      checkCardPlaceSoon();
    }, { capture: true, passive: true });
  });

  /** A widget element (launcher, nudge, pill, panel), not the store's page. */
  function isWidgetElement(el) {
    return overlay.contains(el) || trigger.contains(el) || nudge.contains(el) || continuePill.contains(el);
  }

  /**
   * The store's buy box on a product page: the column its add-to-cart form
   * sits in (title, price, blurb, options, Add to cart). From the form up,
   * the last ancestor before one that is most of the page wide, or much
   * wider than the column so far -- the row that also holds the photo
   * (a centred 1120px layout on a 1920px screen is under 60% of it).
   * WooCommerce's form.cart, a Shopify theme's form to /cart/add, or the
   * Add to cart button itself. null when the page has none, or it takes no
   * space.
   */
  function buyBoxRect() {
    var el = document.querySelector('form.cart, form[action*="/cart/add"], .single_add_to_cart_button, ' +
      'button[name="add-to-cart"]');
    if (!el || overlay.contains(el)) return null;
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var box = el;
    var width = el.getBoundingClientRect().width;
    for (var up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      var w = up.getBoundingClientRect().width;
      if (w >= vw * 0.6 || w > width * 1.6) break;
      box = up;
      width = w;
    }
    var r = box.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  }

  /**
   * Which corner the compact card goes in: the merchant's side, unless the
   * card there would cover more of the buy box than the other corner would.
   * Release review (d-13): on the demo store's product page at 1440x900 the
   * bottom-right card lay over the right half of the buy box -- the "Choose
   * an option" select, the blurb and "Ask our plant expert" -- and at
   * 1280x800 over its Add to cart too, while the product photo on the left
   * was free. Measured when the panel opens (the card's size from the CSS
   * below: 400x600, 24px from the edges).
   */
  function compactOnLeft(preferLeft) {
    var r = buyBoxRect();
    if (!r) return preferLeft;
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    var w = Math.min(400, vw - 48), h = Math.min(600, vh - 48);
    var covered = function (x0) {
      var ow = Math.min(r.right, x0 + w) - Math.max(r.left, x0);
      var oh = Math.min(r.bottom, vh - 24) - Math.max(r.top, vh - 24 - h);
      return ow > 0 && oh > 0 ? ow * oh : 0;
    };
    var onRight = covered(vw - 24 - w), onLeft = covered(24);
    return onRight === onLeft ? preferLeft : onLeft < onRight;
  }

  /**
   * [data-hollou-open] anywhere in the store's page opens the assistant; a
   * non-empty value is a question, sent as if typed. By delegation, so a
   * button the store renders later works too. One send per click, and the
   * same question clicked twice within ENTRY_REPEAT_MS (a double-click) is
   * sent once.
   */
  var ENTRY_REPEAT_MS = 1500;
  var lastEntryAsk = { q: '', at: 0 };
  var entryBound = false;
  // A double-click on a store's button: the first click opens the panel,
  // whose backdrop now lies over that button, so the second click landed on
  // the backdrop and closed the chat again -- with the question still sent
  // into the closed panel (review of this lane). A click that is the 2nd+ of
  // a burst, or comes this soon after an entry opened the chat, is not a
  // request to close it. See backdropCloseAllowed(). The full panel only
  // now (a [data-hollou-open] control on a page that is not a product
  // page): the compact card has no backdrop, and the click is the page's.
  var ENTRY_BACKDROP_GRACE_MS = 500;
  var entryOpenedAt = 0;
  function backdropCloseAllowed(e) {
    if (e && e.detail > 1) return false;
    return Date.now() - entryOpenedAt >= ENTRY_BACKDROP_GRACE_MS;
  }

  /**
   * `origin` is the element that asked (a [data-hollou-open] control, or the
   * target of the click that called HOLLOU.open). It takes focus before the
   * chat opens, so closing the chat hands focus back to it (WCAG 2.4.3):
   * Safari does not focus a button on a mouse click, and a script call has
   * no focus of its own, so without this focus fell back to the launcher --
   * display:none on a cart or checkout page -- and ended on <body>.
   */
  function openFromEntry(question, source, origin) {
    if (!mounted) return;
    if (!isOpen) {
      entryOpenedAt = Date.now();
      if (origin && origin.focus && origin !== document.activeElement && !overlay.contains(origin)) {
        try { origin.focus({ preventScroll: true }); } catch (_) { /* not focusable */ }
      }
    }
    var q = String(question || '').trim().slice(0, 500);
    if (!q) {
      logEvent('api_open', { metadata: { source: source } });
      openOverlay();
      return;
    }
    var now = Date.now();
    if (q === lastEntryAsk.q && now - lastEntryAsk.at < ENTRY_REPEAT_MS) {
      openOverlay();
      return;
    }
    lastEntryAsk = { q: q, at: now };
    logEvent('api_ask', { metadata: { source: source, question: q.slice(0, 120) } });
    askQuestion(q);
  }

  /**
   * The store's control that called HOLLOU.open() from its own click or key
   * handler, so focus can go back to it on close (see openFromEntry). Only a
   * control someone can focus; a call from a timer has no event and gets
   * null, as does one from inside our own panel.
   */
  function callerControl() {
    var ev = null;
    try { ev = window.event; } catch (_) { /* not exposed */ }
    if (!ev || (ev.type !== 'click' && ev.type !== 'keydown' && ev.type !== 'keyup')) return null;
    var t = ev.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    var el = t && t.closest
      ? t.closest('a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])') : null;
    return el && !overlay.contains(el) && !trigger.contains(el) ? el : null;
  }

  /**
   * A store's own <a href="#"> that calls open() from its click handler (an
   * Elementor or WordPress button is an anchor, not a <button>). The chat
   * pushes a history entry when it opens, so Back can close it; the link's
   * own jump to "#" then fires a popstate about 6 ms later, which the widget
   * reads as Back, and the chat closes again: to the shopper, a button that
   * only scrolls to the top (quynt.com's "Connect with our AI Agent",
   * October 2026). The click was a request to open the chat, so the jump
   * goes, as it does for a [data-hollou-open] link (bindOpenEntries). Only a
   * link that goes nowhere (href="#"): a link to another page or a section
   * keeps its navigation. A call from a timer has no click and is untouched.
   */
  function cancelHashJump() {
    var ev = null;
    try { ev = window.event; } catch (_) { /* not exposed */ }
    if (!ev || ev.type !== 'click' || ev.defaultPrevented || !ev.cancelable) return;
    var a = callerControl();
    if (a && a.tagName === 'A' && a.getAttribute('href') === '#') ev.preventDefault();
  }

  function entryTarget(e) {
    var t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    var el = t && t.closest ? t.closest('[data-hollou-open]') : null;
    return el && !overlay.contains(el) ? el : null;
  }

  function isNativeControl(el) {
    return /^(BUTTON|A|INPUT|SUMMARY|SELECT|TEXTAREA)$/.test(el.tagName);
  }

  function bindOpenEntries() {
    // Anything that is not already a control is made one, so a keyboard
    // can reach it (a <div data-hollou-open> is a common paste).
    var nodes = document.querySelectorAll('[data-hollou-open]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (isNativeControl(el) || el.hasAttribute('tabindex')) continue;
      el.setAttribute('tabindex', '0');
      if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
    }
    if (entryBound) return;
    entryBound = true;
    document.addEventListener('click', function (e) {
      var el = entryTarget(e);
      // Not mounted (config still loading, or the merchant is off): a link
      // does what it would have done without us.
      if (!el || !mounted) return;
      e.preventDefault();   // an <a href="#"> or a link to a contact page
      openFromEntry(el.getAttribute('data-hollou-open'), 'data-hollou-open', el);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var el = entryTarget(e);
      if (!el || !mounted || isNativeControl(el) || el !== e.target) return;
      e.preventDefault();
      openFromEntry(el.getAttribute('data-hollou-open'), 'data-hollou-open', el);
    });
  }

  function scheduleNudge() {
    // A page view of this visit (the start of a new one after VISIT_IDLE_MS).
    visitStored = updateVisit(null);
    // Nothing proactive on the cart, checkout or account pages (D-060).
    if (isCommercePage() || isLauncherOffPage()) return;
    // Nor for the rest of a visit in which the shopper answered it.
    if (visitAnswered()) return;
    if (CONFIG.proactive_enabled) {
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(function () { requestNudge('timer'); }, CONFIG.proactive_delay_ms);
      armIntentTriggers();
    }
    // Its own per-merchant switch, auto_open_enabled (D-024), served by
    // widget-config like every other display key.
    scheduleAutoOpen();
  }

  /**
   * A single-page store changes pages without a load (D-025): history
   * pushState/replaceState and Back/Forward. A pending auto-open was
   * scheduled for the home page, so leaving it cancels the auto-open, and
   * arriving on a cart or checkout page cancels a pending nudge. An
   * invitation on screen asked about the page it was shown on, so it goes
   * on any page change, and the chat does not carry on from it (review: on
   * the lemon's page it still asked "Any questions about the Mango
   * Plant?", and the chat carried on about the mango). The widget's own
   * history entry (Back closes the chat) keeps the path, so it is not a
   * page change. An open panel follows the new page: the compact card on a
   * product page, the modal panel elsewhere -- aria-modal and the scroll
   * lock with it (applyPanelMode). The compact card lets the shopper follow
   * the store's own links with the chat open, and a product page's card
   * left on a collection kept the page scrollable and aria-modal false
   * under a backdrop; the other way, a scroll-locked, aria-modal product
   * page the shopper could not reach the buy box of.
   */
  var routePath = location.pathname;
  function onRouteChange() {
    if (location.pathname === routePath) return;
    routePath = location.pathname;
    if (!isHomePage()) clearTimeout(autoOpenTimer);
    if (isCommercePage()) clearTimeout(nudgeTimer);
    greetAfterNudge = '';
    // A held invitation asked about the page it was for, too.
    nudgeHeld = false;
    releaseBubble(0);
    hideNudge();
    updateLauncherPresence();
    updateCompactPanel(true);
    // A single-page store's next page has its own bars (section 8c).
    if (isCenterLauncher()) recheckLauncher(300);
  }
  function watchRouteChanges() {
    if (!window.history || window.history.__hollouWrapped) return;
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      if (typeof original !== 'function') return;
      history[name] = function () {
        var result = original.apply(this, arguments);
        try { onRouteChange(); } catch (_) { /* never break the store's router */ }
        return result;
      };
    });
    try { window.history.__hollouWrapped = true; } catch (_) { /* frozen history */ }
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);
  }

  /** The home page, not a product/category/content page -- see scheduleAutoOpen(). */
  function isHomePage() {
    var path = location.pathname;
    return path === '/' || path === '' || path === '/index.html';
  }

  /**
   * True on a viewport where the overlay covers the whole screen rather than
   * sitting over the page as a panel -- the same 640px breakpoint the Mobile
   * Responsive block uses to make .quynt-container width:100%/100dvh with no
   * border radius.
   */
  function isFullScreenViewport() {
    try {
      if (window.matchMedia) return window.matchMedia('(max-width: 640px)').matches;
    } catch (e) { /* fall through to the width check */ }
    var w = window.innerWidth || document.documentElement.clientWidth || 0;
    return w > 0 && w <= 640;
  }

  /**
   * If nothing else has happened, open the full overlay itself -- a louder
   * second chance for a visitor who never clicked the nudge, so they at
   * least see the merchant-type greeting once before giving up on them.
   * Cancelled by dismissNudge() (an explicit "no") and a no-op if they
   * already opened it themselves; see openOverlay()'s own isOpen guard.
   *
   * Restricted to the home page, once a visit (in any of its tabs): the
   * point is to introduce the assistant, not to keep interrupting someone
   * reading a product page or an article every time they refresh or click
   * through -- that is the actual content they came for. The tooltip nudge
   * has no such restriction; only the full, content-covering overlay does.
   * Never for a visit that has answered the invitation, nor for a shopper
   * who already has a conversation with the store: the panel would open by
   * itself on their earlier questions.
   *
   * One proactive moment a page view: not on a page view where the
   * invitation has shown (review: the invitation at 3 s, then the panel
   * opening over it at 8 s, on the same home page -- the team's "coming 2
   * times"). The louder second chance is a later home page view's, if the
   * visit still has not answered.
   */
  function scheduleAutoOpen() {
    // The merchant's "Open chat automatically" switch (console Settings).
    // Only a real true opens it: a stored "false" string is truthy here.
    if (CONFIG.auto_open_enabled !== true) return;
    // The peek character's invitation is its questions: the panel opening
    // over them by itself cut the turns short, and closing it was a "no"
    // that kept the questions away for the rest of the visit.
    if (isPeekLauncher()) return;
    if (!isHomePage()) return;
    // Not on a phone. Below 640px the overlay is the entire screen (100dvh,
    // no radius -- see the Mobile Responsive block), so auto-opening does not
    // introduce the assistant over the page: it REPLACES the page, leaving no
    // header, no menu and no scrollbar to signal that anything is still
    // behind it. Observed on a real visitor (2026-09-21, hollou.ai on a
    // phone): they tried to swipe it away, concluded the site was broken and
    // left without finding the close button. The nudge bubble still shows on
    // mobile -- it is small, dismissible and leaves the page readable. Only
    // the content-covering overlay is held back, which is the same reasoning
    // the isHomePage() guard above already applies to other pages.
    if (isFullScreenViewport()) return;
    // Nor on a tablet (D-024): an iPad's home page was covered by the
    // full-size panel as on a desktop, with no pointer to wave it away.
    if (isTouchScreen()) return;
    // Storage unavailable: fail closed, it could not be kept to once.
    if (!visitStored || readVisit().auto || visitAnswered() || readThread()) return;
    // Still the home page, and still allowed, when the timer fires: a
    // client-side route change may have left it since (D-025), the
    // invitation may have shown here first, or another tab may have taken
    // the chat up -- or opened it by itself already.
    var allowed = function () {
      return !(isOpen || !isHomePage() || isCommercePage() || nudgeDismissed || nudgeOnPage ||
        visitAnswered() || readVisit().auto);
    };
    clearTimeout(autoOpenTimer);
    autoOpenTimer = setTimeout(function fire() {
      if (!allowed()) return;
      // Not in a tab in the background: two tabs restored together handed
      // the visit's one auto-open to the hidden one (review). It waits until
      // the tab is in view, then the delay a tab in view waits.
      if (document.visibilityState === 'hidden') {
        whenInView(function () { clearTimeout(autoOpenTimer); autoOpenTimer = setTimeout(fire, CONFIG.auto_open_delay_ms); });
        return;
      }
      // Two tabs of the home page loaded together (a restored session)
      // both got here before either had opened it, and both opened it. So
      // each claims it, and opens it only if its claim is still the one on
      // record a moment later: the last written, the same in every tab.
      var claim = Math.random().toString(36).slice(2, 10);
      updateVisit(function (v) { v.claim = claim; });
      autoOpenTimer = setTimeout(function () {
        if (document.visibilityState === 'hidden') { fire(); return; }   // left the tab meanwhile: wait again
        if (!allowed() || readVisit().claim !== claim) return;
        logEvent('widget_auto_opened');
        openOverlay({ unprompted: true });
        // Opened by itself: not modal until it is used (see .quynt-overlay--unprompted).
        overlay.classList.add('quynt-overlay--unprompted');
      }, AUTO_OPEN_CLAIM_MS);
    }, CONFIG.auto_open_delay_ms);
  }

  /* ---------------------------------------------------------------
   * 8c. DOCKED PANEL (panel_layout "docked")
   * ---------------------------------------------------------------
   * Team feedback (Sparky teardown): on a desktop Walmart's assistant sits
   * in a column on the right and the page reflows beside it, where ours
   * floats over the page. A merchant on panel_layout "docked" gets that
   * column: the open panel is full height on the right, W = clamp(360px,
   * 25vw, 420px) wide, and the store's page lives in the rest of the window,
   * readable and usable beside the chat. It is not modal: no focus trap, no
   * scroll lock, no backdrop, no history entry, and Escape closes it only
   * from inside it. A landmark (role="complementary"), not a dialog.
   *
   * We do not own the page, so making room is the hard part (the spike and
   * its measurements on seven store structures, both engines: team-specs/
   * docked.md). Reserve, retarget, re-bleed, verify, float:
   *   reserve   a margin on <html> for the column;
   *   retarget  the store's viewport-fixed elements (headers, cookie and
   *             sticky add-to-cart bars, drawers, chat and back-to-top
   *             buttons, and position:absolute ones laid out against the
   *             window) that reach into the column are moved out of it by
   *             rules in OUR stylesheet, keyed by data-hollou-dock-fix --
   *             never an inline style on a store element, so the store's
   *             own inline writes keep working and nothing needs undoing
   *             but our rules;
   *   re-bleed  in-flow sections that break out of their container with the
   *             window's width (100vw, Gutenberg's .alignfull, Elementor's
   *             stretched sections, a 100vw banner image -- inside a theme's
   *             clipping page wrapper too) get the same full bleed measured
   *             from the page area;
   *   verify    store text or a control under the column -- in the window,
   *             or above or below it where the shopper will scroll to it --
   *             or cut off at the page area's edges where the store showed
   *             it whole, or a sideways scrollbar that was not there
   *             before, and the page cannot be docked...
   *   float     ...so the panel floats as it always has, undone in the same
   *             task: no docked frame is ever painted.
   * The page is then watched (its drawers open, its header turns sticky, a
   * menu shows on :hover or :focus-within, a single-page store changes
   * route) and rescanned at most once a frame; if it stops fitting, the
   * chat steps aside (dockStepAside).
   * Everything we write is one attribute on <html>, marker attributes on the
   * store elements we move, one <style data-hollou-ui="dock"> in <head> and
   * one in each open shadow root that needs it. Undocking removes all of it:
   * the page is exactly as it was, at the scroll it had when nothing moved
   * in between, else with what the shopper is reading kept in place.
   *
   * Docks only on a desktop: the window at least 1280 CSS px wide (browser
   * zoom counts), a fine pointer (isTouchScreen: not a phone or tablet), a
   * left-to-right page, and the shopper has not chosen Float. Everything
   * else -- phones, tablets, narrow windows, the unprompted auto-open, and
   * every merchant on "overlay" (a merchant's own explicit choice; "docked"
   * is the default now) -- gets the floating panel exactly as before.
   */
  var DOCK_MIN_VIEWPORT = 1280;
  // The shopper's own choice, "Float" in the header, for this browser.
  var DOCK_FLOAT_KEY = 'quynt_panel_float:' + MERCHANT_KEY;
  // Our own UI, which the scans and the observer leave alone.
  var DOCK_OURS = '.quynt-overlay, .quynt-trigger, .quynt-nudge, [data-hollou-ui], [data-quynt]';
  var dockSt = {
    on: false,          // the page is docked: the margin and our rules are on it
    W: 0,               // the column's width, px
    vw: 0,              // the window's width (dockViewWidth) it was docked at: our px rules are measured for it
    sheet: null,        // <style data-hollou-ui="dock"> in <head>
    rootSheets: [],     // [{ root, el }]: one per open shadow root we move something in
    fixes: {},          // data-hollou-dock-fix id -> { el, kind, body }
    fixSeq: 0,
    bleeds: [],         // [{ el, ml }]: store sections re-bled into the page area (ml: their measured margin-left)
    mo: null,
    ro: null,           // ResizeObserver on the store's hidden fixed elements (dockWatchDormant)
    dormant: [],        // ...the ones it watches
    listeners: [],
    raf: 0,
    timer: 0,
    lastScan: 0,
    scanMs: 0,          // what the last rescan cost (the next waits at least 4x that)
    remeasure: [],      // re-bled sections the store has moved since (see dockMutationCounts)
    fromY: null,        // the scroll before docking (null after a resize re-dock)
    dockedY: null,      // the scroll once docked: unmoved at close -> back to fromY exactly
    sideways: false,    // the page scrolled sideways before we docked
    cantDock: false     // the guard said no on this page: the toggle is not offered
  };
  var panelDocked = false;     // the open (or last) panel is the docked column
  var dockFloatReason = '';    // why this open of a docked merchant floats (widget_open telemetry)
  var dockScrollAfterBack = null;

  function dockWidth() {
    return Math.round(Math.min(420, Math.max(360, (window.innerWidth || 0) * 0.25)));
  }

  function dockOurs(el) {
    return !!(el && el.closest && el.closest(DOCK_OURS));
  }

  function isRtlPage() {
    try {
      return getComputedStyle(document.documentElement).direction === 'rtl' ||
        (!!document.body && getComputedStyle(document.body).direction === 'rtl');
    } catch (_) { return false; }
  }

  /**
   * For a merchant on panel_layout "docked": '' when this open docks
   * (pending the guard), otherwise why it floats -- touch | narrow | rtl |
   * shopper. null for a merchant on "overlay": nothing changes, nothing to
   * report. Touch first: a phone or tablet is never docked, whatever its
   * width (an iPad Pro held sideways is 1366 px).
   */
  function dockBlocker() {
    if (CONFIG.panel_layout !== 'docked') return null;
    if (isTouchScreen()) return 'touch';
    if ((window.innerWidth || 0) < DOCK_MIN_VIEWPORT) return 'narrow';
    if (isRtlPage()) return 'rtl';
    if (safeGet('local', DOCK_FLOAT_KEY) === '1') return 'shopper';
    return '';
  }

  /** The window's width without its scrollbar: the initial containing block. */
  function dockViewWidth() {
    return document.documentElement.clientWidth || window.innerWidth || 0;
  }

  // Every element under `root`, open shadow roots included (a Shopify app
  // block's fixed bar is often inside one), our own UI left out. A closed
  // root is out of reach; its host is usually the fixed element itself.
  var DOCK_SKIP_OURS = {
    acceptNode: function (n) {
      return n.nodeType === 1 && n.matches(DOCK_OURS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    }
  };
  function dockEachElement(root, fn) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, DOCK_SKIP_OURS);
    var n;
    while ((n = walker.nextNode())) {
      fn(n);
      if (n.shadowRoot) dockEachElement(n.shadowRoot, fn);
    }
  }

  /* -- the stylesheet(s): our rules, never inline styles on the store -- */

  function dockWriteSheets() {
    var W = dockSt.W;
    var byRoot = [{ root: document, rules: [] }];
    var forRoot = function (root) {
      for (var i = 0; i < byRoot.length; i++) if (byRoot[i].root === root) return byRoot[i].rules;
      byRoot.push({ root: root, rules: [] });
      return byRoot[byRoot.length - 1].rules;
    };
    Object.keys(dockSt.fixes).forEach(function (id) {
      var f = dockSt.fixes[id];
      if (!f.el.isConnected) return;   // gone: the next scan drops it
      forRoot(f.el.getRootNode ? f.el.getRootNode() : document).push('[data-hollou-dock-fix="' + id + '"]' + f.body);
    });
    // One <style> per open shadow root that holds something we move:
    // document styles do not reach into a shadow tree.
    dockSt.rootSheets = dockSt.rootSheets.filter(function (s) {
      var keep = byRoot.some(function (b) { return b.root === s.root; });
      if (!keep && s.el.parentNode) s.el.parentNode.removeChild(s.el);
      return keep;
    });
    byRoot.forEach(function (b) {
      if (b.root === document) return;
      var have = dockSt.rootSheets.filter(function (s) { return s.root === b.root; })[0];
      if (!have) {
        var el = document.createElement('style');
        el.setAttribute('data-hollou-ui', 'dock');
        b.root.appendChild(el);
        have = { root: b.root, el: el };
        dockSt.rootSheets.push(have);
        if (dockSt.mo) dockSt.mo.observe(b.root, DOCK_OBSERVE);
      } else if (!have.el.isConnected) {
        // The component re-rendered its shadow root and took ours with it.
        b.root.appendChild(have.el);
      }
      var rootCss = '@media screen{' + b.rules.join('') + '}';
      if (have.el.textContent !== rootCss) have.el.textContent = rootCss;
    });
    var area = dockViewWidth() - W;
    var bleedRules = dockSt.bleeds.map(function (b, i) {
      return '[data-hollou-dock-bleed="' + (i + 1) + '"]{width:' + area + 'px!important;max-width:none!important;' +
        'min-width:0!important;box-sizing:border-box!important' +
        (b.ml === null ? '' : ';margin-left:' + b.ml + 'px!important') + '}';
    });
    // Screen only: printed, the page is the store's own.
    var css = '@media screen{html[data-hollou-dock]{margin-right:' + W + 'px!important}' +
      byRoot[0].rules.join('') + bleedRules.join('') + '}' + (dockSt.extraCss || '');
    if (dockSt.sheet.textContent !== css) dockSt.sheet.textContent = css;
  }

  /* -- retarget: the store's fixed elements out of the column -- */

  function dockScanFixed() {
    var H = document.documentElement;
    var vw = dockViewWidth(), W = dockSt.W, edge = vw - W;
    var seen = {};
    var bodyStatic = null;
    dockEachElement(document.body, function (n) {
      var cs = getComputedStyle(n);
      if (cs.display === 'none') {
        if (cs.position === 'fixed') dockWatchDormant(n);
        return;
      }
      if (cs.position === 'fixed') {
        // Laid out against the window, not a transformed ancestor.
        if (n.offsetParent !== null) return;
      } else if (cs.position === 'absolute') {
        // With no positioned ancestor it is laid out against the window
        // (the initial containing block), which the margin does not move.
        if (n.offsetParent !== document.body || n.getRootNode() !== document) return;
        if (bodyStatic === null) {
          bodyStatic = getComputedStyle(document.body).position === 'static' && getComputedStyle(H).position === 'static';
        }
        if (!bodyStatic) return;
      } else {
        return;
      }
      var id = n.getAttribute('data-hollou-dock-fix');
      var f = id ? dockSt.fixes[id] : null;
      // A copy of one we moved (a component re-rendered from its own HTML,
      // a sticky header's clone) carries our marker, not its entry.
      if (f && f.el !== n) { n.removeAttribute('data-hollou-dock-fix'); id = null; f = null; }
      // Our rule sets its box itself: re-measuring it would read our rule.
      if (f && f.kind !== 'shift') { seen[id] = true; return; }
      // offsetLeft/Width ignore transforms (ours and the store's): the box
      // the store laid out. A drawer parked with translateX(100%) reads
      // where it opens and is moved before it opens; one parked with
      // right: -420px reads off-screen and is left alone until it moves.
      var left = n.offsetLeft, width = n.offsetWidth, right = left + width;
      if (width === 0) {
        // Inside something display:none (a menu's panel): watched too.
        if (cs.position === 'fixed') dockWatchDormant(n);
        return;
      }
      if (left >= vw - 1 || right <= edge + 0.5) return;
      if (!f) {
        id = String(++dockSt.fixSeq);
        f = dockSt.fixes[id] = { el: n, kind: '', body: '' };
        n.setAttribute('data-hollou-dock-fix', id);
      }
      var r = n.getBoundingClientRect();
      // The store moves it with the `translate` property itself (Tailwind
      // v4's slide-overs): ours would replace it, so its box moves instead.
      var ownTranslate = f.kind !== 'shift' && !!cs.translate && cs.translate !== 'none';
      if (Math.abs((r.left + r.right) / 2 - vw / 2) < 2 && r.width < vw - 2) {
        // Centred on the window (a toast, a cookie box): on the page area.
        f.kind = 'centre';
        f.body = ownTranslate
          ? '{left:' + (left - W / 2) + 'px!important;max-width:' + (edge - 16) + 'px!important}'
          : '{translate:' + (-W / 2) + 'px 0!important;max-width:' + (edge - 16) + 'px!important}';
      } else if (left <= 1 && right >= vw - 1) {
        // Spans the window (a header, a bar, a backdrop, a 100vw drawer).
        f.kind = 'span';
        f.body = '{left:' + left + 'px!important;right:' + W + 'px!important;width:auto!important}';
      } else {
        // Near the right (a drawer, a chat button, back-to-top): beside the
        // column. `translate` composes with the store's own transform and
        // with a drawer that animates `right`, so it still slides in.
        var shift = right >= vw - 96 ? W : Math.ceil(right - edge);
        if (ownTranslate) {
          f.kind = 'box';
          f.body = '{left:' + (left - shift) + 'px!important;right:auto!important;width:' + width + 'px!important}';
        } else {
          f.kind = 'shift';
          f.body = '{translate:' + (-shift) + 'px 0!important}';
        }
      }
      seen[id] = true;
    });
    // No longer fixed, gone, hidden, or parked off-screen again: no rule.
    Object.keys(dockSt.fixes).forEach(function (id) {
      if (seen[id]) return;
      var el = dockSt.fixes[id].el;
      if (el.getAttribute('data-hollou-dock-fix') === id) el.removeAttribute('data-hollou-dock-fix');
      delete dockSt.fixes[id];
    });
    dockSt.dormant = dockSt.dormant.filter(function (n) {
      if (n.isConnected) return true;
      dockSt.ro.unobserve(n);
      return false;
    });
  }

  /**
   * A fixed element the store shows with CSS alone -- a mega menu that is
   * display:none until :hover or :focus-within -- changes no DOM and ends
   * no transition, so nothing would rescan: the menu would open under the
   * column, and Tab would put focus on links behind it (WCAG 2.4.11).
   * Such elements are watched for their first size instead. The observer
   * reports after layout and before paint, so the menu is moved out of
   * the column in the very frame it first shows in.
   */
  function dockWatchDormant(n) {
    if (typeof ResizeObserver !== 'function' || dockSt.dormant.indexOf(n) >= 0) return;
    if (dockSt.roBusy) {
      // Not from inside the observer's own callback (dockDormantShown).
      setTimeout(function () { if (dockSt.on && n.isConnected) dockWatchDormant(n); }, 0);
      return;
    }
    if (!dockSt.ro) dockSt.ro = new ResizeObserver(dockDormantShown);
    dockSt.dormant.push(n);
    dockSt.ro.observe(n);
  }

  function dockDormantShown(entries) {
    var shown = false;
    entries.forEach(function (e) {
      var n = e.target, i = dockSt.dormant.indexOf(n);
      if (i < 0 || !(n.offsetWidth > 0)) return;
      // Unwatched before we move it: resizing what the observer watches,
      // inside its callback, is a loop it reports as an error.
      dockSt.dormant.splice(i, 1);
      dockSt.ro.unobserve(n);
      shown = true;
    });
    if (!shown || !dockSt.on) return;
    dockSt.roBusy = true;
    try { dockRescan(); } finally { dockSt.roBusy = false; }
  }

  /* -- re-bleed: full-width sections into the page area -- */

  var DOCK_REPLACED = /^(img|video|iframe|canvas|embed|object|svg)$/i;

  // A box that spans the page area (a site wrapper, the page's own width).
  function dockPageWide(r, edge) {
    return r.left <= 16 && r.right >= edge - 16 && r.right <= edge + 1;
  }

  // As wide as the window: 100vw (the scrollbar included), or the width a
  // script read off the window (Elementor's stretched section).
  function dockWindowWide(r) {
    return Math.abs(r.width - dockViewWidth()) <= 2 || Math.abs(r.width - (window.innerWidth || 0)) <= 2;
  }

  function dockScanBleeds() {
    var vw = dockViewWidth(), edge = vw - dockSt.W;
    // Kept while still on the page (their rule is what makes them fit now).
    dockSt.bleeds = dockSt.bleeds.filter(function (b) { return b.el.isConnected; });
    // A copy of one (re-rendered from its own HTML) carries our marker but
    // not our measurement: judged afresh.
    var known = dockSt.bleeds.map(function (b) { return b.el; });
    Array.prototype.forEach.call(document.querySelectorAll('[data-hollou-dock-bleed]'), function (el) {
      if (known.indexOf(el) < 0) el.removeAttribute('data-hollou-dock-bleed');
    });
    var all = document.body.getElementsByTagName('*'), fresh = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var r = el.getBoundingClientRect();
      if (r.width < edge * 0.9 || (r.right <= edge + 1 && r.left >= -1)) continue;
      // Wholly off the window (an off-canvas menu waiting beside it): not shown, left alone.
      if (r.right <= 0 || r.left >= vw) continue;
      if (el.hasAttribute('data-hollou-dock-bleed') || dockOurs(el)) continue;
      var cs = getComputedStyle(el);
      // In-flow boxes only: a positioned one is placed on purpose (the
      // window-anchored ones are the retarget's), an inline one flows --
      // but an image, a video or an inline-block takes a width like a
      // block (a 100vw banner <img>, its offer drawn into it).
      if (cs.position === 'fixed' || cs.position === 'absolute' || cs.display === 'none' ||
          cs.visibility === 'hidden' || (cs.display === 'inline' && !DOCK_REPLACED.test(el.tagName))) continue;
      var p = el.parentElement;
      if (!p || p === document.documentElement) continue;
      // The outermost one only.
      if (p !== document.body && p.getBoundingClientRect().right > edge + 1) continue;
      // Clipped by an ancestor (a carousel track): not what shows -- unless
      // that ancestor is the page itself (a theme's #page or .site wrapper,
      // overflow-x hidden or clip to hide the scrollbar 100vw causes) and
      // this is as wide as the window: a full bleed, cut at both edges.
      var clipped = false;
      for (var a = p; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX === 'visible') continue;
        var ar = a.getBoundingClientRect();
        clipped = ar.right <= edge + 1 && !(dockPageWide(ar, edge) && dockWindowWide(r));
        break;
      }
      if (clipped) continue;
      fresh.push({ el: el, ml: null });
    }
    dockSt.bleeds = dockSt.bleeds.concat(fresh);
    dockSt.bleeds.forEach(function (b, j) { b.el.setAttribute('data-hollou-dock-bleed', String(j + 1)); });
    dockMeasureBleeds(fresh);
  }

  // The page area's width first; then, measured with it, the margin that
  // puts each section at the page area's left edge -- whatever the store
  // used to break out (left: 50% and a -50vw margin, calc(50% - 50vw),
  // Tailwind's `translate` or a transform, Elementor's inline left), all of
  // which a fixed rule would have to guess at.
  function dockMeasureBleeds(list) {
    if (!list.length) return;
    list.forEach(function (b) { b.ml = null; });
    dockWriteSheets();
    var x0 = -(window.pageXOffset || 0);
    list.forEach(function (b) {
      var ml = parseFloat(getComputedStyle(b.el).marginLeft) || 0;
      b.ml = Math.round((ml - (b.el.getBoundingClientRect().left - x0)) * 100) / 100;
    });
    dockWriteSheets();
  }

  /* -- verify: is anything the shopper needs under the column? -- */

  // Inside something we moved that is now wholly behind the column: a
  // drawer the store keeps parked just past the window's edge, which was
  // off-screen before we docked. Closed, not hidden.
  function dockParkedBehind(el, edge) {
    var f = el.closest('[data-hollou-dock-fix]');
    return !!f && f.getBoundingClientRect().left >= edge - 1;
  }

  function dockFaded(el) {
    for (var e = el; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) {
      var cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return true;
    }
    return false;
  }

  var DOCK_CONTROL = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

  // The parent across a shadow boundary too.
  function dockUp(e) {
    return e.parentElement || (e.parentNode && e.parentNode.host) || null;
  }

  /**
   * Where `r` -- a box of `el`, or a line of its text when `own` (then el's
   * own overflow clips it too) -- can be seen across, once its ancestors
   * have clipped it: { lo, hi, cutBy }, cutBy the innermost ancestor that
   * cuts its right side off. Not the window: the viewport's overflow (html's,
   * or body's when it passes to the viewport) clips at the window's edges,
   * and the column is inside them. null inside a fixed box, which is placed
   * on the window, not in the page.
   */
  function dockClip(el, r, own) {
    var H = document.documentElement, body = document.body;
    var bodyClips = getComputedStyle(H).overflowX !== 'visible';
    var lo = r.left, hi = r.right, cutBy = null, shifted = false;
    for (var e = el; e && e !== H; e = dockUp(e)) {
      if (e.nodeType !== 1) continue;
      var cs = getComputedStyle(e);
      if (cs.position === 'fixed') return null;
      if (!shifted) shifted = dockShiftedX(cs);
      if (e === el && !own) continue;   // a box's own overflow clips what is inside it, not the box
      if (cs.overflowX === 'visible' || (e === body && !bodyClips)) continue;
      var a = e.getBoundingClientRect();
      if (!cutBy && a.right < r.right - 1) cutBy = e;
      lo = Math.max(lo, a.left);
      hi = Math.min(hi, a.right);
    }
    return { lo: lo, hi: hi, cutBy: cutBy, shifted: shifted };
  }

  // Moved sideways by a transform or `translate`: where it is now is not
  // where it will be seen -- a scroll-reveal "slide in from the right"
  // parks its box past the window until it is scrolled to.
  function dockShiftedX(cs) {
    var t = cs.translate;
    if (t && t !== 'none' && Math.abs(parseFloat(t) || 0) >= 1) return true;
    var m = /^matrix(3d)?\((.*)\)$/.exec(cs.transform || '');
    if (!m) return false;
    var v = m[2].split(',');
    return Math.abs(parseFloat(v[m[1] ? 12 : 4]) || 0) >= 1;
  }

  // The page's own wrapper (#page, .site; or body clipping): as wide as the
  // page area and taller than the window -- not a carousel's viewport, whose
  // slides it clips on purpose (and re-measures on the resize we send).
  function dockPageWrapper(el, edge) {
    var a = el.getBoundingClientRect();
    return dockPageWide(a, edge) && a.height > (window.innerHeight || 0);
  }

  /**
   * Store text and controls the docked page keeps from the shopper:
   *   under the column  painted there: hit-tested in its own tree while in
   *                     the window; above or below it, where nothing can be
   *                     hit-tested, by where it is laid out and what clips
   *                     it -- it is under the column once scrolled to;
   *   cut off           shown whole without our rules (dockShownWhole), and
   *                     now past the page area's left edge, or clipped at
   *                     its right by the page's own wrapper -- a full bleed
   *                     the re-bleed could not fit.
   */
  function dockHidden() {
    var vw = dockViewWidth(), vh = window.innerHeight || 0, edge = vw - dockSt.W;
    var hits = [], cut = [];
    var range = document.createRange();
    // true: under the column. 'cut': perhaps cut off (dockShownWhole judges).
    function hidden(el, r, own) {
      if (r.width < 1 || r.height < 1 || r.left >= vw) return false;
      var clip = null, top = null;
      if (r.right > edge + 1) {
        if (r.bottom > 0 && r.top < vh) {
          var x = Math.min(vw - 2, Math.max(edge + 1, (r.left + r.right) / 2));
          var y = Math.min(vh - 1, Math.max(0, (r.top + r.bottom) / 2));
          var root = el.getRootNode();
          var stack = (root.elementsFromPoint ? root : document).elementsFromPoint(x, y);
          // Not ours, nor a closed drawer parked behind the column: the
          // column covers both, and whatever they cover with them.
          for (var i = 0; i < stack.length; i++) {
            if (!dockOurs(stack[i]) && !dockParkedBehind(stack[i], edge)) { top = stack[i]; break; }
          }
          if (top && (top === el || el.contains(top))) return !dockFaded(el);
        }
        // Above or below the window -- or behind one of the store's fixed
        // bars (its header, a cookie bar), where it shows once scrolled past.
        if (!(r.bottom > 0 && r.top < vh) || (top && dockInFixed(top))) {
          clip = dockClip(el, r, own);
          if (clip && !clip.shifted && clip.hi > edge + 1 && clip.lo < vw && clip.hi - clip.lo >= 1) {
            return !dockParkedBehind(el, edge) && !dockFaded(el);
          }
        }
      }
      if (r.right > 1 && r.left < -1) return 'cut';
      if (r.right > edge + 1) {
        clip = clip || dockClip(el, r, own);
        if (clip && clip.cutBy && dockPageWrapper(clip.cutBy, edge)) return 'cut';
      }
      return false;
    }
    function walk(root) {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, DOCK_SKIP_OURS);
      var n, h;
      while ((n = walker.nextNode())) {
        if (n.nodeType === 1) {
          if (n.shadowRoot) walk(n.shadowRoot);
          if (!n.matches(DOCK_CONTROL)) continue;
          h = hidden(n, n.getBoundingClientRect(), false);
          if (h === true) hits.push(n);
          else if (h === 'cut' && !dockFaded(n)) cut.push({ el: n, text: null });
          continue;
        }
        var pe = n.parentElement;
        if (!pe || !/\S/.test(n.nodeValue) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(pe.tagName)) continue;
        var pr = pe.getBoundingClientRect();
        if (pr.right <= edge + 1 && pr.left >= 0) continue;   // wholly in the page area (its text too, unless it overflows)
        range.selectNodeContents(n);
        var rs = range.getClientRects(), maybe = false;
        for (var i = 0; i < rs.length; i++) {
          h = hidden(pe, rs[i], true);
          if (h === true) { hits.push(pe); maybe = false; break; }
          if (h === 'cut') maybe = true;
        }
        if (maybe && !dockFaded(pe)) cut.push({ el: pe, text: n });
      }
    }
    walk(document.body);
    // Only when nothing is under the column already: the guard fails anyway.
    return hits.length || !cut.length ? hits : dockShownWhole(cut);
  }

  /**
   * Of `cands`, the ones the store shows whole without us: their text (or
   * box) within the window, nothing of it off either side. Measured with
   * our rules switched off for a moment in this task -- nothing is painted
   * in between -- and the scroll put back if the layout moved it.
   */
  function dockShownWhole(cands) {
    var vw = dockViewWidth(), x = window.pageXOffset, y = dockScrollY();
    var sheets = [dockSt.sheet].concat(dockSt.rootSheets.map(function (s) { return s.el; }));
    var range = document.createRange(), out = [];
    sheets.forEach(function (el) { if (el.sheet) el.sheet.disabled = true; });
    try {
      cands.forEach(function (c) {
        var rs = [c.el.getBoundingClientRect()];
        if (c.text) { range.selectNodeContents(c.text); rs = range.getClientRects(); }
        var whole = false;
        for (var i = 0; i < rs.length; i++) {
          if (rs[i].width < 1) continue;
          if (rs[i].left < -1 || rs[i].right > vw + 1) return;
          whole = true;
        }
        if (whole) out.push(c.el);
      });
    } finally {
      sheets.forEach(function (el) { if (el.sheet) el.sheet.disabled = false; });
      if (dockScrollY() !== y || window.pageXOffset !== x) dockScrollTo(x, y);
    }
    return out;
  }

  /** The page scrolls sideways (a scrollbar the shopper can use). */
  function dockSideways() {
    var H = document.documentElement, b = document.body;
    var hx = getComputedStyle(H).overflowX, bx = b ? getComputedStyle(b).overflowX : 'visible';
    var vpx = hx !== 'visible' ? hx : bx;
    if (vpx === 'hidden' || vpx === 'clip') return false;
    var se = document.scrollingElement || H;
    return se.scrollWidth > se.clientWidth + 1;
  }

  // The store's own transitions and animations still running (a drawer
  // sliding in): the page is judged at rest, never mid-slide; the
  // transitionend / animationend rescan judges. Infinite ones (a marquee,
  // a spinner) never settle and do not count.
  function dockPageMoving() {
    if (typeof document.getAnimations !== 'function') return false;
    return document.getAnimations().some(function (a) {
      var t = a.effect && a.effect.target;
      if (!t || a.playState !== 'running' || (t.closest && dockOurs(t))) return false;
      var timing = a.effect.getTiming ? a.effect.getTiming() : null;
      return !timing || timing.iterations !== Infinity;
    });
  }

  // WebKit narrows some layouts incrementally, and wrongly: a repeat(4, 1fr)
  // grid of aspect-ratio cards kept its old column widths after the margin
  // went on (a plain window resize does the same; a fresh layout fits). The
  // grid or flex container holding what is under the column, itself inside
  // the page area, gets its layout redone from scratch once: laid out as a
  // plain block and back through our own rule, in this task, never painted.
  // Not display:none, which would restart the store's animations inside it
  // (a product card's entrance fade).
  function dockRelayout(hits) {
    var edge = dockViewWidth() - dockSt.W, marked = [];
    hits.forEach(function (el) {
      for (var a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        var d = getComputedStyle(a).display;
        if (d.indexOf('grid') < 0 && d.indexOf('flex') < 0) continue;
        if (a.getBoundingClientRect().right > edge + 1 || a.hasAttribute('data-hollou-dock-relayout')) continue;
        a.setAttribute('data-hollou-dock-relayout', d.indexOf('inline') === 0 ? 'inline' : '');
        marked.push(a);
        break;
      }
    });
    if (!marked.length) return false;
    dockSt.extraCss = '[data-hollou-dock-relayout]{display:block!important}[data-hollou-dock-relayout=inline]{display:inline-block!important}';
    dockWriteSheets();
    void document.body.offsetHeight;
    dockSt.extraCss = '';
    dockWriteSheets();
    marked.forEach(function (a) { a.removeAttribute('data-hollou-dock-relayout'); });
    void document.body.offsetHeight;
    return true;
  }

  /** True when the docked page hides nothing (or is still moving: judged later). */
  function dockGuard() {
    if (dockPageMoving()) return true;
    var hits = dockHidden();
    if (hits.length) {
      // What the shopper is reading stays put through a relayout.
      var anchor = dockAnchorAt(dockSt.W);
      if (dockRelayout(hits)) { dockKeepAnchor(anchor); hits = dockHidden(); }
    }
    return !hits.length && (dockSt.sideways || !dockSideways());
  }

  /* -- the scroll: what the shopper is reading stays where it is -- */

  // The first store element at (page-area centre, 35% of the height) and
  // where it is. Chromium's own scroll anchoring stands down when an
  // ancestor's margin changes, and WebKit has none to speak of: without
  // this the product page's text jumped 44 px on dock.
  function dockAnchorAt(W) {
    var x = Math.max(1, Math.round((dockViewWidth() - W) / 2)), y = Math.round((window.innerHeight || 0) * 0.35);
    var stack = document.elementsFromPoint(x, y);
    for (var i = 0; i < stack.length; i++) {
      var el = stack[i];
      if (el === document.documentElement || el === document.body || dockOurs(el) || dockInFixed(el)) continue;
      return { el: el, top: el.getBoundingClientRect().top };
    }
    return null;
  }

  function dockInFixed(el) {
    for (var e = el; e && e !== document.body; e = e.parentElement) {
      var p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  }

  // The anchor's move and the scroll it is corrected from are read as one
  // settled pair. WebKit anchors the scroll itself (CSS scroll anchoring)
  // after a relayout, where Chromium stands down for a margin on <html>:
  // the anchor's rect was read in the new layout at the OLD scroll, the
  // scroll a moment later already moved by WebKit to compensate, and the
  // correction was added on top of WebKit's own -- the page jumped 8 px on
  // Float on the product page (DL-13, docked_panel.spec.js). So the scroll
  // is read first (which settles the layout, and WebKit's adjustment with
  // it), then the rect, until a read of the scroll no longer changes it.
  function dockKeepAnchor(a) {
    if (!a || !a.el.isConnected) return;
    var y = dockScrollY(), top = a.el.getBoundingClientRect().top;
    for (var i = 0; i < 3; i++) {
      var again = dockScrollY();
      if (again === y) break;
      y = again;
      top = a.el.getBoundingClientRect().top;
    }
    var d = top - a.top;
    if (Math.abs(d) >= 1) dockScrollTo(window.pageXOffset, y + d);
  }

  function dockScrollY() {
    return window.pageYOffset || document.documentElement.scrollTop || 0;
  }

  // Every scroll of ours is instant. A store's html { scroll-behavior:
  // smooth } (Bootstrap 5's reboot, Tailwind's scroll-smooth, hollou.ai)
  // would animate it: the correction would land frames late, the page
  // jumping on dock and gliding back. An engine that does not know
  // 'instant' throws on it, and does not animate either.
  function dockScrollTo(x, y) {
    try { window.scrollTo({ left: x, top: y, behavior: 'instant' }); }
    catch (_) { window.scrollTo(x, y); }
  }

  /* -- dock, undock, watch -- */

  /**
   * Make room for the column, in this task. True when docked. False when
   * the page cannot be docked without hiding something: then nothing of
   * ours is left on it, its scroll is exactly what it was, and no docked
   * frame was painted. `anchor`: keep that one instead (a re-dock).
   */
  function dockPage(anchor) {
    var H = document.documentElement;
    var claim = H.getAttribute('data-hollou-dock') === 'pending';
    var y = dockScrollY();
    var W = dockWidth();
    // The snippet's reservation at this very width: the store's page was
    // laid out at it from the start, and its scripts measured that.
    var sameWidth = claim && Math.abs((parseFloat(getComputedStyle(H).marginRight) || 0) - W) < 0.5;
    var a = anchor !== undefined ? anchor : dockAnchorAt(W);
    // A page that already scrolled sideways does not count against us --
    // unless the snippet's reservation already narrowed it.
    dockSt.sideways = !claim && dockSideways();
    dockSt.W = W;
    dockSt.fixes = {};
    dockSt.bleeds = [];
    dockSt.extraCss = '';
    if (!dockSt.sheet) {
      dockSt.sheet = document.createElement('style');
      dockSt.sheet.setAttribute('data-hollou-ui', 'dock');
    }
    if (!dockSt.sheet.parentNode) (document.head || H).appendChild(dockSt.sheet);
    dockSt.sheet.textContent = '@media screen{html[data-hollou-dock]{margin-right:' + W + 'px!important}}';
    H.setAttribute('data-hollou-dock', '');
    dockSt.on = true;
    // The snippet's reservation (it was open on the last page) is ours now.
    dropReservationStyle();
    dockScanBleeds();
    dockScanFixed();
    dockWriteSheets();
    if (!dockGuard()) {
      dockUndo();
      dockSt.cantDock = true;
      if (claim) {
        // The reserved column goes back to the page: its scripts are told,
        // and what the shopper is reading stays put.
        dockTellStore();
        dockKeepAnchor(a);
      } else {
        dockScrollTo(window.pageXOffset, y);
      }
      return false;
    }
    dockKeepAnchor(a);
    dockObserve();
    if (!sameWidth) dockPageResized();
    dockSt.vw = dockViewWidth();
    dockSt.fromY = anchor !== undefined ? null : y;
    dockSt.dockedY = dockScrollY();
    return true;
  }

  /**
   * The page area just changed width as surely as a window resize would,
   * but only the window's `resize` event tells the store's own scripts:
   * the layouts they size in pixels (WooCommerce's product gallery slider,
   * Slick and Owl carousels, Elementor's stretched sections) would stay at
   * the old width, cropped. So one `resize` is dispatched, after the change
   * -- what a shopper resizing the window would cause, no more. Our own
   * listener ignores it. Anything a synchronous handler moved (a re-bled
   * section re-stretched) is measured again before this frame paints, and
   * what the shopper is reading stays put. A store that reloads itself on
   * any resize would reload, dock again and reload for as long as the chat
   * stayed open: if the next page is this one again, reloaded (or sent to
   * its own address) moments after one, this tab dispatches no more
   * (dockResizeLoopCheck). `exactY`: the undock that returns to the exact
   * scroll from before docking -- once the store's layout is back, that
   * scroll is what it was, so it is put back again rather than chasing an
   * anchor taken in the half-restored layout.
   */
  var DOCK_NO_RESIZE_KEY = 'quynt_dock_no_resize';
  // { t, href }: the page went away within 3 s of our last resize (pagehide, 8b).
  var DOCK_RESIZED_KEY = 'quynt_dock_resized';
  var dockResizing = false;
  var dockResizedAt = 0;

  /**
   * A store that reloads itself on every resize would loop: dock, resize,
   * reload, dock... Judged here, on the next load, not at pagehide: a page
   * that went away soon after a dock or a close is usually the shopper
   * clicking on (a product, a card, Back), and that must not cost the rest
   * of the tab its resize -- the store's pixel-sized galleries would stay
   * cropped. A loop is this same page again: a reload started within 3 s of
   * our resize (a debounced handler), or its own address within 1 s, before
   * any shopper could have clicked through to it.
   */
  (function dockResizeLoopCheck() {
    var raw = safeGet('session', DOCK_RESIZED_KEY);
    if (!raw) return;
    safeRemove('session', DOCK_RESIZED_KEY);
    try {
      var rec = JSON.parse(raw), perf = window.performance || {};
      var nav = perf.getEntriesByType ? perf.getEntriesByType('navigation')[0] : null;
      var type = nav ? nav.type : (perf.navigation && perf.navigation.type === 1 ? 'reload' : 'navigate');
      var start = perf.timeOrigin || (perf.timing && perf.timing.navigationStart) || Date.now();
      var gap = start - Number(rec.t);
      var same = String(location.href).split('#')[0] === String(rec.href || '').split('#')[0];
      if (gap > -500 && (type === 'reload' ? gap < 3000 : same && gap < 1000)) safeSet('session', DOCK_NO_RESIZE_KEY, '1');
    } catch (_) { /* not ours, or not readable: nothing to judge */ }
  })();

  /** One `resize` for the store's own scripts (see above); ours ignores it. */
  function dockTellStore() {
    if (safeGet('session', DOCK_NO_RESIZE_KEY) === '1') return;
    dockResizing = true;
    dockResizedAt = Date.now();
    try { window.dispatchEvent(new Event('resize')); } catch (_) { /* a store's handler threw: its own business */ }
    dockResizing = false;
  }

  function dockPageResized(exactY) {
    var a = typeof exactY === 'number' ? null : dockAnchorAt(dockSt.on ? dockSt.W : 0);
    dockTellStore();
    if (dockSt.on) {
      // What the handlers changed, now rather than in the observer's next
      // microtask: a re-bled section they moved is measured before paint.
      var changed = false;
      if (dockSt.mo) dockSt.mo.takeRecords().forEach(function (m) { if (dockMutationCounts(m)) changed = true; });
      var moved = dockSt.remeasure;
      dockSt.remeasure = [];
      dockMeasureBleeds(dockSt.bleeds.filter(function (b) { return moved.indexOf(b.el) >= 0; }));
      if (changed) dockSchedule();
    }
    if (typeof exactY === 'number') dockScrollTo(window.pageXOffset, exactY);
    else dockKeepAnchor(a);
  }

  // Never break the store's page: anything unexpected while making room
  // takes everything of ours off it again, and the panel floats.
  function dockPageSafely(anchor) {
    try {
      return dockPage(anchor);
    } catch (err) {
      console.error('[chat widget] could not make room beside the page; the chat floats instead.', err);
      try { dockUndo(); } catch (_) { /* nothing more of ours to take back */ }
      dockSt.cantDock = true;
      return false;
    }
  }

  function dockUndo() {
    var H = document.documentElement;
    if (dockSt.mo) { dockSt.mo.disconnect(); dockSt.mo = null; }
    if (dockSt.ro) { dockSt.ro.disconnect(); dockSt.ro = null; }
    dockSt.dormant = [];
    dockSt.listeners.forEach(function (l) { document.removeEventListener(l[0], l[1], true); });
    dockSt.listeners = [];
    if (dockSt.raf) cancelAnimationFrame(dockSt.raf);
    clearTimeout(dockSt.timer);
    dockSt.raf = dockSt.timer = 0;
    H.removeAttribute('data-hollou-dock');
    Object.keys(dockSt.fixes).forEach(function (id) {
      var el = dockSt.fixes[id].el;
      if (el.getAttribute('data-hollou-dock-fix') === id) el.removeAttribute('data-hollou-dock-fix');
    });
    dockSt.fixes = {};
    dockSt.bleeds.forEach(function (b) { b.el.removeAttribute('data-hollou-dock-bleed'); });
    dockSt.bleeds = [];
    dockSt.remeasure = [];
    dockSt.rootSheets.forEach(function (s) { if (s.el.parentNode) s.el.parentNode.removeChild(s.el); });
    dockSt.rootSheets = [];
    if (dockSt.sheet && dockSt.sheet.parentNode) dockSt.sheet.parentNode.removeChild(dockSt.sheet);
    dockSt.on = false;
  }

  /**
   * Give the page its whole width back. Nothing scrolled since docking:
   * back to the exact scroll it had (two anchors, one at each end, need
   * not cancel out when the page above them reflows unevenly: WebKit's
   * Dawn at 1280 came back 89 px off). Otherwise what the shopper is
   * reading now stays where it is.
   */
  function undockPage() {
    if (!dockSt.on) return;
    var y = dockScrollY();
    var exact = dockSt.fromY !== null && dockSt.dockedY !== null && Math.abs(y - dockSt.dockedY) < 2;
    var anchor = exact ? null : dockAnchorAt(dockSt.W);
    dockUndo();
    var exactY = exact ? dockSt.fromY : null;
    if (exact) dockScrollTo(window.pageXOffset, exactY);
    else dockKeepAnchor(anchor);
    dockSt.fromY = dockSt.dockedY = null;
    dockPageResized(exactY);
  }

  // data-hollou-dock too: a store's own head or <html> management taking
  // ours away (a single-page framework re-rendering <head>) is put back.
  var DOCK_OBSERVE = { subtree: true, childList: true, attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'data-hollou-dock'] };

  function dockMutationCounts(m) {
    if (m.target.nodeType === 1 && dockOurs(m.target)) return false;
    // A section we re-bled that the store moves itself (Elementor writes
    // its inline left on resize): measured again.
    if (m.type === 'attributes' && m.attributeName === 'style' && m.target.hasAttribute &&
        m.target.hasAttribute('data-hollou-dock-bleed') && dockSt.remeasure.indexOf(m.target) < 0) {
      dockSt.remeasure.push(m.target);
    }
    if (m.type !== 'childList') return true;
    if (dockSt.sheet && !dockSt.sheet.isConnected) return true;
    if (dockSt.rootSheets.some(function (s) { return !s.el.isConnected; })) return true;
    var nodes = Array.prototype.slice.call(m.addedNodes).concat(Array.prototype.slice.call(m.removedNodes));
    return !nodes.length || nodes.some(function (n) { return n.nodeType !== 1 || !n.matches(DOCK_OURS); });
  }

  // The page changes under us: a header turning fixed on scroll, a drawer
  // opening, a single-page store's next route. One rescan per frame, at
  // most every 100 ms, with a trailing one -- and never more than about a
  // fifth of the main thread: a store that mutates all the time on a page
  // of thousands of elements (a rescan there took ~50 ms in WebKit) waits
  // four times the last rescan's cost between them.
  function dockObserve() {
    if (dockSt.mo || typeof MutationObserver !== 'function') return;
    dockSt.mo = new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) if (dockMutationCounts(list[i])) { dockSchedule(); return; }
    });
    dockSt.mo.observe(document.documentElement, DOCK_OBSERVE);
    dockSt.rootSheets.forEach(function (s) { dockSt.mo.observe(s.root, DOCK_OBSERVE); });
    ['transitionend', 'animationend', 'transitioncancel'].forEach(function (type) {
      var fn = function (e) { if (!(e.target && e.target.nodeType === 1 && dockOurs(e.target))) dockSchedule(); };
      document.addEventListener(type, fn, true);
      dockSt.listeners.push([type, fn]);
    });
    // Keyboard focus on a store control that reaches under the column
    // (in-flow content a :focus-within rule opened, which no scan moved):
    // judged now, before the frame that shows the focus is painted -- moved
    // out, or the chat steps aside (WCAG 2.4.11).
    var onFocus = function (e) {
      var t = e.composedPath ? e.composedPath()[0] : e.target;
      if (!dockSt.on || !t || t.nodeType !== 1 || dockOurs(t)) return;
      var r = t.getBoundingClientRect(), vw = dockViewWidth();
      if (r.width && r.height && r.right > vw - dockSt.W + 1 && r.left < vw && r.bottom > 0 && r.top < (window.innerHeight || 0)) dockRescan();
    };
    document.addEventListener('focusin', onFocus, true);
    dockSt.listeners.push(['focusin', onFocus]);
  }

  function dockSchedule() {
    if (!dockSt.on || dockSt.raf || dockSt.timer) return;
    var run = function () {
      dockSt.timer = 0;
      dockSt.raf = requestAnimationFrame(function () {
        dockSt.raf = 0;
        dockRescan();
      });
    };
    var wait = Math.max(100, 4 * dockSt.scanMs) - (Date.now() - dockSt.lastScan);
    if (wait > 0) dockSt.timer = setTimeout(run, wait);
    else run();
  }

  function dockRescan() {
    if (!dockSt.on) return;
    dockSt.lastScan = Date.now();
    var t0 = window.performance && performance.now ? performance.now() : 0;
    var ok = false;
    try {
      var H = document.documentElement;
      if (!dockSt.sheet.isConnected) (document.head || H).appendChild(dockSt.sheet);
      if (H.getAttribute('data-hollou-dock') !== '') H.setAttribute('data-hollou-dock', '');
      var moved = dockSt.remeasure;
      dockSt.remeasure = [];
      dockMeasureBleeds(dockSt.bleeds.filter(function (b) { return moved.indexOf(b.el) >= 0; }));
      dockScanBleeds();
      dockScanFixed();
      dockWriteSheets();
      ok = dockGuard();
    } catch (err) {
      console.error('[chat widget] could not keep room beside the page; the chat floats instead.', err);
    }
    if (t0) dockSt.scanMs = Math.min(1000, performance.now() - t0);
    if (!ok) {
      dockSt.cantDock = true;
      dockStepAside();
    }
  }

  /**
   * The docked page stopped fitting while the chat was open: the store
   * opened something that cannot move out of the column, a route changed,
   * focus reached something under it. A shopper typing in the chat keeps
   * it -- it floats, their focus where it is. Anyone else is on the page:
   * the chat steps aside (closed, "Continue your chat" beside the launcher,
   * focus left alone) rather than cover what they just opened with a modal
   * and take their focus from it.
   */
  function dockStepAside() {
    if (overlay.contains(document.activeElement)) {
      floatPanel('guard');
      return;
    }
    announce('The chat closed to give the page room. Continue your chat from beside the chat button.');
    closeOverlay(false, true);
    showContinuePill();
  }

  /* -- the snippet's reservation (thread continuity, the next page) -- */

  // The embed snippet keeps the column from the first frame when the chat
  // was open on the last page (html[data-hollou-dock="pending"] and a
  // <style data-hollou-ui="pre">), so the page does not move when we
  // arrive. dockPage() claims it; anything else gives it back.
  function reservationPending() {
    return document.documentElement.getAttribute('data-hollou-dock') === 'pending';
  }

  function dropReservationStyle() {
    var pre = document.querySelectorAll('style[data-hollou-ui="pre"]');
    for (var i = 0; i < pre.length; i++) pre[i].parentNode.removeChild(pre[i]);
  }

  /**
   * What the embed snippet cannot see from <head> when it decides to keep
   * the column on the next page: this store's cart and checkout pages under
   * their own names (a WooCommerce store in French has /panier/, known by
   * its settings or its page's body class), and a page set right-to-left in
   * CSS alone. The snippet kept the column there, and the widget gave it
   * back after the page had painted -- a jump. Saved in this browser for it.
   */
  var DOCK_SKIP_KEY = 'quynt_dock_skip:' + MERCHANT_KEY;
  function dockNoteSkips() {
    if (CONFIG.panel_layout !== 'docked') { safeRemove('local', DOCK_SKIP_KEY); return; }
    var was = null;
    try { was = JSON.parse(safeGet('local', DOCK_SKIP_KEY) || 'null'); } catch (_) { /* rewritten below */ }
    var paths = was && Array.isArray(was.paths) ? was.paths.filter(function (x) { return typeof x === 'string'; }) : [];
    var add = function (path) {
      if (typeof path === 'string' && path.length > 1 && path.charAt(0) === '/' && paths.indexOf(path) < 0) paths.unshift(path);
    };
    ['cart', 'checkout', 'myaccount'].forEach(function (k) {
      try { add(new URL(window.wcSettings.storePages[k].permalink, location.href).pathname); } catch (_) { /* not a WooCommerce Blocks page */ }
    });
    if (isCommercePage() && !COMMERCE_PATH.test(location.pathname || '')) add(location.pathname);
    var now = JSON.stringify({ rtl: isRtlPage(), paths: paths.slice(0, 8) });
    if (now !== JSON.stringify(was)) safeSet('local', DOCK_SKIP_KEY, now);
  }

  function releaseReservation() {
    if (!reservationPending()) return;
    document.documentElement.removeAttribute('data-hollou-dock');
    dropReservationStyle();
    // The page is as wide as the window again: its pixel-sized sliders
    // measured the reserved width, and are told.
    dockTellStore();
  }

  /* -- the panel: a docked column or today's floating dialog --
     Whether the shopper's page scroll is locked is applyPanelMode()'s own
     concern (scrollLocked/savedBodyOverflow, section on the compact card):
     isModelessPanel() already treats the docked column as non-modal, so
     switching panelDocked and then re-running updateCompactPanel() (inside
     setPanelMode) locks or unlocks the page exactly as it does for the
     card, with no second copy of the lock to fall out of step with it. */

  /**
   * Docked: a complementary landmark beside the page. Floating: today's
   * modal dialog. The switch itself is never animated (the page's reflow
   * is not either); opening and closing slide.
   */
  function setPanelMode(docked) {
    panelDocked = docked;
    overlay.classList.add('quynt-overlay--instant');
    overlay.classList.toggle('quynt-overlay--docked', docked);
    syncThemeTokens();
    if (docked) {
      overlay.style.setProperty('--quynt-dock-w', dockSt.W + 'px');
      overlay.setAttribute('role', 'complementary');
      overlay.removeAttribute('aria-modal');
    } else {
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
    }
    updateCompactPanel();
    void overlay.offsetWidth;
    overlay.classList.remove('quynt-overlay--instant');
    updateDockToggle();
  }

  /** The open docked panel floats (the shopper chose it, the window narrowed, the page changed). */
  function floatPanel(reason) {
    if (!panelDocked) return;
    dockFloatReason = reason;
    undockPage();
    setPanelMode(false);
    if (isOpen) {
      // A modal dialog now, as any floating open: Back closes it (D-027)...
      if (!pushedHistory && window.history && history.pushState) {
        try {
          history.pushState(Object.assign({}, history.state || {}, { quyntChat: true }), '');
          pushedHistory = true;
        } catch (_) { pushedHistory = false; }
      }
      // ...and focus belongs in it.
      if (!overlay.contains(document.activeElement)) {
        try { container.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
      if (reason === 'guard' || reason === 'narrow' || reason === 'touch') announce('The chat now floats over the page.');
    }
  }

  /** The open floating panel docks again, if the page lets it. */
  function dockOpenPanel() {
    if (!dockPageSafely()) {
      updateDockToggle();
      return false;
    }
    dockFloatReason = '';
    setPanelMode(true);
    return true;
  }

  /** The Float/Dock toggle: offered wherever docking applies, the shopper's Float included. */
  function updateDockToggle() {
    var why = dockBlocker();
    var offered = (why === '' || why === 'shopper') && !dockSt.cantDock;
    if (dockBtn.contains(document.activeElement) && !offered) parkFocus();
    dockBtn.hidden = !offered;
    dockBtn.setAttribute('aria-pressed', panelDocked ? 'true' : 'false');
    // One name, whatever the state (a toggle's name must not change with
    // it); the tooltip says what a click does.
    dockBtn.title = panelDocked ? 'Float over the page' : 'Dock beside the page';
  }

  /** The launcher opens a dialog only when the panel will float. */
  function updateLauncherPopup() {
    var docking = dockBlocker() === '';
    if (docking) trigger.removeAttribute('aria-haspopup');
    else trigger.setAttribute('aria-haspopup', 'dialog');
    if (CONFIG.panel_layout === 'docked') trigger.setAttribute('aria-controls', overlay.id);
    else trigger.removeAttribute('aria-controls');
  }

  /**
   * The window changed size (or zoom): the column follows 25vw, floats
   * below 1280 px, and docks again when there is room -- unless the
   * shopper chose Float, or it was the auto-open.
   */
  function reflowPanel() {
    updateLauncherPopup();
    if (!isOpen || !mounted) { updateDockToggle(); return; }
    var why = dockBlocker();
    if (panelDocked) {
      if (why === null) floatPanel('layout');
      else if (why) floatPanel(why);
      else if (dockWidth() !== dockSt.W || dockViewWidth() !== dockSt.vw) {
        // Docked afresh at the new size: not only when the column's width
        // changed (below 1440 and from 1680 it does not) -- the page area
        // did, and the rules that set a box in pixels (a slide-over's left
        // and width, a centred toast, a re-bled section's margin) were
        // measured for the old one.
        var a = dockAnchorAt(dockSt.W);
        dockUndo();
        if (dockPageSafely(a)) setPanelMode(true);
        else {
          floatPanel('guard');
          // The store's scripts last measured the docked page.
          dockTellStore();
          dockKeepAnchor(a);
        }
      } else {
        dockSchedule();
      }
    } else if (why === '' && dockFloatReason !== 'shopper' && dockFloatReason !== 'auto_open') {
      dockSt.cantDock = false;
      dockOpenPanel();
    }
    updateDockToggle();
  }

  var dockResizeTimer = 0;
  window.addEventListener('resize', function () {
    if (dockResizing) return;   // our own, for the store's scripts (dockPageResized)
    clearTimeout(dockResizeTimer);
    dockResizeTimer = setTimeout(reflowPanel, 100);
  });

  var focusBeforeOpen = null;
  var openFocusTimer = null;   // openOverlay's focus after the animation
  var pushedHistory = false;

  /**
   * The open full panel became the compact card (applyPanelMode): its D-027
   * entry goes, quietly -- the chat stays open -- so Back is the page's, as
   * for a card opened as one. An entry the store's router has since pushed
   * past is left where it is.
   */
  function dropChatEntry() {
    if (!pushedHistory) return;
    pushedHistory = false;
    if (history.state && history.state.quyntChat) {
      try { history.back(); } catch (_) { /* ignore */ }
    }
  }

  /** inert, plus the tabindex/aria-hidden it implies for engines without it. */
  function setInert(el, on) {
    if (on) {
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
      if (el.tagName === 'BUTTON') el.tabIndex = -1;
    } else {
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
      if (el.tagName === 'BUTTON') el.removeAttribute('tabindex');
    }
  }

  function openOverlay(opts) {
    // Not mounted (a deactivated merchant, or config still unknown): there
    // is no panel to show, so nothing happens -- above all, the page's
    // scrolling is not locked behind a chat that isn't there (D-034).
    if (isOpen || !mounted) return;
    var unprompted = !!(opts && opts.unprompted === true);
    // Re-opened because it was open when the last page went away (F): the
    // shopper's own open, carried over -- not an auto-open.
    var kept = !!(opts && opts.kept === true);
    isOpen = true;
    focusBeforeOpen = document.activeElement;
    // Opened from the invitation or "Continue your chat": both hide, so
    // closing goes back to the launcher beside them.
    if (focusBeforeOpen && (nudge.contains(focusBeforeOpen) || continuePill.contains(focusBeforeOpen))) {
      focusBeforeOpen = trigger;
    }
    // The chat carries on from the invitation only when the shopper has just
    // tapped it, or can see it as the chat opens. One gone from view since,
    // whatever took it (a back/forward restore, a hide_on_paths page, a
    // route change), is not carried on from: the full greeting. Review: each
    // of those opened on "What are you looking for in Fruit plants?" alone.
    if (greetAfterNudge === 'seen' && !nudgeInView()) greetAfterNudge = '';
    nudgeHeld = false;
    releaseBubble(0);
    quietNudge();
    hideContinuePill();
    // The shopper's own open (the launcher, the nudge, the store's buttons,
    // a chat kept open from the last page): the invitation is answered for
    // the visit. One that opened by itself is only shown (a later page view,
    // even the home page again, has no reason to auto-open it again): it is
    // theirs once they use it (markPrompted), a "no" if they close it
    // untouched (closeOverlay). Its widget_open waits for that use too --
    // widget_auto_opened says it opened, and the merchant's timeline showed
    // "Opened the chat" for a shopper who never did.
    updateVisit(function (v) { if (unprompted) v.auto = true; else v.engaged = true; });

    // Docked (panel_layout "docked", section 8c): the page makes room in
    // this task, or -- where it cannot without hiding something -- the
    // panel floats as always. Not for the unprompted auto-open: a page
    // reflowing by itself 8 s after it loaded is the jump we avoid.
    var why = dockBlocker();
    if (unprompted && why !== null) why = 'auto_open';
    dockSt.cantDock = false;
    var docked = why === '' && dockPageSafely();
    // Not docking after all (the config is "overlay" now, too narrow, the
    // guard): the column the snippet kept for us goes back to the page.
    if (!docked) releaseReservation();
    if (why !== null || panelDocked) {
      dockFloatReason = docked ? '' : (why || 'guard');
      setPanelMode(docked);
    }

    // Which launcher it was opened beside, so open rates can be compared by
    // placement: 'center' only from the centred launcher (section 8c); the
    // corner sends what it always sent. For a docked merchant, how this open
    // was laid out and, floating, why (counts only: the god-view's "docked
    // on N% of desktop opens").
    var openMeta = kept ? { trigger: 'kept_open' } : null;
    if (isCenterLauncher()) openMeta = Object.assign({}, openMeta, { placement: 'center' });
    if (why !== null) {
      openMeta = openMeta || {};
      openMeta.layout = docked ? 'docked' : 'floating';
      if (!docked) openMeta.float_reason = dockFloatReason;
    }
    if (!unprompted) logEvent('widget_open', openMeta ? { metadata: openMeta } : null);

    // The shopper opened it, so it is modal -- except the compact card beside
    // a product page, or the docked column (isModelessPanel); auto-open
    // marks itself after this.
    overlay.classList.remove('quynt-overlay--unprompted');
    // The compact card's corner, from where the buy box is now (compactOnLeft),
    // and the panel's mode: modal locks the page's scroll (applyPanelMode).
    panelModal = null;
    updateCompactPanel();
    // Shoppers press Back to leave the chat -- which used to leave the
    // STORE instead. Add one history entry while it's open; Back pops it
    // and closes the chat. On every screen size (D-027), not only phones:
    // on desktop Back swapped a single-page store's page under the open
    // chat. Not for the unprompted auto-open, which the shopper never
    // asked for. The page's own state object is carried over so SPA
    // routers (Next.js, Shopify themes) see their own state on the way
    // back, not a foreign one.
    // Nor for the compact card or the docked column (isModelessPanel): the
    // page beside it is used with it open -- its links, a single-page
    // store's routes, a variant picker's replaceState -- and the panel's
    // entry was left in history behind them, a Back that did nothing; and
    // closing it by X went back through history, which put the page's
    // scroll back where it was when the panel opened (review of the PR #53
    // follow-ups; and, docked, Dawn: 1249 -> 610 px). Beside the page, as
    // beside any non-modal panel, Back is the page's.
    if (!unprompted && !isModelessPanel() && window.history && history.pushState) {
      try {
        history.pushState(Object.assign({}, history.state || {}, { quyntChat: true }), '');
        pushedHistory = true;
      } catch (_) { pushedHistory = false; }
    }
    // Carried over docked from the last page: the snippet kept the column,
    // so the panel is simply there -- no slide.
    var instant = docked && kept;
    if (instant) overlay.classList.add('quynt-overlay--instant');
    overlay.classList.add('quynt-overlay--open');
    if (instant) {
      void overlay.offsetWidth;
      overlay.classList.remove('quynt-overlay--instant');
    }
    trigger.classList.add('quynt-trigger--hidden');
    // On the screen the shopper sees (visualInset), with a placeholder that
    // fits the field as it is laid out now.
    placeFloating();
    showPlaceholder();
    // D-038: the hidden launcher and the nudge leave the tab order and the
    // accessibility tree while the chat is open.
    trigger.setAttribute('aria-expanded', 'true');
    setInert(trigger, true);
    setInert(nudge, true);

    // What the store's own buttons did to the cart since the last look:
    // one cheap read per open, as the drawer's open does (a read already
    // out is fresh enough). A Shopify theme's own Add to Cart (Dawn's
    // included) announces nothing the widget can hear, and the header count,
    // total and card steppers kept the old cart until the drawer opened.
    syncWooCommerceCart();
    syncShopifyCart();

    // Focus after the animation -- but only when the shopper opened it.
    // An unprompted auto-open takes no focus, so typing meant for the
    // store's search box stays there (D-026). On a touch screen focus goes
    // to the panel, not the input: focusing the input pops the keyboard
    // over the greeting before it has been read (D-136). Docked on the next
    // page (kept open): no focus change -- a page load is not the shopper
    // asking for the chat.
    // Only while focus is still outside the panel: a shopper who has
    // already put it somewhere in it -- the input they tapped, a card's Add
    // they pressed (its "Added!" then hands focus on to the stepper's "+"),
    // a chip -- keeps it. The timer used to take it regardless: a keyboard
    // user's Add in those 350ms ended on the input instead of "+", and a
    // phone's tap into the input lost the keyboard it had just opened.
    if (!unprompted && !(kept && docked)) {
      clearTimeout(openFocusTimer);
      openFocusTimer = setTimeout(function () {
        if (!isOpen) return;
        var active = document.activeElement;
        // The compact card is not modal: a shopper who has already gone on
        // to the store's page in those 350ms (its size select, its search)
        // stays there.
        if (isModelessPanel() && active && active !== document.body && active !== focusBeforeOpen &&
            !overlay.contains(active)) return;
        // A shopper who has already put focus somewhere in the panel itself
        // -- the input they tapped, a card's Add they pressed (its "Added!"
        // then hands focus on to the stepper's "+"), a chip -- keeps it.
        if (active && active !== container && container.contains(active)) return;
        if (isTouchScreen()) {
          try { container.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        } else {
          inputField.focus();
        }
      }, 350);
    }

    // The conversation this browser is in, with its cards (E); otherwise
    // ask the first question instead of announcing ourselves, and offer
    // intents to click rather than an empty box (see section 6b).
    showThreadOnOpen();
  }

  /** A phone or tablet: a coarse pointer, or a full-screen chat. */
  function isTouchScreen() {
    try {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
    } catch (e) { /* fall through */ }
    return isFullScreenViewport();
  }

  /** Open the chat and ask a question for the shopper (HOLLOU.ask, [data-hollou-ask]). */
  function askQuestion(question) {
    if (!mounted) return;
    openOverlay();
    if (question) {
      // openOverlay focuses the input on a timer; send after it so the
      // message is not swallowed by the panel still animating in.
      setTimeout(function () { sendMessage(String(question), false); }, 400);
    }
  }

  /**
   * `leaveFocus`: closed by the store's own navigation (updateCompactPanel),
   * or the docked chat stepping aside (dockStepAside) because the page no
   * longer has room for it: focus is the page's -- where the shopper or the
   * store's router put it, <body> included -- unless it was in the panel.
   */
  function closeOverlay(fromHistory, leaveFocus) {
    if (!isOpen) return;
    var wasModeless = isModelessPanel();
    var focusWasIn = overlay.contains(document.activeElement);
    isOpen = false;
    logEvent('widget_close');
    // Closed untouched after it opened by itself: a "no" to the invitation
    // for the rest of the visit, which must not come straight back as the
    // nudge (three invitations on one home page). Any close ends this
    // page's: the shopper has seen the chat now.
    if (overlay.classList.contains('quynt-overlay--unprompted')) {
      updateVisit(function (v) { v.declined = true; });
    }
    quietNudge();
    greetAfterNudge = '';
    // Docked: the page gets its whole width back, where the shopper left it.
    var wasDocked = panelDocked;
    if (wasDocked) undockPage();
    if (pushedHistory) {
      pushedHistory = false;
      // Closed with X / Escape / backdrop: drop the entry we added, so Back
      // afterwards goes where the shopper expects.
      if (fromHistory !== true && history.state && history.state.quyntChat) {
        // Opened floating, docked when the window widened: the page has
        // scrolled since, and Back restores the scroll from the open.
        if (wasDocked) dockScrollAfterBack = { x: window.pageXOffset, y: dockScrollY() };
        try { history.back(); } catch (_) { dockScrollAfterBack = null; }
      }
    }
    setTimeout(function () {
      if (leaveFocus === true && !focusWasIn) return;
      // Closed from the store's page beside the compact card or the docked
      // column (Esc there): focus stays where the shopper is.
      var now = document.activeElement;
      if (wasModeless && now && now !== document.body && !overlay.contains(now)) return;
      // Back to whatever had focus before the chat opened -- unless that was
      // nothing in particular (body), in which case the launcher.
      var target = (focusBeforeOpen && focusBeforeOpen !== document.body && document.contains(focusBeforeOpen))
        ? focusBeforeOpen : trigger;
      try { target.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }, 0);

    // An auto-opened chat fades out where it was stacked. Lifted on close,
    // it covered the consent prompt for the 300ms fade and swallowed a
    // click meant for it. openOverlay() sets the stacking afresh next time.
    overlay.classList.remove('quynt-overlay--open');
    trigger.classList.remove('quynt-trigger--hidden');
    placeFloating();
    trigger.setAttribute('aria-expanded', 'false');
    setInert(trigger, false);
    setInert(nudge, false);
    if (isCartOpen) closeCartDrawer(true);

    // Restore body scroll to its original value -- only when this panel
    // locked it: a store that set its own overflow while the compact card
    // was open keeps it.
    if (scrollLocked) {
      document.body.style.overflow = savedBodyOverflow;
      scrollLocked = false;
    }
    panelModal = null;
    clearCardPlace();
    // A newer config that arrived while the chat was open (applyFreshConfig).
    applyPendingConfig();
    // The store's page may have changed under the chat (a sticky bar after
    // an add to cart): the centred launcher looks again (section 8c).
    if (isCenterLauncher()) recheckLauncher(50);
    // The peek character starts asking again, as on a fresh page.
    if (!leaveFocus) peekInviteAgain();
  }

  /**
   * Chat closed on this page: the peek character pops up and asks again
   * after a moment, as it did when the page loaded (founder's review,
   * 2026-09-29: "as soon as you close it, we expect it to behave like when
   * we load it"). Not after its x (the visit's "no"), not on a page that
   * is going away, and only when invitations are on at all.
   */
  var PEEK_AGAIN_MS = 2500;
  function peekInviteAgain() {
    if (!isPeekLauncher() || !CONFIG.proactive_enabled || !CONFIG.show_nudge) return;
    peekRoomTries = 0;
    if (readVisit().declined) return;
    nudgeOnPage = false;
    nudgeDismissed = false;
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(function () { requestNudge('after_close'); }, PEEK_AGAIN_MS);
  }

  /* ---------------------------------------------------------------
   * 8c. THE LAUNCHER AT THE BOTTOM CENTRE (launcher_position 'center')
   * ---------------------------------------------------------------
   * Team feedback on the 25 Sep demo: on a phone, a launcher low in the
   * middle of the screen, where the thumb rests, gets noticed where one in
   * the corner does not. Opt-in per merchant (the control plane sets it);
   * desktops, tablets and phones on their side keep the corner (CENTER_MQ).
   *
   * The bottom centre is also where stores put their own sticky add-to-cart
   * bars, bottom navigation, "Filter & sort" pills and cookie banners, so the
   * centred launcher has a stronger pass than the corner's
   * (avoidLauncherCollision), and never sits over a store's button:
   *   - it samples a band across the screen at its own height as well as its
   *     own box, so a bar whose visible parts are pointer-events: none is
   *     found through its live button, and it looks inside open shadow roots;
   *   - it lifts above any short fixed or stuck-sticky element over its own
   *     column (12px clear), up to half the screen;
   *   - it steps aside (hidden, out of the tab order and the accessibility
   *     tree) while the store's own drawer, sheet, menu or modal is open --
   *     a tall layer over its own spot, an aria-modal or modal <dialog> the
   *     shopper can see, or the page's scrolling locked since it was seen
   *     free -- while the on-screen keyboard is up for a store field, and
   *     when the store's bottom UI is too tall to clear;
   *   - it goes transparent, still the next Tab stop, while keyboard focus
   *     is on a store control it would hide (WCAG 2.4.11), and at the end of
   *     the page when it would take the tap of a store link nothing can
   *     scroll clear (it covers the link's centre) -- its nudge and
   *     "Continue your chat" stay; on a page that cannot scroll at all it
   *     stays in reach instead, lifted above such a link where there is room;
   *   - it looks again cheaply: resize, scroll end and clicks (as the corner),
   *     the visual viewport, the store's DOM changes (throttled), the end of
   *     its CSS transitions, route changes and the panel closing.
   * None of this runs for the corner: no listener, no observer. And none of
   * it runs once the widget is unmounted.
   * --------------------------------------------------------------- */

  var CENTER_GAP = 12;           // clear of a store's bar, px
  var CENTER_BUBBLE_GAP = 10;    // the nudge's bottom above the launcher, px
  var CENTER_TALL = 0.4;         // of the screen's height: a drawer or sheet, not a bar
  var CENTER_SETTLE_MS = 500;    // one more look after a change (a bar still sliding in)
  var CENTER_MUTATION_MS = 300;  // the store's DOM changed: look this much later...
  var CENTER_PASS_GAP_MS = 600;  // ...and never sooner than this after the last look
  var CENTER_KEYBOARD_PX = 120;  // the screen this much short: the on-screen keyboard is up
  var CENTER_TOUCH_FOCUS_MS = 1000;   // a focus this soon after a touch came from the touch
  var CENTER_KEYBOARD_GRACE_MS = 1000; // ...and its keyboard is sliding up for this long
  var NOT_TEXT_INPUT = /^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i;
  // What a tap at the end of the page is meant for (tabindex="-1" is Dawn's <main>, not a control).
  var STORE_CONTROL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, label[for], '
    + '[role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
  var centerLast = null;         // the last pass's result ('lift:68', 'sheet', ...)
  var centerSettleTimer = null;
  var centerLastPassAt = 0;
  var centerBaseline = null;     // full-screen shells already there at the first look ({ node, sig })
  var centerFocusEl = null;      // a store control with keyboard focus the launcher would hide
  var centerEndHeld = false;     // shown at the end of the page only because it (or its bubble) has focus
  var centerTouchAt = 0;         // the last touch on the page
  var centerTypingUntil = 0;     // a fingertip focused a store field: its keyboard is coming until then
  var centerTypingTimer = null;
  var centerTallest = {};        // the tallest window seen at each width (innerWidth -> innerHeight)
  var centerScrollFree = { html: false, body: false, fixed: false };  // seen scrolling freely (storeScrollLocked)
  var centerMql = null;
  var centerWatching = false;
  var centerObserver = null;
  var centerObserving = false;
  var centerMutationTimer = null;

  /** launcher_position 'center', on a phone held upright. */
  function isCenterLauncher() {
    if (CONFIG.launcher_position !== 'center') return false;
    try { return !!(window.matchMedia && window.matchMedia(CENTER_MQ).matches); } catch (e) { return false; }
  }

  /** Ours: the launcher, its bubbles, the panel, an inline entry point. */
  function isOurs(el) {
    if (!el || el.nodeType !== 1) return false;
    return trigger.contains(el) || nudge.contains(el) || continuePill.contains(el) || overlay.contains(el)
      || !!(el.closest && el.closest('.quynt-inline'));
  }

  /**
   * Step aside for `reason`, or come back (null). At the end of the page
   * ('end') the nudge and "Continue your chat" stay: they sit above the
   * launcher, not over the store's link, and they are the way to the chat
   * from there (review). Classes set only when they change.
   */
  function setCenterYield(reason) {
    trigger.classList.toggle('quynt-yield', !!reason);
    [nudge, continuePill].forEach(function (el) {
      el.classList.toggle('quynt-yield', !!reason && reason !== 'end');
      el.classList.toggle('quynt-nudge--alone', reason === 'end');
    });
    // Only transparent: still the next Tab stop (see the CSS).
    trigger.classList.toggle('quynt-yield--soft', reason === 'focus' || reason === 'end');
    if (reason) trigger.dataset.quyntYield = reason;
    else if (trigger.dataset.quyntYield !== undefined) delete trigger.dataset.quyntYield;
  }

  /**
   * The corner's pass calls this first: back from the centre (a phone
   * turned on its side, or the config changed), nothing of it is left --
   * no yield, no observer, no look still to come. So does unmountWidget.
   * With launcher_position 'right' there is nothing to undo and it touches
   * nothing.
   */
  function leaveCenter() {
    if (centerObserving) { centerObserver.disconnect(); centerObserving = false; }
    clearTimeout(centerMutationTimer);
    clearTimeout(centerSettleTimer);
    clearTimeout(centerTypingTimer);
    centerMutationTimer = centerSettleTimer = centerTypingTimer = null;
    if (trigger.classList.contains('quynt-yield') || trigger.dataset.quyntYield !== undefined) setCenterYield(null);
    centerLast = null;
    centerEndHeld = false;
  }

  /**
   * Place the centred launcher: lift it above the store's bottom bars, or
   * step it aside, then put the nudge and "Continue your chat" above it.
   * Starts from the base every time, so it comes back down once whatever it
   * dodged is gone. `settling`: the one confirming look after a change.
   */
  function placeCentered(settling) {
    try {
      // Unmounted (the merchant switched off): nothing to place, and nothing
      // to watch -- unmountWidget disconnected the watchers for good.
      if (!mounted) return;
      connectCenterWatchers();
      // The open panel covers the page (looked at again on close), and a
      // hidden tab changes nothing (looked at again when shown).
      if (isOpen || document.hidden) return;
      trigger.style.bottom = '';
      if (trigger.hidden || trigger.classList.contains('quynt-trigger--offpage') || !document.elementsFromPoint
          || getComputedStyle(trigger).display === 'none') {
        setCenterYield(null);
        nudge.style.bottom = continuePill.style.bottom = '';
        centerLast = null;
        return;
      }
      centerLastPassAt = Date.now();
      centerEndHeld = false;
      var reason = centerYieldReason();
      var base = parseFloat(getComputedStyle(trigger).bottom) || 16;
      var lift = base;
      if (!reason) {
        // Lifting past one bar can land on the next one up (an add-to-cart
        // bar over a bottom navigation), so look again from each new spot.
        for (var pass = 0; pass < 3; pass++) {
          var found = centerBlockers(trigger.getBoundingClientRect());
          if (found.tallNew) { reason = 'sheet'; break; }
          if (found.top === null) break;
          var next = Math.ceil(window.innerHeight - found.top + CENTER_GAP);
          if (next > window.innerHeight * 0.5) { reason = 'stack'; break; }
          if (next <= lift) break;
          lift = next;
          trigger.style.bottom = lift + 'px';
        }
        if (reason) { trigger.style.bottom = ''; lift = base; }
        else {
          // Over a store link it would take the taps of, that nothing scrolls
          // out from under it (a phone's centred footer: "Privacy policy",
          // "Size guide"); a fingertip has no focus ring to make it step
          // aside. At the end of the page: transparent over the link, so the
          // tap reaches it, until the shopper scrolls back up -- or reaches
          // the launcher (or its bubble) by keyboard. On a page that cannot
          // scroll at all (a contact page, an empty search, a 404, its footer
          // pinned to the bottom of the screen) nothing would bring it back:
          // it stays, lifted above the link where there is room.
          var stuck = storeControlStuckUnder(trigger.getBoundingClientRect());
          if (stuck && stuck.back) {
            if (isOurs(document.activeElement)) centerEndHeld = true;
            else reason = 'end';
          } else if (stuck) {
            lift = liftAboveStuck(stuck, base, lift);
          }
        }
      }
      if ((trigger.dataset.quyntYield || null) !== reason) setCenterYield(reason);
      placeCenterBubbles();
      // Something changed: look once more a moment later, for a bar that was
      // still sliding in when it was measured. Not re-armed by that look.
      var result = reason || 'lift:' + (lift - base);
      if (!settling && result !== centerLast) {
        clearTimeout(centerSettleTimer);
        centerSettleTimer = setTimeout(function () { if (isCenterLauncher()) placeCentered(true); }, CENTER_SETTLE_MS);
      }
      centerLast = result;
    } catch (_) { /* never let layout probing break the widget */ }
  }

  /**
   * The nudge and "Continue your chat" sit CENTER_BUBBLE_GAP above the
   * launcher, measured from where it is (lifted or not, whatever the face's
   * size) rather than a constant. Transform-free (offsetHeight, the used
   * `bottom`), so a hover or the open panel's scale does not move them.
   */
  var peekBubbleLift = 0;   // the peek invitation moved up off a store button (peekFindRoom)
  function placeCenterBubbles() {
    if (!isCenterLauncher()) return;
    var cs = getComputedStyle(trigger);
    if (cs.display === 'none') return;
    var bottom = Math.round((parseFloat(cs.bottom) || 0) + trigger.offsetHeight + CENTER_BUBBLE_GAP) + 'px';
    var nudgeBottom = Math.round((parseFloat(cs.bottom) || 0) + trigger.offsetHeight + CENTER_BUBBLE_GAP + peekBubbleLift) + 'px';
    if (nudge.style.bottom !== nudgeBottom) nudge.style.bottom = nudgeBottom;
    if (continuePill.style.bottom !== bottom) continuePill.style.bottom = bottom;
  }

  /** Why the centred launcher steps aside before anything is measured, or null. */
  function centerYieldReason() {
    if (hostTyping()) return 'keyboard';
    // Both looked at every time: storeScrollLocked() learns what the page is
    // like unlocked as it goes.
    var locked = storeScrollLocked();
    if (storeModalOpen() || locked) return 'modal';
    if (centerFocusEl) {
      if (deepActiveElement() === centerFocusEl) return 'focus';
      centerFocusEl = null;
    }
    return null;
  }

  function isTextEntry(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !NOT_TEXT_INPUT.test(el.type || 'text');
  }

  function coarsePointer() {
    try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) { return false; }
  }

  /**
   * The on-screen keyboard is up for the store. Coarse pointers only: a
   * hardware keyboard never hides the launcher. Any of:
   *   - the visual viewport well short of the window (iOS, and Android's
   *     default); pinch zoom does not count;
   *   - a store field focused and the window itself well short of the
   *     tallest seen at this width (Android with
   *     interactive-widget=resizes-content, where the keyboard shrinks it);
   *   - a store field a fingertip focused under a second ago: its keyboard
   *     is still sliding up (onCenterFocusIn).
   * Focus alone is not the keyboard: a search page that autofocuses its
   * field shows none, and Android's back gesture puts the keyboard away
   * but leaves the field focused. The visual viewport's resize looks again
   * as the keyboard comes and goes (connectCenterWatchers).
   */
  function hostTyping() {
    if (!coarsePointer()) return false;
    var w = window.innerWidth, h = window.innerHeight;
    if (!(centerTallest[w] >= h)) centerTallest[w] = h;
    var vv = window.visualViewport;
    if (vv && vv.height * (vv.scale || 1) < h - CENTER_KEYBOARD_PX) return true;
    if (!storeFieldFocused()) return false;
    return h < centerTallest[w] - CENTER_KEYBOARD_PX || Date.now() < centerTypingUntil;
  }

  /** A store text field has focus (inside open shadow roots too). */
  function storeFieldFocused() {
    var el = deepActiveElement();
    return !!el && !isOurs(el) && isTextEntry(el);
  }

  /** The focused element, inside open shadow roots too. */
  function deepActiveElement() {
    var el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  /**
   * The store's own modal is up: a modal <dialog>, or an aria-modal that is
   * not ours and that the shopper can see. A closed popup some stores keep
   * in the DOM, still aria-modal, is hidden by itself or by a wrapper:
   * opacity 0, visibility, display, aria-hidden or inert.
   */
  function storeModalOpen() {
    try { if (document.querySelector('dialog:modal')) return true; } catch (e) { /* no :modal in this engine */ }
    var list = document.querySelectorAll('[aria-modal="true"]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (isOurs(el)) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0
          || r.top >= window.innerHeight || r.left >= window.innerWidth) continue;
      if (concealed(el)) continue;
      return true;
    }
    return false;
  }

  /** Hidden from the shopper by itself or any ancestor (across shadow roots). */
  function concealed(el) {
    var checks = typeof el.checkVisibility === 'function';
    // opacity 0 and visibility anywhere up the tree, where the engine can say
    // (the first names for the options, Chrome 105-120, as well).
    if (checks && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true,
      checkOpacity: true, checkVisibilityCSS: true })) return true;
    if (!checks && getComputedStyle(el).visibility === 'hidden') return true;
    for (var n = el; n && n.nodeType === 1; n = parentAcross(n)) {
      if (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert')) return true;
      if (!checks && parseFloat(getComputedStyle(n).opacity) === 0) return true;
    }
    return false;
  }

  /**
   * The store locked the page's scrolling since it was seen scrolling
   * freely: its menu or drawer is open. Dawn's menu drawer, the most common
   * Shopify one, is position: absolute in the sticky header with no
   * aria-modal; only the lock gives it away (body overflow hidden, by a
   * class the DOM watcher sees). Each part counts only once it has been
   * seen free, so a page that never scrolls the document (an app shell)
   * is left alone. Our own panel's lock is never seen: the open panel is
   * not looked at, and closing it unlocks first.
   */
  function storeScrollLocked() {
    try {
      var h = getComputedStyle(document.documentElement), b = getComputedStyle(document.body);
      var now = { html: !/^(hidden|clip)$/.test(h.overflowY), body: !/^(hidden|clip)$/.test(b.overflowY), fixed: b.position !== 'fixed' };
      var locked = false;
      ['html', 'body', 'fixed'].forEach(function (k) {
        if (now[k]) centerScrollFree[k] = true;
        else if (centerScrollFree[k]) locked = true;
      });
      return locked;
    } catch (e) { return false; }
  }

  /** Everything at (x, y), and inside any open shadow root there. */
  function centerHits(x, y) {
    var hits = document.elementsFromPoint(x, y);
    var out = [];
    for (var i = 0; i < hits.length; i++) {
      var root = hits[i].shadowRoot;
      if (root && root.elementsFromPoint) {
        var inner = root.elementsFromPoint(x, y);
        for (var j = 0; j < inner.length; j++) if (inner[j].getRootNode() === root) out.push(inner[j]);
      }
      out.push(hits[i]);
    }
    return out;
  }

  /** The parent, across a shadow root's boundary. */
  function parentAcross(node) {
    if (node.parentElement) return node.parentElement;
    var root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  /**
   * The topmost element that is not ours in `hits` (centerHits) -- what the
   * shopper sees there -- or null: the page's own background.
   */
  function topStoreElement(hits) {
    for (var i = 0; i < hits.length; i++) {
      var el = hits[i];
      if (isOurs(el)) continue;
      return el === document.documentElement || el === document.body ? null : el;
    }
    return null;
  }

  /** `node` is `el` or holds it (across shadow roots). */
  function holds(node, el) {
    for (var n = el; n; n = parentAcross(n)) if (n === node) return true;
    return false;
  }

  /**
   * A fixed layer painted behind the page's own content: a negative z-index
   * with nothing positioned and z-indexed above it, so it sits under the
   * page's text (a page builder's background). Never a sheet, even where
   * the page is too short to cover it.
   */
  function behindPage(node, cs) {
    if (!(parseInt(cs.zIndex, 10) < 0)) return false;
    for (var n = parentAcross(node); n && n !== document.body && n !== document.documentElement; n = parentAcross(n)) {
      var ncs = getComputedStyle(n);
      if (ncs.position !== 'static' && ncs.zIndex !== 'auto') return false;
    }
    return true;
  }

  /**
   * What the centred launcher at `r` collides with:
   *   - `top`: the top of the highest short fixed (or stuck-sticky) store
   *     element over its column, to lift above. Samples the launcher's own
   *     box and a band across the screen at its height (19 points), so a bar
   *     found only through its live button still counts -- but only if it
   *     reaches the launcher's column: a WhatsApp bubble in the corner at the
   *     same height does not lift it.
   *   - `tallNew`: a tall one (40% of the screen) that covers the launcher's
   *     own spot -- it holds what the shopper sees there, the topmost store
   *     element at one of the launcher's own points -- is the store's
   *     drawer, sheet, menu or tall cookie banner. A tall layer that only
   *     reaches the band does not count: a chat app's full-screen
   *     pointer-events: none layer holding its corner bubble, a background
   *     painted behind the page. Nor does a full-screen shell there at the
   *     first look (a fixed app shell the page scrolls inside -- one under
   *     the store's header too, where the document itself does not scroll),
   *     or the same shell rendered afresh by a single-page store's next page
   *     (same tag, id, classes and box). A banner or sheet that does not
   *     reach the top of the screen is never a shell, there at the first
   *     look or not: a cookie banner at 45% of the screen, under the
   *     launcher, would have its "Reject all" and "Accept all" behind it.
   *     Nor is a drawer hanging off the store's header (below).
   */
  function centerBlockers(r) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var points = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 6, r.top + 2], [r.right - 6, r.top + 2],
      [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6]
    ];
    var rows = [r.top + r.height / 2, r.bottom - 6];
    for (var i = 0; i < 7; i++) {
      var x = 8 + i * (vw - 16) / 6;
      points.push([x, rows[0]], [x, rows[1]]);
    }
    var stacks = points.map(function (pt) { return centerHits(pt[0], pt[1]); });
    // What the shopper sees at the launcher's own spot (its first 5 points).
    var under = [];
    for (var k = 0; k < 5; k++) {
      var u = topStoreElement(stacks[k]);
      if (u && under.indexOf(u) < 0) under.push(u);
    }
    var top = null, tallNew = false;
    // A tall drawer hanging off the store's short sticky or fixed header or
    // bar, over the launcher's own spot: Dawn's menu drawer is position:
    // absolute under its sticky header, so it rides with the screen, not the
    // page. (An app shell's pages, absolute in a tall fixed shell, are not.)
    under.forEach(function (el) {
      var hung = null;
      for (var n = el; n && n !== document.body && n !== document.documentElement; n = parentAcross(n)) {
        var ncs = getComputedStyle(n);
        if (ncs.position === 'fixed' || ncs.position === 'sticky') {
          if (hung && n.getBoundingClientRect().height < vh * CENTER_TALL) tallNew = true;
          break;
        }
        if (ncs.position === 'absolute' && !hung) {
          var ar = n.getBoundingClientRect();
          if (ar.height >= vh * CENTER_TALL && ar.right > r.left - 8 && ar.left < r.right + 8) hung = n;
        }
      }
    });
    var first = !centerBaseline;
    if (first) centerBaseline = [];
    var se = document.scrollingElement || document.documentElement;
    var pageScrolls = se.scrollHeight > vh + 1;
    var seen = [];   // ancestors already classified from another point
    stacks.forEach(function (hits) {
      hits.forEach(function (el) {
        if (el === document.documentElement || el === document.body || isOurs(el)) return;
        for (var node = el; node && node !== document.body && node !== document.documentElement; node = parentAcross(node)) {
          if (seen.indexOf(node) >= 0) break;
          seen.push(node);
          var cs = getComputedStyle(node);
          if (cs.position !== 'fixed' && !(cs.position === 'sticky' && stuckToBottom(node, cs))) continue;
          var nr = node.getBoundingClientRect();
          if (nr.right > r.left - 8 && nr.left < r.right + 8) {
            if (nr.height < vh * CENTER_TALL) {
              if (top === null || nr.top < top) top = nr.top;
            } else if (!behindPage(node, cs) && under.some(function (u) { return holds(node, u); })) {
              var shell = nr.bottom >= vh - 1 && (nr.top <= 1 || (!pageScrolls && /^(auto|scroll)$/.test(cs.overflowY)));
              var sig = [node.tagName, node.id, typeof node.className === 'string' ? node.className : '',
                Math.round(nr.left), Math.round(nr.top), Math.round(nr.width), Math.round(nr.height)].join('|');
              if (first && shell) centerBaseline.push({ node: node, sig: sig });
              else if (!shell || !centerBaseline.some(function (b) { return b.node === node || b.sig === sig; })) tallNew = true;
            }
          }
          break;
        }
      });
    });
    return { top: top, tallNew: tallNew };
  }

  /**
   * The store controls the launcher at `r` would take the taps of where
   * nothing scrolls them out from under it, or null. Looked for only when
   * the page cannot scroll any further, or cannot scroll at all: mid-page,
   * the shopper scrolls the link up from under it. A control counts only
   * where the launcher covers its centre, where a fingertip aims
   * (takesTap): a footer link whose edge just reaches under the launcher's
   * box (quynt.com's "Privacy", 7px of it) keeps its tap and the launcher.
   * Found by sampling the launcher's box every 12px or less, so a short
   * link ("FAQ") is not missed. { top, back }: the highest one's top, and
   * whether the shopper can scroll back from here -- every one of them
   * moves with a page that scrolls, or with the store's own scroller.
   */
  function storeControlStuckUnder(r) {
    var se = document.scrollingElement || document.documentElement;
    if (Math.ceil(window.scrollY + window.innerHeight) < se.scrollHeight - 1) return null;
    var pageScrolls = se.scrollHeight > window.innerHeight + 1;
    var rad = Math.min(parseFloat(getComputedStyle(trigger).borderTopLeftRadius) || 0, r.width / 2, r.height / 2);
    var cols = Math.max(2, Math.ceil((r.width - 4) / 12) + 1);
    var rows = Math.max(2, Math.ceil((r.height - 4) / 12) + 1);
    var checked = [];
    var out = null;
    for (var i = 0; i < cols; i++) {
      for (var j = 0; j < rows; j++) {
        var el = topStoreElement(centerHits(r.left + 2 + i * (r.width - 4) / (cols - 1), r.top + 2 + j * (r.height - 4) / (rows - 1)));
        var c = el && controlOf(el);
        if (!c || checked.indexOf(c) >= 0) continue;
        checked.push(c);
        if (!takesTap(c, r, rad)) continue;
        var s = scrollerOf(c);
        if (s === 'more') continue;
        var top = c.getBoundingClientRect().top;
        var back = s === 'end' || (s === 'page' && pageScrolls);
        if (!out) out = { top: top, back: back };
        else { out.top = Math.min(out.top, top); out.back = out.back && back; }
      }
    }
    return out;
  }

  /**
   * The launcher at `r` takes the tap a fingertip aims at the store control
   * `el`: the centre of each of its boxes (a link can wrap onto two lines),
   * on screen, is inside the launcher's box less its rounded corners
   * (radius `rad`), which take no taps.
   */
  function takesTap(el, r, rad) {
    var boxes = el.getClientRects();
    var any = false;
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      var left = Math.max(b.left, 0), right = Math.min(b.right, window.innerWidth);
      var top = Math.max(b.top, 0), bottom = Math.min(b.bottom, window.innerHeight);
      if (right - left < 1 || bottom - top < 1) continue;
      var x = (left + right) / 2, y = (top + bottom) / 2;
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
      // In a corner: inside its curve.
      var cx = Math.min(Math.max(x, r.left + rad), r.right - rad);
      var cy = Math.min(Math.max(y, r.top + rad), r.bottom - rad);
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > rad * rad) return false;
      any = true;
    }
    return any;
  }

  /**
   * Lift the launcher above the store controls it would take the taps of
   * (`stuck`, storeControlStuckUnder) on a page that cannot scroll them
   * clear: onto a spot up to half the screen high where it takes no other
   * control's tap and meets none of the store's fixed UI. Where there is no
   * such spot it stays where it was, shown -- the chat must stay in reach.
   * `lift`: its `bottom` so far (above the store's bars), `base` its own.
   * Returns its `bottom`.
   */
  function liftAboveStuck(stuck, base, lift) {
    var vh = window.innerHeight;
    var at = lift;
    for (var pass = 0; pass < 3 && stuck; pass++) {
      var next = Math.ceil(vh - stuck.top + CENTER_GAP);
      if (next <= at || next > vh * 0.5) break;
      at = next;
      trigger.style.bottom = at + 'px';
      var r = trigger.getBoundingClientRect();
      var found = centerBlockers(r);
      if (found.top !== null || found.tallNew) break;
      stuck = storeControlStuckUnder(r);
      if (!stuck) return at;
    }
    trigger.style.bottom = lift > base ? lift + 'px' : '';
    return lift;
  }

  /** The store control `el` is, or is inside (across shadow roots), or null. */
  function controlOf(el) {
    for (var n = el; n && n !== document.body && n !== document.documentElement; n = parentAcross(n)) {
      if (n.matches && n.matches(STORE_CONTROL)) return n;
    }
    return null;
  }

  /**
   * What scrolls the store control `el` (the page itself is at its end, or
   * never scrolls: storeControlStuckUnder):
   *   'more'  the store's own scroller around it -- an app shell, a
   *           scrolling panel, a <body> that scrolls instead of the page --
   *           can still move it up;
   *   'end'   that scroller is at its end: the shopper can scroll it back;
   *   'fixed' a fixed box that does not scroll holds it: it stays put;
   *   'page'  it moves with the page.
   */
  function scrollerOf(el) {
    for (var n = parentAcross(el); n && n !== document.documentElement; n = parentAcross(n)) {
      var cs = getComputedStyle(n);
      // <body>'s overflow is the page's own unless <html> has one of its own.
      var scroller = /^(auto|scroll)$/.test(cs.overflowY) && (n !== document.body
        || getComputedStyle(document.documentElement).overflowY !== 'visible');
      if (scroller && n.scrollHeight > n.clientHeight + 1) return n.scrollTop + n.clientHeight < n.scrollHeight - 1 ? 'more' : 'end';
      if (cs.position === 'fixed') return 'fixed';
    }
    return 'page';
  }

  /** Keep rotation working: the media query flips between the centre and the corner at once. */
  function watchCenterLauncher() {
    if (CONFIG.launcher_position !== 'center' || centerMql || !window.matchMedia) return;
    try {
      centerMql = window.matchMedia(CENTER_MQ);
      var onChange = function () { avoidLauncherCollision(); };
      if (centerMql.addEventListener) centerMql.addEventListener('change', onChange);
      else if (centerMql.addListener) centerMql.addListener(onChange);
    } catch (e) { /* no media queries: the corner */ }
  }

  /** The centre's own triggers, connected the first time the launcher is centred. */
  function connectCenterWatchers() {
    if (!centerWatching) {
      centerWatching = true;
      var vv = window.visualViewport;
      if (vv && vv.addEventListener) {
        // The on-screen keyboard, pinch zoom, iOS's toolbar.
        vv.addEventListener('resize', function () { if (isCenterLauncher()) recheckLauncher(150); });
        vv.addEventListener('scroll', function () { if (isCenterLauncher()) recheckLauncher(150); });
      }
      document.addEventListener('focusin', onCenterFocusIn, true);
      document.addEventListener('focusout', onCenterFocusOut, true);
      // Whether a focus came from a fingertip (onCenterFocusIn).
      var touched = function (e) { if (e.type !== 'pointerdown' || e.pointerType !== 'mouse') centerTouchAt = Date.now(); };
      document.addEventListener('pointerdown', touched, { capture: true, passive: true });
      document.addEventListener('touchend', touched, { capture: true, passive: true });
      // A bar that slides in is measured once it has arrived.
      document.addEventListener('transitionend', onCenterSettled, true);
      document.addEventListener('animationend', onCenterSettled, true);
      // A store that scrolls inside its own container (an app shell): the
      // end of it (storeControlStuckUnder), and back up from there.
      document.addEventListener('scroll', onCenterScroll, { capture: true, passive: true });
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && isCenterLauncher()) recheckLauncher(100);
      });
    }
    if (!centerObserving && typeof MutationObserver === 'function' && document.body) {
      // Bars toggled by a class, banners and chat widgets injected late,
      // drawers opened by script.
      if (!centerObserver) centerObserver = new MutationObserver(onCenterMutations);
      centerObserver.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'aria-modal'] });
      // A scroll lock (a menu drawer's) set on <html>, not only on <body>.
      centerObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
      centerObserving = true;
    }
  }

  /**
   * The store's DOM changed. Throttled, not debounced -- a carousel that
   * never stops must not starve the launcher of a look, nor get one per
   * frame: the first change looks CENTER_MUTATION_MS later, changes until
   * then ride along, and looks are at least CENTER_PASS_GAP_MS apart. Our
   * own changes (the launcher's lift, the face, the bubbles, the panel)
   * never count, or this would feed itself.
   */
  function onCenterMutations(records) {
    if (!mounted || centerMutationTimer || !isCenterLauncher() || isOpen || document.hidden) return;
    for (var i = 0; i < records.length; i++) {
      if (isOurMutation(records[i])) continue;
      var wait = Math.max(CENTER_MUTATION_MS, centerLastPassAt + CENTER_PASS_GAP_MS - Date.now());
      centerMutationTimer = setTimeout(function () {
        centerMutationTimer = null;
        if (isCenterLauncher()) placeCentered();
      }, wait);
      return;
    }
  }

  function isOurMutation(m) {
    if (isOurs(m.target)) return true;
    if (m.type !== 'childList') return false;
    var nodes = Array.prototype.slice.call(m.addedNodes).concat(Array.prototype.slice.call(m.removedNodes));
    if (!nodes.length) return false;
    return nodes.every(function (n) {
      return n === trigger || n === nudge || n === continuePill || n === overlay
        || (n.nodeType === 1 && n.classList.contains('quynt-inline'));
    });
  }

  function onCenterSettled(e) {
    if (!mounted || !isCenterLauncher() || isOpen || isOurs(e.target)) return;
    recheckLauncher(120);
  }

  /** A scroll inside the store's own scroller (the page's own scroll has its listener in mountWidget). */
  function onCenterScroll(e) {
    var t = e.target;
    if (!mounted || !t || t.nodeType !== 1 || !isCenterLauncher() || isOpen || isOurs(t)) return;
    if (t.scrollHeight <= t.clientHeight + 1) return;   // a carousel, sideways
    recheckLauncher(250);
  }

  function onCenterFocusIn(e) {
    if (!mounted || !isCenterLauncher() || isOpen) return;
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!t || t.nodeType !== 1) return;
    // The launcher (or its bubble), transparent at the end of the page:
    // shown while it has focus.
    if (isOurs(t)) { if (trigger.dataset.quyntYield === 'end') placeCentered(); return; }
    // A fingertip in the store's text field: its keyboard is coming up over
    // the bottom of the screen. Step aside at once, and after a moment only
    // while the keyboard is really up (hostTyping) -- a field focused by a
    // script, or autofocused, brings up no keyboard.
    if (isTextEntry(t) && coarsePointer() && Date.now() - centerTouchAt < CENTER_TOUCH_FOCUS_MS) {
      centerTypingUntil = Date.now() + CENTER_KEYBOARD_GRACE_MS;
      clearTimeout(centerTypingTimer);
      centerTypingTimer = setTimeout(function () {
        centerTypingTimer = null;
        if (isCenterLauncher()) placeCentered();
      }, CENTER_KEYBOARD_GRACE_MS + 50);
      placeCentered();
      return;
    }
    keepFocusVisible(t);
  }

  function onCenterFocusOut(e) {
    if (!mounted || !isCenterLauncher()) return;
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    if (centerFocusEl && t === centerFocusEl) {
      // Back before focus lands on the next control -- the launcher itself,
      // when the store control was the last on the page.
      centerFocusEl = null;
      placeCentered();
      return;
    }
    // Focus left the launcher (or its bubble) at the end of the page: over
    // the store's link again, transparent again.
    if (centerEndHeld && isOurs(t)) { recheckLauncher(100); return; }
    // A pause, so moving between two fields does not bring it back between them.
    if (t && t.nodeType === 1 && !isOurs(t) && isTextEntry(t) && coarsePointer()) recheckLauncher(300);
  }

  function boxesMeet(a, b, pad) {
    return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
  }

  /**
   * WCAG 2.4.11 (Focus Not Obscured): a keyboard user tabbing down the page
   * has each control scrolled into view at the bottom edge -- behind the
   * centred launcher, where a small centred link ("Size guide") can be
   * entirely hidden. Scroll it clear; at the end of the page, where nothing
   * scrolls, the launcher goes transparent until focus moves on. Touch taps
   * are not :focus-visible, so this never scrolls under a finger.
   */
  function keepFocusVisible(el) {
    var visible = false;
    try { visible = el.matches(':focus-visible'); } catch (e) { return; }
    if (!visible || trigger.classList.contains('quynt-trigger--offpage')
        || (trigger.classList.contains('quynt-yield') && !trigger.classList.contains('quynt-yield--soft'))) return;
    var tr = trigger.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    if (!boxesMeet(r, tr, 8)) return;
    var by = Math.ceil(r.bottom - (tr.top - 8));
    if (by > 0) {
      try { window.scrollBy({ top: by, left: 0, behavior: 'instant' }); }
      catch (e) { window.scrollBy(0, by); }
      r = el.getBoundingClientRect();
    }
    if (!boxesMeet(r, tr, 8)) return;
    centerFocusEl = el;
    placeCentered();
  }

  /* ---------------------------------------------------------------
   * 9. EVENT LISTENERS
   * --------------------------------------------------------------- */

  // Open trigger
  trigger.addEventListener('click', openOverlay);

  // An auto-opened chat becomes modal once the shopper actually uses it: a
  // tap or click inside it, typing, or Enter. Not any key press -- auto-open
  // puts focus in the input, so a keyboard user's Tab (or Shift, Escape) on
  // the way to a cookie-consent prompt would lift the chat over that prompt.
  // Not the X either: it sits inside the panel, and pressing it (a click or
  // Enter) ran this first -- the "no" closeOverlay() keeps was logged as a
  // widget_open, "Opened the chat" in the merchant's timeline (review).
  function markPrompted(e) {
    if (!overlay.classList.contains('quynt-overlay--unprompted')) return;
    if (e && e.target && closeBtn.contains(e.target)) return;
    overlay.classList.remove('quynt-overlay--unprompted');
    // They took up the chat that opened by itself: now it is their open.
    updateVisit(function (v) { v.engaged = true; });
    logEvent('widget_open', { metadata: { trigger: 'auto_open' } });
  }
  ['pointerdown', 'click', 'input'].forEach(function (type) {
    container.addEventListener(type, markPrompted, true);
  });
  container.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') markPrompted(e);
  }, true);

  // Small, deliberate public hook -- lets a merchant-placed button
  // elsewhere on the page (e.g. the "Connect with our AI Agent" snippet
  // hollou-admin generates) open the overlay without depending on this
  // widget's internal DOM structure or class names.
  window.HollouWidget = window.HollouWidget || {};
  window.HollouWidget.open = function () {
    if (mounted) cancelHashJump();   // an <a href="#"> that opens the chat must not also jump (see cancelHashJump)
    openOverlay();
  };

  // Close button
  closeBtn.addEventListener('click', closeOverlay);

  // Float / Dock (section 8c): the shopper's choice, for later pages too.
  // Focus stays on the toggle -- explicitly: WebKit does not focus a
  // <button> on click (Chromium does), so without this,
  // applyPanelMode's own "focus was outside the panel" check (written for
  // a resize while the shopper was reading the page, not for a click on
  // our own toggle) sees no focus in the panel and pulls it into the
  // container, and WebKit's shaky support for focus()'s preventScroll
  // then scrolls the page a few pixels (DL-13, WebKit only).
  dockBtn.addEventListener('click', function () {
    try { dockBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    if (panelDocked) {
      safeSet('local', DOCK_FLOAT_KEY, '1');
      floatPanel('shopper');
    } else {
      safeRemove('local', DOCK_FLOAT_KEY);
      if (!dockOpenPanel()) announce('This page cannot make room for the chat, so it stays over the page.');
    }
    updateDockToggle();
    updateLauncherPopup();
  });

  // Cart button — open/close cart drawer
  cartBtn.addEventListener('click', function () {
    if (isCartOpen) {
      closeCartDrawer();
    } else {
      openCartDrawer();
    }
  });

  // Cart drawer close button
  cartCloseBtn.addEventListener('click', closeCartDrawer);

  // Checkout button (with double-click guard). Every item here was
  // already added to the merchant's REAL storefront cart at the moment it
  // was added (loadCart() only ever keeps items with a cart_platform +
  // cart_key, which only get in via a successful shopifyCartAdd()/
  // wooCommerceCartAdd() call) -- so checkout is just sending the shopper
  // to the storefront's own real cart page, not a simulated summary.
  // WooCommerce's cart page is wherever the store's own page says it is (its
  // slug is translated on install -- see wooCommerceCartPageUrl); Shopify's
  // '/cart' is fixed.
  var isCheckingOut = false;
  cartCheckoutBtn.addEventListener('click', function () {
    if (isCheckingOut) return;
    var cart = loadCart();
    if (cart.length === 0) return;
    isCheckingOut = true;

    // Final funnel stage — without this, Sessions -> Engaged -> Cart -> Checkout
    // has no data for its last step in either the merchant console or the
    // platform rollup. Counts only; no cart contents are sent.
    // item_count is units (a line of 3 counts 3), store lines included --
    // the drawer is the store's cart. Sent with keepalive: the page is
    // navigating away, and a plain fetch can be cancelled with it (D-159).
    var units = 0;
    cart.forEach(function (it) { units += it.qty; });
    logEvent('checkout_redirect', {
      metadata: { item_count: units }
    }, { keepalive: true });
    leavingForCheckout = true;   // the cart page, not the chat, next (F)

    // Where the button said it goes (the drawer's last render).
    var exits = shownExits || cartExits(cart);
    if (exits.shopifyCheckout) {
      shopifyCheckout();
    } else {
      window.location.href = exits.checkout;
    }
  });

  // "View full cart": the store's own cart page. A plain link (its href set
  // by renderCartLines), so it opens where the shopper asks it to -- in a
  // new tab too, and then this tab stays where it is, chat and all.
  cartViewLink.addEventListener('click', function (e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    leavingForCheckout = true;   // the cart page, not the chat, next (F)
  });

  // Back from checkout or the cart page to this page as it was left, from
  // the back/forward cache (Safari keeps pages there readily): the shopper
  // is not on the way out any more. Proceed to Checkout did nothing until
  // a reload, and the chat was not kept open on the next page. The hidden
  // checkout form goes too.
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    isCheckingOut = false;
    leavingForCheckout = false;
    var left = document.querySelectorAll('form[data-hollou-checkout]');
    for (var i = 0; i < left.length; i++) left[i].parentNode.removeChild(left[i]);
  });

  // Click outside container to close
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay && !panelDocked && backdropCloseAllowed(e)) {
      closeOverlay();
    }
  });

  window.addEventListener('popstate', function () {
    if (dockScrollAfterBack) {
      var at = dockScrollAfterBack;
      dockScrollAfterBack = null;
      dockScrollTo(at.x, at.y);
      requestAnimationFrame(function () { dockScrollTo(at.x, at.y); });
    }
    if (isOpen && pushedHistory) closeOverlay(true);
  });

  /** The open panel's controls in Tab order, as far as the trap goes. */
  function panelFocusables() {
    return Array.prototype.filter.call(
      container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      function (el) {
        // Not the closed drawer's controls (D-038/D-039): inert or hidden
        // ones can't take focus, and counting them as the last stop let
        // Tab walk out of the chat.
        if (el.closest('[inert]')) return false;
        if (el === document.activeElement) return true;
        return el.offsetParent !== null && getComputedStyle(el).visibility === 'visible';
      }
    );
  }

  // Keep keyboard focus inside the open chat while it is a modal dialog --
  // not the compact card beside a product page, nor the docked column,
  // which Tab leaves for the page and comes back to in the page's order
  // (isModelessPanel).
  overlay.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab' || !isOpen || isModelessPanel()) return;
    var focusables = panelFocusables();
    if (!focusables.length) return;
    var first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // Another tab changed the cart: show the same cart here.
  window.addEventListener('storage', function (e) {
    if (e.key === CART_STORAGE_KEY) {
      updateCartBadge();
      renderCartItems();
    }
  });

  /**
   * A Tab, and wherever the browser put focus after it:
   *   - the modal panel: back inside it if this Tab took it out. Safari's
   *     default Tab visits form fields only, so the trap above never saw
   *     its first or last control and Tab walked out to the page behind
   *     (PR #53 follow-up). Only a Tab that started in the panel (or on
   *     <body>): one in a store's own dialog stacked above the panel (a
   *     consent or newsletter popup at the top z-index) is that dialog's,
   *     and was pulled into the panel (review of the PR #53 follow-ups).
   *     Not the unprompted auto-open, which takes no focus and must not
   *     pull Tab in (D-026).
   *   - the compact card: it looks at its place again (checkCardPlace) --
   *     a page control this Tab reached under the card is scrolled clear
   *     of it, or the card steps aside (focusUnderCard). Stepped aside for
   *     focus, the card is in the Tab order again for this one Tab, still
   *     unseen (.quynt-overlay--peek): the Tab can come back into it, and
   *     it shows the moment focus is there.
   */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab' || !isOpen) return;
    var back = e.shiftKey;
    var from = document.activeElement;
    var fromPanel = !from || from === document.body || from === document.documentElement || overlay.contains(from);
    if (isModelessPanel() && asideForFocus && !asideForLayer) {
      overlay.classList.add('quynt-overlay--peek');
      setInert(container, false);
    }
    setTimeout(function () {
      if (!isOpen) return;
      if (isModelessPanel()) { checkCardPlace(); return; }
      if (!fromPanel || overlay.classList.contains('quynt-overlay--unprompted') || overlay.contains(document.activeElement)) return;
      var focusables = panelFocusables();
      if (focusables.length) {
        try { focusables[back ? focusables.length - 1 : 0].focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
    }, 0);
  }, true);

  /**
   * Esc belongs to the store, not the compact card, when the store's own
   * dialog has focus, when the store handled it already, or while the card
   * has stepped aside for the store's layer. And the first Esc on a control
   * that may have a use for it: an expanded one (aria-expanded="true": an
   * open menu, a combobox's list, Dawn's accordion, which its own Esc
   * closes), or a search field with text (Chromium clears it). Still the
   * same at the next Esc, it had none, and that Esc closes the card -- on
   * an accordion the store does not close, the card stayed open on every
   * Esc (review of the PR #53 follow-ups).
   */
  var escapeLeftFor = null;   // { el, value }: the control the last Esc was left to, as it was
  function storeHasEscape(e) {
    var a = document.activeElement;
    var left = escapeLeftFor;
    escapeLeftFor = null;
    if (e.defaultPrevented || asideForLayer) return true;
    if (!a || !a.closest) return false;
    if (a.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
    var itsOwn = a.getAttribute('aria-expanded') === 'true' || (a.tagName === 'INPUT' && a.type === 'search' && !!a.value);
    if (itsOwn && !(left && left.el === a && left.value === a.value)) { escapeLeftFor = { el: a, value: a.value }; return true; }
    return false;
  }

  // Escape key to close overlay or cart drawer. On the store's page beside
  // the compact card too: the card closes, and focus stays on the page.
  // Docked, the page is in use beside the chat, and an Escape there belongs
  // to the store (its drawer, its modal) even when the store has no use for
  // it: only one from inside the panel closes it (section 6.7).
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (isOpen && panelDocked && !overlay.contains(document.activeElement)) return;
      if (isOpen && isModelessPanel() && !overlay.contains(document.activeElement) && storeHasEscape(e)) return;
      if (isCartOpen) {
        closeCartDrawer();
      } else if (isOpen) {
        closeOverlay();
      }
    }
  });

  // Send on button click
  sendBtn.addEventListener('click', function () {
    sendMessage(inputField.value);
  });

  // The Send face looks toward what the shopper is typing.
  inputField.addEventListener('input', sendFaceTyping);

  // Send on Enter key
  inputField.addEventListener('keydown', function (e) {
    // An Enter that confirms an IME candidate (Hindi, Tamil, Japanese,
    // Chinese keyboards; keyCode 229 on older Safari) belongs to the
    // keyboard, not to us -- sending there ships a half-composed word.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(inputField.value);
    }
  });

  // Stop clicks inside the container from closing the overlay
  container.addEventListener('click', function (e) {
    e.stopPropagation();
  });

  // The mobile keyboard showing/hiding resizes the visual viewport out
  // from under whatever scroll position we last set (our own scrollToBottom
  // calls run on the frame right after a DOM change, before iOS finishes
  // animating the keyboard in) -- so re-settle on the latest content once
  // the resize itself is done, as a catch-all behind the per-append
  // scrollToBottom() calls above.
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      if (isOpen) scrollToBottom();
    });
  }

  /* ---------------------------------------------------------------
   * 10. INITIALIZATION
   * --------------------------------------------------------------- */

  /**
   * Public API, so the merchant can open the assistant from their OWN markup.
   *
   * [data-hollou-ask] covers the case where we render the entry point; this
   * covers the case where they already have one. A nav item, a "Talk to an
   * expert" link, a button beside Add to Cart -- anything they have styled to
   * match their site and do not want replaced by ours.
   *
   *   HOLLOU.open()                  open the panel
   *   HOLLOU.ask('do you ship?')     open it and send that question
   *
   * Both go through openOverlay(), which cancels this page view's pending
   * nudge/auto-open timers: someone who deliberately clicked "ask us" does
   * not also need the nudge popping up behind them.
   */
  window.HOLLOU = window.HOLLOU || {
    // Both do nothing until the widget has mounted, and nothing at all for
    // a merchant whose widget does not mount (D-034).
    // HOLLOU.open({ question }) opens it and sends the question, the
    // same as a [data-hollou-open="..."] button.
    open: function (opts) {
      if (!mounted) return;
      cancelHashJump();
      var q = opts && typeof opts === 'object' ? opts.question : null;
      openFromEntry(q, 'api', callerControl());
    },
    ask: function (question) {
      if (!mounted) return;
      logEvent('api_ask', { metadata: { question: String(question || '').slice(0, 120) } });
      askQuestion(question);
    }
  };

  /**
   * Mounts the actual widget DOM (trigger, nudge, overlay, inline entry
   * points) and wires up page-level hooks. Split out from init() so it can
   * be gated behind the widget-config fetch below -- a deactivated
   * merchant must never have ANY of this appear, not even briefly, so
   * mounting can no longer happen unconditionally before that fetch
   * resolves.
   */
  var mounted = false;
  function mountWidget() {
    if (mounted) return;
    mounted = true;
    injectStyles();
    mountInlineEntryPoints();
    bindOpenEntries();
    document.body.appendChild(trigger);
    document.body.appendChild(nudge);
    document.body.appendChild(continuePill);
    document.body.appendChild(overlay);
    watchRouteChanges();
    // Storefront chat/WhatsApp buttons usually inject after load; others
    // come and go with the shopper (see avoidLauncherCollision). One check
    // per burst of events, never one per event.
    [1500, 4000, 9000].forEach(function (ms) { setTimeout(avoidLauncherCollision, ms); });
    window.addEventListener('resize', function () { recheckLauncher(250); if (isOpen) showPlaceholder(); });
    window.addEventListener('scroll', function () { recheckLauncher(250); }, { passive: true });
    // WCAG 2.4.11: the store's focused control is never under us (keepFocusClear).
    document.addEventListener('focusin', keepFocusClear, true);
    document.addEventListener('focusout', focusLeft, true);
    document.addEventListener('pointerdown', notePointer, true);
    document.addEventListener('touchstart', notePointer, { capture: true, passive: true });
    document.addEventListener('mousedown', notePointer, true);
    // On a store page wider than the phone, the launcher (or the open chat)
    // follows the screen the shopper sees as it pans, frame by frame; the
    // collision check above still runs once the scrolling stops.
    if (window.visualViewport) {
      var screenFrame = 0;
      var followScreen = function () {
        if (screenFrame || (!floatingInset && !visualInset())) return;
        var follow = function () { screenFrame = 0; placeFloating(); };
        screenFrame = window.requestAnimationFrame ? window.requestAnimationFrame(follow) : setTimeout(follow, 16);
      };
      window.visualViewport.addEventListener('resize', followScreen);
      window.visualViewport.addEventListener('scroll', followScreen);
    }
    // Later than the rest: a dismissed banner usually animates out first.
    // (A click on the centred launcher's own bubbles changes nothing of the
    // store's.)
    document.addEventListener('click', function (e) {
      if (isCenterLauncher() && isOurs(e.target)) return;
      recheckLauncher(800);
    }, true);
    // Initialize cart badge from persisted state
    updateCartBadge();
    syncWooCommerceCart();
    syncShopifyCart();
    // The cart can change while this page isn't looking.
    //
    // Back from /cart/ (where the shopper removed something) restores this
    // page from the back/forward cache as it was, with no mount: show what
    // is saved now, and read the store's cart again. The same when another
    // tab clears the site's storage (a `storage` event with no key): the
    // saved cart is gone, the store's is not.
    function cartChangedElsewhere() {
      showSavedCart();
      syncWooCommerceCart(false, true);
      syncShopifyCart();
    }
    // The widget in another tab of the store saved the cart: it saves only
    // what the store answered it, or a change it is sending the store and
    // will take the store's answer to. So this tab shows what was saved,
    // and does NOT read the store: a read here is not ordered after that
    // tab's writes still on their way, and it saved the store's count from
    // before them back over theirs -- which made the other tab read, and
    // save, and this one read again, for as long as a write was out (a
    // drawer counting 1>2>3>1>3>2>3>4 for three "+" taps, a removed line
    // listed again, two tabs reading ~3 times a second while a write hung).
    //
    // A read of this tab's own that is still out began before that save,
    // and may hold the store's cart from before the write the save was
    // for: its answer is dropped, not saved over the newer one, and not
    // read again either -- the other tab saves the store's answer to its
    // write (see syncWooCommerceCart).
    function showSavedCart() {
      cartChanged();
      updateCartBadge();
      renderCartItems();
    }
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) cartChangedElsewhere();   // a fresh load mounts, and reads, anyway
    });
    window.addEventListener('storage', function (e) {
      if (e.key === null) {
        cartChangedElsewhere();                    // storage cleared
      } else if (e.key === CART_STORAGE_KEY) {
        cartSavedElsewhere++;
        showSavedCart();
      }
    });
    // The theme's own AJAX Add to Cart, and its mini-cart's remove, change
    // the store's cart on this page with no reload; WooCommerce announces
    // both on document.body (jQuery events, as its own cart-fragments
    // listens for them). The widget's own writes don't fire these. Not
    // forced: the add's response has set WooCommerce's cart cookie by then
    // (see wooCommerceCartInUse), and a store that isn't WooCommerce --
    // a theme with an event of the same name -- has none, so it is never
    // asked for a Store API it doesn't have.
    //
    // One read for the change, however many events announce it: with the
    // block theme's legacy-events bridge loaded, a classic add fires jQuery's
    // added_to_cart and then the translated wc-blocks_added_to_cart, in the
    // same task -- two reads of the store for one change.
    var storeEventRead = null;
    function onStoreCartEvent() {
      if (storeEventRead) return;
      storeEventRead = setTimeout(function () {
        storeEventRead = null;
        syncWooCommerceCart(false, true);
      }, 0);
    }
    try {
      var $body = typeof window.jQuery === 'function' ? window.jQuery(document.body) : null;
      if ($body && typeof $body.on === 'function') {
        $body.on('added_to_cart removed_from_cart', onStoreCartEvent);
      }
    } catch (_) { /* no jQuery, or not WooCommerce's */ }
    // A block theme's Product button and Mini-Cart announce their changes
    // with native events on <body> only: WooCommerce translates jQuery's
    // events into these, never the other way (legacy-events.ts). The widget
    // heard neither, and its header count, total and card steppers kept the
    // old cart until the drawer opened. Its own dispatch of the same events
    // (refreshStorefrontCart) is not a change it needs to read.
    function onBlockCartEvent() {
      if (!ownStoreEvent) onStoreCartEvent();
    }
    document.body.addEventListener('wc-blocks_added_to_cart', onBlockCartEvent);
    document.body.addEventListener('wc-blocks_removed_from_cart', onBlockCartEvent);
    // A Shopify theme on the standard storefront events (Dawn, Horizon)
    // announces its own Add to Cart and cart changes: the store's cart is
    // read once the change has settled (its promise), whichever way it went.
    document.addEventListener('shopify:cart:lines-update', function (e) {
      if (ownShopifyEvent) return;
      var read = function () { syncShopifyCart(true); };
      var settled = e && e.promise;
      if (settled && typeof settled.then === 'function') settled.then(read, read);
      else setTimeout(read, 0);
    });

    // The store's own cart icon (.cart-badge) is left alone: clicks on it
    // used to be taken over to open the chat's cart drawer instead of the
    // store's cart (D-035).
  }

  /**
   * The merchant's settings from /api/widget-config, applied to a mounted
   * widget: name, display keys, persona, privacy line.
   */
  function applyServerConfig(data) {
    appliedConfigSig = configSignature(data);
    if (data.merchant_name && !merchantName) {
      merchantName = data.merchant_name;
      merchantEl.textContent = merchantName;
    }
    applyConfig(data);
    // After applyConfig, never before: the persona reads CONFIG.assistant_*,
    // which does not exist until the config response has been merged in.
    renderPersona();
    var pv = overlay.querySelector('#quynt-privacy');
    if (pv && CONFIG.privacy_url) {
      // Disclose that chat is AI-assisted and link to the merchant's own policy.
      pv.innerHTML = 'AI-assisted chat \u00b7 <a href="' + escapeHtml(safeUrl(CONFIG.privacy_url)) +
        '" target="_blank" rel="noopener noreferrer">Privacy</a>';
    }
  }

  /*
   * A fresh config over the one already on the page (D-033 and the browser's
   * HTTP cache). The page mounts from whatever answer comes first: this
   * browser's saved copy after CONFIG_WAIT_MS, or the browser's cached
   * answer, which it may reuse for up to ~11 minutes after a change
   * (stale-while-revalidate). A returning shopper then saw the old launcher
   * until the next page load. A newer config is applied on the same page:
   * nothing happens when it is the same (no re-render, no flicker); with the
   * chat open it waits for the close, so an open conversation never jumps
   * between layouts.
   */
  var appliedConfigSig = null;
  var pendingConfig = null;
  function configSignature(data) {
    if (!data || typeof data !== 'object') return '';
    var keys = Object.keys(data).filter(function (k) { return k !== 'config_served_at'; }).sort();
    try {
      return JSON.stringify(keys.map(function (k) { return [k, data[k]]; }));
    } catch (_) { return String(Math.random()); }
  }
  function applyFreshConfig(data) {
    if (!mounted || !data) return false;
    if (configSignature(data) === appliedConfigSig) { pendingConfig = null; return false; }
    if (isOpen) { pendingConfig = data; return false; }
    pendingConfig = null;
    var was = { nudge: CONFIG.proactive_enabled && CONFIG.show_nudge, auto: CONFIG.auto_open_enabled };
    applyServerConfig(data);
    // The invitations were scheduled from the older config.
    var nudgeOn = CONFIG.proactive_enabled && CONFIG.show_nudge;
    if (!nudgeOn) {
      clearTimeout(nudgeTimer);
      if (!nudge.hidden) hideNudge();
    } else if (!was.nudge && !nudgeOnPage && !nudgeDismissed) {
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(function () { requestNudge('timer'); }, CONFIG.proactive_delay_ms);
    }
    if (was.auto && CONFIG.auto_open_enabled !== true) clearTimeout(autoOpenTimer);
    return true;
  }
  /** On close: the config that arrived while the chat was open. */
  function applyPendingConfig() {
    if (!pendingConfig) return;
    var data = pendingConfig;
    pendingConfig = null;
    applyFreshConfig(data);
  }

  /** Take the widget off the page again (the merchant was switched off). */
  function unmountWidget() {
    releaseReservation();
    if (!mounted) return;
    if (isOpen) closeOverlay();
    clearTimeout(nudgeTimer);
    clearTimeout(autoOpenTimer);
    stopNudgeQuestions();             // the peek rotation's own timer chain
    if (peekWatch) { peekWatch.disconnect(); peekWatch = null; }
    // The centre's observer and any look still to come (section 8c); its
    // listeners stay, but do nothing while unmounted.
    leaveCenter();
    faceRest();                      // the face's idle life: its timers and listeners
    nudgeHeld = continueHeld = false;
    releaseBubble(0);
    releaseBubble(1);
    [trigger, nudge, continuePill, overlay, frameProbe].forEach(function (el) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    var inline = document.querySelectorAll('.quynt-inline');
    for (var i = 0; i < inline.length; i++) inline[i].parentNode.removeChild(inline[i]);
    mounted = false;
  }

  function readCachedConfig() {
    try {
      var raw = safeGet('local', STORAGE_CONFIG_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return (data && typeof data === 'object' && data.active !== false) ? data : null;
    } catch (e) { return null; }
  }

  // How long the launcher waits for a fresh config before using the one
  // this browser saw last (D-033), and how often a failing config call is
  // tried (D-032).
  var CONFIG_WAIT_MS = 3000;
  var CONFIG_ATTEMPT_MS = 10000;
  var CONFIG_BACKOFF_MS = [1000, 3000];
  // The server's max-age for widget-config (widget_config.CACHE_CONTROL),
  // plus a little slack. An answer older than this came out of the browser's
  // (or a proxy's) cache after it went stale.
  var CONFIG_FRESH_S = 65;
  // Per tab: a re-fetch that bypassed the cache still came back "old" (the
  // shopper's clock is ahead, or a proxy ignores no-cache). Not tried again.
  var CONFIG_RECHECK_OFF_KEY = 'quynt_cfg_recheck_off';

  /** Seconds since the server made this answer; 0 when it doesn't say. */
  function configAge(data) {
    var t = data && +data.config_served_at;
    return t > 0 ? Date.now() / 1000 - t : 0;
  }

  /** GET /api/widget-config, with a time limit per try and a backoff between tries.
   *  bypassCache: past the browser's HTTP cache and any proxy's (and the
   *  answer replaces the cached one). */
  /*
   * The store moved to another server: follow it, once per page, and
   * remember it for this browser so the next page goes straight there. Only
   * an https address with no path is followed.
   */
  var MOVE_KEY = 'quynt_moved:' + MERCHANT_KEY;
  var movedFollowed = false;
  function movedTarget(v) {
    if (typeof v !== 'string') return '';
    var m = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/.exec(v);
    return m ? v.replace(/\/+$/, '') : '';
  }
  try {
    var savedMove = JSON.parse(localStorage.getItem(MOVE_KEY) || 'null');
    if (savedMove && savedMove.from === API_BASE && movedTarget(savedMove.to)) {
      API_BASE = movedTarget(savedMove.to);
      movedFollowed = true;
    }
  } catch (e) { /* storage blocked: follow it from widget-config instead */ }
  function followMove(data, bypassCache) {
    var to = movedTarget(data && data.moved_to);
    if (!to || movedFollowed || to === API_BASE) return null;
    try { localStorage.setItem(MOVE_KEY, JSON.stringify({ from: API_BASE, to: to })); } catch (e) { /* ok */ }
    API_BASE = to;
    movedFollowed = true;
    return fetchWidgetConfig(0, bypassCache);
  }

  function fetchWidgetConfig(attempt, bypassCache) {
    attempt = attempt || 0;
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, CONFIG_ATTEMPT_MS);
    var opts = { signal: ctl ? ctl.signal : undefined };
    if (bypassCache) opts.cache = 'reload';
    return fetch(API_BASE + '/api/widget-config?api_key=' + encodeURIComponent(MERCHANT_KEY), opts)
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) throw new Error('widget-config ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('widget-config: unexpected answer');
        }
        return followMove(data, bypassCache) || data;
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (attempt >= CONFIG_BACKOFF_MS.length) throw err;
        return new Promise(function (resolve) { setTimeout(resolve, CONFIG_BACKOFF_MS[attempt]); })
          .then(function () { return fetchWidgetConfig(attempt + 1, bypassCache); });
      });
  }

  function init() {
    // Widget-config doubles as the "is this merchant live" check (see
    // widget_config.py's docstring): `active: false` -- deactivated, or a
    // key the box doesn't know -- means the widget does not mount AT ALL.
    //
    // It no longer fails open (D-032). When the config cannot be had --
    // the box is down, the call errors three times -- a launcher on
    // built-in retail defaults only led to a chat whose every message
    // failed. Now the widget mounts from the config this browser saw last,
    // or not at all: when the assistant is unavailable it steps aside.
    //
    // Nor does the launcher wait on a slow config call (D-033): after 3 s
    // a browser that has a saved config mounts from it, and the fresh one
    // is applied when it lands. The nudge and auto-open wait for the fresh
    // config either way, so a merchant who switched them off never sees
    // them from a stale copy.
    var cached = readCachedConfig();
    var waitTimer = setTimeout(function () {
      if (!mounted && cached) {
        mountWidget();
        applyServerConfig(cached);
        resumeKeptOpen();
      }
    }, CONFIG_WAIT_MS);

    fetchWidgetConfig()
      .then(function (data) {
        clearTimeout(waitTimer);
        if (data.active === false) {
          safeRemove('local', STORAGE_CONFIG_KEY);
          unmountWidget();   // shown from a saved copy, but the merchant is off now
          return;
        }
        safeSet('local', STORAGE_CONFIG_KEY, JSON.stringify(data));
        if (mounted) {
          // Shown from the saved copy: this answer only when it differs.
          applyFreshConfig(data);
        } else {
          mountWidget();
          applyServerConfig(data);
        }
        // Scheduled only after a fresh config lands, so a merchant who
        // turned the nudge off never sees it flash on a default first.
        scheduleNudge();
        // After the nudge and auto-open are scheduled, so a re-open
        // cancels them for this page like any other open.
        resumeKeptOpen();
        recheckStaleConfig(data);
      })
      .catch(function (err) {
        clearTimeout(waitTimer);
        if (mounted) return;          // already showing the saved config
        if (cached) {
          mountWidget();
          applyServerConfig(cached);
          resumeKeptOpen();
          return;
        }
        releaseReservation();         // no widget: the page gets its width back
        console.warn('[chat widget] Chat settings could not be loaded, so the assistant is not shown.', err);
      });
  }

  /*
   * The browser answered from its HTTP cache after the answer went stale
   * (stale-while-revalidate): it fetches the new one in the background, but
   * only for the NEXT page. So a returning shopper's first page after a
   * settings change showed the old launcher. Ask once more past the cache
   * and apply the answer here if it differs (applyFreshConfig). Only for an
   * answer older than max-age: a fresh one costs no second request.
   */
  function recheckStaleConfig(data) {
    if (configAge(data) <= CONFIG_FRESH_S || safeGet('session', CONFIG_RECHECK_OFF_KEY)) return;
    fetchWidgetConfig(0, true)
      .then(function (fresh) {
        if (fresh.active === false) {
          safeRemove('local', STORAGE_CONFIG_KEY);
          unmountWidget();
          return;
        }
        if (configAge(fresh) > CONFIG_FRESH_S) safeSet('session', CONFIG_RECHECK_OFF_KEY, '1');
        safeSet('local', STORAGE_CONFIG_KEY, JSON.stringify(fresh));
        applyFreshConfig(fresh);
      })
      .catch(function () { /* the config on the page stays */ });
  }

  /*
   * Start after the host page has loaded (D-140). A merchant's plain
   * <script> tag runs this file while the store is still loading; the
   * config call, the styles and the panel's DOM then competed with the
   * store's own first paint. So the widget waits for the page's `load`
   * event -- or at most BOOT_WAIT_MS after DOMContentLoaded, so a page with
   * one hung image still gets its assistant. The control plane's async
   * loader injects this file after `load`, which lands straight in init().
   */
  var BOOT_WAIT_MS = 3000;
  var booted = false;
  function boot() {
    if (booted) return;
    booted = true;
    init();
  }
  if (document.readyState === 'complete') {
    boot();
  } else {
    window.addEventListener('load', boot);
    var armBootTimer = function () { setTimeout(boot, BOOT_WAIT_MS); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', armBootTimer);
    else armBootTimer();
  }

})();
