// src/catalog.js
// Rebuilds the website's product list (docs/products.json) from the shop's
// live Etsy listings, so the site shows what is actually for sale instead of
// the April snapshot it was built from.
//
// - A product already on the site keeps its id (carts, the checkout and the
//   inventory app's matches all key on it) and gets its listing's current
//   title, description, photos, price, tags and quantity. It is matched to
//   its listing by listing id, else by title. Main photo is only used for
//   products that have never been matched to a listing: different listings
//   can share a photo, so it can't tell one from another.
// - Every product id and listing appears once. When a listing drops out and
//   comes back, the product whose id is that listing's id gets it back.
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

// Drops repeats of a product id, then of an Etsy listing. The entry whose id
// is its own listing's id wins, else the first one.
function dedupeProducts(products) {
  const uniqueBy = (list, key) => {
    const best = new Map();
    for (const p of list) {
      const k = p[key];
      if (k == null) continue;
      if (!best.has(k) || (p.id === p.listingId && best.get(k).id !== best.get(k).listingId)) best.set(k, p);
    }
    return list.filter(p => p[key] == null || best.get(p[key]) === p);
  };
  return uniqueBy(uniqueBy(products, 'id'), 'listingId');
}

// listings: the shop's active listings as fetchActiveListings returns them
// (with `raw`, the API object). helpers: { normalizeTitle, mainImageId, decodeEntities }.
function buildCatalog(products, listings, today, { normalizeTitle, mainImageId, decodeEntities }) {
  products = dedupeProducts(products);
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

  // Surest match first, across all products, so a weaker match never takes a
  // listing that belongs to another product. Matching on the product's own id
  // comes first: new listings are added under their listing id, so this is
  // what keeps a returning listing from being added as a second copy.
  const matched = new Map();
  const matchBy = find => {
    for (const p of products) {
      if (matched.has(p)) continue;
      const l = take(find(p));
      if (l) matched.set(p, l);
    }
  };
  matchBy(p => byListingId.get(p.id));
  matchBy(p => byListingId.get(p.listingId));
  matchBy(p => byTitle.get(normalizeTitle(p.title)));
  matchBy(p => (p.listingId ? null : byImage.get(mainImageId(p.images))));

  const catalog = [];
  let kept = 0, held = 0, dropped = 0;
  for (const p of products) {
    const l = matched.get(p);
    if (l) { catalog.push(fromListing(l, p)); kept++; continue; }
    // Its listing now belongs to another product, so this is a leftover copy.
    if (claimed.has(p.listingId)) { dropped++; continue; }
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
