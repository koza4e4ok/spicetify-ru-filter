const SPOTIFY_REF =
  /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(track|artist)[/:]([A-Za-z0-9]{22})/;

function parseSpotifyRef(text) {
  const m = typeof text === "string" && text.match(SPOTIFY_REF);
  return m ? { type: m[1], id: m[2] } : null;
}

function parseCommand(text) {
  const m =
    typeof text === "string" &&
    text.trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  return m ? { cmd: m[1].toLowerCase(), arg: (m[2] || "").trim() } : null;
}

function createTelegram({ fetch, token, chatId, log = console }) {
  let offset = 0;

  async function api(method, params, timeoutMs = 15000) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    if (!body) throw new Error(`Telegram ${method} ${res.status}`);
    if (!body.ok)
      throw new Error(`Telegram ${method}: ${body.description || res.status}`);
    return body.result;
  }

  const keyboard = (buttons) =>
    buttons?.length
      ? {
          reply_markup: {
            inline_keyboard: [
              buttons.map(([text, data]) => ({ text, callback_data: data })),
            ],
          },
        }
      : {};

  async function pollOnce(handler) {
    const updates = await api(
      "getUpdates",
      { offset, timeout: 50, allowed_updates: ["message", "callback_query"] },
      60000,
    );
    for (const u of updates) {
      offset = u.update_id + 1;
      const from = u.message?.chat?.id ?? u.callback_query?.message?.chat?.id;
      if (String(from) !== String(chatId)) continue;
      try {
        await handler(u);
      } catch (e) {
        log.error("[bot]", e.message);
      }
    }
  }

  return {
    send: (text, buttons) =>
      api("sendMessage", { chat_id: chatId, text, ...keyboard(buttons) }),
    edit: (messageId, text) =>
      api("editMessageText", { chat_id: chatId, message_id: messageId, text }),
    answer: (callbackId, text) =>
      api("answerCallbackQuery", { callback_query_id: callbackId, text }),
    pollOnce,
    async poll(handler) {
      let failures = 0;
      for (;;) {
        try {
          await pollOnce(handler);
          failures = 0;
        } catch (e) {
          log.error("[telegram]", e.message);
          await new Promise((r) =>
            setTimeout(r, Math.min(60000, 1000 * 2 ** failures++)),
          );
        }
      }
    },
  };
}

module.exports = { parseSpotifyRef, parseCommand, createTelegram };
