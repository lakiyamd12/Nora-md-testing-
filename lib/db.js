// ============================================================
//  NORA-MD — multi MongoDB session store (up to 20 servers)
//  Server 1 පිරුණාම (MAX_SESSIONS_PER_DB) අලුත් sessions ඊළඟ server එකට යනවා.
// ============================================================
const mongoose = require('mongoose');
const config = require('../config');

const MAX_SERVERS = 20;
const MAX_PER_DB = Math.max(1, Number(process.env.MAX_SESSIONS_PER_DB || config.MAX_SESSIONS_PER_DB) || 50);

const SessionSchema = new mongoose.Schema({
    sessionId: String,
    data: Object,
    autoSig: String, // auto follow/join කළ config එකේ signature
    settings: Object // user කෙනෙකුගේම prefix / alive / menu / images (number එකකට වෙනම)
});

const dbs = [];             // dbs[i] = { n, host, conn, Session, count }  (connect නොවූ server වල undefined)
const location = new Map(); // sessionId -> dbs index

function getMongoUrls() {
    const raw = [];
    (config.MONGO_URLS || []).forEach(u => raw.push(u));
    if (process.env.MONGO_URLS) raw.push(...process.env.MONGO_URLS.split(/[\n,;\s]+/));
    for (let i = 1; i <= MAX_SERVERS; i++) raw.push(process.env[`MONGODB_URI_${i}`]);
    raw.push(process.env.MONGODB_URI);
    const urls = [];
    for (const u of raw) {
        const t = String(u || '').trim();
        if (t && /^mongodb(\+srv)?:\/\//i.test(t) && !urls.includes(t)) urls.push(t);
    }
    return urls.slice(0, MAX_SERVERS);
}

function hostOf(url) {
    try { return new URL(url).hostname; } catch (e) { return 'mongo'; }
}

const live = () => dbs.filter(d => d && d.conn.readyState === 1);

async function migrateLegacy(d) {
    // පරණ "Shadow_" sessions → "NORA_"
    try {
        const old = await d.Session.find({ sessionId: /^Shadow_/ }, 'sessionId').lean();
        for (const doc of old) {
            const newId = doc.sessionId.replace(/^Shadow_/, 'NORA_');
            if (await d.Session.exists({ sessionId: newId })) continue;
            await d.Session.updateOne({ _id: doc._id }, { $set: { sessionId: newId } });
        }
        if (old.length) console.log(`[DB ${d.n}] migrated ${old.length} legacy session(s) → NORA_`);
    } catch (e) { console.error(`[DB ${d.n}] migrate error:`, e.message); }
}

async function init() {
    const urls = getMongoUrls();
    if (!urls.length) {
        console.error('❌ MongoDB URL එකක්වත් නෑ. config.js → MONGO_URLS (හෝ env MONGO_URLS / MONGODB_URI_1…) පුරවන්න.');
        return false;
    }

    await Promise.all(urls.map(async (url, i) => {
        if (dbs[i] && dbs[i].conn.readyState === 1) return; // දැනටමත් connect වෙලා (retry එකකදී)
        try {
            const conn = mongoose.createConnection(url, { serverSelectionTimeoutMS: 15000, maxPoolSize: 5 });
            conn.on('error', e => console.error(`[DB ${i + 1}] error:`, e.message));
            await conn.asPromise();
            dbs[i] = { n: i + 1, host: hostOf(url), conn, Session: conn.model('Session', SessionSchema), count: 0 };
            console.log(`𝐌ᴏɴɢᴏ𝐃𝐁 #${i + 1} 𝐂ᴏɴɴᴇᴄᴛᴇᴅ ✅ (${dbs[i].host})`);
        } catch (e) {
            console.error(`❌ MongoDB #${i + 1} connect failed:`, e.message);
        }
    }));

    // එක් එක් server එකේ sessions index කරනවා
    const found = [];
    await Promise.all(dbs.map(async (d, i) => {
        if (!d) return;
        await migrateLegacy(d);
        try {
            found[i] = await d.Session.find({}, 'sessionId').lean();
            d.count = found[i].length;
        } catch (e) { console.error(`[DB ${d.n}] index error:`, e.message); found[i] = []; }
    }));
    dbs.forEach((d, i) => {
        if (!d) return;
        for (const doc of found[i] || []) {
            if (!doc.sessionId) continue;
            if (location.get(doc.sessionId) === i) continue;
            if (location.has(doc.sessionId)) console.warn(`⚠️ duplicate session ${doc.sessionId} also in DB ${d.n}`);
            else location.set(doc.sessionId, i);
        }
    });

    console.log('📦 Session servers:', stats().map(s => `#${s.server} ${s.sessions}/${s.max}`).join(' | ') || 'none');
    return live().length > 0;
}

// අලුත් session එකක් දාන්න පුළුවන් පළමු server එක (පිළිවෙලට). Instances කීපයක් එකම DB share කරනවා නම්
// count එක DB එකෙන්ම අලුතින් ගන්නවා (අලුත් session හැදීම ටික වේලාවකට එකක් නිසා සැහැල්ලුයි).
async function pickDb() {
    for (let i = 0; i < dbs.length; i++) {
        const d = dbs[i];
        if (!d || d.conn.readyState !== 1) continue;
        try { d.count = await d.Session.countDocuments({}); } catch (e) { /* පරණ count එකම */ }
        if (d.count < MAX_PER_DB) return i;
    }
    return -1;
}

const isReady = () => live().length > 0;
const canAccept = async (sessionId) => location.has(sessionId) || (await getSessionLocation(sessionId)) !== undefined || (await pickDb()) >= 0;

// වෙන instance එකක් හදපු session එකක් නම් අපේ map එකේ නෑ — DB scan කරලා හොයනවා
async function getSessionLocation(sessionId) {
    if (location.has(sessionId)) return location.get(sessionId);
    for (let i = 0; i < dbs.length; i++) {
        const d = dbs[i];
        if (!d || d.conn.readyState !== 1) continue;
        if (await d.Session.exists({ sessionId })) { location.set(sessionId, i); return i; }
    }
    return undefined;
}

async function getSession(sessionId) {
    let idx = location.get(sessionId);
    if (idx !== undefined && dbs[idx]) return dbs[idx].Session.findOne({ sessionId }).lean();
    for (let i = 0; i < dbs.length; i++) {
        const d = dbs[i];
        if (!d || d.conn.readyState !== 1) continue;
        const doc = await d.Session.findOne({ sessionId }).lean();
        if (doc) { location.set(sessionId, i); return doc; }
    }
    return null;
}

async function saveSession(sessionId, data) {
    let idx = await getSessionLocation(sessionId);
    const isNew = idx === undefined;
    if (isNew) {
        idx = await pickDb();
        if (idx < 0) throw new Error('All MongoDB servers are full / offline');
        location.set(sessionId, idx); // await කරන්න කලින් දානවා (concurrent save දෙකක් duplicate වෙන එක වැළැක්වීමට)
        dbs[idx].count++;
    }
    try {
        await dbs[idx].Session.findOneAndUpdate({ sessionId }, { data }, { upsert: true });
        return idx + 1;
    } catch (e) {
        if (isNew) { location.delete(sessionId); dbs[idx].count = Math.max(0, dbs[idx].count - 1); }
        throw e;
    }
}

async function deleteSession(sessionId) {
    for (const d of live()) {
        try {
            const r = await d.Session.deleteMany({ sessionId });
            d.count = Math.max(0, d.count - (r.deletedCount || 0));
        } catch (e) { console.error(`[DB ${d.n}] delete error:`, e.message); }
    }
    location.delete(sessionId);
}

async function getAutoSig(sessionId) {
    const doc = await getSession(sessionId);
    return doc ? doc.autoSig || null : null;
}

// per-user settings (prefix, alive/menu text, images) — session එක තියෙන DB එකේම save වෙනවා
async function setSettings(sessionId, settings) {
    const idx = await getSessionLocation(sessionId);
    if (idx === undefined || !dbs[idx]) return false;
    const r = await dbs[idx].Session.updateOne({ sessionId }, { $set: { settings } });
    return (r.matchedCount ?? r.n ?? 1) > 0;
}

async function setAutoSig(sessionId, autoSig) {
    const idx = location.get(sessionId);
    if (idx === undefined || !dbs[idx]) return;
    await dbs[idx].Session.updateOne({ sessionId }, { $set: { autoSig } }); // upsert නැත (හිස් doc හැදෙන්නේ නෑ)
}

const listSessionIds = () => [...location.keys()];
const stats = () => dbs.filter(Boolean).map(d => ({ server: d.n, host: d.host, sessions: d.count, max: MAX_PER_DB, online: d.conn.readyState === 1 }));

module.exports = { init, isReady, canAccept, getSession, saveSession, deleteSession, getAutoSig, setAutoSig, setSettings, listSessionIds, stats, MAX_PER_DB };
