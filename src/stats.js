// All stat calculations. Pure functions: data in, numbers out.
// Input streams look like { ts, ms, track, artist, album?, skipped? },
// where ts is the UTC time the stream ENDED, in epoch milliseconds.

export const PLAY_MS = 30_000;            // a "play" is at least 30 s
export const SESSION_GAP_MS = 10 * 60_000; // a gap over 10 min starts a new session
const DAY_MS = 86_400_000;

const keyOf = (s) => s.artist + '\u0000' + s.track;

// Local calendar parts for a timestamp in a given IANA time zone.
function partsMaker(tz) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return (ts) => {
    const p = {};
    for (const x of f.formatToParts(ts)) p[x.type] = x.value;
    return { day: `${p.year}-${p.month}-${p.day}`, month: +p.month, date: +p.day, year: +p.year, hour: +p.hour % 24, wd: WD[p.weekday] ?? 0 };
  };
}

function bump(map, k, init) {
  let v = map.get(k);
  if (!v) { v = init(); map.set(k, v); }
  return v;
}

const topBy = (arr, f, n) => [...arr].sort((a, b) => f(b) - f(a)).slice(0, n);

export function computeStats(streams, extras = {}, opts = {}) {
  const tz = opts.tz || 'UTC';
  const parts = partsMaker(tz);
  const rows = streams
    .filter((s) => s.track && s.artist && s.ms > 0 && Number.isFinite(s.ts))
    .sort((a, b) => a.ts - b.ts)
    .map((s) => ({ ...s, key: keyOf(s), ...parts(s.ts) }));
  if (!rows.length) return null;

  const isSkip = (r) => r.skipped === true || r.ms < PLAY_MS;
  const first = rows[0], last = rows[rows.length - 1];

  // ---- per track / artist / day tallies
  const tracks = new Map(), artists = new Map(), days = new Set(), months = new Set();
  const clock = new Array(24).fill(0), byWeekday = new Array(7).fill(0);
  const dayTrack = new Map(), dayMs = new Map();
  let totalMs = 0, plays = 0, skips = 0;

  for (const r of rows) {
    totalMs += r.ms;
    days.add(r.day); months.add(r.year * 100 + r.month);
    clock[r.hour] += r.ms; byWeekday[r.wd] += r.ms;
    dayMs.set(r.day, (dayMs.get(r.day) || 0) + r.ms);
    const t = bump(tracks, r.key, () => ({ track: r.track, artist: r.artist, ms: 0, plays: 0, skips: 0, starts: 0, skipMs: 0, days: new Set(), months: new Array(12).fill(0), firstTs: r.ts, lastPlayTs: 0 }));
    const a = bump(artists, r.artist, () => ({ name: r.artist, ms: 0, plays: 0 }));
    t.ms += r.ms; a.ms += r.ms; t.starts++;
    if (isSkip(r)) { skips++; t.skips++; t.skipMs += r.ms; continue; }
    plays++; t.plays++; a.plays++;
    t.days.add(r.day); t.lastPlayTs = r.ts; t.months[r.month - 1]++;
    const dt = bump(dayTrack, r.day + '\u0001' + r.key, () => ({ day: r.day, t, n: 0, firstHour: r.hour, lastHour: r.hour }));
    dt.n++; dt.lastHour = r.hour;
  }
  const trackList = [...tracks.values()];

  // ---- the year at a glance
  const totals = {
    ms: totalMs, minutes: Math.round(totalMs / 60_000), plays, skips,
    skipRate: skips / rows.length, tracks: tracks.size, artists: artists.size,
    days: days.size, from: first.day, to: last.day,
    perDay: Math.round(totalMs / 60_000 / days.size),
    busiest: topBy([...dayMs.entries()], (e) => e[1], 1).map(([day, ms]) => ({ day, minutes: Math.round(ms / 60_000) }))[0],
    streak: longestStreak([...days]),
  };
  const topArtists = topBy([...artists.values()], (a) => a.ms, 10).map((a) => ({ ...a, share: a.ms / totalMs }));
  const topTracks = topBy(trackList, (t) => t.plays, 10).map(pick);

  // ---- listening clock: night owl or day listener
  const night = clock.slice(0, 5).reduce((x, y) => x + y, 0);
  const peakHour = clock.indexOf(Math.max(...clock));
  const clockStat = { byHour: clock, byWeekday, peakHour, nightShare: night / totalMs, peakDay: byWeekday.indexOf(Math.max(...byWeekday)) };

  // ---- obsession day: one song, played the most times in one day
  const repeats = topBy([...dayTrack.values()], (v) => v.n, 60);
  const seen = new Set(), runners = [];
  for (const v of repeats) { const k = v.t.artist + '\u0000' + v.t.track; if (!seen.has(k)) { seen.add(k); runners.push(v); } if (runners.length === 5) break; }
  const o = runners[0];
  const obsession = o && o.n >= 3 ? {
    ...pick(o.t), day: o.day, plays: o.n, firstHour: o.firstHour, lastHour: o.lastHour,
    runners: runners.slice(1).filter((v) => v.n >= 3).map((v) => ({ ...pick(v.t), day: v.day, plays: v.n })),
  } : null;

  // ---- couldn't commit: started a lot, skipped most of the time
  const skipped = topBy(trackList.filter((t) => t.starts >= 5 && t.skips / t.starts >= 0.5), (t) => t.skips, 10)
    .map((t) => ({ ...pick(t), skips: t.skips, starts: t.starts, avgSec: t.skips ? Math.round(t.skipMs / t.skips / 1000) : 0 }));

  // ---- longest session and the song that ended it
  let best = null, cur = null;
  rows.forEach((r, i) => {
    const start = r.ts - r.ms;
    if (!cur || start - cur.end > SESSION_GAP_MS) {
      if (cur && (!best || cur.end - cur.start > best.end - best.start)) best = cur;
      cur = { start, end: r.ts, n: 0, lastPlay: null, from: i, to: i };
    }
    cur.end = r.ts; cur.n++; cur.to = i;
    if (!isSkip(r)) cur.lastPlay = r;
  });
  if (cur && (!best || cur.end - cur.start > best.end - best.start)) best = cur;
  const session = best && {
    ms: best.end - best.start, tracks: best.n, startTs: best.start, endTs: best.end,
    day: parts(best.start).day, startHour: parts(best.start).hour,
    lastTrack: best.lastPlay?.track ?? null, lastArtist: best.lastPlay?.artist ?? null,
    ...sessionDetail(rows.slice(best.from, best.to + 1), isSkip),
  };

  // ---- comfort song: not your #1, the one you quietly came back to on the most days
  const top3 = new Set(topTracks.slice(0, 3).map((t) => t.artist + '\u0000' + t.track));
  const comfortT = topBy(trackList.filter((t) => !top3.has(t.artist + '\u0000' + t.track)), (t) => t.days.size, 1)[0];
  const comfort = comfortT && comfortT.days.size >= 5 ? { ...pick(comfortT), days: comfortT.days.size, months: comfortT.months } : null;

  // ---- ghosted: played a lot, then nothing for the last 60+ days
  const cutoff = last.ts - 60 * DAY_MS;
  const ghosts = topBy(trackList.filter((t) => t.plays >= 10 && t.lastPlayTs && t.lastPlayTs < cutoff), (t) => t.plays, 5);
  const ghostT = ghosts[0];
  const ghosted = ghostT && {
    ...pick(ghostT), plays: ghostT.plays, lastDay: parts(ghostT.lastPlayTs).day, months: ghostT.months,
    daysSince: Math.floor((last.ts - ghostT.lastPlayTs) / DAY_MS),
    others: ghosts.slice(1).map((t) => ({ ...pick(t), lastDay: parts(t.lastPlayTs).day })),
  };

  // ---- the part Wrapped didn't count (Nov 16 onward, in the latest year)
  const y = last.year;
  const after = rows.filter((r) => r.year === y && (r.month === 12 || (r.month === 11 && r.date >= 16)));
  let afterWrapped = null;
  if (after.length) {
    const m = new Map();
    for (const r of after) if (!isSkip(r)) bump(m, r.key, () => ({ track: r.track, artist: r.artist, plays: 0 })).plays++;
    const tops = topBy([...m.values()], (t) => t.plays, 5);
    const am = new Map();
    for (const r of after) am.set(r.artist, (am.get(r.artist) || 0) + r.ms);
    const minutes = Math.round(after.reduce((s, r) => s + r.ms, 0) / 60_000);
    afterWrapped = minutes > 0 ? {
      year: y, minutes, top: tops[0] || null, tops, days: new Set(after.map((r) => r.day)).size,
      artist: topBy([...am.entries()], (e) => e[1], 1).map(([name, ms]) => ({ name, minutes: Math.round(ms / 60_000) }))[0],
    } : null;
  }

  // ---- cost per hour
  const price = Number(opts.price);
  const hours = totalMs / 3_600_000;
  const cost = price > 0 && hours > 0 ? { price, months: months.size, hours, perHour: (price * months.size) / hours, perPlay: plays ? (price * months.size) / plays : 0 } : null;

  // ---- extras from other files in the download
  const played = new Set(trackList.filter((t) => t.plays > 0).map((t) => t.artist + '\u0000' + t.track));
  const extra = {
    searches: searchedNotPlayed(extras.searches, trackList),
    savedNeverPlayed: savedNeverPlayed(extras.library, played),
    abandoned: abandonedPlaylist(extras.playlists, played),
    ads: adProfile(extras.inferences),
    banned: extras.banned?.length ? { count: extras.banned.length, example: extras.banned[0], list: extras.banned.slice(0, 8) } : null,
    segment: marquee(extras.marquee, topArtists),
  };

  return { totals, topArtists, topTracks, clock: clockStat, obsession, skipped, session, comfort, ghosted, afterWrapped, cost, ...extra };
}

const pick = (t) => ({ track: t.track, artist: t.artist, ms: t.ms, plays: t.plays });

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Search terms that never turned into a play: no played artist or song matches them.
export function searchedNotPlayed(searches, trackList) {
  if (!searches?.length) return null;
  const names = new Set();
  for (const t of trackList) if (t.plays) { names.add(norm(t.track)); names.add(norm(t.artist)); }
  const nameList = [...names].filter((n) => n.length >= 3);
  const counts = new Map();
  for (const s of searches) {
    const q = norm(s.query);
    if (q.length < 3) continue;
    const hit = nameList.some((n) => n.startsWith(q) || q.includes(n));
    if (!hit) counts.set(q, (counts.get(q) || 0) + 1);
  }
  const top = topBy([...counts.entries()], (e) => e[1], 12).map(([query, times]) => ({ query, times }));
  if (!top.length) return null;
  return { total: searches.length, unmatched: [...counts.values()].reduce((a, b) => a + b, 0), top };
}

export function savedNeverPlayed(library, played) {
  if (!library?.length) return null;
  const never = library.filter((t) => !played.has(t.artist + '\u0000' + t.track));
  if (!never.length) return null;
  return { saved: library.length, never: never.length, example: never[0], list: never.slice(0, 8) };
}

// The playlist with the biggest share of songs you never played this year.
export function abandonedPlaylist(playlists, played) {
  const scored = (playlists || []).filter((p) => p.tracks.length >= 5).map((p) => {
    const unplayed = p.tracks.filter((t) => !played.has(t.artist + '\u0000' + t.track)).length;
    return { name: p.name, size: p.tracks.length, unplayed, share: unplayed / p.tracks.length, lastModified: p.lastModified,
      list: p.tracks.filter((t) => !played.has(t.artist + '\u0000' + t.track)).slice(0, 8) };
  }).filter((p) => p.unplayed > 0);
  const ranked = topBy(scored, (p) => p.share * 1000 + p.size, 5);
  return ranked[0] ? { ...ranked[0], others: ranked.slice(1).map(({ name, size, unplayed }) => ({ name, size, unplayed })) } : null;
}

// Old-style ad labels look like "3P_Custom_Eggo Buyers_30Jan2023_US". Keep the readable middle.
export function cleanLabels(list) {
  if (!list?.length) return [];
  const out = new Set();
  for (const raw of list) {
    if (/^[0-9a-f-]{30,}$/i.test(raw) || /DEPRECATED|Wrapped_|Eligible/i.test(raw)) continue;
    let text = raw.replace(/^[13]P_/, '').replace(/^(Custom|Neustar|Experian|Acxiom|Oracle|Epsilon)_/i, '')
      .replace(/_\d{1,2}[A-Za-z]{3,9}\d{4}/g, '').replace(/_[A-Z]{2}$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length >= 5 && text.length <= 40 && /[a-z]/.test(text)) out.add(text);
  }
  // sorted by a cheap hash, so the same file always gives the same order
  const hash = (text) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  return [...out].sort((a, b) => hash(a) - hash(b));
}

// brand names as companies write them in their audience names, and how people say them
const BRAND_NAMES = { pepsico: 'PepsiCo', 'wal-mart': 'Walmart', walmart: 'Walmart', jj: 'J&J', 'j&j': 'J&J', 'mast-jaegermeister': 'Jägermeister', tiktok: 'TikTok', whatsapp: 'WhatsApp', godaddy: 'GoDaddy', retailmenot: 'RetailMeNot' };

function brandName(raw) {
  const plain = raw
    .replace(/,?\s+(Inc\.?|Incorporated|LLC|Ltd\.?|Pte\.? Ltd\.?|Business|Products|Stores|and Company)\b\.?/gi, '')
    .replace(/\.com\b/i, '').replace(/[,\s]+$/, '').trim();
  if (!plain || /\d{3,}/.test(plain) || plain.length > 32) return null;
  return BRAND_NAMES[plain.toLowerCase()] || plain;
}

// what Spotify's own audiences mean, said the way a person would
const TRAITS = {
  apple_loyalists: 'Apple loyalist', amazon_streamers: 'Watches Amazon', disney_streamers: 'Watches Disney+',
  auto_tesla: 'Tesla shopper', spectrum_internet_users: 'Spectrum internet', english_language_content_listeners: 'Listens in English',
  contextual_offers_dau_streak: 'Opens Spotify every day', contextual_offers_high_quality_device: 'Has a nice phone',
  contextual_offers_playlist_crafting: 'Makes playlists', contextual_offers_queue_and_skip_active: 'Queues and skips a lot',
  throwbacks_subgenre_targeting: 'Likes throwbacks', wrapped_listeners: 'Wrapped fan',
};

function trait(rest) {
  const key = rest.replace(/\s*\[[^\]]*\]/g, '').trim().toLowerCase();
  if (/wrapped_engagers$/.test(key)) return 'Wrapped fan';
  if (/^iphone/.test(key)) return 'iPhone user';
  if (/content_affinity|device_listeners|^india_/.test(key)) return null;
  if (TRAITS[key]) return TRAITS[key];
  const words = key.replace(/_/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}

const add = (map, key, by = 1) => key && map.set(key, (map.get(key) || 0) + by);
const byCount = (map) => [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

// Inferences.json mixes several kinds of label: Spotify's own interest and shopping categories,
// brands' lookalike audiences ("2P_<brand>_..."), advertisers' own lists, events, devices, and
// coded ones (artist fan lists, targeting ids) that don't say what they are. Sort them by kind.
export function adProfile(list) {
  if (!list?.length) return null;
  const brands = new Map(), interests = new Set(), music = new Set(), shopping = new Set(), events = new Set(), traits = new Set();
  // a broad category ("Television") only shows when nothing more specific in it ("Comedy TV") does
  const broad = new Set(), narrowed = new Set();
  let artists = 0, coded = 0;
  const leftover = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const label = raw.trim();
    const levels = label.split('|').map((part) => part.trim().replace(/\(\dP\)$/, '').trim());
    if (/^Interest$/i.test(levels[0]) && levels.length >= 3) {
      const [, kind, detail] = levels;
      if (/^music$/i.test(kind)) { if (!/^music$/i.test(detail)) music.add(detail); }
      else if (detail === kind) broad.add(kind);
      else { interests.add(detail); narrowed.add(kind); }
      continue;
    }
    if (/^Purchase Intent/i.test(levels[0]) && levels.length >= 3) { shopping.add(levels[2]); continue; }
    if (/ArtistAffinity_/i.test(label)) { artists++; continue; }
    if (/^(anti-)?targeting:|^[0-9a-f-]{30,}$|^demographic_driver$|^Algorithmic/i.test(label)) { coded++; continue; }
    const event = label.match(/EventAffinity_(.+?)_[0-9a-f]{6}$/i);
    if (event) {
      if (!/test|not real/i.test(event[1])) event[1].split(/,\s*/).forEach((name) => events.add(name.replace(/\s*\b(19|20)\d\d\b\s*/g, ' ').replace(/\s+targeting$/i, '').trim()));
      continue;
    }
    const lookalike = label.match(/^2P_([^_]+)_/);
    if (lookalike) { add(brands, brandName(lookalike[1])); continue; }
    const audience = label.match(/^Custom Audience_(.+)$/i);
    if (audience) { add(brands, brandName(audience[1])); continue; }
    const own = label.match(/^1P_Custom_(.+)$/);
    if (own && !/_Eligible$/i.test(own[1])) { const text = trait(own[1]); if (text) traits.add(text); continue; }
    leftover.push(label);
  }
  broad.forEach((kind) => { if (!narrowed.has(kind)) interests.add(kind); });
  // older downloads use plain labels like "3P_Custom_Eggo Buyers_30Jan2023_US"
  cleanLabels(leftover).forEach((text) => traits.add(text));
  const profile = {
    total: list.length,
    brands: byCount(brands).map(([name, audiences]) => ({ name, audiences })),
    interests: [...interests], music: [...music], shopping: [...shopping], events: [...events], traits: [...traits],
    artists, coded,
  };
  const shown = profile.brands.length + profile.interests.length + profile.music.length + profile.shopping.length + profile.events.length + profile.traits.length;
  return shown || artists ? profile : null;
}

// Marquee.json tags artists with a listener segment ("Light listeners", ...). Show it for the top artist.
function marquee(list, topArtists) {
  if (!list?.length || !topArtists.length) return null;
  const want = new Map(list.map((m) => [m.artist, m.segment]));
  for (const a of topArtists) if (want.has(a.name)) return { artist: a.name, segment: want.get(a.name) };
  return null;
}

function longestStreak(dayList) {
  const ds = dayList.map((d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).sort((a, b) => a - b);
  let best = 0, run = 0, prev = null;
  for (const d of ds) { run = prev !== null && d - prev === DAY_MS ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}

function sessionDetail(srows, isSkip) {
  const am = new Map();
  for (const r of srows) am.set(r.artist, (am.get(r.artist) || 0) + 1);
  const topArtist = topBy([...am.entries()], (e) => e[1], 1)[0];
  const played = srows.filter((r) => !isSkip(r));
  return {
    artists: am.size, skips: srows.length - played.length,
    topArtist: topArtist ? { name: topArtist[0], plays: topArtist[1] } : null,
    opened: played.slice(0, 3).map((r) => ({ track: r.track, artist: r.artist })),
    closed: played.slice(-3).map((r) => ({ track: r.track, artist: r.artist })),
  };
}
