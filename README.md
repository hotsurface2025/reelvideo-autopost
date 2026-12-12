# ExamWarriors Telegram -> Facebook Reels Bot

Telegram-e `/video <topic>` likhle bot nijei **10-60 second-er 9:16 Bengali Reel MP4** banie **Facebook Page**-e `#ExamWarriors` o onno hashtags shoho auto-post kore debe.

## 1. Setup

1. `.env.example` copy kore `.env` banao:
   - `TELEGRAM_BOT_TOKEN`: BotFather theke pawa token
   - `TELEGRAM_ALLOWED_USERS`: Tomar Telegram numeric user ID (bot-e `/start` likhlei ID dekhabe)
   - `GEMINI_API_KEY`: Google AI Studio er Gemini API key
   - `FB_PAGE_ID`: Facebook Page ID (default: `61594472684954`)
   - `FB_PAGE_ACCESS_TOKEN`: Facebook Page Access Token (`pages_manage_posts`, `pages_read_engagement` permission shoho)
   - `FB_HASHTAGS`: Je hashtags gulo protiti FB Reel-e thakbe

2. Dependencies install (ekbari lagbe):
   ```powershell
   npm install
   npx playwright install chromium
   ```

## 2. Bot Chalu Kora

```powershell
npm start
```

Telegram-e giye bot-ke pathao:
- `/video আজকের গুরুত্বপূর্ণ কারেন্ট অ্যাফেয়ার্স` → Video banie Telegram preview + Facebook Page-e auto-post korbe
- `/dry WBCS History GK` → Sudhu video banie Telegram-e preview pathabe (FB-te post korbe na)

## 3. CLI / Offline Test

```powershell
node make-reel.mjs "WBCS GK" --sample --dry-run
```
