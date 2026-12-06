
const { cmd } = require('../command');
const config = require('../config');
const { fetchImageBuffer, toStoredImage, imageFromMessage } = require('../lib/helpers');

const BOT = config.BOT_NAME || 'NORA-MD';
const OWNER_ONLY = `🚫 _Only the owner of this bot can change settings._`;
const VARS = '`{bot} {name} {prefix} {uptime} {time} {date} {count}`';

const guard = async (ctx) => { if (!ctx.isOwner) { await ctx.reply(OWNER_ONLY); return false; } return true; };

cmd({ pattern: 'setprefix', desc: 'Change your bot prefix', category: 'settings', react: '⚙️', filename: __filename },
    async (conn, mek, m, ctx) => {
        if (!(await guard(ctx))) return;
        const v = (ctx.args[0] || '').trim();
        const p = ctx.prefix === '' ? '' : ctx.prefix;
        if (!v) return ctx.reply(`⚙️ *Usage:* ${p}setprefix !\n\n• 1–3 characters (. ! # $ / ...)\n• ${p}setprefix none → commands without prefix\n• Current: *${p === '' ? 'none' : p}*\n\n_Forgot your prefix? Send_ *resetprefix*`);
        let next;
        if (/^(none|off|no)$/i.test(v)) next = '';
        else if (/^\S{1,3}$/.test(v) && !/^[a-z0-9]+$/i.test(v)) next = v;
        else return ctx.reply('❌ Prefix must be 1–3 symbols (like `.` `!` `#`), or *none*.');
        await ctx.saveSettings({ prefix: next });
        await ctx.reply(`✅ *Prefix changed:* ${next === '' ? '_none_ (no prefix needed)' : '`' + next + '`'}\n\nTry: ${next}menu`);
    });

// owner දෙයින් prefix අමතක වුණොත් — prefix නැතුව "resetprefix" යවන්න
cmd({ on: 'body', dontAddCommandList: true, filename: __filename },
    async (conn, mek, m, ctx) => {
        if (!ctx.isOwner || String(ctx.body).trim().toLowerCase() !== 'resetprefix') return;
        await ctx.saveSettings({ prefix: null });
        await ctx.reply(`✅ Prefix reset to default: *${config.DEFAULT_PREFIX}*`);
    });

function textSetter(key, label, example) {
    return async (conn, mek, m, ctx) => {
        if (!(await guard(ctx))) return;
        const p = ctx.prefix === '' ? '' : ctx.prefix;
        const name = key === 'aliveMsg' ? 'setalive' : 'setmenu';
        const raw = ctx.body.trim().replace(/^\S+\s*/, ''); // command එකට පස්සේ මුළු text එකම (පේළි බිඳීම් සමඟ)
        if (!raw) {
            return ctx.reply(`✏️ *${p}${name} <your text>*\n\nPlaceholders: ${VARS}\n\n*Example:*\n${p}${name} ${example}\n\n• ${p}${name} reset → default\n• Image: ${p}${name === 'setalive' ? 'setaliveimg' : 'setmenuimg'}`);
        }
        if (/^reset$/i.test(raw)) {
            await ctx.saveSettings({ [key]: null });
            return ctx.reply(`✅ ${label} reset to default.`);
        }
        if (raw.length > 1500) return ctx.reply('❌ Text too long (max 1500 characters).');
        await ctx.saveSettings({ [key]: raw });
        await ctx.reply(`✅ *${label} saved!* Try *${p}${name === 'setalive' ? 'alive' : 'menu'}*`);
    };
}
cmd({ pattern: 'setalive', desc: 'Set your custom alive text', category: 'settings', react: '✏️', filename: __filename },
    textSetter('aliveMsg', 'Alive message', '🔥 {bot} is online!\\n⏱️ {uptime}'));
cmd({ pattern: 'setmenu', desc: 'Set your custom menu header', category: 'settings', react: '✏️', filename: __filename },
    textSetter('menuMsg', 'Menu header', '╭─ {bot} ─╮\\n👋 {name}  |  {prefix}'));

// ---------------- setaliveimg / setmenuimg (image url OR reply to an image) ----------------
function imageSetter(key, label, cmdName) {
    return async (conn, mek, m, ctx) => {
        if (!(await guard(ctx))) return;
        const p = ctx.prefix === '' ? '' : ctx.prefix;
        const arg = (ctx.args[0] || '').trim();
        if (/^reset$/i.test(arg)) {
            await ctx.saveSettings({ [key]: null });
            return ctx.reply(`✅ ${label} image reset to default.`);
        }
        try {
            let buf = null;
            if (/^https?:\/\//i.test(arg)) buf = await fetchImageBuffer(arg);   // URL → download කරලා save (link මැරුණත් image එක පවතිනවා)
            else buf = await imageFromMessage(m);                                // image එකකට reply / caption එකේ command
            if (!buf) {
                return ctx.reply(`🖼️ *${p}${cmdName}*\n\n• Reply to an image with *${p}${cmdName}*\n• or send an image with the caption *${p}${cmdName}*\n• or *${p}${cmdName} https://direct-image-link.jpg*\n• *${p}${cmdName} reset* → default image`);
            }
            const stored = await toStoredImage(buf);
            await ctx.saveSettings({ [key]: stored });
            await ctx.reply(`✅ *${label} image saved!* (${Math.round(stored.length * 0.75 / 1024)} KB)\nTry *${p}${cmdName === 'setaliveimg' ? 'alive' : 'menu'}*`);
        } catch (e) {
            await ctx.reply(`❌ ${e.message || 'Could not save the image'}`);
        }
    };
}
cmd({ pattern: 'setaliveimg', alias: ['setaliveurl'], desc: 'Set your alive image (reply / url)', category: 'settings', react: '🖼️', filename: __filename },
    imageSetter('aliveImg', 'Alive', 'setaliveimg'));
cmd({ pattern: 'setmenuimg', alias: ['setmenuurl'], desc: 'Set your menu image (reply / url)', category: 'settings', react: '🖼️', filename: __filename },
    imageSetter('menuImg', 'Menu', 'setmenuimg'));

// ---------------- settings / resetsettings ----------------
cmd({ pattern: 'settings', desc: 'Show your current settings', category: 'settings', react: '📋', filename: __filename },
    async (conn, mek, m, ctx) => {
        if (!(await guard(ctx))) return;
        const s = ctx.settings || {};
        const p = ctx.prefix === '' ? '' : ctx.prefix;
        const yn = (v) => (v ? '✅ custom' : '▫️ default');
        await ctx.reply([
            '╭━━━〔 ⚙️ *SETTINGS* 〕━━━┈⊷',
            `┃ ⚡ Prefix     : ${ctx.prefix === '' ? 'none' : ctx.prefix}`,
            `┃ ✏️ Alive text : ${yn(s.aliveMsg)}`,
            `┃ 🖼️ Alive img  : ${yn(s.aliveImg)}`,
            `┃ ✏️ Menu text  : ${yn(s.menuMsg)}`,
            `┃ 🖼️ Menu img   : ${yn(s.menuImg)}`,
            '╰━━━━━━━━━━━━━━━━━━┈⊷',
            `${p}setprefix • ${p}setalive • ${p}setaliveimg`,
            `${p}setmenu • ${p}setmenuimg • ${p}resetsettings`,
            `> ${BOT}`,
        ].join('\n'));
    });

cmd({ pattern: 'resetsettings', desc: 'Reset all your settings', category: 'settings', react: '♻️', filename: __filename },
    async (conn, mek, m, ctx) => {
        if (!(await guard(ctx))) return;
        await ctx.saveSettings({ prefix: null, aliveMsg: null, aliveImg: null, menuMsg: null, menuImg: null });
        await ctx.reply('♻️ All settings reset to default.');
    });
