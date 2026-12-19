// SPDX-License-Identifier: GPL-3.0-only
// Bounded, read-only decoder for little-endian PC G2A motion resources.
const MAGIC = "_A2G";
const VERSION_0400 = "0400";
const VERSION_0500 = "0500";
const START = 0x20;
const RECORD_BYTES = 32;
const MAX_BONES = 4096;
const MAX_TRACK_KEYS = 4096;
const ROTATION = 0, POSITION = 1, SCALE = 2;

function viewOf(input) {
  if (input instanceof ArrayBuffer) return new DataView(input);
  if (ArrayBuffer.isView(input)) return new DataView(input.buffer, input.byteOffset, input.byteLength);
  throw new Error("Expected a binary buffer.");
}
function span(v, at, size, end = v.byteLength) {
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(size) || at < 0 ||
      size < 0 || at + size > end || end > v.byteLength) {
    throw new Error("Truncated or invalid G2A binary range.");
  }
}
function tag(v, at) {
  span(v, at, 4);
  return String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + at, 4));
}
function u16(v, at, end) { span(v, at, 2, end); return v.getUint16(at, true); }
function u32(v, at, end) { span(v, at, 4, end); return v.getUint32(at, true); }
function f32(v, at, end) { span(v, at, 4, end); return v.getFloat32(at, true); }
const align4 = n => (n + 3) & ~3;
const signed20 = n => n & 0x80000 ? n - 0x100000 : n;

// One 32-byte curve record: four u64 rows. Row bits: exponent [60:63],
// x mantissa [40:59], y [20:39], z [0:19]; mantissas are signed 20-bit.
function unpackRecord(v, at) {
  const rows = [];
  for (let r = 0; r < 4; r++) {
    const low = u32(v, at + r * 8), high = u32(v, at + r * 8 + 4);
    const scale = 2 ** (((high >>> 28) & 0xF) - 15);
    rows.push([
      signed20((high >>> 8) & 0xFFFFF) * scale,
      signed20(((high & 0xFF) << 12) | (low >>> 20)) * scale,
      signed20(low & 0xFFFFF) * scale
    ]);
  }
  return rows;
}

// Parse one _A2G payload into bones, tracks and per-key cubic coefficients.
export function parseMotion(input) {
  const v = viewOf(input);
  span(v, 0, START);
  if (tag(v, 0) !== MAGIC) throw new Error("Expected a little-endian PC G2A motion file.");
  const version = tag(v, 4);
  if (version !== VERSION_0400 && version !== VERSION_0500) throw new Error("Unsupported G2A version " + version + ".");
  const fps = f32(v, 12);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error("Invalid G2A frame rate.");
  const packed = u32(v, 16), timingBytes = u32(v, 20);
  const length = packed & 0x3FFF;
  const tableBytes = (packed >>> 18) & 0x3FFC;
  const dataStart = START + tableBytes + timingBytes;
  if (dataStart > v.byteLength) throw new Error("G2A timing table exceeds the file.");
  const recordCount = Math.floor((v.byteLength - dataStart) / RECORD_BYTES);
  const wide = version === VERSION_0500;
  const tableCount = tableBytes >>> 2;
  if (tableCount > MAX_BONES) throw new Error("G2A bone table exceeds the viewer limit.");
  const bones = [];
  let lastId = -1, wrap = 0;
  for (let i = 0; i < tableCount; i++) {
    const entry = u32(v, START + i * 4);
    const trackCount = entry & 0xF;
    let boneId = wide ? (entry >>> 4) & 0xFF : (entry >>> 4) & 0x3FF;
    const trackOffset = wide ? entry >>> 12 : entry >>> 14;
    // The 10/8-bit bone IDs wrap to the next block when they decrease.
    if (boneId < lastId) wrap++;
    lastId = boneId;
    boneId += wrap * (wide ? 256 : 1024);
    let cursor = align4(START + tableBytes + trackOffset);
    const tracks = [];
    for (let t = 0; t < trackCount; t++) {
      span(v, cursor, 8, dataStart);
      const channel = u16(v, cursor), keyCount = u16(v, cursor + 2), firstRecord = u32(v, cursor + 4);
      if (keyCount > MAX_TRACK_KEYS) throw new Error("G2A track exceeds the viewer key limit.");
      span(v, cursor + 8, keyCount * 2, dataStart);
      if (keyCount && firstRecord + keyCount > recordCount) throw new Error("G2A track references missing curve records.");
      const frames = new Uint16Array(keyCount);
      for (let k = 0; k < keyCount; k++) frames[k] = u16(v, cursor + 8 + 2 * k);
      const coefs = [];
      for (let k = 0; k < keyCount; k++) coefs.push(unpackRecord(v, dataStart + RECORD_BYTES * (firstRecord + k)));
      cursor = align4(cursor + 8 + keyCount * 2);
      tracks.push({channel, frames, firstRecord, coefs});
    }
    bones.push({boneId, tracks});
  }
  return {kind: "motion", format: "G2A", version, fps, length, bones, recordCount};
}

// Evaluate one track at a frame, clamped to the clip. Each key stores the end
// frame of its segment, so the segment span runs to the next key or the clip.
export function sampleTrack(track, clipLength, frame) {
  const frames = track?.frames;
  if (!frames?.length) return [0, 0, 0];
  const length = Number.isFinite(clipLength) && clipLength >= 0 ? clipLength : frames[frames.length - 1];
  const at = Number.isFinite(frame) ? frame : 0;
  let seg, t;
  if (at <= frames[0]) {
    seg = 0; t = 0;
  } else if (at >= length) {
    seg = frames.length - 1; t = 1;
  } else {
    seg = frames.length - 1;
    for (let i = 0; i < frames.length - 1; i++) {
      if (frames[i] <= at && at < frames[i + 1]) { seg = i; break; }
    }
    const next = seg + 1 < frames.length ? frames[seg + 1] : length;
    t = (at - frames[seg]) / Math.max(1, next - frames[seg]);
  }
  const coefs = track.coefs?.[seg];
  if (!coefs) return [0, 0, 0];
  const out = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    out[axis] = ((coefs[3][axis] * t + coefs[2][axis]) * t + coefs[1][axis]) * t + coefs[0][axis];
  }
  return out;
}

// Rotation vector (axis * angle) -> unit quaternion [x, y, z, w].
export function expmapRotation(vector) {
  if (!vector || vector.length < 3 || !Number.isFinite(vector[0]) ||
      !Number.isFinite(vector[1]) || !Number.isFinite(vector[2])) {
    throw new Error("Rotation vector must have three finite components.");
  }
  const [x, y, z] = vector;
  const angle = Math.hypot(x, y, z);
  if (angle < 1e-6) return [x * 0.5, y * 0.5, z * 0.5, 1];
  const factor = Math.sin(angle / 2) / angle;
  return [x * factor, y * factor, z * factor, Math.cos(angle / 2)];
}

// Resolve a motion onto a G1MS skeleton: global bone IDs index the
// global-to-local mapping, and 0xFFFF (or an out-of-range ID) is skipped.
export function samplePose(motion, skeleton, frame) {
  if (!motion?.bones) throw new Error("Expected a parsed G2A motion.");
  const mapping = skeleton?.mapping, jointCount = skeleton?.joints?.length;
  const pose = new Map();
  if (!mapping?.length) return pose;
  for (const bone of motion.bones) {
    const global = bone.boneId;
    if (!Number.isInteger(global) || global < 0 || global >= mapping.length) continue;
    const local = mapping[global];
    if (local === 0xFFFF || !Number.isInteger(local) || local < 0) continue;
    if (jointCount !== undefined && local >= jointCount) continue;
    for (const track of bone.tracks) {
      const value = sampleTrack(track, motion.length, frame);
      const entry = pose.get(local) ?? {};
      if (track.channel === ROTATION) entry.rotation = expmapRotation(value);
      else if (track.channel === POSITION) entry.translation = value;
      else if (track.channel === SCALE) entry.scale = value;
      else continue;
      pose.set(local, entry);
    }
  }
  return pose;
}
