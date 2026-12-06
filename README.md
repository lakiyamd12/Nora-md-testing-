# NORA-MD

Multi-user WhatsApp bot — web pairing, MongoDB sessions (up to 20 servers), per-user settings.

## Setup
1. `config.js` → `MONGO_URLS` (MongoDB URL 1–20) පුරවන්න (හෝ env `MONGO_URLS` / `MONGODB_URI_1…20`).
2. `MAX_SESSIONS_PER_DB` — server 1 පිරුණාම අලුත් sessions ඊළඟ server එකට auto යනවා.
3. `AUTO_FOLLOW_CHANNELS` (max 5, JID/link) සහ `AUTO_JOIN_GROUPS` (max 5, links) පුරවන්න.
4. `npm install` → `npm start` → site එක open කරලා number එක දී pairing code එක ගන්න.

## Commands (default prefix `.`)
| Command | |
|---|---|
| alive, ping, menu, cmd, system | හැමෝටම |
| setprefix `<symbol>` / `none` | prefix වෙනස් කිරීම |
| setalive `<text>` / reset | alive text (`{bot} {name} {prefix} {uptime} {time} {date} {count}`) |
| setmenu `<text>` / reset | menu header text |
| setaliveimg / setmenuimg | image එකකට reply කරලා, හෝ caption එකේ command එක, හෝ `url` |
| settings, resetsettings | දැනට තියෙන settings / reset |
| block, unblock | owner |

Settings **හැම number එකකටම වෙනම**, MongoDB එකේ save වෙනවා (restart/redeploy වුණත් පවතිනවා). Settings වෙනස් කරන්න පුළුවන් bot එකේ අයිතිකරුට පමණයි.
Prefix අමතක වුණොත් prefix නැතුව `resetprefix` යවන්න.

## Main owners
`94769132291`, `94757734999` — ඔවුන්ගේ message වලට සියලු bots වල 👨‍💻 react වැටෙනවා; `ev` command එක ඔවුන්ට පමණයි.

## Sessions
- හැම session එකම MongoDB එකේ; redeploy වුණාම auto restore වෙලා active වෙනවා.
- WhatsApp → Linked devices වලින් bot අයින් කළොත් session (DB + local) auto delete වෙනවා.

## Scaling (user 10,000+)
එක Node process එකකට live WhatsApp sockets දහස් ගණනක් දරන්න බෑ (RAM). Instances (shards) කීපයක් දුවවන්න:
- හැම instance එකකම එකම config + MongoDB URLs, වෙනස් `SHARD_INDEX` (0,1,2…), එකම `SHARD_COUNT`.
- `SHARD_URLS` = instances වල public URLs (index පිළිවෙලට). වැරදි instance එකට ආපු pairing request නියම එකට auto redirect වෙනවා.
- `MAX_ACTIVE_SESSIONS` වලින් එක instance එකකට limit එකක් දාන්න පුළුවන්.
