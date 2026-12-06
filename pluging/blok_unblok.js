const { cmd } = require('../command');
const config = require('../config');
const OWNER_NUMBERS = (config.OWNER_NUMBERS || []).map(n => String(n));

const isOwnerCheck = (m, mek, isMe) => {
    const sender = (m.sender || mek.key.participant || mek.key.remoteJid || "").split("@")[0].split(":")[0];
    return isMe || OWNER_NUMBERS.includes(sender);
};

// target user ගන්නවා: reply > mention > number > private chat
const getTarget = (m, mek, args, from) => {
    if (m.quoted && (m.quoted.sender || m.quoted.participant)) {
        return (m.quoted.sender || m.quoted.participant);
    }
    const mentioned = mek.message?.extendedTextMessage?.contextInfo?.mentionedJid;
    if (mentioned && mentioned.length) return mentioned[0];
    if (args[0]) {
        const num = args[0].replace(/[^0-9]/g, '');
        if (num.length >= 9) return num + '@s.whatsapp.net';
    }
    if (from && from.endsWith('@s.whatsapp.net')) return from;
    return null;
};

const cleanNum = (jid) => jid.split('@')[0].split(':')[0];

cmd({
    pattern: "block",
    desc: "Block a user (OWNER ONLY)",
    category: "owner",
    react: "🚫",
    use: '.block 947xxxxxxxx  |  reply  |  @mention',
    filename: __filename
}, async (conn, mek, m, { from, args, reply, isMe }) => {
    try {
        if (!isOwnerCheck(m, mek, isMe)) return reply('_</> 🚫 ɴᴏʀᴀ-ᴍᴅ ᴏᴡɴᴇʀ ᴏɴʟʏ ᴄᴍᴅ..._');

        const target = getTarget(m, mek, args, from);
        if (!target) return reply("🪽 *Usage:* `block 947xxxxxxxx`\n_නැත්නම් කෙනෙකුගේ message එකකට reply කරන්න._");

        const num = cleanNum(target);
        if (OWNER_NUMBERS.includes(num)) return reply("❌ *Owner කෙනෙක්ව block කරන්න බෑ!*");

        await conn.updateBlockStatus(target, "block");

        let msg = `╭───═❮ *•° 🚫 NORA-MD USER BLOCKED °•* ❯═───❖\n`;
        msg += `│\n`;
        msg += `*❮ 📱 NUMBER ➟* ${num}\n`;
        msg += `*❮ ⚡ STATUS ➟* Blocked ✓\n`;
        msg += `│\n`;
        msg += `╰━━━━━━━━━━━━━━━┈⊷\n> *𝗡𝗢𝗥𝗔-𝗠𝗗 ✓*`;
        return reply(msg);
    } catch (e) {
        console.log(e);
        return reply(`❌ *Error:* ${e.message}`);
    }
});

cmd({
    pattern: "unblock",
    desc: "Unblock a user (OWNER ONLY)",
    category: "owner",
    react: "✅",
    use: '.unblock 947xxxxxxxx  |  reply  |  @mention',
    filename: __filename
}, async (conn, mek, m, { from, args, reply, isMe }) => {
    try {
        if (!isOwnerCheck(m, mek, isMe)) return reply('_</> 🚫 ɴᴏʀᴀ-ᴍᴅ ᴏᴡɴᴇʀ ᴏɴʟʏ ᴄᴍᴅ..._');

        const target = getTarget(m, mek, args, from);
        if (!target) return reply("🪽 *Usage:* `unblock 947xxxxxxxx`");

        const num = cleanNum(target);
        await conn.updateBlockStatus(target, "unblock");

        let msg = `╭───═❮ *•° ✅ NORA-MD USER UNBLOCKED °•* ❯═───❖\n`;
        msg += `│\n`;
        msg += `*❮ 📱 NUMBER ➟* ${num}\n`;
        msg += `*❮ ⚡ STATUS ➟* Unblocked ✓\n`;
        msg += `│\n`;
        msg += `╰━━━━━━━━━━━━━━━┈⊷\n> *𝗡𝗢𝗥𝗔-𝗠𝗗 ✓*`;
        return reply(msg);
    } catch (e) {
        console.log(e);
        return reply(`❌ *Error:* ${e.message}`);
    }
});