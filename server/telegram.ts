function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface ChatTelegramPayload {
  userEmail: string;
  userId: string;
  threadId: string;
  topic?: string | null;
  body: string;
  signedAttachmentUrl?: string | null;
}

export async function sendChatTelegramNotification(
  payload: ChatTelegramPayload
): Promise<{ sent: boolean; configured: boolean; error?: string }> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!botToken || !chatId) {
    return { sent: false, configured: false };
  }

  const safeEmail = escapeHtml(payload.userEmail || 'Authenticated Client');
  const safeTopic = payload.topic ? escapeHtml(payload.topic) : 'Direct Message';
  const safeBody = escapeHtml(payload.body || (payload.signedAttachmentUrl ? '(Attachment)' : ''));
  const safeThread = escapeHtml(payload.threadId);
  const timestamp = escapeHtml(new Date().toLocaleString());

  const caption = [
    '📩 <b>NEW PRIVATE SUPPORT MESSAGE</b>',
    '',
    `<b>Client:</b> ${safeEmail}`,
    `<b>Topic:</b> ${safeTopic}`,
    `<b>Thread:</b> <code>${safeThread}</code>`,
    '',
    `<b>Message:</b> ${safeBody}`,
    '',
    `<i>${timestamp}</i>`,
  ].join('\n');

  try {
    let response: Response | null = null;

    if (payload.signedAttachmentUrl) {
      response = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          photo: payload.signedAttachmentUrl,
          caption,
          parse_mode: 'HTML',
        }),
      });
    }

    if (!response || !response.ok) {
      response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: caption,
          parse_mode: 'HTML',
        }),
      });
    }

    if (!response.ok) {
      const errBody: any = await response.json().catch(() => ({}));
      return {
        sent: false,
        configured: true,
        error: errBody?.description || 'Telegram API error',
      };
    }

    return { sent: true, configured: true };
  } catch (err: any) {
    return {
      sent: false,
      configured: true,
      error: err?.message || 'Telegram request failed',
    };
  }
}
