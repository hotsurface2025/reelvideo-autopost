import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const GRAPH_VERSION = 'v21.0';
const MAX_REEL_DURATION_SEC = 89;

async function uploadLongVideoToFacebook(pageId, token, videoPath, description) {
  const buffer = await readFile(videoPath);
  const form = new FormData();
  form.append('access_token', token);
  form.append('description', description || '#ExamWarriors');
  form.append('source', new Blob([buffer], { type: 'video/mp4' }), path.basename(videoPath));

  const res = await fetch(`https://graph-video.facebook.com/${GRAPH_VERSION}/${pageId}/videos`, {
    method: 'POST',
    body: form,
  });
  const data = await res.json();
  if (!res.ok || !data.id) {
    throw new Error(`FB video upload failed: ${JSON.stringify(data)}`);
  }
  return {
    videoId: data.id,
    isReel: false,
    reelUrl: `https://www.facebook.com/watch/?v=${data.id}`,
  };
}

export async function uploadReelToFacebook(videoPath, description, durationSec = 0) {
  const pageId = process.env.FB_PAGE_ID;
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) {
    throw new Error('FB_PAGE_ID ba FB_PAGE_ACCESS_TOKEN .env e set kora nei');
  }

  if (durationSec > MAX_REEL_DURATION_SEC) {
    return uploadLongVideoToFacebook(pageId, token, videoPath, description);
  }

  // 1. Initialize upload session
  const startParams = new URLSearchParams({
    upload_phase: 'start',
    access_token: token,
  });
  const startRes = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/video_reels?${startParams}`,
    { method: 'POST' }
  );
  const startData = await startRes.json();
  if (!startRes.ok || !startData.video_id || !startData.upload_url) {
    throw new Error(`FB start failed: ${JSON.stringify(startData)}`);
  }

  const { video_id: videoId, upload_url: uploadUrl } = startData;

  // 2. Upload MP4 binary
  const [{ size }, buffer] = await Promise.all([stat(videoPath), readFile(videoPath)]);
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${token}`,
      offset: '0',
      file_size: String(size),
      'Content-Type': 'application/octet-stream',
    },
    body: buffer,
  });
  const upData = await upRes.json();
  if (!upRes.ok || !upData.success) {
    throw new Error(`FB binary upload failed: ${JSON.stringify(upData)}`);
  }

  // 3. Publish Reel
  const finishParams = new URLSearchParams({
    upload_phase: 'finish',
    video_id: videoId,
    video_state: 'PUBLISHED',
    description: description || '#ExamWarriors',
    access_token: token,
  });
  const finishRes = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${pageId}/video_reels?${finishParams}`,
    { method: 'POST' }
  );
  const finishData = await finishRes.json();
  if (!finishRes.ok || !finishData.success) {
    throw new Error(`FB finish failed: ${JSON.stringify(finishData)}`);
  }

  return {
    videoId,
    reelUrl: `https://www.facebook.com/reel/${videoId}`,
  };
}
