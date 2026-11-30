/* The pure parts of reading a screen recording: which moments of the video
   become still frames for the model, what the frames are called, and how the
   numbers are read out of ffprobe's and ffmpeg's output. The commands
   themselves run in judge.js (extractFrames), in a container without network.

   The model cannot play a video, so it gets at most MAX_FRAMES frames per
   recording, however long the recording is: first the moments where the
   picture changes (ffmpeg's scene detection: a message is sent, a reply
   appears or disappears), then frames that fill the largest gaps between
   them. The first and the last moment are always included. Each frame is
   named after its time in the video, so the model can follow the order. */

export const MAX_FRAMES = 12;
/* Only the first three minutes of a recording are read. */
export const MAX_SECONDS = 180;
/* Frames are scaled down to this width (never up). */
export const FRAME_WIDTH = 1280;
/* How much the picture must change to count as a new moment (ffmpeg's
   scene score, 0 to 1). A screen recording changes very little between
   moments: in a 1920x1080 recording of a chat, sending a message scored
   0.012 and a reply appearing 0.002, while moving the mouse stayed under
   0.001. Camera footage would need about 0.3. */
export const SCENE_THRESHOLD = 0.002;
/* Frames closer together than this (seconds) are treated as one. */
const MIN_GAP = 0.3;

/* 8 -> "0008.0s.jpg": sorts by name in time order, up to 9999 seconds. */
export const frameName = t => t.toFixed(1).padStart(6, '0') + 's.jpg';
/* "0008.0s.jpg" -> "0:08", for the model's prompt. */
export function frameLabel(name) {
  const t = Math.floor(parseFloat(name));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

/* ffprobe's format duration ("45.058333"), or null when the container does
   not record one (many WebM files have none). */
export function parseDuration(text) {
  const v = parseFloat(String(text || '').trim().split('\n')[0]);
  return Number.isFinite(v) && v > 0 ? v : null;
}
/* The fallback: how far ffmpeg got while decoding the whole video, from the
   last "time=HH:MM:SS.ss" of its progress output. */
export function parseLastTime(stderr) {
  const all = [...String(stderr || '').matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  if (!all.length) return null;
  const [, h, m, s] = all[all.length - 1];
  const v = Number(h) * 3600 + Number(m) * 60 + Number(s);
  return v > 0 ? v : null;
}
/* The scene changes ffmpeg found: the pts_time of each frame its
   select + showinfo filters printed. */
export function parseSceneTimes(stderr) {
  return [...String(stderr || '').matchAll(/pts_time:\s*(\d+(?:\.\d+)?)/g)].map(m => Number(m[1])).filter(Number.isFinite);
}

/* The moments (seconds, ascending) to take frames at. */
export function chooseFrames({ duration, scenes = [], max = MAX_FRAMES }) {
  const d = Math.min(Number(duration) || 0, MAX_SECONDS);
  if (!(d > 0)) return [0];
  /* the last frame of a recording stays on screen until the stated end, so
     the end itself has no frame to decode (a 45.06 s MOV had its last one at
     44.59 s): the last frame is taken a second before the end */
  const last = Math.max(0, d - 1);
  /* one decimal, as in the file names; a change that spans several frames
     (13.85 and 14.02) is one moment */
  const r1 = t => Math.round(t * 10) / 10;
  let inner = [];
  for (const t of scenes.map(r1).filter(t => t > MIN_GAP && t < last - MIN_GAP).sort((a, b) => a - b)) {
    if (!inner.length || t - inner[inner.length - 1] >= MIN_GAP) inner.push(t);
  }
  /* too many changes: keep max - 2 of them, spread over the video */
  if (inner.length > max - 2) {
    const k = Math.max(0, max - 2);
    inner = k === 0 ? [] : Array.from({ length: k }, (_, i) => inner[Math.round(i * (inner.length - 1) / Math.max(1, k - 1))]);
  }
  let picks = [0, ...inner, last];
  /* too few: split the largest gap in the middle until there are max, or
     until every gap is shorter than a second */
  while (picks.length < max) {
    let at = -1, widest = 0;
    for (let i = 1; i < picks.length; i++) if (picks[i] - picks[i - 1] > widest) { widest = picks[i] - picks[i - 1]; at = i; }
    if (widest < 1) break;
    picks.splice(at, 0, (picks[at - 1] + picks[at]) / 2);
  }
  /* no two frames on top of each other */
  const out = [];
  for (const t of picks.map(r1)) {
    if (!out.length || t - out[out.length - 1] >= MIN_GAP) out.push(t);
  }
  return out;
}
