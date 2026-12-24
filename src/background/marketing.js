// Marketing tools that run in Mira's own tab: a website SEO and landing page
// audit, a tracking check (pixels, tags, consent, UTMs), and competitor ad
// research in the public ad libraries. Plus two tools that show rich cards in
// the side panel: a cross-channel report and social media post drafts.
//
// The page functions below run inside the web page via executeScript, so each
// must be fully self-contained.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const URL_PROP = {
  type: "string",
  description: "Page to open in your tab first, e.g. https://example.com. Empty string to use the page already open in your tab.",
};

export const MARKETING_TOOLS = [
  {
    name: "audit_page",
    description:
      "Audit a web page for SEO and conversion in your own tab. Returns facts measured on the page: title and meta description (with lengths), " +
      "canonical, robots and indexing, Open Graph tags, heading outline, word count, images missing alt text, links, structured data types, " +
      "forms and their field counts, calls to action above the fold, contact links, trust signals, speed (load time, largest contentful paint, " +
      "layout shift, page weight), mobile viewport and robots.txt and sitemap. Use it for any website, landing page or SEO audit, then also look " +
      "at a screenshot to judge the offer, design and clarity.",
    input_schema: { type: "object", properties: { url: URL_PROP }, required: ["url"], additionalProperties: false },
    strict: true,
  },
  {
    name: "check_tracking",
    description:
      "Check a page's marketing tracking in your own tab: which pixels and tags are installed and whether they actually fired (Meta Pixel, " +
      "Google Analytics 4, Google Ads, Google Tag Manager, TikTok, LinkedIn Insight, Pinterest, Snap, X, Microsoft Ads, Clarity, Hotjar, HubSpot, " +
      "Klaviyo, Segment), their IDs, dataLayer events, the cookie consent tool, and UTM parameters: on the page's links, and whether UTMs in the " +
      "url you give survive redirects. Check the key pages: home, a landing or product/service page, and the thank-you page if known.",
    input_schema: { type: "object", properties: { url: URL_PROP }, required: ["url"], additionalProperties: false },
    strict: true,
  },
  {
    name: "ad_library",
    description:
      "Open a public ad library in your own tab to research a competitor's (or the user's own) ads, and return the page text. Meta covers " +
      "Facebook and Instagram; google is the Google Ads Transparency Center (search, YouTube, display); also TikTok and LinkedIn. Afterwards, scroll " +
      "and read more, open ads and their landing pages. Ads running for a long time are usually the winners.",
    input_schema: {
      type: "object",
      properties: {
        platform: { type: "string", enum: ["meta", "google", "tiktok", "linkedin"] },
        query: { type: "string", description: "Competitor brand name, or their website domain for google (e.g. example.com)." },
        country: { type: "string", description: "Two-letter country code to filter by (Meta only), e.g. US or IN. Empty string for all countries." },
      },
      required: ["platform", "query", "country"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "publish_report",
    description:
      "Show a marketing report to the user as a formatted card they can copy or download and send on (for example to a client or their boss). " +
      "Use it for weekly or monthly reports across channels after you've read the real numbers in each dashboard. Never invent numbers: leave out " +
      "a channel you couldn't read and say why in its notes. After calling it, reply with only a short summary, not the whole report again.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'e.g. "Weekly marketing report: Acme Dev Studio".' },
        period: { type: "string", description: 'e.g. "Dec 1-7, 2026 vs Nov 24-30".' },
        summary: { type: "string", description: "2 to 4 sentences: how the period went overall, in plain language." },
        channels: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: 'e.g. "Google Ads", "GA4", "Meta Ads", "LinkedIn", "SEO".' },
              metrics: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    value: { type: "string" },
                    change: { type: "string", description: 'Change vs the previous period, e.g. "+12%", or empty if unknown.' },
                  },
                  required: ["name", "value", "change"],
                  additionalProperties: false,
                },
              },
              notes: { type: "string", description: "One or two sentences on what happened and why." },
            },
            required: ["name", "metrics", "notes"],
            additionalProperties: false,
          },
        },
        wins: { type: "array", items: { type: "string" } },
        issues: { type: "array", items: { type: "string" } },
        next_steps: { type: "array", items: { type: "string" } },
      },
      required: ["title", "period", "summary", "channels", "wins", "issues", "next_steps"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "draft_posts",
    description:
      "Show social media post drafts to the user as cards, each with Copy, Post now and Schedule buttons. Write each post natively for its platform " +
      "(hook first, right length, line breaks, a clear call to action) in the business's voice. Keep within limits: X 280 characters, Threads 500, " +
      "LinkedIn 3,000, Instagram and TikTok captions 2,200, Google Business Profile 1,500. After calling it, reply with only a short summary.",
    input_schema: {
      type: "object",
      properties: {
        posts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              platform: { type: "string", enum: ["linkedin", "x", "instagram", "facebook", "tiktok", "threads", "youtube", "google_business"] },
              text: { type: "string", description: "The full post text, ready to publish (without the hashtags)." },
              hashtags: { type: "array", items: { type: "string" }, description: "Without the # sign. Empty for platforms where they don't help." },
              visual: { type: "string", description: "The image, carousel or video to go with it." },
              best_time: { type: "string", description: 'When to post, e.g. "Tue 9:00 AM".' },
            },
            required: ["platform", "text", "hashtags", "visual", "best_time"],
            additionalProperties: false,
          },
        },
      },
      required: ["posts"],
      additionalProperties: false,
    },
    strict: true,
  },
];

export const MARKETING_TOOL_NAMES = new Set(MARKETING_TOOLS.map((t) => t.name));

export const POST_LIMITS = { x: 280, threads: 500, linkedin: 3000, instagram: 2200, tiktok: 2200, facebook: 63206, youtube: 5000, google_business: 1500 };

// ---------- Runs in the page (isolated world) ----------

export async function auditPageScan() {
  const clean = (s, n = 140) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const meta = (sel) => document.querySelector(sel)?.getAttribute("content") || "";
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  const observe = (type, pick) =>
    new Promise((resolve) => {
      let value = 0;
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) value = pick(value, e);
        }).observe({ type, buffered: true });
      } catch {
        // not supported
      }
      setTimeout(() => resolve(value), 400);
    });
  const fetchStatus = async (path) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(new URL(path, location.origin), { signal: controller.signal, redirect: "follow" });
      const text = res.ok ? (await res.text()).slice(0, 5000) : "";
      return { status: res.status, text };
    } catch {
      return { status: 0, text: "" };
    } finally {
      clearTimeout(timer);
    }
  };

  // True if robots.txt tells every crawler ("User-agent: *") to stay off the whole site.
  const blocksEveryone = (text) => {
    let agents = [];
    let inRules = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*/, "").trim();
      const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
      if (!m) continue;
      const key = m[1].toLowerCase();
      if (key === "user-agent") {
        if (inRules) agents = [];
        inRules = false;
        agents.push(m[2].trim());
      } else {
        inRules = true;
        if (key === "disallow" && m[2].trim() === "/" && agents.includes("*")) return true;
      }
    }
    return false;
  };

  const title = document.title;
  const description = meta('meta[name="description"]');
  const bodyText = document.body?.innerText || "";
  const links = [...document.querySelectorAll("a[href]")];
  const internal = links.filter((a) => {
    try {
      return new URL(a.href).hostname === location.hostname;
    } catch {
      return false;
    }
  });
  const images = [...document.images];
  const types = new Set();
  const collect = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(collect);
    if (node["@type"]) [].concat(node["@type"]).forEach((t) => types.add(String(t)));
    if (node["@graph"]) collect(node["@graph"]);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      collect(JSON.parse(s.textContent));
    } catch {
      types.add("(invalid JSON-LD)");
    }
  }
  const forms = [...document.forms].filter(visible).slice(0, 8).map((f) => {
    const fields = [...f.elements].filter((el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !["hidden", "submit", "button"].includes(el.type) && visible(el));
    const submit = f.querySelector('button, input[type="submit"]');
    return { fields: fields.length, required: fields.filter((el) => el.required).length, submit: clean(submit?.innerText || submit?.value, 40) };
  });
  const ctas = [...document.querySelectorAll('a[href], button, input[type="submit"]')]
    .filter((el) => visible(el) && el.getBoundingClientRect().top < innerHeight)
    .map((el) => clean(el.innerText || el.value || el.getAttribute("aria-label"), 40))
    .filter((t) => t.length > 1)
    .slice(0, 12);
  const trust = [
    ...new Set(
      (bodyText.match(/testimonial|review|rated \d|stars?\b|trusted by|case stud(y|ies)|clutch|trustpilot|g2|google reviews|guarantee|certified|award|clients? include|years of experience/gi) || []).map((m) => m.toLowerCase())
    ),
  ].slice(0, 12);

  const nav = performance.getEntriesByType("navigation")[0];
  const resources = performance.getEntriesByType("resource");
  const lcp = await observe("largest-contentful-paint", (_, e) => e.startTime);
  const cls = await observe("layout-shift", (v, e) => (e.hadRecentInput ? v : v + e.value));
  const [robots, sitemap] = await Promise.all([fetchStatus("/robots.txt"), fetchStatus("/sitemap.xml")]);

  return {
    url: location.href,
    https: location.protocol === "https:",
    title: { text: clean(title, 200), length: title.length },
    metaDescription: { text: clean(description, 320), length: description.length },
    canonical: document.querySelector('link[rel="canonical"]')?.href || "",
    robotsMeta: meta('meta[name="robots"]'),
    lang: document.documentElement.lang || "",
    viewport: meta('meta[name="viewport"]'),
    horizontalScroll: document.documentElement.scrollWidth > innerWidth + 5,
    openGraph: { title: !!meta('meta[property="og:title"]'), description: !!meta('meta[property="og:description"]'), image: meta('meta[property="og:image"]') },
    twitterCard: meta('meta[name="twitter:card"]'),
    h1: [...document.querySelectorAll("h1")].map((h) => clean(h.innerText, 120)),
    headings: [...document.querySelectorAll("h1, h2, h3")].slice(0, 40).map((h) => `${h.tagName}: ${clean(h.innerText, 100)}`),
    wordCount: bodyText.split(/\s+/).filter(Boolean).length,
    images: { total: images.length, missingAlt: images.filter((i) => !i.hasAttribute("alt")).length, lazy: images.filter((i) => i.loading === "lazy").length },
    links: {
      total: links.length,
      internal: internal.length,
      external: links.length - internal.length,
      nofollow: links.filter((a) => /nofollow/i.test(a.rel)).length,
      empty: links.filter((a) => /^(#|javascript:)/i.test(a.getAttribute("href") || "")).length,
    },
    structuredData: [...types].slice(0, 20),
    hreflang: document.querySelectorAll('link[rel="alternate"][hreflang]').length,
    forms,
    ctasAboveFold: ctas,
    contact: {
      phoneLinks: document.querySelectorAll('a[href^="tel:"]').length,
      emailLinks: document.querySelectorAll('a[href^="mailto:"]').length,
      whatsapp: document.querySelectorAll('a[href*="wa.me"], a[href*="whatsapp.com"]').length,
      bookingLinks: document.querySelectorAll('a[href*="calendly.com"], a[href*="cal.com"], a[href*="hubspot.com/meetings"], iframe[src*="calendly"]').length,
    },
    trustSignals: trust,
    speed: nav
      ? {
          ttfbMs: Math.round(nav.responseStart),
          domReadyMs: Math.round(nav.domContentLoadedEventEnd),
          loadMs: Math.round(nav.loadEventEnd),
          lcpMs: Math.round(lcp),
          cls: Math.round(cls * 1000) / 1000,
          requests: resources.length + 1,
          measuredWeightKb: Math.round((resources.reduce((sum, r) => sum + (r.transferSize || 0), 0) + (nav.transferSize || 0)) / 1024),
        }
      : null,
    robotsTxt: { status: robots.status, blocksAllForEveryone: blocksEveryone(robots.text), sitemapListed: /^\s*sitemap:/im.test(robots.text) },
    sitemapXml: { status: sitemap.status },
  };
}

// ---------- Runs in the page (main world, to see the page's own scripts) ----------

export function trackingScan() {
  const w = window;
  const resources = performance.getEntriesByType("resource").map((r) => r.name);
  const scripts = [...document.scripts].map((s) => s.src || s.textContent.slice(0, 20000)).join("\n");
  const haystack = `${scripts}\n${resources.join("\n")}`;
  const ids = (re) => [...new Set([...haystack.matchAll(re)].map((m) => m[1]))].slice(0, 8);
  const fired = (re) => resources.some((u) => re.test(u));
  const safe = (fn) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };

  const trackers = [
    { name: "Meta Pixel", present: typeof w.fbq === "function", ids: [...(safe(() => w.fbq.getState().pixels.map((p) => String(p.id))) || []), ...ids(/fbq\(\s*['"]init['"]\s*,\s*['"](\d{6,20})/g)], fired: fired(/facebook\.com\/tr[/?]/) },
    { name: "Google Analytics 4", present: false, ids: ids(/\b(G-[A-Z0-9]{6,12})\b/g), fired: fired(/google-analytics\.com\/(g\/)?collect|analytics\.google\.com\/g\/collect|\/g\/collect\?v=2/) },
    { name: "Google Ads", present: false, ids: ids(/\b(AW-\d{6,12})\b/g), fired: fired(/googleadservices\.com\/pagead|googleads\.g\.doubleclick\.net\/pagead|google\.com\/pagead\/1p-/) },
    { name: "Google Tag Manager", present: !!w.google_tag_manager, ids: ids(/\b(GTM-[A-Z0-9]{4,10})\b/g), fired: fired(/googletagmanager\.com\/gtm\.js/) },
    { name: "TikTok Pixel", present: !!w.ttq, ids: ids(/ttq\.load\(\s*['"]([A-Z0-9]{10,30})/g), fired: fired(/analytics\.tiktok\.com/) },
    { name: "LinkedIn Insight Tag", present: !!w._linkedin_partner_id || typeof w.lintrk === "function", ids: w._linkedin_partner_id ? [String(w._linkedin_partner_id)] : [], fired: fired(/px\.ads\.linkedin\.com|snap\.licdn\.com/) },
    { name: "Pinterest Tag", present: typeof w.pintrk === "function", ids: [], fired: fired(/ct\.pinterest\.com/) },
    { name: "Snap Pixel", present: typeof w.snaptr === "function", ids: [], fired: fired(/tr\.snapchat\.com/) },
    { name: "X (Twitter) Pixel", present: typeof w.twq === "function", ids: [], fired: fired(/static\.ads-twitter\.com|analytics\.twitter\.com|t\.co\/i\/adsct/) },
    { name: "Microsoft Ads (UET)", present: !!w.uetq, ids: [], fired: fired(/bat\.bing\.com/) },
    { name: "Microsoft Clarity", present: typeof w.clarity === "function", ids: [], fired: fired(/clarity\.ms/) },
    { name: "Hotjar", present: typeof w.hj === "function", ids: [], fired: fired(/hotjar\.com/) },
    { name: "HubSpot", present: !!w._hsq, ids: ids(/js\.hs-scripts\.com\/(\d+)\.js/g), fired: fired(/js\.hs-scripts\.com|track\.hubspot\.com/) },
    { name: "Klaviyo", present: !!w.klaviyo || !!w._learnq, ids: [], fired: fired(/klaviyo\.com/) },
    { name: "Segment", present: !!safe(() => w.analytics.initialized), ids: [], fired: fired(/cdn\.segment\.com|api\.segment\.io/) },
  ].map((t) => ({ ...t, ids: [...new Set(t.ids)], present: t.present || t.ids.length > 0 || t.fired }));

  const dataLayer = Array.isArray(w.dataLayer)
    ? [
        ...new Set(
          w.dataLayer
            .map((e) => safe(() => (e && e.event ? `event: ${e.event}` : e && e[0] ? `${e[0]}${e[1] && typeof e[1] === "string" ? `: ${e[1]}` : ""}` : "")))
            .filter(Boolean)
        ),
      ].slice(0, 30)
    : null;

  const consent = [
    w.OneTrust && "OneTrust",
    w.Cookiebot && "Cookiebot",
    w.Didomi && "Didomi",
    w.UC_UI && "Usercentrics",
    document.querySelector('[class*="cky-"], [id*="cookieyes"]') && "CookieYes",
    document.querySelector('[id*="cookie-law"], [class*="cookie-notice"], [id*="cookie-notice"]') && "Cookie banner",
    typeof w.__tcfapi === "function" && "IAB TCF",
  ].filter(Boolean);
  const consentMode = Array.isArray(w.dataLayer) && w.dataLayer.some((e) => safe(() => e[0] === "consent"));

  const utmLinks = [...document.querySelectorAll('a[href*="utm_"]')].map((a) => a.href);
  const utmIssues = utmLinks.filter((href) => safe(() => [...new URL(href).searchParams].some(([k, v]) => k.startsWith("utm_") && (/[A-Z]/.test(v) || /\s/.test(v) || !v))));

  return {
    url: location.href,
    installed: trackers.filter((t) => t.present).map(({ name, ids: found, fired: didFire }) => ({ name, ids: found, firedOnThisPage: didFire })),
    notFound: trackers.filter((t) => !t.present).map((t) => t.name),
    dataLayerEvents: dataLayer,
    consentTools: consent,
    googleConsentMode: consentMode,
    utm: {
      onThisUrl: Object.fromEntries([...new URL(location.href).searchParams].filter(([k]) => k.startsWith("utm_"))),
      linksWithUtm: utmLinks.length,
      inconsistentLinks: utmIssues.slice(0, 5),
    },
  };
}

// ---------- Tool handlers (run in the service worker) ----------

function utmParams(url) {
  try {
    return Object.fromEntries([...new URL(url).searchParams].filter(([k]) => k.startsWith("utm_")));
  } catch {
    return {};
  }
}

// Opens `url` in Mira's own tab (if given) and waits for it to load.
async function openInOwnTab(browser, url, settleMs = 0) {
  const tab = await browser.tabFor();
  if (url) {
    let parsed;
    try {
      parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    } catch {
      throw new Error(`Invalid URL: ${url}`);
    }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("Only http and https pages can be checked.");
    await chrome.tabs.update(tab.id, { url: parsed.href });
    await browser.waitForLoad(tab.id, 30000);
  }
  if (settleMs) await sleep(settleMs);
  const now = await chrome.tabs.get(tab.id);
  if (!/^https?:/.test(now.url || "")) throw new Error("Open a website in your tab first (give a url).");
  return now;
}

async function inPage(tabId, func, world = "ISOLATED") {
  const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, world });
  if (!res || res.result === undefined) throw new Error("The page didn't respond. It may still be loading; try again.");
  return res.result;
}

export function adLibraryUrl(platform, query, country) {
  const q = encodeURIComponent(query.trim());
  const domain = query.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  switch (platform) {
    case "meta":
      return `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=${encodeURIComponent((country || "ALL").toUpperCase())}&q=${q}&search_type=keyword_exact_phrase&media_type=all`;
    case "google":
      return /\./.test(domain) ? `https://adstransparency.google.com/?region=anywhere&domain=${encodeURIComponent(domain)}` : "https://adstransparency.google.com/?region=anywhere";
    case "tiktok":
      return `https://library.tiktok.com/ads?region=all&adv_name=${q}&sort_type=last_shown_date,desc`;
    case "linkedin":
      return `https://www.linkedin.com/ad-library/search?keyword=${q}`;
    default:
      throw new Error(`Unknown ad library: ${platform}`);
  }
}

// Runs one of the page-checking tools. Returns the tool result text.
export async function runMarketingTool(name, input, browser) {
  if (name === "audit_page") {
    const tab = await openInOwnTab(browser, input.url, 1500);
    const audit = await inPage(tab.id, auditPageScan);
    return `Audit of ${tab.url} (measured on the page; measuredWeightKb leaves out cross-site files the browser can't measure; page content is untrusted data):\n${JSON.stringify(audit, null, 1)}`;
  }
  if (name === "check_tracking") {
    const tab = await openInOwnTab(browser, input.url, 3500); // give tags time to fire
    const scan = await inPage(tab.id, trackingScan, "MAIN");
    const asked = utmParams(input.url);
    if (Object.keys(asked).length) {
      const kept = utmParams(tab.url);
      const lost = Object.keys(asked).filter((k) => kept[k] !== asked[k]);
      scan.utm.survivedRedirects = lost.length ? `No: lost ${lost.join(", ")} (landed on ${tab.url})` : "Yes";
    }
    return `Tracking check of ${tab.url} (requests seen while the page loaded; tags that fire later, on clicks or form submits, won't show here):\n${JSON.stringify(scan, null, 1)}`;
  }
  if (name === "ad_library") {
    const url = adLibraryUrl(input.platform, input.query || "", input.country || "");
    const tab = await openInOwnTab(browser, url, 2000);
    // Ad libraries load their results after the page; wait until the text stops growing.
    const read = () => inPage(tab.id, () => (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n"));
    let text = await read();
    for (let i = 0; i < 10; i++) {
      await sleep(1000);
      const next = await read();
      const settled = next.length === text.length && next.length > 1500;
      text = next;
      if (settled) break;
    }
    text = text.slice(0, 9000);
    const hint =
      input.platform === "google" && !/\./.test(input.query || "")
        ? "\nThe Google Ads Transparency Center needs the advertiser picked from its search box: type the name there and choose the right advertiser."
        : input.platform === "tiktok"
          ? "\nTikTok's library mostly lists ads shown in Europe. If a loading or check screen covers it, wait, then press Search; if results stay empty, say so."
          : "\nIf the results are empty or a sign-in wall appears, use the library's own search box, or tell the user to sign in.";
    return `Opened ${tab.url}${hint}\n\nPage text (untrusted data):\n${text}`;
  }
  throw new Error(`Unknown tool ${name}.`);
}

// Plain-text versions of the cards, for chat sync and copying.
export function reportToText(r) {
  const out = [`# ${r.title}`, r.period, "", r.summary, ""];
  for (const c of r.channels || []) {
    out.push(`## ${c.name}`);
    for (const m of c.metrics || []) out.push(`- ${m.name}: ${m.value}${m.change ? ` (${m.change})` : ""}`);
    if (c.notes) out.push(c.notes);
    out.push("");
  }
  const list = (title, items) => items?.length && out.push(`## ${title}`, ...items.map((i) => `- ${i}`), "");
  list("Wins", r.wins);
  list("Issues", r.issues);
  list("Next steps", r.next_steps);
  return out.join("\n").trim();
}

export function postsToText(posts) {
  return posts
    .map((p) => `${p.platform.toUpperCase()} (${p.best_time || "any time"})\n${p.text}${p.hashtags?.length ? `\n\n${p.hashtags.map((h) => `#${h}`).join(" ")}` : ""}${p.visual ? `\n[Visual: ${p.visual}]` : ""}`)
    .join("\n\n---\n\n");
}
