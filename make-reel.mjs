import 'dotenv/config';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { chromium } from 'playwright';

const execFileAsync = promisify(execFile);

const DEFAULT_HASHTAGS =
  process.env.FB_HASHTAGS ||
  '#ExamWarriors #rail #wbssc #ssc #competitiveexams';

const ACCENTS = ['#38bdf8', '#fbbf24', '#34d399', '#a78bfa', '#fb7185', '#22d3ee'];
const FINAL_OUTRO = 'ধন্যবাদ, আমাদের সাথে জুড়ে থাকতে অবশ্যই চ্যানেলটা ফলো করুন।';
const TELEGRAM_OUTRO =
  'ধন্যবাদ, নিচের দেওয়া টেলিগ্রাম লিংকে জয়েন করুন ও সকল প্রতিযোগিতামূলক পরীক্ষার আপডেট পান।';

const TELEGRAM_URL_RE = /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/\S+/giu;

function hasTelegramLink(text = '') {
  return /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/\S+/iu.test(String(text || ''));
}

function stripUrlsAndTelegramCta(text = '') {
  return String(text || '')
    .replace(TELEGRAM_URL_RE, ' ')
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/(?:join\s+telegram(?:\s+link)?|telegram\s+link)\s*[:：\-]?\s*/giu, ' ')
    .replace(/টেলিগ্রাম\s*(?:লিংক|চ্যানেল)[এে]?\s*(?:জয়েন|যুক্ত)\s*করুন[।.]?/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTelegramOnlySlide(slide) {
  if (!slide) return false;
  const combined = [slide.heading, ...(slide.points || [])].join(' ');
  if (!hasTelegramLink(combined)) return false;
  const leftover = stripUrlsAndTelegramCta(combined)
    .replace(/[।.,:;!?()\[\]\-–—]/g, ' ')
    .replace(/(?:^|\s)(?:telegram|link|join|channel|updates?|টেলিগ্রাম|লিংক|লিংকে|জয়েন|যুক্ত|চ্যানেল|চ্যানেলে|করুন|নিচের|দেওয়া|পান|ও)(?=\s|$)/giu, ' ')
    .trim();
  return leftover.length === 0;
}

const DEFAULT_REPETITIVE_TITLE_RE =
  /(?:আজকের\s*(?:টপ\s*(?:১০|টেন|10)?\s*)?তাজা\s*খবর|টপ\s*(?:১০|টেন|10)\s*(?:তাজা\s*)?খবর|ওয়ান\s*লাইনার|one[\s-]*liners?|আজকের\s*(?:গুরুত্বপূর্ণ|বিশেষ|সেরা)\s*(?:খবর|তথ্য|কারেন্ট\s*অ্যাফেয়ার্স|জিকে))/iu;

function normalizeCompare(text = '') {
  return String(text || '')
    .replace(/^[\s০-৯0-9]+[।.):\-\s]*/u, '')
    .replace(/[।.,:;!?()\[\]\-–—'""`]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function escapeRegex(s = '') {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripPhraseFromText(text = '', phrase = '') {
  const cleanPhrase = String(phrase || '').trim();
  if (!cleanPhrase) return String(text || '').trim();
  const escaped = escapeRegex(cleanPhrase).replace(/\s+/g, '\\s+');
  return String(text || '')
    .replace(new RegExp(`^([০-৯0-9]+[।.):\\-\\s]*)?${escaped}\\s*[:：\\-–—।,.!?]*\\s*`, 'iu'), (_, num) => (num ? `${num.trim()} ` : ''))
    .replace(new RegExp(`(^|[।.!?]\\s*)${escaped}\\s*[:：\\-–—।,.!?]*\\s*`, 'giu'), '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function toBengaliNumber(n) {
  const digits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(n).replace(/\d/g, (d) => digits[Number(d)]);
}

export function cleanOneLinerRepetition(script, topic = '') {
  if (!script || !Array.isArray(script.slides) || script.slides.length === 0) {
    return script;
  }

  const slides = script.slides;
  const titleNorm = normalizeCompare(script.title || '');
  const titleRaw = String(script.title || '').trim();

  // Identify repeated heading stems (ignoring slide numbers) across 2+ slides
  const stemCounts = new Map();
  for (const slide of slides) {
    const stem = normalizeCompare(slide.heading || '');
    if (stem && stem.length >= 4) {
      stemCounts.set(stem, (stemCounts.get(stem) || 0) + 1);
    }
  }
  const repeatedStems = new Set(
    [...stemCounts.entries()].filter(([, count]) => count >= 2).map(([stem]) => stem)
  );

  // Identify repeated opening phrases in narration across 2+ slides
  const openerCounts = new Map();
  const openerOriginals = new Map();
  for (const slide of slides) {
    const strippedNum = String(slide.narration || '')
      .replace(/^[\s]*(?:[০-৯0-9]+[।.):\-\s]+|(?:এক|দুই|তিন|চার|পাঁচ|ছয়|সাত|আট|নয়|দশ)[।.,:\s]+)/u, '')
      .trim();
    const firstClause = strippedNum.split(/[।:\-–—\n]/u)[0].trim();
    const norm = normalizeCompare(firstClause);
    if (norm && norm.length >= 10 && firstClause.split(/\s+/).length >= 2) {
      openerCounts.set(norm, (openerCounts.get(norm) || 0) + 1);
      if (!openerOriginals.has(norm)) openerOriginals.set(norm, firstClause);
    }
  }
  const repeatedOpeners = [...openerCounts.entries()]
    .filter(([, count]) => count >= 2)
    .map(([norm]) => openerOriginals.get(norm));

  const titleCount = titleNorm
    ? slides.filter((s) =>
        normalizeCompare(s.heading).includes(titleNorm) ||
        normalizeCompare(s.narration).includes(titleNorm)
      ).length
    : 0;
  const shouldStripTitle =
    Boolean(titleRaw) &&
    (titleCount >= 2 || (slides.length >= 2 && DEFAULT_REPETITIVE_TITLE_RE.test(titleRaw)));

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    let heading = String(slide.heading || '').trim();
    let narration = String(slide.narration || '').trim();

    if (shouldStripTitle) {
      heading = stripPhraseFromText(heading, titleRaw);
      narration = stripPhraseFromText(narration, titleRaw);
    }

    // Strip any generic "ajker top 10 taja khabor" wrapper repeating across slides
    if (slides.length >= 2 && DEFAULT_REPETITIVE_TITLE_RE.test(narration)) {
      const m = narration.match(DEFAULT_REPETITIVE_TITLE_RE);
      if (m) narration = stripPhraseFromText(narration, m[0]);
    }
    if (slides.length >= 2 && DEFAULT_REPETITIVE_TITLE_RE.test(heading)) {
      const m = heading.match(DEFAULT_REPETITIVE_TITLE_RE);
      if (m) heading = stripPhraseFromText(heading, m[0]);
    }

    const headStem = normalizeCompare(heading);
    if (headStem && repeatedStems.has(headStem)) {
      const rawNoNum = heading.replace(/^[\s০-৯0-9]+[।.):\-\s]*/u, '').trim();
      narration = stripPhraseFromText(narration, rawNoNum);
      heading = `${toBengaliNumber(i + 1)}।`;
    }

    for (const opener of repeatedOpeners) {
      if (normalizeCompare(narration).includes(normalizeCompare(opener))) {
        const afterStrip = stripPhraseFromText(narration, opener);
        if (afterStrip.length >= 8) narration = afterStrip;
      }
    }

    // If heading became empty after stripping repetitive title, set clean item number
    if (!heading || /^[\s০-৯0-9।.):\-]+$/u.test(heading)) {
      heading = slides.length > 1 ? `তথ্য ${toBengaliNumber(i + 1)}` : 'মূল তথ্য';
      // Ensure narration doesn't read the synthetic heading label unless already present
      narration = stripPhraseFromText(narration, heading);
    }

    // Collapse back-to-back duplicate sentence inside the same slide narration
    const parts = narration.split(/[।!?]+/u).map((p) => p.trim()).filter(Boolean);
    const dedupedParts = [];
    const seenInSlide = new Set();
    let hadDup = false;
    for (const p of parts) {
      const np = normalizeCompare(p);
      if (!np) continue;
      if (seenInSlide.has(np)) {
        hadDup = true;
        continue;
      }
      seenInSlide.add(np);
      dedupedParts.push(p);
    }
    if (hadDup && dedupedParts.length > 0) {
      narration = `${dedupedParts.join('। ')}।`;
    } else if (!narration && Array.isArray(slide.points) && slide.points.length > 0) {
      narration = slide.points.join('। ');
    }

    slide.heading = heading;
    slide.narration = narration;
  }

  return script;
}

export function applyFinalOutro(script, topic = '') {
  if (!script || !Array.isArray(script.slides) || script.slides.length === 0) {
    return script;
  }

  const foundTelegramLink =
    hasTelegramLink(topic) ||
    script.slides.some((s) =>
      hasTelegramLink([s.heading, ...(s.points || []), s.narration].join(' '))
    );

  // Drop trailing slide if it only contained a Telegram link (footer already shows the link)
  while (script.slides.length > 1 && isTelegramOnlySlide(script.slides[script.slides.length - 1])) {
    script.slides.pop();
  }

  for (const slide of script.slides) {
    slide.narration = stripUrlsAndTelegramCta(slide.narration);
  }

  const outro = foundTelegramLink ? TELEGRAM_OUTRO : FINAL_OUTRO;
  const lastSlide = script.slides[script.slides.length - 1];
  let narration = String(lastSlide.narration || '').trim();
  narration = narration
    .replace(/\s*ধন্যবাদ[,\s।]*পছন্দ হলে অবশ্যই শেয়ার করুন[।.]?\s*$/u, '')
    .replace(/\s*ধন্যবাদ[,\s।]*আমাদের সাথে জুড়ে থাকতে অবশ্যই চ্যানেলটা ফলো করুন[।.]?\s*$/u, '')
    .replace(/\s*ধন্যবাদ[,\s।]*নিচের দেওয়া টেলিগ্রাম লিংকে জয়েন করুন ও সকল প্রতিযোগিতামূলক পরীক্ষার আপডেট পান[।.]?\s*$/u, '')
    .replace(/\s*নিচের দেওয়া টেলিগ্রাম লিংকে জয়েন করুন ও সকল প্রতিযোগিতামূলক পরীক্ষার আপডেট পান[।.]?\s*$/u, '')
    .replace(/\s*ধন্যবাদ[।.]?\s*$/u, '')
    .trim();
  if (narration && !/[।.!?]$/.test(narration)) {
    narration += '।';
  }
  lastSlide.narration = narration ? `${narration} ${outro}` : outro;
  return script;
}

function escapeHtml(text = '') {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCaption(rawCaption = '', title = '') {
  const base = rawCaption.trim() || title.trim();
  const hasTag = base.includes('#ExamWarriors');
  return hasTag ? base : `${base}\n\n${DEFAULT_HASHTAGS}`;
}

function extractJson(raw = '') {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const jsonStr = start !== -1 && end !== -1 ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(jsonStr);
}

async function generateWithNvidia(prompt, apiKey) {
  const configured = process.env.NVIDIA_MODEL?.trim();
  const defaults = [
    'nvidia/nemotron-3-ultra-550b-a55b',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3.5-bolt-e4b',
  ];
  const models = [...new Set([configured, ...defaults].filter(Boolean))];

  let lastErr;
  for (const model of models) {
    try {
      const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.4,
          max_tokens: 8192,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) {
        lastErr = new Error(`NVIDIA ${model} HTTP ${res.status}: ${await res.text()}`);
        continue;
      }
      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (!raw) {
        lastErr = new Error(`NVIDIA ${model} empty response`);
        continue;
      }
      const parsed = extractJson(raw);
      if (!Array.isArray(parsed.slides) || parsed.slides.length === 0) {
        lastErr = new Error(`NVIDIA ${model} invalid slides`);
        continue;
      }
      return parsed;
    } catch (err) {
      lastErr = new Error(`NVIDIA ${model}: ${err.message}`);
    }
  }
  throw lastErr || new Error('NVIDIA API failed');
}

async function generateWithGemini(prompt, geminiKey) {
  const configured = process.env.GEMINI_MODEL?.trim();
  const defaults = ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.0-flash'];
  const models = [...new Set([configured, ...defaults].filter(Boolean))];
  let lastErr;
  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.3,
            },
          }),
          signal: AbortSignal.timeout(90000),
        }
      );
      if (!res.ok) {
        lastErr = new Error(`Gemini ${model} HTTP ${res.status}: ${await res.text()}`);
        continue;
      }
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) {
        lastErr = new Error(`Gemini ${model} empty response`);
        continue;
      }
      const parsed = extractJson(raw);
      if (!Array.isArray(parsed.slides) || parsed.slides.length === 0) {
        lastErr = new Error(`Gemini ${model} invalid slides`);
        continue;
      }
      return parsed;
    } catch (err) {
      lastErr = new Error(`Gemini ${model}: ${err.message}`);
    }
  }
  throw lastErr || new Error('Gemini failed');
}

async function generateScript(topic) {
  const nvidiaKey = process.env.NVIDIA_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (!nvidiaKey && !geminiKey) {
    throw new Error('NVIDIA_API_KEY ba GEMINI_API_KEY konotai .env e set kora nei');
  }

  const prompt = `You are creating an educational Bengali video (up to 1200 seconds / 20 minutes max, 9:16 vertical) for "ExamWarriors" (WBCS, WBSSC, SSC, Rail, Competitive Exams).
Input / Topic / Information: "${topic}"

LANGUAGE & SCRIPT (CRITICAL):
- ALL on-screen text ("title", "heading", "points", "caption") MUST be written in **BENGALI SCRIPT (বাংলা হরফ)** — NEVER use Romanized Bengali (Banglish) and avoid English sentences. Only short exam/code labels like "A)", "B)", "C)", "D)" or "WBCS" are allowed if needed.
- **NO PRE-SET VOICE / NO EXTRA INTRO OR OUTRO:** Do NOT add ANY pre-set greeting, welcome, channel intro, hook, filler, commentary, or call-to-action (such as "নমস্কার বন্ধুরা", "স্বাগতম", "আজ আমরা জানবো", "পছন্দ হলে শেয়ার করুন", "লাইক করুন", "ধন্যবাদ", etc.) to ANY slide's "narration". The ending line is added automatically by code after the last slide.
- **NO REPETITIVE PHRASES ACROSS SLIDES (CRITICAL FOR ONE-LINERS):**
  - The overall title/series header (for example, "আজকের টপ ১০ তাজা খবর", "টপ ১০ তাজা খবর", "One Liner", "আজকের গুরুত্বপূর্ণ জিকে", etc.) goes ONLY in the top-level "title" field (which is already shown on screen).
  - NEVER repeat the overall title, series label, or boilerplate phrase inside "slide.heading", "slide.points", or "slide.narration" across slides! Listeners do NOT want to hear "আজকের টপ ১০ তাজা খবর" repeated on every slide.
  - NEVER repeat the exact same generic heading (like "আজকের তাজা খবর ১", "গুরুত্বপূর্ণ তথ্য ১") on multiple slides, and NEVER duplicate the same sentence in both "heading" and "points".
- **READ ONLY WHAT IS NEEDED (CLEAN WORD-FOR-WORD):** Every slide's "narration" should read the unique content of that slide cleanly in natural Bengali without adding extra commentary, without repeating the main "title", and without reading the same text twice if "heading" and "points" overlap. (Spell out numbers/acronyms in Bengali words inside "narration" so TTS pronounces them accurately, e.g., ১৯৪৯ -> উনিশশো উনপঞ্চাশ, WBCS -> ডব্লিউ বি সি এস).
- **CLEAR LETTER & OPTION PRONUNCIATION:** When reading option labels ("A)", "B)", "C)", "D)" -> "এ।", "বি।", "সি।", "ডি।", or "ক)", "খ)", "গ)", "ঘ)" -> "ক।", "খ।", "গ।", "ঘ।") or standalone Bengali letters (e.g., "ক, খ, গ, ঘ, ঙ"), always put a Bengali danda ("।") after each single letter in "narration" (e.g., "ক। খ। গ। ঘ। ঙ।") so each letter is spoken clearly with a pause.
- **TELEGRAM LINKS / URLs (DO NOT READ ALOUD):** If the user's input has any Telegram link (e.g., t.me/..., https://t.me/..., "Join Telegram...") at the end, do NOT create a slide for that link and NEVER include or read out any URL/Telegram link inside ANY slide's "narration" (code automatically appends the closing Telegram join voiceover).
- **COVER 100% OF USER POST:** Now that you have up to 1200 seconds (20 minutes), include EVERY single item, question, and fact from the user's input — do NOT skip or drop anything!

FORMAT BY CONTENT TYPE (Detect automatically from the input):
1. **IF INPUT IS MCQ / QUIZ:**
   - **Question Slide:** ("heading": "১। <exact Bengali question>", "points": ["A) <option 1>", "B) <option 2>", "C) <option 3>", "D) <option 4>"]). Narration reads ONLY the exact question and options shown on the slide.
   - **Answer Slide:** ("heading": "✅ সঠিক উত্তর: <correct option>", "points": ["<exact explanation/fact from input if given>"]). Narration reads ONLY the exact answer and explanation shown on the slide.
   - If the input has multiple MCQs, number them ১, ২, ৩... up to 80 slides total so all items fit within 1200 seconds.

2. **IF INPUT IS ONE-LINERS / NUMBERED FACTS / CURRENT AFFAIRS LIST:**
   - Put each one-liner / news item in order as its own slide (up to 80 slides total).
   - Give each slide a short, unique 2–5 word subject heading (e.g., "১। ভারত–ইউরোপ চুক্তি", "২। ইসরো গগনযান") and put the full one-liner fact in "points" (1 point per slide). Never copy the overall post title (like "আজকের টপ ১০ তাজা খবর") into every slide's heading or narration.
   - In "narration", read the item naturally once (without repeating the overall title, without reading duplicate phrases, and without extra intro/outro).

Return ONLY valid JSON (no markdown, no extra text) with this exact schema:
{
  "title": "Exact heading from user input in বাংলা হরফ if present, otherwise short topic title (max 55 chars)",
  "badge": "MCQ QUIZ or CURRENT AFFAIRS or ON THIS DAY",
  "caption": "2-line engaging Bengali Facebook Reel caption in বাংলা হরফ with call-to-action (no hashtags)",
  "slides": [
    {
      "heading": "Unique short Bengali slide heading in বাংলা হরফ (max 55 chars)",
      "points": ["Bengali point 1 in বাংলা হরফ", "Bengali point 2 in বাংলা হরফ"],
      "narration": "Pure Bengali script narration reading ONLY this slide's unique content once (no repeated title/header, no extra intro/outro, no English letters, no digits, no emojis)"
    }
  ]
}

Create as many slides as needed to cover the user's input completely (up to 80 slides max, total duration up to 1200 seconds).`;

  if (geminiKey) {
    try {
      return await generateWithGemini(prompt, geminiKey);
    } catch (err) {
      if (!nvidiaKey) throw err;
      console.warn(`Gemini failed (${err.message}), falling back to NVIDIA...`);
    }
  }

  return generateWithNvidia(prompt, nvidiaKey);
}

function getSampleScript(topic) {
  return {
    title: topic || 'আজকের গুরুত্বপূর্ণ GK আপডেট',
    badge: 'GK SHORTS',
    caption: `📚 ${topic || 'আজকের গুরুত্বপূর্ণ GK'} — পরীক্ষার আগে এক নজরে দেখে নিন!`,
    slides: [
      {
        heading: 'আজকের বিশেষ প্রশ্ন ও তথ্য',
        points: [
          'WBCS, PSC, SSC ও Rail পরীক্ষার জন্য গুরুত্বপূর্ণ',
        ],
        narration:
          'আজকের বিশেষ প্রশ্ন ও তথ্য। ডব্লিউ বি সি এস, পি এস সি, এস এস সি ও রেল পরীক্ষার জন্য গুরুত্বপূর্ণ।',
      },
      {
        heading: 'গুরুত্বপূর্ণ তথ্য ১',
        points: [
          'ভারতের সংবিধান গৃহীত হয় ২৬ নভেম্বর ১৯৪৯',
          'কার্যকর হয় ২৬ জানুয়ারি ১৯৫০ সালে',
        ],
        narration:
          'গুরুত্বপূর্ণ তথ্য এক। ভারতের সংবিধান গৃহীত হয় ছাব্বিশে নভেম্বর উনিশশো ঊনপঞ্চাশ, কার্যকর হয় ছাব্বিশে জানুয়ারি উনিশশো পঞ্চাশ সালে।',
      },
    ],
  };
}

async function getAudioDuration(filePath) {
  const { stdout } = await execFileAsync(ffprobeStatic.path, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const sec = parseFloat(stdout.trim());
  return Number.isFinite(sec) && sec > 0 ? sec : 4;
}

export function formatNarrationForClearSpeech(text = '') {
  const enOptMap = { A: 'এ', B: 'বি', C: 'সি', D: 'ডি', E: 'ই' };
  let out = String(text || '');

  // Option prefixes like "A) ...", "A. ...", "ক) ..." -> clear danda pause
  out = out.replace(/(?<![A-Za-z0-9\u0980-\u09FF])([A-E])(?:\s*\)\s*|\s*[.:-]\s+)/giu, (_, ch) => {
    const bn = enOptMap[ch.toUpperCase()] || ch;
    return `${bn}। `;
  });
  out = out.replace(/(?<![\u0980-\u09FF])([ক-ঙ])(?:\s*\)\s*|\s*[.:-]\s+)/gu, '$1। ');

  // Comma-separated isolated single Bengali letters (e.g., "ক, খ, গ, ঘ, ঙ") -> "ক। খ। গ। ঘ। ঙ।"
  out = out.replace(
    /(?<![\u0980-\u09FF])([অ-ঐক-হড়ঢ়য়ৎ])\s*,\s*(?=[অ-ঔক-হড়ঢ়য়ৎ](?![\u0980-\u09FF]))/gu,
    '$1। '
  );
  // Ensure the final single letter right after a converted "X। " also ends with "।"
  out = out.replace(
    /(?<=।\s)([অ-ঔক-হড়ঢ়য়ৎ])(?![\u0980-\u09FF])(?=$|[\s,;:])/gu,
    '$1।'
  );

  // Space-separated runs of 2+ single Bengali letters (e.g., "ক খ গ ঘ ঙ") -> "ক। খ। গ। ঘ। ঙ।"
  out = out.replace(
    /(?<![\u0980-\u09FF])([অ-ঐক-হড়ঢ়য়ৎ](?:\s+[অ-ঔক-হড়ঢ়য়ৎ])+)(?![\u0980-\u09FF])/gu,
    (seq) => `${seq.trim().split(/\s+/).join('। ')}।`
  );

  return out.replace(/\s*।\s*।+/gu, '।').replace(/\s+/g, ' ').trim();
}

async function synthesizeSlideAudio(text, outMp3) {
  const tts = new MsEdgeTTS();
  const voice = process.env.TTS_VOICE || 'bn-IN-TanishaaNeural';
  const rate = process.env.TTS_RATE || '-10%';
  const cleanText = formatNarrationForClearSpeech(
    stripUrlsAndTelegramCta(text)
      .replace(/[*#_`~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
  const { audioStream } = await tts.toStream(cleanText, { rate });
  const chunks = [];
  for await (const chunk of audioStream) {
    chunks.push(chunk);
  }
  await writeFile(outMp3, Buffer.concat(chunks));
  return getAudioDuration(outMp3);
}

function slideHtml(script, slide, index, total) {
  const accent = ACCENTS[index % ACCENTS.length];
  const progressPct = Math.round(((index + 1) / total) * 100);
  const pts = slide.points || [];
  const isDense = pts.length >= 4;
  const pointsHtml = pts
    .map((pt, i) => {
      const optMatch = String(pt).match(/^([A-D])\)\s*([\s\S]+)$/i);
      const badge = optMatch ? optMatch[1].toUpperCase() : i + 1;
      const body = optMatch ? optMatch[2] : pt;
      return `
      <div class="point">
        <div class="bullet" style="background:${accent};">${escapeHtml(badge)}</div>
        <div class="ptext">${escapeHtml(body)}</div>
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="bn">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1080px;
    height: 1920px;
    font-family: 'Noto Sans Bengali', 'Nirmala UI', 'Vrinda', 'Segoe UI', sans-serif;
    background: radial-gradient(circle at 20% 15%, ${accent}33 0%, transparent 45%),
                radial-gradient(circle at 85% 80%, #1d4ed833 0%, transparent 50%),
                linear-gradient(165deg, #050814 0%, #0b132b 55%, #060a18 100%);
    color: #f8fafc;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    padding: 46px 44px 52px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
  }
  .brand {
    font-size: 36px;
    font-weight: 800;
    letter-spacing: 1.5px;
    white-space: nowrap;
    color: #ffffff;
    background: rgba(255,255,255,0.08);
    border: 2px solid ${accent}88;
    padding: 12px 24px;
    border-radius: 999px;
  }
  .site-url {
    font-size: 30px;
    font-weight: 700;
    white-space: nowrap;
    color: ${accent};
    background: rgba(255,255,255,0.06);
    border: 2px solid rgba(255,255,255,0.16);
    padding: 12px 22px;
    border-radius: 999px;
  }
  .title-wrap {
    margin-top: 20px;
  }
  .kicker {
    font-size: 32px;
    color: ${accent};
    font-weight: 700;
    margin-bottom: 8px;
  }
  .main-title {
    font-size: 64px;
    font-weight: 800;
    line-height: 1.22;
    color: #ffffff;
    word-break: break-word;
  }
  .card {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    justify-content: center;
    margin: 22px 0;
    background: rgba(15, 23, 42, 0.84);
    border: 2px solid rgba(255,255,255,0.16);
    border-left: 12px solid ${accent};
    border-radius: 36px;
    padding: 44px 38px;
    box-shadow: 0 28px 60px rgba(0,0,0,0.45);
  }
  .slide-heading {
    font-size: 76px;
    font-weight: 800;
    line-height: 1.25;
    color: ${accent};
    margin-bottom: 34px;
    word-break: break-word;
  }
  .points {
    display: flex;
    flex-direction: column;
    gap: ${isDense ? '18px' : '28px'};
  }
  .point {
    display: flex;
    align-items: flex-start;
    gap: 22px;
    background: rgba(255,255,255,0.06);
    padding: ${isDense ? '20px 24px' : '28px 30px'};
    border-radius: 26px;
  }
  .bullet {
    min-width: 68px;
    height: 68px;
    border-radius: 18px;
    color: #050814;
    font-size: 40px;
    font-weight: 800;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-top: 4px;
  }
  .ptext {
    font-size: ${isDense ? '56px' : '68px'};
    font-weight: 700;
    line-height: 1.32;
    color: #f1f5f9;
    word-break: break-word;
  }
  .footer {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .progress-track {
    width: 100%;
    height: 14px;
    background: rgba(255,255,255,0.12);
    border-radius: 999px;
    overflow: hidden;
  }
  .progress-fill {
    width: ${progressPct}%;
    height: 100%;
    background: ${accent};
    border-radius: 999px;
  }
  .cta {
    display: flex;
    justify-content: center;
    align-items: center;
    text-align: center;
    font-size: 32px;
    color: #e2e8f0;
    font-weight: 700;
    line-height: 1.3;
  }
</style>
</head>
<body>
  <div>
    <div class="top">
      <div class="brand">EXAMWARRIORS</div>
      <div class="site-url">www.examwarriors.online</div>
    </div>
    <div class="title-wrap">
      <div class="kicker">SLIDE ${index + 1} / ${total}</div>
      <div class="main-title">${escapeHtml(script.title)}</div>
    </div>
  </div>

  <div class="card">
    <div class="slide-heading">${escapeHtml(slide.heading)}</div>
    <div class="points">${pointsHtml}</div>
  </div>

  <div class="footer">
    <div class="progress-track"><div class="progress-fill"></div></div>
    <div class="cta">
      <span>Join Telegram link : https://t.me/examwarriors_online</span>
    </div>
  </div>

  <script>
    (function fitToPage() {
      const titleEl = document.querySelector('.main-title');
      if (titleEl) {
        let tf = parseFloat(getComputedStyle(titleEl).fontSize);
        while (titleEl.scrollHeight > 170 && tf > 36) {
          tf *= 0.92;
          titleEl.style.fontSize = tf.toFixed(1) + 'px';
        }
      }

      const card = document.querySelector('.card');
      const heading = document.querySelector('.slide-heading');
      const pointsWrap = document.querySelector('.points');
      const pointEls = Array.from(document.querySelectorAll('.point'));
      const bulletEls = Array.from(document.querySelectorAll('.bullet'));
      const textEls = Array.from(document.querySelectorAll('.ptext'));
      if (!card || !heading || !pointsWrap) return;

      let scale = 1;
      const baseHeading = parseFloat(getComputedStyle(heading).fontSize);
      const baseGap = parseFloat(getComputedStyle(pointsWrap).gap) || 24;
      const baseText = textEls.length ? parseFloat(getComputedStyle(textEls[0]).fontSize) : 64;
      const baseBullet = bulletEls.length ? parseFloat(getComputedStyle(bulletEls[0]).width) : 68;
      const baseBulletFont = bulletEls.length ? parseFloat(getComputedStyle(bulletEls[0]).fontSize) : 40;

      for (let step = 0; step < 22; step++) {
        const overflows =
          card.scrollHeight > card.clientHeight + 2 ||
          document.body.scrollHeight > 1920;
        if (!overflows) break;

        scale *= 0.93;
        heading.style.fontSize = Math.max(36, baseHeading * scale).toFixed(1) + 'px';
        heading.style.marginBottom = Math.max(16, 34 * scale).toFixed(1) + 'px';
        pointsWrap.style.gap = Math.max(10, baseGap * scale).toFixed(1) + 'px';
        card.style.padding = Math.max(22, 44 * scale).toFixed(1) + 'px ' + Math.max(22, 38 * scale).toFixed(1) + 'px';

        for (const p of pointEls) {
          p.style.padding = Math.max(12, 24 * scale).toFixed(1) + 'px ' + Math.max(16, 28 * scale).toFixed(1) + 'px';
        }
        for (const b of bulletEls) {
          const sz = Math.max(38, baseBullet * scale).toFixed(1) + 'px';
          b.style.minWidth = sz;
          b.style.height = sz;
          b.style.fontSize = Math.max(24, baseBulletFont * scale).toFixed(1) + 'px';
        }
        for (const t of textEls) {
          t.style.fontSize = Math.max(30, baseText * scale).toFixed(1) + 'px';
        }
      }
    })();
  </script>
</body>
</html>`;
}

async function renderWithShotstack(script, slideDurations, voiceMp3Path, outMp4Path, apiKey) {
  const env = (process.env.SHOTSTACK_ENV || 'v1').trim();
  const baseUrl = `https://api.shotstack.io/edit/${env}`;

  let cursor = 0;
  const clips = script.slides.map((slide, i) => {
    const length = Number(slideDurations[i].toFixed(2));
    const fullHtml = slideHtml(script, slide, i, script.slides.length);
    const cssMatch = fullHtml.match(/<style>([\s\S]*?)<\/style>/i);
    const bodyMatch = fullHtml.match(/<body>([\s\S]*?)<\/body>/i);
    const css = `@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Bengali:wght@600;700;800&display=swap');\n${cssMatch ? cssMatch[1] : ''}`;
    const html = bodyMatch ? bodyMatch[1] : fullHtml;

    const clip = {
      asset: {
        type: 'html',
        html,
        css,
        width: 1080,
        height: 1920,
      },
      start: Number(cursor.toFixed(2)),
      length,
      transition: { in: 'fade', out: 'fade' },
    };
    cursor += length;
    return clip;
  });

  const payload = {
    timeline: {
      background: '#050814',
      tracks: [{ clips }],
    },
    output: {
      format: 'mp4',
      size: { width: 1080, height: 1920 },
      fps: 30,
    },
  };

  const startRes = await fetch(`${baseUrl}/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  const startData = await startRes.json();
  if (!startRes.ok || !startData?.response?.id) {
    throw new Error(`Shotstack render start failed (${startRes.status}): ${JSON.stringify(startData)}`);
  }

  const renderId = startData.response.id;
  let videoUrl = '';
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise((r) => setTimeout(r, 2500));
    const pollRes = await fetch(`${baseUrl}/render/${renderId}`, {
      headers: { 'x-api-key': apiKey },
      signal: AbortSignal.timeout(20000),
    });
    const pollData = await pollRes.json();
    const status = pollData?.response?.status;
    if (status === 'done') {
      videoUrl = pollData.response.url;
      break;
    }
    if (status === 'failed') {
      throw new Error(`Shotstack render failed: ${pollData?.response?.error || JSON.stringify(pollData)}`);
    }
  }
  if (!videoUrl) {
    throw new Error('Shotstack render timed out');
  }

  const dlRes = await fetch(videoUrl, { signal: AbortSignal.timeout(60000) });
  if (!dlRes.ok) {
    throw new Error(`Shotstack download failed: HTTP ${dlRes.status}`);
  }
  const rawMp4Path = `${outMp4Path}.shotstack.mp4`;
  await writeFile(rawMp4Path, Buffer.from(await dlRes.arrayBuffer()));

  await execFileAsync(ffmpegPath, [
    '-y',
    '-i',
    rawMp4Path,
    '-i',
    voiceMp3Path,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '44100',
    '-shortest',
    outMp4Path,
  ]);
  await rm(rawMp4Path, { force: true });
}

export async function generateReel(topic, options = {}) {
  const workRoot = options.outDir || path.resolve('out');
  const runId = `reel_${Date.now()}`;
  const tmpDir = path.join(workRoot, 'tmp_' + runId);
  await mkdir(tmpDir, { recursive: true });

  const rawScript = options.sample ? getSampleScript(topic) : await generateScript(topic);
  const script = applyFinalOutro(
    cleanOneLinerRepetition(rawScript, topic),
    topic
  );
  const shotstackKey = process.env.SHOTSTACK_API_KEY?.trim();

  if (shotstackKey) {
    const slideDurations = [];
    const paddedMp3Paths = [];
    let totalDuration = 0;

    for (let i = 0; i < script.slides.length; i++) {
      const slide = script.slides[i];
      const rawMp3 = path.join(tmpDir, `slide_${i}.mp3`);
      const padMp3 = path.join(tmpDir, `pad_${i}.mp3`);
      const audioSec = await synthesizeSlideAudio(slide.narration, rawMp3);
      const segDuration = Math.max(2.5, audioSec + 0.35);

      await execFileAsync(ffmpegPath, [
        '-y',
        '-i',
        rawMp3,
        '-af',
        `apad=whole_dur=${segDuration.toFixed(2)}`,
        '-t',
        segDuration.toFixed(2),
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        padMp3,
      ]);

      slideDurations.push(segDuration);
      paddedMp3Paths.push(padMp3);
      totalDuration += segDuration;
    }

    const audioListFile = path.join(tmpDir, 'audio_concat.txt');
    await writeFile(
      audioListFile,
      paddedMp3Paths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')
    );
    const voiceMp3Path = path.join(tmpDir, 'voice_full.mp3');
    await execFileAsync(ffmpegPath, [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      audioListFile,
      '-c',
      'copy',
      voiceMp3Path,
    ]);

    const outputPath = path.join(workRoot, `${runId}.mp4`);
    await renderWithShotstack(script, slideDurations, voiceMp3Path, outputPath, shotstackKey);

    if (totalDuration > 1200) {
      const trimmedPath = path.join(workRoot, `${runId}_trim.mp4`);
      await execFileAsync(ffmpegPath, ['-y', '-i', outputPath, '-t', '1200', '-c', 'copy', trimmedPath]);
      await rm(outputPath, { force: true });
      await rm(tmpDir, { recursive: true, force: true });
      return {
        videoPath: trimmedPath,
        durationSec: 1200,
        title: script.title,
        caption: buildCaption(script.caption, script.title),
      };
    }

    await rm(tmpDir, { recursive: true, force: true });
    return {
      videoPath: outputPath,
      durationSec: Number(totalDuration.toFixed(1)),
      title: script.title,
      caption: buildCaption(script.caption, script.title),
    };
  }

  const browser = await chromium.launch({ headless: true });

  const segmentPaths = [];
  let totalDuration = 0;

  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
    for (let i = 0; i < script.slides.length; i++) {
      const slide = script.slides[i];
      const pngPath = path.join(tmpDir, `slide_${i}.png`);
      const mp3Path = path.join(tmpDir, `slide_${i}.mp3`);
      const segPath = path.join(tmpDir, `seg_${i}.mp4`);

      await page.setContent(slideHtml(script, slide, i, script.slides.length), {
        waitUntil: 'load',
      });
      await page.screenshot({ path: pngPath });

      const audioSec = await synthesizeSlideAudio(slide.narration, mp3Path);
      const segDuration = Math.max(2.5, audioSec + 0.35);
      totalDuration += segDuration;

      await execFileAsync(ffmpegPath, [
        '-y',
        '-loop',
        '1',
        '-i',
        pngPath,
        '-i',
        mp3Path,
        '-t',
        segDuration.toFixed(2),
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-tune',
        'stillimage',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-af',
        'apad',
        '-shortest',
        segPath,
      ]);

      segmentPaths.push(segPath);
    }
  } finally {
    await browser.close();
  }

  const concatFile = path.join(tmpDir, 'concat.txt');
  await writeFile(
    concatFile,
    segmentPaths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')
  );

  const outputPath = path.join(workRoot, `${runId}.mp4`);
  const ffmpegArgs = [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concatFile,
    '-c',
    'copy',
  ];
  if (totalDuration > 1200) {
    ffmpegArgs.push('-t', '1200');
    totalDuration = 1200;
  }
  ffmpegArgs.push(outputPath);

  await execFileAsync(ffmpegPath, ffmpegArgs);

  // Enforce minimum 10s for FB Reels if audio was very short
  if (totalDuration < 10) {
    const paddedPath = path.join(workRoot, `${runId}_padded.mp4`);
    const padSec = (10.5 - totalDuration).toFixed(2);
    await execFileAsync(ffmpegPath, [
      '-y',
      '-i',
      outputPath,
      '-vf',
      `tpad=stop_mode=clone:stop_duration=${padSec}`,
      '-af',
      'apad=whole_dur=10.5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      paddedPath,
    ]);
    await rm(outputPath, { force: true });
    await rm(tmpDir, { recursive: true, force: true });
    return {
      videoPath: paddedPath,
      durationSec: 10.5,
      title: script.title,
      caption: buildCaption(script.caption, script.title),
    };
  }

  await rm(tmpDir, { recursive: true, force: true });
  return {
    videoPath: outputPath,
    durationSec: Number(totalDuration.toFixed(1)),
    title: script.title,
    caption: buildCaption(script.caption, script.title),
  };
}

// CLI entry: node make-reel.mjs "topic" [--dry-run] [--sample]
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const args = process.argv.slice(2);
  const sample = args.includes('--sample');
  const dryRun = args.includes('--dry-run');
  const topic = args.filter((a) => !a.startsWith('--')).join(' ').trim() || 'WBCS Current Affairs';

  const result = await generateReel(topic, { sample });
  console.log('Generated Reel:', result);
  if (!dryRun && process.env.FB_PAGE_ACCESS_TOKEN && process.env.FB_PAGE_ID) {
    const { uploadReelToFacebook } = await import('./fb.mjs');
    const fbRes = await uploadReelToFacebook(result.videoPath, result.caption);
    console.log('Facebook Reel published:', fbRes);
  }
}
