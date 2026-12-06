const BIZ_NODES = (jid) => {
    const nodes = [{
        tag: 'biz',
        attrs: {},
        content: [{
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
        }]
    }];
    if (!String(jid).endsWith('@g.us')) nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
    return nodes;
};

async function relayNative(conn, jid, msg) {
    const opts = { messageId: msg.key.id };
    try {
        return await conn.relayMessage(jid, msg.message, { ...opts, additionalNodes: BIZ_NODES(jid) });
    } catch (e) {
        console.log('[BTN] native relay failed, retrying plain:', e?.message || e);
        return await conn.relayMessage(jid, msg.message, opts);
    }
}

function getButtonId(message) {
    let msg = message || {};
    for (let i = 0; i < 4; i++) {
        const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message ||
                      msg.viewOnceMessageV2?.message || msg.documentWithCaptionMessage?.message;
        if (!inner) break;
        msg = inner;
    }
    const nf = msg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
    if (nf) { try { const j = JSON.parse(nf); return j.id || j.selectedId || j.row_id || ''; } catch (_) {} }
    return (
        msg.listResponseMessage?.singleSelectReply?.selectedRowId ||
        msg.templateButtonReplyMessage?.selectedId ||
        msg.buttonsResponseMessage?.selectedButtonId ||
        ''
    );
}

module.exports = { relayNative, getButtonId, BIZ_NODES };