// ============================================================
//  NORA-MD helpers — templates, image handling, safe URL fetch
// ============================================================
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');
const moment = require('moment-timezone');
const { downloadContentFromMessage } = require('@sasa-dev/void-baileys');
const config = require('../config');

const MAX_STORED_IMAGE = 350 * 1024; // MongoDB doc එක ලොකු වෙන්නේ නැති වෙන්න

// ---------- text ----------
const render = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));

const fmtUptime = (sec) => {
    sec = Math.floor(sec);
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return `${d ? d + 'd ' : ''}${h}h ${m}m ${s}s`;
};

const nowInfo = () => ({
    time: moment.tz('Asia/Colombo').format('hh:mm:ss A'),
    date: moment.tz('Asia/Colombo').format('DD/MM/YYYY'),
});

// ---------- SSRF-safe URL fetch (user දෙන URL එකෙන් server එකේ internal දේවල් කියවන්න බැරි වෙන්න) ----------
function isPrivateIp(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    if (net.isIPv6(ip)) {
        const l = ip.toLowerCase();
        if (l === '::1' || l === '::') return true;
        if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
        return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
    }
    return true;
}

async function assertPublicUrl(raw) {
    let u;
    try { u = new URL(raw); } catch (e) { throw new Error('Invalid URL'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('Only http/https links allowed');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
        if (isPrivateIp(host)) throw new Error('This address is not allowed');
        return u;
    }
    const addrs = await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('This address is not allowed');
    return u;
}

async function fetchImageBuffer(url) {
    await assertPublicUrl(url);
    const r = await axios.get(url, {
        responseType: 'arraybuffer', timeout: 12000, maxRedirects: 0,
        maxContentLength: 8 * 1024 * 1024, maxBodyLength: 8 * 1024 * 1024,
        headers: { 'User-Agent': 'Mozilla/5.0 NORA-MD' },
    });
    const buf = Buffer.from(r.data);
    if (!isImageBuffer(buf)) throw new Error('That link is not a direct image (jpg/png/webp). Use a direct image link.');
    return buf;
}

function isImageBuffer(b) {
    if (!b || b.length < 12) return false;
    return (b[0] === 0xFF && b[1] === 0xD8) ||                                   // jpeg
        (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) ||     // png
        (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') || // webp
        b.slice(0, 3).toString() === 'GIF';
}

// ---------- compress → base64 (MongoDB එකේ save කරන්න) ----------
async function toStoredImage(buf) {
    if (!isImageBuffer(buf)) throw new Error('Not an image');
    let sharp;
    try { sharp = require('sharp'); } catch (e) { sharp = null; }
    if (!sharp) {
        if (buf.length > MAX_STORED_IMAGE) throw new Error('Image too large');
        return buf.toString('base64');
    }
    for (const [w, q] of [[720, 72], [600, 58], [480, 45]]) {
        const out = await sharp(buf, { failOn: 'none' }).rotate().resize({ width: w, withoutEnlargement: true }).jpeg({ quality: q }).toBuffer();
        if (out.length <= MAX_STORED_IMAGE) return out.toString('base64');
    }
    throw new Error('Image is too large even after compression');
}

// replied / attached image message එකෙන් buffer එක (shared temp file නැතුව — users ගේ images මිශ්‍ර වෙන්නේ නෑ)
async function imageFromMessage(m) {
    let target = null;
    if (m.quoted && m.quoted.type === 'imageMessage') target = m.quoted.msg;
    else if (m.type === 'imageMessage') target = m.msg;
    if (!target) return null;
    const stream = await downloadContentFromMessage(target, 'image');
    const chunks = [];
    let size = 0;
    for await (const c of stream) {
        size += c.length;
        if (size > 12 * 1024 * 1024) throw new Error('Image too large');
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}

// ---------- which image to send ----------
const assetCache = {};
function bundled(name) {
    if (!assetCache[name]) {
        try { assetCache[name] = fs.readFileSync(path.join(__dirname, '..', 'assets', name)); } catch (e) { assetCache[name] = null; }
    }
    return assetCache[name];
}
// order: user's saved image → config default URL → bundled banner → null
function pickImage(settings, kind) {
    const saved = settings && settings[kind + 'Img'];
    if (saved) return Buffer.from(saved, 'base64');
    const url = config[kind === 'alive' ? 'DEFAULT_ALIVE_IMG' : 'DEFAULT_MENU_IMG'];
    if (url) return { url };
    return bundled(kind + '.jpg');
}

async function sendWithImage(conn, from, image, caption, quoted) {
    if (image) {
        try {
            return await conn.sendMessage(from, { image, caption }, { quoted });
        } catch (e) { console.log('[IMG SEND FAILED]', e?.message || e); }
    }
    return conn.sendMessage(from, { text: caption }, { quoted });
}

module.exports = { render, fmtUptime, nowInfo, assertPublicUrl, fetchImageBuffer, toStoredImage, imageFromMessage, pickImage, sendWithImage, isPrivateIp, isImageBuffer };
