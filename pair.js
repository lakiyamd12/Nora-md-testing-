const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const pino = require('pino');
const config = require('./config');
const axios = require('axios');
const crypto = require('crypto');
const moment = require('moment-timezone');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    getContentType,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    jidNormalizedUser,
    generateWAMessageFromContent,
    generateForwardMessageContent
} = require('@sasa-dev/void-baileys');

const { getBuffer, getGroupAdmins } = require('./lib/functions');
const { sms } = require('./lib/msg');
const NodeCache = require('node-cache');
const util = require('util');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_BASE_PATH = './sessions';
const msgRetryCounterCache = new NodeCache({ stdTTL: 600, checkperiod: 120, useClones: false }); // TTL නැතුව ඉතිරි වෙන memory leak එක නවත්වනවා

const db = require('./lib/db');

const BOT_NAME = config.BOT_NAME || 'NORA-MD';
const SESSION_PREFIX = 'NORA_';
const OWNERS = (config.OWNER_NUMBERS || [config.OWNER_NUMBER]).map(n => String(n).replace(/[^0-9]/g, '')).filter(Boolean);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- scaling: shards (instances කීපයක්) + active session cap ----
const SHARD_COUNT = Math.max(1, Number(process.env.SHARD_COUNT || config.SHARD_COUNT) || 1);
const SHARD_INDEX = Number(process.env.SHARD_INDEX || config.SHARD_INDEX) || 0;
const SHARD_URLS = (process.env.SHARD_URLS ? process.env.SHARD_URLS.split(',') : (config.SHARD_URLS || [])).map(u => u.trim().replace(/\/$/, ''));
const MAX_ACTIVE = Number(process.env.MAX_ACTIVE_SESSIONS || config.MAX_ACTIVE_SESSIONS) || 0;
const SAVE_EVERY_MS = Math.max(1, Number(config.SESSION_SAVE_INTERVAL_MIN) || 5) * 60 * 1000;
const shardOf = (number) => SHARD_COUNT === 1 ? 0 : parseInt(crypto.createHash('md5').update(String(number)).digest('hex').slice(0, 8), 16) % SHARD_COUNT;

require('events').EventEmitter.defaultMaxListeners = 500;

// ==================== PLUGINS ====================
// plugin එකක් `startEngine` export කරනවා නම් (panel.js) connect වුණාම ඒක ක්‍රියාත්මක කරනවා
const engineStarters = [];
let pluginsLoaded = false;
let engineHost = null;

const events = require('./command');

const commandMap = new Map();
function buildCommandMap() {
    commandMap.clear();
    for (const cmd of events.commands) {
        if (cmd.pattern) commandMap.set(cmd.pattern, cmd);
        if (cmd.alias) {
            for (const alias of cmd.alias) {
                if (!commandMap.has(alias)) commandMap.set(alias, cmd);
            }
        }
    }
}

// ✅ plugins load වෙන්නේ WhatsApp link වුණාට පස්සෙ (connection open) විතරයි. එක් වරක් පමණක්.
function loadPlugins() {
    if (pluginsLoaded) return;
    pluginsLoaded = true;
    fs.readdirSync('./plugins/').forEach((plugin) => {
        if (path.extname(plugin).toLowerCase() == '.js') {
            try {
                const mod = require('./plugins/' + plugin);
                if (mod && typeof mod.startEngine === 'function') engineStarters.push(mod.startEngine);
            } catch (e) {
                console.error('[PLUGIN LOAD ERROR]', plugin, e.message);
            }
        }
    });
    buildCommandMap();
    console.log('𝐀ʟʟ 𝐏ʟᴜɢɪɴꜱ 𝐈ɴꜱᴛᴀʟʟᴇᴅ ⚡');
}

app.use(express.static(path.join(__dirname, 'public')));

const activeSockets = {};
const keepAliveTimers = {};
const reconnectTimers = {};
const periodicSaveTimers = {};
const saveDebounceTimers = {};
const sessionDigest = {}; // sessionId -> අන්තිමට DB එකට ගිය session files වල md5 (files සම්පූර්ණයෙන් memory එකේ තියාගන්නේ නෑ)
const settingsCache = new Map(); // sessionId -> { prefix, aliveMsg, aliveImg, menuMsg, menuImg }
const wipedAt = {}; // session එක අන්තිමට මැකූ වේලාව (in-flight save එකක් DB එකට ආයෙ ලියන එක වැළැක්වීමට)

// ==================== botDetails (එක් වරක් load කර cache කරනවා) ====================
let botDetails = {};
async function loadBotDetails() {
    try {
        const r = await axios.get('https://tharusha-detabase-official.vercel.app/data/mini-bot/main-details.json', { timeout: 15000 });
        botDetails = r.data;
    } catch (e) {
        console.log('botDetails load failed:', e.message);
    }
}
loadBotDetails();
setInterval(loadBotDetails, 30 * 60 * 1000);

// ==================== group metadata cache (rate-limit වැළැක්වීමට) ====================
const groupCache = new Map();
async function getGroupMeta(sock, jid) {
    const c = groupCache.get(jid);
    if (c && Date.now() - c.t < 60000) return c.data;
    const data = await sock.groupMetadata(jid).catch(() => null);
    if (groupCache.size > 3000) groupCache.clear(); // memory cap
    if (data) groupCache.set(jid, { t: Date.now(), data });
    return data;
}

// ==================== SESSION HELPERS ====================
function cleanupSession(sessionId) {
    for (const store of [keepAliveTimers, periodicSaveTimers]) {
        if (store[sessionId]) { clearInterval(store[sessionId]); delete store[sessionId]; }
    }
    if (reconnectTimers[sessionId]) { clearTimeout(reconnectTimers[sessionId]); delete reconnectTimers[sessionId]; }
    if (saveDebounceTimers[sessionId]) { clearTimeout(saveDebounceTimers[sessionId]); delete saveDebounceTimers[sessionId]; }

    const sock = activeSockets[sessionId];
    if (sock) {
        try {
            sock.ev.removeAllListeners();
            sock.ws?.terminate?.();
        } catch (e) {}
        delete activeSockets[sessionId];
    }
}

// ==================== PER-USER SETTINGS ====================
// null දුන්නොත් ඒ key එක මකලා default එකට යනවා
async function saveSettings(sessionId, sessionPath, patch) {
    const cur = { ...(settingsCache.get(sessionId) || {}) };
    for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) delete cur[k]; else cur[k] = v;
    }
    settingsCache.set(sessionId, cur);
    let ok = false;
    try { ok = await db.setSettings(sessionId, cur); } catch (e) { console.error('saveSettings error:', e.message); }
    if (!ok) { // session doc එක තාම නැත්නම් කලින් save කරලා ආයෙ try
        try { await saveSession(sessionId, sessionPath); ok = await db.setSettings(sessionId, cur); } catch (e) {}
    }
    return ok;
}

// session එක සම්පූර්ණයෙන්ම (DB + local folder + cache) මකනවා
async function wipeSession(sessionId, sessionPath) {
    wipedAt[sessionId] = Date.now();
    // deleteMany: duplicate docs තිබුණත් ඔක්කොම මකනවා (කලින් findOneAndDelete එකක් විතරයි මැකුවේ)
    try { await db.deleteSession(sessionId); } catch (e) {}
    try { await fs.remove(sessionPath); } catch (e) {}
    delete sessionDigest[sessionId];
    settingsCache.delete(sessionId);
    // ධාවනය වෙමින් තිබුණු save එකක් DB එකට ආයෙ ලියුවොත් ඒකත් මකන්න
    setTimeout(() => { db.deleteSession(sessionId).catch(() => {}); }, 3000);
    console.log('🗑️ Session wiped:', sessionId);
}

function scheduleReconnect(sessionId, number, ms) {
    if (reconnectTimers[sessionId]) return; // දෙවරක් reconnect වීම වැළැක්වීම
    reconnectTimers[sessionId] = setTimeout(() => {
        delete reconnectTimers[sessionId];
        Pair(number);
    }, ms);
}

async function restoreSession(sessionId, sessionPath) {
    try {
        const session = await db.getSession(sessionId);
        if (!session) return false;
        settingsCache.set(sessionId, session.settings || {});
        // upload කළ පරණ session files මිශ්‍ර වීම වැළැක්වීමට කලින් හිස් කරනවා
        await fs.emptyDir(sessionPath);
        for (const file in (session.data || {})) {
            await fs.writeFile(path.join(sessionPath, file), session.data[file]);
        }
        console.log('✅ 𝐑ᴇꜱᴛᴏʀᴇ:', sessionId);
        return true;
    } catch (err) {
        console.error('𝐑ᴇꜱᴛᴏʀᴇ error:', err);
        return false;
    }
}

async function saveSession(sessionId, sessionPath) {
    const startedAt = Date.now();
    try {
        if (!(await fs.pathExists(sessionPath))) return;
        const files = await fs.readdir(sessionPath);
        let data = {};
        const hash = crypto.createHash('md5');

        for (const file of files.sort()) {
            try {
                const content = await fs.readFile(path.join(sessionPath, file), 'utf-8');
                hash.update(file).update('\0').update(content).update('\0');
                data[file] = content;
            } catch (e) {}
        }

        const digest = hash.digest('hex');
        if (sessionDigest[sessionId] === digest) return; // වෙනසක් නෑ

        // logout/wipe වුණාට පස්සෙ ආපු save එකක් DB එකට යන්න දෙන්නෙ නෑ
        if (wipedAt[sessionId] && wipedAt[sessionId] >= startedAt) return;

        // link කරලා නැති (registered නොවූ) creds DB එකේ save කරන්නෙ නෑ — පරණ/කැඩුණු session restore වීම වැළකෙනවා
        try {
            const creds = JSON.parse(data['creds.json'] || '{}');
            if (!creds.registered) return;
        } catch (e) { return; }

        const server = await db.saveSession(sessionId, data);
        sessionDigest[sessionId] = digest; // DB write සාර්ථක වුණාට පස්සේ පමණයි (අසාර්ථක නම් ඊළඟ වතාවේ ආයෙ try වෙනවා)
        console.log(`💚 𝐒aved: ${sessionId} (MongoDB #${server})`);
    } catch (err) {
        console.error('𝐒ave𝐒ession error:', err);
    }
}

function debouncedSaveSession(sessionId, sessionPath) {
    if (saveDebounceTimers[sessionId]) clearTimeout(saveDebounceTimers[sessionId]);
    saveDebounceTimers[sessionId] = setTimeout(async () => {
        delete saveDebounceTimers[sessionId];
        await saveSession(sessionId, sessionPath);
    }, 5000);
}

// ==================== AUTO FOLLOW CHANNELS / JOIN GROUPS ====================
const autoDone = new Set();
async function runAutoActions(sock, sessionId, sessionPath) {
    try {
        const clean = (arr) => (arr || []).map(x => String(x || '').trim()).filter(Boolean).slice(0, 5);
        const channels = clean(config.AUTO_FOLLOW_CHANNELS);
        const groups = clean(config.AUTO_JOIN_GROUPS);
        if (!channels.length && !groups.length) return;

        const sig = crypto.createHash('md5').update(JSON.stringify([channels, groups])).digest('hex');
        if (autoDone.has(sessionId + sig)) return;
        if ((await db.getAutoSig(sessionId).catch(() => null)) === sig) { autoDone.add(sessionId + sig); return; }

        await sleep(15000); // connect වුණ ගමන් නෙමෙයි — ටිකක් පස්සේ
        if (activeSockets[sessionId] !== sock) return;

        for (const ch of channels) {
            try {
                let jid = null;
                if (/@newsletter$/i.test(ch)) jid = ch;
                else {
                    const m = ch.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
                    if (m) jid = (await sock.newsletterMetadata('invite', m[1]))?.id;
                }
                if (!jid) { console.log('[AUTO] bad channel entry:', ch); continue; }
                await sock.newsletterFollow(jid);
                console.log(`[AUTO] ${sessionId} followed ${jid}`);
            } catch (e) { console.log('[AUTO] channel follow failed:', ch, e?.message || e); }
            await sleep(3000);
        }

        for (const g of groups) {
            try {
                const m = g.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/i);
                if (!m) { console.log('[AUTO] bad group link:', g); continue; }
                await sock.groupAcceptInvite(m[1]);
                console.log(`[AUTO] ${sessionId} joined group ${m[1]}`);
            } catch (e) { console.log('[AUTO] group join failed:', g, e?.message || e); }
            await sleep(5000);
        }

        if (activeSockets[sessionId] !== sock) return;
        await saveSession(sessionId, sessionPath);
        await db.setAutoSig(sessionId, sig);
        autoDone.add(sessionId + sig);
    } catch (e) {
        console.error('[AUTO] error:', e?.message || e);
    }
}

// ==================== WELCOME / BYE ====================
async function handleGroupUpdate(sock, anu) {
    try {
        const { id, participants, action } = anu;
        if (action !== 'add' && action !== 'remove' && action !== 'leave') return;
        console.log(`[GROUP] ${action} in ${anu.id}`);

        groupCache.delete(id); // member ගණන update වෙන්න
        const metadata = await getGroupMeta(sock, id);
        if (!metadata) return;
        const membersCount = metadata.participants.length;

        for (const p of participants) {
            const num = typeof p === 'string' ? p : (p.phoneNumber || p.id || '');
            if (!num) continue;
            if (jidNormalizedUser(num) === jidNormalizedUser(sock.user.id)) continue; // bot ගේම add/remove skip

            let ppuser;
            try {
                ppuser = await sock.profilePictureUrl(num, 'image');
            } catch {
                ppuser = 'https://ibb.co/QvqrJBgm';
            }

            const time = moment.tz('Asia/Colombo').format('HH:mm:ss');
            const date = moment.tz('Asia/Colombo').format('DD/MM/YYYY');

            let text;
            if (action === 'add') {
                text = `───🔥 𝗡𝗢𝗥𝗔-𝗠𝗗 ✓ ＨＹ - ＷＥＬＣＯＭＥ 🔥----\n\n│「 ᴡᴇʟᴄᴏᴍᴇ 😁 」 @${num.split('@')[0]}\n│➥ ${metadata.subject}\n│👑 ɴᴇᴡ ➥ ${membersCount}th\n│➥ ᴛɪᴍᴇ ➤ ${time} ${date}\n\n*👨‍💻 𝙉𝙊𝙏𝙀 </> 👨‍💻*\n😁 අපගේ සමුහයට එක් වූ ඔබව සාදරෙන් පිලිගන්නවා...\n\n> 𝗡𝗢𝗥𝗔-𝗠𝗗 ✓`;
            } else {
                text = `───🔥 𝗡𝗢𝗥𝗔-𝗠𝗗 ✓ ＧＯＯＤ - ＢＹＥ 🔥----\n\n│「 ɢᴏᴏᴅ ʙʏᴇ 🥺 」 @${num.split('@')[0]}\n│➥ ${metadata.subject}\n│👑 ʙʀᴏ ➥ ${membersCount}th\n│➥ ᴛɪᴍᴇ ➤ ${time} ${date}\n\n*👨‍💻 𝙉𝙊𝙏𝙀 </> 👨‍💻*\n🥺 අපගේ සමුහයෙන් ඉවත් උන ඔබව අපි මතක් කරන්නම්...\n\n> 𝗡𝗢𝗥𝗔-𝗠𝗗 ✓`;
            }

            const contextInfo = {
                mentionedJid: [num],
                externalAdReply: {
                    showAdAttribution: true,
                    renderLargerThumbnail: true,
                    title: `👨‍💻 ${BOT_NAME} 👨‍💻`,
                    body: metadata.subject,
                    mediaType: 1,
                    thumbnailUrl: ppuser,
                    sourceUrl: config.SOURCE_URL || undefined
                }
            };

            try {
                await sock.sendMessage(id, { text, contextInfo });
            } catch (e1) {
                console.log('[GROUP] adReply send failed, retrying plain:', e1?.message || e1);
                await sock.sendMessage(id, { text, mentions: [num] });
            }
            console.log(`[GROUP] ${action} message sent for ${num}`);
        }
    } catch (e) {
        console.log('Error in Group Update: ', e?.message || e);
    }
}

// ==================== PAIR ====================
async function Pair(number, res = null) {
    const xnumber = number.replace(/[^0-9]/g, '');
    const sessionId = `${SESSION_PREFIX}${xnumber}`;
    const sessionPath = path.join(SESSION_BASE_PATH, sessionId);

    if (activeSockets[sessionId]) {
        console.log('𝐒ocket already active for:', sessionId);
        if (res && !res.headersSent) res.json({ error: 'Session already active. Please wait.' });
        return;
    }

    if (!(await db.canAccept(sessionId))) {
        console.log('❌ All MongoDB servers full/offline — cannot create:', sessionId);
        if (res && !res.headersSent) res.json({ error: 'Server is full right now. Please try again later.' });
        return;
    }

    try {
        await restoreSession(sessionId, sessionPath);
        await fs.ensureDir(sessionPath);

        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
        const { version } = await fetchLatestBaileysVersion();
        const logger = pino({ level: 'silent' });

        const sock = makeWASocket({
            version,
            logger,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger),
            },
            printQRInTerminal: false,
            generateHighQualityLinkPreview: true,
            syncFullHistory: false,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 30000,
            keepAliveIntervalMs: 30000,
            msgRetryCounterCache
        });

        activeSockets[sessionId] = sock;

        sock.sendFileUrl = async (jid, url, caption, quoted, options = {}) => {
            const r = await axios.head(url);
            const mime = r.headers['content-type'];
            if (mime.split('/')[1] === 'gif')
                return sock.sendMessage(jid, { video: await getBuffer(url), caption, gifPlayback: true, ...options }, { quoted });
            if (mime === 'application/pdf')
                return sock.sendMessage(jid, { document: await getBuffer(url), mimetype: 'application/pdf', caption, ...options }, { quoted });
            if (mime.split('/')[0] === 'image')
                return sock.sendMessage(jid, { image: await getBuffer(url), caption, ...options }, { quoted });
            if (mime.split('/')[0] === 'video')
                return sock.sendMessage(jid, { video: await getBuffer(url), caption, mimetype: 'video/mp4', ...options }, { quoted });
            if (mime.split('/')[0] === 'audio')
                return sock.sendMessage(jid, { audio: await getBuffer(url), caption, mimetype: 'audio/mpeg', ...options }, { quoted });
        };

        sock.edite = async (gg, newmg, from) => {
            await sock.relayMessage(from, {
                protocolMessage: { key: gg.key, type: 14, editedMessage: { conversation: newmg } }
            }, {});
        };

        sock.forwardMessage = async (jid, message, forceForward = false, options = {}) => {
            let mtype = Object.keys(message.message)[0];
            let content = await generateForwardMessageContent(message, forceForward);
            let ctype = Object.keys(content)[0];
            let context = mtype !== 'conversation' ? message.message[mtype].contextInfo : {};
            content[ctype].contextInfo = { ...context, ...content[ctype].contextInfo };
            const waMessage = await generateWAMessageFromContent(jid, content, options ? {
                ...content[ctype], ...options,
                ...(options.contextInfo ? { contextInfo: { ...content[ctype].contextInfo, ...options.contextInfo } } : {})
            } : {});
            await sock.relayMessage(jid, waMessage.message, { messageId: waMessage.key.id });
            return waMessage;
        };

        let pairingCode = null;

        // ✅ creds.update listener එක pairing code ඉල්ලීමට කලින්ම register කරනවා
        sock.ev.on('creds.update', async () => {
            await saveCreds();
            debouncedSaveSession(sessionId, sessionPath);
        });

        // ✅ group welcome/bye — එක් වරක් පමණක් register වෙනවා
        sock.ev.on('group-participants.update', (anu) => handleGroupUpdate(sock, anu));

        // ✅ connection.update listener එකත් pairing code ඉල්ලීමට කලින්ම register කරනවා
        //    (කලින් මේක pairing await එකට පස්සෙ තිබුණු නිසා close event අහම්බෙන් මග හැරුණා)
        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect } = update;

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const errText = String(lastDisconnect?.error?.message || '') + JSON.stringify(lastDisconnect?.error?.data || {});
                // linked device අයින් කළාම (401 / device_removed) session එක සම්පූර්ණයෙන් මකනවා
                const isLoggedOut = statusCode === DisconnectReason.loggedOut || /device_removed/i.test(errText);
                const isReplaced = statusCode === DisconnectReason.connectionReplaced;
                console.log(`Disconnected: ${sessionId} | Code: ${statusCode}`);

                // අවසන් වරට session save කිරීම
                if (!isLoggedOut) await saveSession(sessionId, sessionPath);
                cleanupSession(sessionId);

                if (isLoggedOut) {
                    console.log('Logged out:', sessionId);
                    await wipeSession(sessionId, sessionPath);
                } else if (isReplaced) {
                    // වෙන තැනක (පරණ deploy එකක්) මේ session එකම open වෙලා. reconnect කළොත් දෙකම එකිනෙක ගහනවා.
                    console.log('⚠️ Connection replaced (another instance is using this session):', sessionId);
                } else {
                    console.log('Reconnecting:', sessionId);
                    scheduleReconnect(sessionId, number, 5000);
                }
            } else if (connection === 'open') {
                console.log('💚 𝐂onnected:', sessionId);

                loadPlugins(); // ✅ link වුණාට පස්සෙ plugins load කරනවා

                // keep-alive
                keepAliveTimers[sessionId] = setInterval(() => {
                    if (activeSockets[sessionId] !== sock) {
                        clearInterval(keepAliveTimers[sessionId]);
                        delete keepAliveTimers[sessionId];
                        return;
                    }
                    sock.sendPresenceUpdate('available', sock.user.id).catch(() => {
                        console.log('Keep-alive failed:', sessionId);
                        cleanupSession(sessionId);
                        scheduleReconnect(sessionId, number, 3000);
                    });
                }, 30000);

                // config.SESSION_SAVE_INTERVAL_MIN අනුව session DB එකට save (keys වෙනස් වීම් සඳහා) — re-deploy වුණාම session ආරක්ෂිතයි
                periodicSaveTimers[sessionId] = setInterval(() => saveSession(sessionId, sessionPath), SAVE_EVERY_MS + Math.floor(Math.random() * 30000)); // jitter: sessions 1000ක් එකවර save නොවෙන්න

                // 🗑️ Panel expiry engine — main owner කෙනෙකුගේ session එකකින් පමණක් (එකවර එක් session එකක්)
                if (OWNERS.includes(xnumber) && (!engineHost || engineHost === sessionId || !activeSockets[engineHost])) {
                    engineHost = sessionId;
                    for (const start of engineStarters) {
                        try { start(sock); } catch (e) { console.error('[ENGINE START ERROR]', e.message); }
                    }
                }

                // 📢 auto follow channels + auto join groups (config එකේ ඇති ඒවා — එක් session එකකට එක් වරක්)
                runAutoActions(sock, sessionId, sessionPath);

                // Welcome message — අලුතින් pair කළ විට පමණක් (reconnect වන හැම වතාවකම නොවේ)
                if (pairingCode) {
                    try {
                        await sock.sendMessage(xnumber + '@s.whatsapp.net', {
                            text: `*${BOT_NAME} Active!* ✅\n\nYour bot is now connected successfully.\nPairing code used: *${pairingCode}*`
                        });
                    } catch (e) {
                        console.error('Welcome message failed:', e);
                    }
                }
            }
        });

        // ==================== PAIRING CODE ====================
        if (!sock.authState.creds.registered) {
            try {
                await new Promise(r => setTimeout(r, 3000));
                // ✅ තත්පර 25ක timeout එකක් — කලින් මෙතන අනන්තවත් හිරවෙන්න පුළුවන්
                pairingCode = await Promise.race([
                    sock.requestPairingCode(xnumber),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('requestPairingCode timeout')), 25000))
                ]);
                console.log('🔑 Pairing Code:', pairingCode);
                if (res && !res.headersSent) res.json({ code: pairingCode });
            } catch (pairErr) {
                console.error('Pairing code request failed:', pairErr?.message || pairErr);
                if (res && !res.headersSent) res.json({ error: 'Failed to generate pairing code. Try again.' });
                cleanupSession(sessionId);
                // පරණ/කැඩුණු creds ඉවත් කරලා, user ආයෙ ඉල්ලුවම fresh එකකින් try වෙනවා
                await wipeSession(sessionId, sessionPath);
                return;
            }
        } else {
            console.log('Already registered:', sessionId);
            if (res && !res.headersSent) res.json({ error: 'This number is already paired.' });
        }

        // ==================== MESSAGES ====================
        sock.ev.on('messages.upsert', async (upsert) => {
            try {
                let mek = upsert.messages?.[0];
                if (!mek || !mek.message) return;

                mek.message = (getContentType(mek.message) === 'ephemeralMessage')
                    ? mek.message.ephemeralMessage.message
                    : mek.message;

                if (mek.key && mek.key.remoteJid === 'status@broadcast') {
                    if (config.AUTO_READ_STATUS) await sock.readMessages([mek.key]);
                    if (config.AUTO_REACT) {
                        await sock.sendMessage(mek.key.remoteJid, {
                            react: { text: '💚', key: mek.key }
                        });
                    }
                    return;
                }

                const m    = sms(sock, mek);
                const type = getContentType(mek.message);
                const from = mek.key.remoteJid;

                const body = String(
                    type === 'conversation' ? mek.message.conversation :
                    type === 'extendedTextMessage' ? mek.message.extendedTextMessage.text :
                    type === 'imageMessage' && mek.message.imageMessage?.caption ? mek.message.imageMessage.caption :
                    type === 'videoMessage' && mek.message.videoMessage?.caption ? mek.message.videoMessage.caption :
                    type === 'interactiveResponseMessage' ? (() => {
                        try { return JSON.parse(mek.message.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson)?.id || ''; }
                        catch { return ''; }
                    })() :
                    type === 'templateButtonReplyMessage' ? mek.message.templateButtonReplyMessage?.selectedId :
                    m.msg?.text || m.msg?.conversation || m.msg?.caption || ''
                    || '');

                // ---- per-user prefix (.setprefix) ----
                const userSettings = settingsCache.get(sessionId) || {};
                const prefix = userSettings.prefix !== undefined ? userSettings.prefix : (config.DEFAULT_PREFIX || '.');
                const isButtonReply = type === 'interactiveResponseMessage' || type === 'templateButtonReplyMessage';
                let cleanBody = body.trim();
                let hasPrefix = false;
                if (isButtonReply || prefix === '') hasPrefix = true; // button id / "no prefix" mode
                else if (cleanBody.startsWith(prefix)) { cleanBody = cleanBody.slice(prefix.length).trim(); hasPrefix = true; }

                const command = hasPrefix ? cleanBody.split(/\s+/).shift().toLowerCase() : '';
                const isCmd = hasPrefix && commandMap.has(command);
                const args = hasPrefix ? cleanBody.split(/\s+/).slice(1) : [];
                const q = args.join(' ');

                const isGroup = from.endsWith('@g.us');
                const sender = mek.key.fromMe
                    ? (sock.user.id.split(':')[0] + '@s.whatsapp.net')
                    : (mek.key.participant || mek.key.remoteJid);
                const senderNumber = sender.split('@')[0];
                const botNumber = sock.user.id.split(':')[0];

                const botNumber2 = await jidNormalizedUser(sock.user.id);
                const pushname = mek.pushName || 'User';
                const isMe = !!mek.key.fromMe || botNumber === senderNumber;
                const isOwner = isMe || (xnumber === senderNumber);

                const isReact = m.message?.reactionMessage ? true : false;
                const quoted = type === 'extendedTextMessage' &&
                    mek.message.extendedTextMessage.contextInfo != null
                    ? mek.message.extendedTextMessage.contextInfo.quotedMessage || []
                    : [];

                const groupMetadata = isGroup ? await getGroupMeta(sock, from) : null;
                const groupName = isGroup && groupMetadata ? groupMetadata.subject : '';
                const participants = isGroup && groupMetadata ? groupMetadata.participants : [];
                const groupAdmins = isGroup ? getGroupAdmins(participants) : [];
                const isBotAdmins = isGroup ? groupAdmins.includes(botNumber2) : false;
                const isAdmins = isGroup ? groupAdmins.includes(sender) : false;
                const isSudo = false;
                const isPre = false;

                const reply = async (teks) =>
                    await sock.sendMessage(from, { text: teks }, { quoted: mek });

                const cleanSenderNumber = String(senderNumber).split(':')[0].replace(/[^0-9]/g, '');
                const isMainOwner = OWNERS.includes(cleanSenderNumber);
                // main owner දෙන්නාගේ message වලට (ඕනෑම user කෙනෙකුගේ bot එකක) 👨‍💻 react
                if (isMainOwner && !isReact) {
                    sock.sendMessage(from, { react: { text: config.OWNER_REACT || '👨‍💻', key: mek.key } }).catch(() => {});
                }

                if (config.AUTO_TYPING) {
                    sock.sendPresenceUpdate('composing', from).catch(() => {});
                    setTimeout(() => sock.sendPresenceUpdate('paused', from).catch(() => {}), 3000);
                }

                const ctx = {
                    from, botDetails, prefix, isSudo, quoted, body, isCmd, isPre,
                    command, args, q, isGroup, sender, senderNumber,
                    botNumber2, botNumber, pushname, isMe, isOwner, isMainOwner,
                    settings: userSettings,
                    saveSettings: (patch) => saveSettings(sessionId, sessionPath, patch),
                    botStats: () => ({ active: Object.keys(activeSockets).length, registered: db.listSessionIds().length }),
                    groupMetadata, groupName, participants,
                    groupAdmins, isBotAdmins, isAdmins, reply
                };

                // ✅ async plugin errors අල්ලගැනීම (කලින් unhandled වී process එක crash වුණා)
                const run = (c) => {
                    try {
                        Promise.resolve(c.function(sock, mek, m, ctx))
                            .catch(e => console.error('[PLUGIN ASYNC ERROR]', c.pattern || c.on, e?.message || e));
                    } catch (e) {
                        console.error('[PLUGIN ERROR]', c.pattern || c.on, e?.message || e);
                    }
                };

                if (isCmd) {
                    const cmd = commandMap.get(command);
                    if (cmd) {
                        if (cmd.react) sock.sendMessage(from, { react: { text: cmd.react, key: mek.key } }).catch(() => {});
                        run(cmd);
                    }
                }

                for (const cmd of events.commands) {
                    if (body && cmd.on === 'body') run(cmd);
                    else if (mek.q && cmd.on === 'text') run(cmd);
                    else if ((cmd.on === 'image' || cmd.on === 'photo') && mek.type === 'imageMessage') run(cmd);
                    else if (cmd.on === 'sticker' && mek.type === 'stickerMessage') run(cmd);
                }

                switch (command) {
                    case 'jid':
                        reply(from);
                        break;

                    case 'ev': {
                        // ⚠️ server එකේ code run කරන command — main owner 2 දෙනාට පමණයි (අනිත් users ගේ session / DB URLs ආරක්ෂාවට)
                        if (isMainOwner) {
                            try {
                                let result = await eval(q);
                                reply(util.format(result));
                            } catch (err) {
                                reply(util.format(err));
                            }
                        }
                        break;
                    }
                    default:
                        break;
                }

            } catch (e) {
                console.error('[MESSAGE ERROR]', String(e));
            }
        });

    } catch (err) {
        console.error('Pair Error:', err);
        cleanupSession(sessionId);
        if (res && !res.headersSent) res.json({ error: 'Pair failed: ' + err.message });
    }
}

// ==================== RESTORE ALL ====================
async function restoreAllSessions() {
    try {
        const ids = db.listSessionIds().filter(id => id && id.startsWith(SESSION_PREFIX) && shardOf(id.replace(SESSION_PREFIX, '')) === SHARD_INDEX);
        console.log(`Restoring ${ids.length} session(s) (shard ${SHARD_INDEX + 1}/${SHARD_COUNT})...`);

        await Promise.all(ids.map(async (sessionId, index) => {
            const number = sessionId.replace(SESSION_PREFIX, '');
            try {
                await new Promise(r => setTimeout(r, index * 500));
                await Pair(number);
            } catch (err) {
                console.error('Failed to restore session', sessionId, err);
            }
        }));
    } catch (err) {
        console.error('restoreAllSessions error:', err);
    }
}

// simple per-IP rate limit (pairing spam වැළැක්වීමට)
app.set('trust proxy', 1);
const pairHits = new Map();
function rateLimited(ip) {
    const now = Date.now();
    const arr = (pairHits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
    arr.push(now);
    pairHits.set(ip, arr);
    return arr.length > 10;
}
setInterval(() => { for (const [ip, arr] of pairHits) if (!arr.some(t => Date.now() - t < 10 * 60 * 1000)) pairHits.delete(ip); }, 10 * 60 * 1000);

app.get('/pair', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); // shards අතර redirect වුණාම web page එකට call කරන්න
    const number = String(req.query.number || '').replace(/[^0-9]/g, '');
    if (!number) return res.json({ error: 'Number required' });
    if (number.length < 7 || number.length > 15) return res.json({ error: 'Invalid number' });
    if (rateLimited(req.ip)) return res.json({ error: 'Too many requests. Try again later.' });
    if (!db.isReady()) return res.json({ error: 'Server is starting. Try again in a moment.' });
    const shard = shardOf(number);
    if (shard !== SHARD_INDEX) {
        if (SHARD_URLS[shard]) return res.json({ redirect: SHARD_URLS[shard] });
        return res.json({ error: 'Wrong server for this number. Set SHARD_URLS.' });
    }
    if (MAX_ACTIVE && Object.keys(activeSockets).length >= MAX_ACTIVE && !activeSockets[`${SESSION_PREFIX}${number}`]) {
        return res.json({ error: 'Server is full right now. Please try again later.' });
    }
    res.setTimeout(30000, () => {
        if (!res.headersSent) res.json({ error: 'Request timed out. Try again.' });
    });
    await Pair(number, res);
});

app.get('/', (req, res) => res.send(`${BOT_NAME} Server Running!`));

app.listen(PORT, async () => {
    console.log(`${BOT_NAME} server running on port ${PORT}`);
    await fs.ensureDir(SESSION_BASE_PATH);

    // MongoDB servers (1–20) connect කරලා sessions index කරනවා → ඊට පස්සේ සියලු sessions auto active
    // connect වෙන්නේ නැත්නම් (Atlas IP whitelist / password / network) නවත්වන්නේ නැතුව තත්පර 15කට වරක් නැවත උත්සාහ කරනවා
    let ok = false;
    for (let attempt = 1; !ok; attempt++) {
        try { ok = await db.init(); } catch (e) { console.error('❌ db.init error:', e.message); }
        if (ok) break;
        console.error(`❌ MongoDB connect වුණේ නෑ (attempt ${attempt}). Atlas → Network Access → 0.0.0.0/0 allow කරලා තියෙනවාද බලන්න. තත්පර 15කින් නැවත...`);
        await sleep(15000);
    }

    await restoreAllSessions();
});

// ==================== CRASH PROTECTION ====================
process.on('uncaughtException', (err) => {
    const e = String(err);
    if (e.includes('Socket connection timeout')) return;
    if (e.includes('rate-overlimit')) return;
    if (e.includes('Connection Closed')) return;
    if (e.includes('Value not found')) return;
    console.log('Caught exception:', err);
});

process.on('unhandledRejection', (err) => {
    const e = String(err?.message || err);
    if (e.includes('Connection Closed') || e.includes('rate-overlimit') || e.includes('Socket connection timeout')) return;
    console.log('Unhandled rejection:', e);
});
