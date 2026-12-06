// NORA-MD — main commands: alive, ping, menu, system, cmd
const os = require('os');
const { cmd, commands } = require('../command');
const config = require('../config');
const { render, fmtUptime, nowInfo, pickImage, sendWithImage } = require('../lib/helpers');

const BOT = config.BOT_NAME || 'NORA-MD';
const mb = (b) => (b / 1024 / 1024).toFixed(0) + ' MB';

const DEFAULT_ALIVE = [
    '╭━━━〔 *{bot}* 〕━━━┈⊷',
    '┃ 🟢 *I am alive, {name}!*',
    '┃ ⏱️ Uptime  : {uptime}',
    '┃ ⚡ Prefix  : {prefix}',
    '┃ 🕒 Time    : {time}',
    '┃ 📅 Date    : {date}',
    '╰━━━━━━━━━━━━━━━━━━┈⊷',
    '> {bot}',
].join('\n');

const DEFAULT_MENU = [
    '╭━━━〔 *{bot}* 〕━━━┈⊷',
    '┃ 👋 Hi *{name}*',
    '┃ ⚡ Prefix   : {prefix}',
    '┃ ⏱️ Uptime   : {uptime}',
    '┃ 🧩 Commands : {count}',
    '┃ 📅 {date} • {time}',
    '╰━━━━━━━━━━━━━━━━━━┈⊷',
].join('\n');

const vars = (ctx) => ({
    bot: BOT,
    name: ctx.pushname || 'User',
    prefix: ctx.prefix === '' ? 'none' : ctx.prefix,
    uptime: fmtUptime(process.uptime()),
    count: commands.filter(c => c.pattern && !c.dontAddCommandList).length,
    ...nowInfo(),
});

// ---------------- alive ----------------
cmd({ pattern: 'alive', alias: ['bot', 'online'], desc: 'Check if the bot is alive', category: 'main', react: '🟢', filename: __filename },
    async (conn, mek, m, ctx) => {
        const s = ctx.settings || {};
        const text = render(s.aliveMsg || DEFAULT_ALIVE, vars(ctx));
        await sendWithImage(conn, ctx.from, pickImage(s, 'alive'), text, mek);
    });

// ---------------- ping ----------------
cmd({ pattern: 'ping', alias: ['speed'], desc: 'Bot response speed', category: 'main', react: '🏓', filename: __filename },
    async (conn, mek, m, ctx) => {
        const t = Date.now();
        const sent = await conn.sendMessage(ctx.from, { text: '🏓 *Pinging...*' }, { quoted: mek });
        const ms = Date.now() - t;
        const text = `🏓 *Pong!*\n\n⚡ Speed : *${ms} ms*\n⏱️ Uptime : ${fmtUptime(process.uptime())}\n\n> ${BOT}`;
        try { await conn.edite(sent, text, ctx.from); } catch (e) { await ctx.reply(text); }
    });

// ---------------- menu ----------------
function buildMenu(ctx) {
    const s = ctx.settings || {};
    const v = vars(ctx);
    const p = ctx.prefix === '' ? '' : ctx.prefix;
    const cats = {};
    for (const c of commands) {
        if (!c.pattern || c.dontAddCommandList) continue;
        (cats[c.category || 'misc'] = cats[c.category || 'misc'] || []).push(c);
    }
    const icons = { main: '🏠', settings: '⚙️', owner: '👑', misc: '📦' };
    let out = render(s.menuMsg || DEFAULT_MENU, v) + '\n';
    for (const cat of Object.keys(cats).sort()) {
        out += `\n╭─❮ ${icons[cat] || '🔹'} *${cat.toUpperCase()}* ❯\n`;
        for (const c of cats[cat].sort((a, b) => a.pattern.localeCompare(b.pattern))) {
            out += `│ ◦ ${p}${c.pattern}${c.desc ? ' — _' + c.desc + '_' : ''}\n`;
        }
        out += '╰───────────┈⊷\n';
    }
    return out + `\n> ${BOT}`;
}

cmd({ pattern: 'menu', alias: ['help', 'panel'], desc: 'Show the command menu', category: 'main', react: '📜', filename: __filename },
    async (conn, mek, m, ctx) => {
        await sendWithImage(conn, ctx.from, pickImage(ctx.settings, 'menu'), buildMenu(ctx), mek);
    });

// ---------------- cmd (all commands, compact) ----------------
cmd({ pattern: 'cmd', alias: ['commands', 'allcmd'], desc: 'List every command name', category: 'main', react: '🧩', filename: __filename },
    async (conn, mek, m, ctx) => {
        const p = ctx.prefix === '' ? '' : ctx.prefix;
        const list = commands.filter(c => c.pattern && !c.dontAddCommandList);
        const names = list.map(c => `${p}${c.pattern}`).sort();
        await ctx.reply(`🧩 *${BOT} — ${list.length} commands*\n\n${names.join('\n')}\n\n> Use *${p}menu* for details`);
    });

// ---------------- system ----------------
cmd({ pattern: 'system', alias: ['sys', 'status'], desc: 'Server & bot status', category: 'main', react: '🖥️', filename: __filename },
    async (conn, mek, m, ctx) => {
        const st = ctx.botStats ? ctx.botStats() : { active: 0, registered: 0 };
        const mem = process.memoryUsage();
        const total = os.totalmem(), free = os.freemem();
        const cpu = os.cpus()[0];
        const text = [
            '╭━━━〔 🖥️ *SYSTEM* 〕━━━┈⊷',
            `┃ 🤖 Bot      : ${BOT}`,
            `┃ ⏱️ Uptime   : ${fmtUptime(process.uptime())}`,
            `┃ 🧠 RAM      : ${mb(total - free)} / ${mb(total)}`,
            `┃ 📦 Bot RAM  : ${mb(mem.rss)}`,
            `┃ ⚙️ CPU      : ${cpu ? cpu.model.trim() : 'n/a'} × ${os.cpus().length}`,
            `┃ 🖧 Platform : ${os.type()} ${os.arch()}`,
            `┃ 🟩 Node     : ${process.version}`,
            `┃ 👥 Online   : ${st.active} sessions`,
            `┃ 💾 Saved    : ${st.registered} sessions`,
            '╰━━━━━━━━━━━━━━━━━━┈⊷',
            `> ${BOT}`,
        ].join('\n');
        await ctx.reply(text);
    });
