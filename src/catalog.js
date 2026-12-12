// src/catalog.js
// Rebuilds the website's product list (docs/products.json) from the shop's
// live Etsy listings, so the site shows what is actually for sale instead of
// the April snapshot it was built from.
//
// - A product already on the site keeps its id (carts, the checkout and the
//   inventory app's matches all key on it) and gets its listing's current
//   title, description, photos, price, tags and quantity. It is matched to
//   its listing by the listing id it was given on an earlier run, else by
//   title, else by main photo (same rules as the stock feed).
// - A live listing that isn't on the site yet is added, with its Etsy
//   listing id as its product id: numeric (the checkout requires that),
//   unique, and the same again if it ever drops out and comes back.
// - Etsy's count of active listings wobbles by ten or so from hour to hour,
//   so a product that stops being live stays on the site, marked sold out,
//   for GRACE_DAYS after it was last seen. Products from the old snapshot
//   that weren't live on the first rebuild have no lastLive and are dropped.
// - color/charm (the shop's filter menus) are worked out from title, tags and
//   description with the keyword rules tag_products.py used.

const GRACE_DAYS = 14;

const COLOR_KEYWORDS = {
  Gold: [/\bgold(en)?\b/],
  Silver: [/\bsilver\b/],
  Bronze: [/\bbronze\b/, /\bantiqued\b/],
  Blue: [/\bblue\b/, /\bnavy\b/, /\bturquoise\b/],
  Pink: [/\bpink\b/],
  Red: [/\bred\b/],
  Green: [/\bgreen\b/],
  Purple: [/\bpurple\b/, /\blavender\b/, /\bviolet\b/],
  Black: [/\bblack\b/],
  White: [/\bwhite\b/, /\bivory\b/],
  Pastel: [/\bpastel\b/],
  Multicolor: [/\brainbow\b/, /\bmulti[\s-]?color(ed)?\b/],
};

const CHARM_KEYWORDS = {
  Bee: [/\bbee\b/],
  'Bunny & Rabbit': [/\bbunny\b/, /\brabbit\b/],
  Snake: [/\bsnake\b/, /\bserpent\b/],
  Butterfly: [/\bbutterfly\b/],
  'Angel & Cherub': [/\bangel\b/, /\bcherub\b/, /\bcupid\b/],
  'Lion & Zodiac': [/\blion\b/, /\bleo\b/, /\bzodiac\b/],
  Fox: [/\bfox\b/],
  'Skull & Pirate': [/\bskull\b/, /\bpirate\b/, /\bjolly roger\b/],
  'Flower & Botanical': [/\bflower(s)?\b/, /\bfloral\b/, /\bbotanical\b/],
  Elephant: [/\belephant\b/],
  Unicorn: [/\bunicorn\b/],
  'Moon & Celestial': [/\bmoon\b/, /\bcelestial\b/, /\bsun\b/, /\bstar(s)?\b/],
  Bird: [/\bbird(s)?\b/],
  Bow: [/\bbow\b/],
};

function keywordLabels(text, map) {
  return Object.keys(map).filter(label => map[label].some(re => re.test(text)));
}

function slugFor(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').substring(0, 60);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

// listings: the shop's active listings as fetchActiveListings returns them
// (with `raw`, the API object). helpers: { normalizeTitle, mainImageId, decodeEntities }.
function buildCatalog(products, listings, today, { normalizeTitle, mainImageId, decodeEntities }) {
  const live = listings.filter(l => l.raw);
  const byListingId = new Map(live.map(l => [l.raw.listing_id, l]));
  const byTitle = new Map();
  const byImage = new Map();
  for (const l of live) {
    const t = normalizeTitle(l.title);
    if (!byTitle.has(t)) byTitle.set(t, l);
    if (l.mainImage && !byImage.has(l.mainImage)) byImage.set(l.mainImage, l);
  }

  const claimed = new Set();
  const take = l => (l && !claimed.has(l.raw.listing_id) ? (claimed.add(l.raw.listing_id), l) : null);

  const fromListing = (l, base) => {
    const r = l.raw;
    const images = (r.images || []).slice().sort((a, b) => a.rank - b.rank).map(i => i.url_fullxfull).filter(Boolean);
    const title = l.title;
    const description = decodeEntities(r.description || '');
    const tags = (r.tags || []).map(decodeEntities);
    const text = [title, tags.join(' '), description].join(' ').toLowerCase();
    return {
      id: base ? base.id : r.listing_id,
      slug: base ? base.slug : slugFor(title),
      title,
      description,
      price: l.currency === 'USD' && l.price > 0 ? Math.round(l.price * 100) / 100 : (base ? base.price : l.price),
      currency: 'USD',
      quantity: r.quantity,
      images: images.length ? images : (base ? base.images : []),
      tags,
      materials: (r.materials || []).map(decodeEntities).join(','),
      inStock: true,
      color: keywordLabels(text, COLOR_KEYWORDS),
      charm: keywordLabels(text, CHARM_KEYWORDS),
      listingId: r.listing_id,
      etsyUrl: r.url ? String(r.url).split('?')[0] : undefined,
      lastLive: today,
    };
  };

  const catalog = [];
  let kept = 0, held = 0, dropped = 0;
  for (const p of products) {
    const l = take(byListingId.get(p.listingId))
      || take(byTitle.get(normalizeTitle(p.title)))
      || take(byImage.get(mainImageId(p.images)));
    if (l) { catalog.push(fromListing(l, p)); kept++; continue; }
    if (p.lastLive && daysBetween(p.lastLive, today) <= GRACE_DAYS) {
      catalog.push({ ...p, inStock: false });
      held++;
    } else dropped++;
  }

  // New listings, newest first.
  const added = live
    .filter(l => !claimed.has(l.raw.listing_id))
    .sort((a, b) => (b.raw.created_timestamp || 0) - (a.raw.created_timestamp || 0))
    .map(l => fromListing(l, null));

  return { catalog: [...added, ...catalog], stats: { kept, added: added.length, held, dropped } };
}

module.exports = { buildCatalog, GRACE_DAYS };
