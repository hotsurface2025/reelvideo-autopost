import 'dotenv/config';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { uploadReelToFacebook } from './fb.mjs';
import { generateReel } from './make-reel.mjs';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error('Error: TELEGRAM_BOT_TOKEN .env e set kora nei');
  process.exit(1);
}

const ALLOWED_USERS = new Set(
  (process.env.TELEGRAM_ALLOWED_USERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

async function tg(method, body, isFormData = false) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: isFormData ? undefined : { 'Content-Type': 'application/json' },
    body: isFormData ? body : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} failed: ${JSON.stringify(data)}`);
  }
  return data.result;
}

async function sendText(chatId, text, replyTo) {
  return tg('sendMessage', {
    chat_id: chatId,
    text,
    ...(replyTo ? { reply_to_message_id: replyTo } : {}),
  });
}

async function sendVideo(chatId, filePath, caption, replyTo) {
  const buf = await readFile(filePath);
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption.slice(0, 1024));
  form.append('supports_streaming', 'true');
  if (replyTo) form.append('reply_to_message_id', String(replyTo));
  form.append('video', new Blob([buf], { type: 'video/mp4' }), path.basename(filePath));
  return tg('sendVideo', form, true);
}

async function handleMessage(msg) {
  const chatId = msg.chat?.id;
  const userId = String(msg.from?.id || '');
  const text = (msg.text || '').trim();
  if (!chatId || !text) return;

  if (ALLOWED_USERS.size > 0 && !ALLOWED_USERS.has(userId)) {
    await sendText(chatId, `Permission denied (Your ID: ${userId})`, msg.message_id);
    return;
  }

  if (text === '/start' || text === '/help') {
    await sendText(
      chatId,
      [
        'ExamWarriors Reels Bot ready!',
        '',
        'Commands:',
        '/video <topic> — 10-60s Bengali Reel banie FB Page-e auto post korbe',
        '/dry <topic> — Sudhu video banie Telegram-e preview pathabe (FB-te post korbe na)',
        '',
        `Your Telegram User ID: ${userId}`,
      ].join('\n'),
      msg.message_id
    );
    return;
  }

  const cmdMatch = text.match(/^\/(video|reel|dry)(?:@\w+)?\s+([\s\S]+)$/i);
  let isDry = false;
  let topic = '';
  if (cmdMatch) {
    isDry = cmdMatch[1].toLowerCase() === 'dry';
    topic = cmdMatch[2].trim();
  } else if (!text.startsWith('/')) {
    topic = text;
  } else {
    return;
  }

  const statusMsg = await sendText(
    chatId,
    `🎬 "${topic.slice(0, 60)}" niye video banano hocche... (somoy lagte pare)`,
    msg.message_id
  );

  let videoPath;
  try {
    const reel = await generateReel(topic);
    videoPath = reel.videoPath;

    try {
      await sendVideo(
        chatId,
        reel.videoPath,
        `✅ Video ready (${reel.durationSec}s)\n\n${reel.caption}`,
        msg.message_id
      );
    } catch (tgErr) {
      await sendText(
        chatId,
        `✅ Video ready (${reel.durationSec}s), kintu Telegram preview 50MB limit er jonyo pathano jayni. Facebook-e upload hocche...`,
        msg.message_id
      );
    }

    if (!isDry) {
      const fb = await uploadReelToFacebook(reel.videoPath, reel.caption, reel.durationSec);
      const label = fb.isReel === false ? 'Video' : 'Reel';
      await sendText(
        chatId,
        `🚀 Facebook Page-e ${label} hishebe auto-post hoyeche!\n🔗 ${fb.reelUrl}`,
        msg.message_id
      );
    } else {
      await sendText(chatId, 'ℹ️ Dry-run chhilo, tai Facebook-e post kora hoyni.', msg.message_id);
    }
  } catch (err) {
    console.error(err);
    await sendText(chatId, `❌ Error: ${err.message}`, msg.message_id);
  } finally {
    await tg('deleteMessage', { chat_id: chatId, message_id: statusMsg.message_id }).catch(() => {});
    if (videoPath) await rm(videoPath, { force: true }).catch(() => {});
  }
}

async function runOnce() {
  console.log('ExamWarriors Reel Bot (--once) checking pending updates...');
  const updates = await tg('getUpdates', { timeout: 0, limit: 10 });
  if (!updates.length) {
    console.log('No pending Telegram updates.');
    return;
  }

  let maxUpdateId = 0;
  for (const u of updates) {
    if (u.update_id > maxUpdateId) maxUpdateId = u.update_id;
    // Acknowledge immediately so long video renders don't get re-processed on overlapping runs
    await tg('getUpdates', { offset: u.update_id + 1, timeout: 0 }).catch(() => {});
    if (u.message) {
      await handleMessage(u.message);
    }
  }
  if (maxUpdateId > 0) {
    await tg('getUpdates', { offset: maxUpdateId + 1, timeout: 0 }).catch(() => {});
  }
}

async function poll() {
  console.log('ExamWarriors Reel Bot chalu hoyeche...');
  let offset = 0;
  while (true) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 25 });
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) {
          await handleMessage(u.message);
        }
      }
    } catch (err) {
      console.error('Poll error:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

if (process.argv.includes('--once')) {
  await runOnce();
} else {
  poll();
}
