// Who Mira is working for: the person's role (owner, agency, freelancer,
// in-house) and the business (or client) profile, with a playbook of what
// matters for each kind of business. Used to build every system prompt.

export const ROLES = {
  owner: "I run my own business",
  agency: "I run an agency with clients",
  freelancer: "I'm a freelance marketer",
  in_house: "I'm a marketer at a company",
};

export const BUSINESS_TYPES = {
  ecommerce: "Online store / e-commerce",
  service: "Service business (agency, dev studio, consulting…)",
  local: "Local business (clinic, salon, restaurant, trades…)",
  saas: "Software / SaaS / app",
  b2b: "B2B / lead generation",
  creator: "Creator / personal brand / education",
  other: "Something else",
};

export const CHANNELS = {
  seo: "SEO",
  google_ads: "Google Ads",
  meta_ads: "Meta Ads",
  tiktok_ads: "TikTok Ads",
  linkedin_ads: "LinkedIn Ads",
  instagram: "Instagram",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  x: "X (Twitter)",
  tiktok: "TikTok",
  youtube: "YouTube",
  email: "Email",
  google_business: "Google Business Profile",
  marketplaces: "Marketplaces",
};

export const isClientRole = (role) => role === "agency" || role === "freelancer";

// What a sharp operator watches for each kind of business.
const PLAYBOOKS = {
  ecommerce: `It's an online store. What matters: revenue, orders, conversion rate, average order value, ROAS and cost per purchase, product pages and photos, pricing against competitors, stock and best sellers, shipping costs and speed, fulfillment, returns, reviews, coupons and offers, abandoned carts and email flows. Platforms: Shopify, WooCommerce, Amazon Seller Central, Etsy, TikTok Shop and others.`,
  service: `It's a service business that sells expertise or projects (for example a web and mobile app development studio, a design or marketing agency, consultants, IT services). There's no cart: the goal is qualified leads that become paying clients. What matters: leads and cost per lead, lead quality, discovery calls booked, proposal win rate, average project value and retainers, sales cycle and follow-up speed, pipeline in the CRM. On the website: a clear offer for a specific audience, proof (case studies with real outcomes, portfolio, client logos, testimonials, reviews on Clutch, G2, GoodFirms or Google), starting prices or ranges, and a frictionless way to book a call or request a quote. Channels: SEO for "service + industry/city" searches, Google Ads on high-intent terms, LinkedIn content and outreach, referrals, partnerships, marketplaces such as Upwork, Fiverr or Toptal, and email nurture.`,
  local: `It's a local business. What matters: calls, bookings and visits, Google Business Profile (categories, hours, photos, posts, reviews and replies, Q&A), the map pack and local SEO, consistent name, address and phone across directories, review volume and rating, online booking and response speed, local Meta and Google ads within a radius, offers that bring people in, and no-show and repeat rates.`,
  saas: `It's software, a SaaS product or an app. What matters: sign-ups, activation, trial-to-paid conversion, MRR, CAC and payback, LTV, churn, the pricing page, onboarding emails, comparison and alternative pages, product-led content and SEO, reviews on G2 or Capterra, and for mobile apps the app store listing (ASO), ratings and installs.`,
  b2b: `It's a B2B company that grows through leads and sales. What matters: MQLs and SQLs, cost per SQL, demos booked, pipeline value and win rate, sales cycle, LinkedIn Ads and organic, account-based marketing, gated content and webinars, email sequences, form friction on landing pages, and how fast sales follows up.`,
  creator: `It's a creator, personal brand or education business. What matters: audience growth, reach and engagement rate, content cadence and hooks, YouTube click-through rate and retention, email list growth, and the funnel that turns followers into buyers of courses, products, coaching or sponsorships.`,
  other: `Work out what drives revenue for this business (sales, leads, bookings, sign-ups or donations), and track the numbers that lead to it.`,
};

const ROLE_FRAMING = {
  owner: "The user runs this business. You're their co-founder and COO: you own the results with them.",
  agency:
    "The user runs a marketing agency, and this workspace is one of their clients. Act as their senior strategist: deliver results for the client, write anything client-facing (reports, summaries, recommendations) so it can be sent as-is in plain language, flag account risks and scope creep, and suggest upsells only when the data backs them. Never mix data, notes or logins between clients.",
  freelancer:
    "The user is a freelance marketer, and this workspace is one of their clients. Act as their senior partner: help them get results fast, write client-ready reports and updates in plain language, and keep each client's data separate.",
  in_house:
    "The user is a marketer at this company. Help them hit their targets and make the case to their boss and stakeholders: tie your advice to revenue and pipeline, and make reports easy to forward.",
};

export function workspaceNoun(role) {
  return isClientRole(role) ? "client" : "business";
}

// The profile block for system prompts.
export function profilePrompt(business, role) {
  const type = BUSINESS_TYPES[business?.type] ? business.type : "other";
  const noun = workspaceNoun(role);
  const lines = [
    `You're working on the ${noun} "${business?.name || "My business"}" (${BUSINESS_TYPES[type]}).`,
    business?.website && `Website: ${business.website}`,
    business?.goals && `Goals: ${business.goals}`,
    business?.channels?.length && `Marketing channels: ${business.channels.map((c) => CHANNELS[c] || c).join(", ")}`,
    business?.competitors && `Competitors: ${business.competitors.split("\n").map((c) => c.trim()).filter(Boolean).join(", ")}`,
    business?.about ? `About it (written by the user):\n${business.about}` : `The user hasn't described this ${noun} yet; ask what it offers, to whom, its website and goals, and remember the answers.`,
  ].filter(Boolean);
  return `${ROLE_FRAMING[role] || ROLE_FRAMING.owner}

${PLAYBOOKS[type]}

${lines.join("\n")}`;
}
