import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_FRAMES, MAX_SECONDS, frameName, frameLabel, parseDuration, parseLastTime, parseSceneTimes, chooseFrames } from '../frames.js';

test('frames are named after their time, so the names sort in time order', () => {
  assert.equal(frameName(0), '0000.0s.jpg');
  assert.equal(frameName(8), '0008.0s.jpg');
  assert.equal(frameName(125.6), '0125.6s.jpg');
  assert.deepEqual(['0125.6s.jpg', '0008.0s.jpg', '0010.5s.jpg'].sort(), ['0008.0s.jpg', '0010.5s.jpg', '0125.6s.jpg']);
  assert.equal(frameLabel('0008.0s.jpg'), '0:08');
  assert.equal(frameLabel('0125.6s.jpg'), '2:05');
});

test('the length comes from ffprobe, or else from how far ffmpeg decoded', () => {
  assert.equal(parseDuration('45.058333\n'), 45.058333);
  assert.equal(parseDuration('N/A'), null, 'a WebM file often has no duration');
  assert.equal(parseDuration(''), null);
  const progress = 'frame=  100 fps=0.0 time=00:00:03.20 bitrate=N/A\rframe=  900 fps=0.0 time=00:01:02.50 bitrate=N/A';
  assert.equal(parseLastTime(progress), 62.5);
  assert.equal(parseLastTime('no progress here'), null);
});

test('scene changes are read from the showinfo lines', () => {
  const stderr = '[Parsed_showinfo_1 @ 0x1] n:   0 pts:  96000 pts_time:8.0333  duration: 512\n' +
                 '[Parsed_showinfo_1 @ 0x1] n:   1 pts: 180000 pts_time:15.1 duration: 512\n';
  assert.deepEqual(parseSceneTimes(stderr), [8.0333, 15.1]);
  assert.deepEqual(parseSceneTimes(''), []);
});

test('a recording gets at most MAX_FRAMES frames, the first and last always among them', () => {
  const t = chooseFrames({ duration: 45, scenes: [8.03, 15.1, 38.2] });
  assert.equal(t.length, MAX_FRAMES);
  assert.equal(t[0], 0);
  assert.equal(t.at(-1), 44, 'the last frame is taken a second before the end');
  for (const s of [8, 15.1, 38.2]) assert.ok(t.includes(s), 'scene change ' + s + ' is kept');
  assert.deepEqual([...t].sort((a, b) => a - b), t, 'in time order');
});

test('many scene changes are thinned out over the whole video, not cut off', () => {
  const scenes = Array.from({ length: 100 }, (_, i) => 1 + i * 1.7);
  const t = chooseFrames({ duration: 180, scenes });
  assert.equal(t.length, MAX_FRAMES);
  assert.ok(t.some(x => x > 150), 'the end of the video is covered');
});

test('only the first three minutes count, and short videos get fewer frames', () => {
  assert.ok(chooseFrames({ duration: 600, scenes: [] }).every(x => x <= MAX_SECONDS));
  const short = chooseFrames({ duration: 2, scenes: [] });
  assert.ok(short.length < MAX_FRAMES && short.length >= 2, String(short));
  assert.deepEqual(chooseFrames({ duration: null }), [0], 'no length known: just the first frame');
});

test('a change spanning several frames is one moment, and the free slots are still filled', () => {
  /* the scene changes found in a real 45 s recording of a chat */
  const t = chooseFrames({ duration: 45.058, scenes: [7.55, 13.85, 14.0167, 19.8333, 19.95, 38] });
  assert.equal(t.length, MAX_FRAMES);
  for (const s of [7.6, 13.9, 19.8, 38]) assert.ok(t.includes(s), 'moment ' + s + ' is kept: ' + t);
  assert.ok(!t.includes(14) && !t.includes(20), 'no near-duplicates: ' + t);
});

test('no two frames land on top of each other', () => {
  const t = chooseFrames({ duration: 20, scenes: [5, 5.05, 5.1, 12] });
  for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= 0.3, String(t));
});
