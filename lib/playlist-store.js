'use strict';

// 「我的歌单」：把导入的歌单元信息与曲目快照留在本地（data/playlists.json）
// 有了快照就能离线查看歌单，也能在「同步」时把远端曲目和上次的快照比对出新增 / 移出。

const path = require('path');
const { ensureDir, readJson, writeJsonAtomic } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'playlists.json');

function readStore() {
  const data = readJson(STORE_FILE, null);
  if (!data || !Array.isArray(data.playlists)) return { playlists: [] };
  return data;
}

function writeStore(store) {
  ensureDir(DATA_DIR);
  writeJsonAtomic(STORE_FILE, store);
}

// 最近同步过的排在前面
function list() {
  return readStore()
    .playlists.slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function findById(id) {
  const key = String(id);
  return readStore().playlists.find((p) => p.id === key) || null;
}

// 导入 / 同步同一歌单时更新快照，保留首次导入时间
function save(remote) {
  const store = readStore();
  const now = Date.now();
  const id = String(remote.id);
  const record = {
    id,
    source: 'netease',
    name: remote.name,
    cover: remote.cover || '',
    creator: remote.creator || '',
    trackCount: remote.trackCount || remote.tracks.length,
    truncated: !!remote.truncated,
    updatedAt: now,
    tracks: remote.tracks,
  };
  const existing = store.playlists.find((p) => p.id === id);
  if (existing) {
    record.addedAt = existing.addedAt || now;
    Object.assign(existing, record);
  } else {
    record.addedAt = now;
    store.playlists.push(record);
  }
  writeStore(store);
  return existing || record;
}

// 只改某一首曲目的标记（例如下载时发现它没有音源），不动整单快照
function updateTrack(id, uid, patch) {
  const store = readStore();
  const record = store.playlists.find((p) => p.id === String(id));
  if (!record || !Array.isArray(record.tracks)) return null;
  const track = record.tracks.find((t) => t.uid === uid);
  if (!track) return null;
  Object.assign(track, patch);
  writeStore(store);
  return track;
}

// 给旧快照补全音源状态：只改 playable，不动曲目本身
function updatePlayable(id, privileges) {
  const store = readStore();
  const record = store.playlists.find((p) => p.id === String(id));
  if (!record) return null;
  let playable = 0;
  let blocked = 0;
  (record.tracks || []).forEach((track) => {
    if (!privileges.has(track.id)) return;
    track.playable = privileges.get(track.id) > 0;
    if (track.playable) playable += 1;
    else blocked += 1;
  });
  writeStore(store);
  return { playable, blocked };
}

function remove(id) {
  const store = readStore();
  const key = String(id);
  const index = store.playlists.findIndex((p) => p.id === key);
  if (index < 0) return null;
  const removed = store.playlists.splice(index, 1)[0];
  writeStore(store);
  return removed;
}

module.exports = { list, findById, save, updateTrack, updatePlayable, remove, STORE_FILE };
