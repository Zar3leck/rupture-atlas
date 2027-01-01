'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { stat, validateNames } = require('../../supervisor/files.cjs');
const { archiveDir, format, legacy } = require('../../supervisor/snapshots.cjs');

const saves = 'StarRupture/Saved/SaveGames';
const stems = /^[A-Za-z0-9_][A-Za-z0-9_ .-]{0,100}$/;
const sidecars = ['SHA256SUMS', 'created-utc.txt', 'kept-before-restore.txt'];

function missing() { return Object.assign(new Error('Save unavailable'), { code:'save_unavailable' }); }
function changed() { return Object.assign(new Error('Save changed during export'), { code:'world_save_changed' }); }

function directory(root, relative) {
  const info = stat(relative, root);
  if (!info) return [];
  if (!info.isDirectory()) throw missing();
  return fs.readdirSync(path.join(root, relative), { withFileTypes:true })
    .sort((a,b) => a.name.localeCompare(b.name));
}
const identity = st => [st.ino, st.dev, st.size, st.mtimeMs, st.ctimeMs].join('/');

function collectDownload(root, {world, kind, archive, saveName}) {
  validateNames(world,saveName);
  const result = [], worldDir = saves+'/'+world;
  const put = (source, name, optional = false) => {
    const info = stat(source,root);
    if (!info && optional) return;
    if (!info?.isFile() || (!optional && !info.size)) throw missing();
    result.push({root, source, name, info, identity:identity(info)});
  };
  const pair = (folder, into, save, includeSidecars = false) => {
    for (const file of [save, save.slice(0,-4)+'.met']) put(folder+'/'+file,into+file);
    if (includeSidecars) for (const file of sidecars) put(folder+'/'+file,into+file,true);
  };
  if (kind === 'save') {
    pair(worldDir,'',saveName);
  } else if (kind === 'archive' && typeof archive === 'string' && format.test(archive)) {
    pair(archiveDir(world,saveName)+'/'+archive,'',saveName);
  } else if (kind === 'world') {
    if (!stat(worldDir,root)?.isDirectory()) throw missing();
    const slots = new Set(directory(root,worldDir).filter(entry=>/\.(sav|met)$/.test(entry.name))
      .map(entry=>entry.name.slice(0,-4)).filter(stem=>stems.test(stem)));
    for (const slot of slots) pair(worldDir,world+'/Saves/',slot+'.sav');

    const direct = archiveDir(world,'AutoSave0.sav');
    const collect = (folder, save, label, pattern) => {
      for (const entry of directory(root,folder)) {
        if (pattern.test(entry.name)) {
          pair(folder+'/'+entry.name,world+'/'+label+'/'+save.slice(0,-4)+'/'+entry.name+'/',save,true);
        }
      }
    };
    collect(direct,'AutoSave0.sav','Archives',format);
    for (const entry of directory(root,direct)) {
      if (entry.isDirectory() && !format.test(entry.name) && entry.name !== 'AutoSave0' && stems.test(entry.name)) {
        collect(direct+'/'+entry.name,entry.name+'.sav','Archives',format);
      }
    }
    const former = 'SR-Backups/versions/'+world;
    for (const entry of directory(root,former)) {
      if (entry.isDirectory() && entry.name.endsWith('.sav') && stems.test(entry.name.slice(0,-4))) {
        collect(former+'/'+entry.name,entry.name,'Legacy archives',legacy);
      }
    }
  } else throw Object.assign(new Error('Invalid download'),{code:'bad_request'});
  if (!result.length) throw missing();
  return result;
}

// Stored ZIP entries are sufficient: StarRupture already compresses the save.
// Write descriptors after the data, and use ZIP64 fields only beyond classic ZIP limits.
const uint32Max = 0xffffffff, uint16Max = 0xffff, flags = 0x0808;
const crcTable = Uint32Array.from({length:256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function updateCrc(crc, bytes) {
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return crc;
}
function zip64Extra(values) {
  if (!values.length) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(1,0); extra.writeUInt16LE(values.length * 8,2);
  values.forEach((value,i) => extra.writeBigUInt64LE(BigInt(value),4+i*8));
  return extra;
}
function dosDate(date) {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
}

async function writeSaveZip(output, entries, signal) {
  const destination = await fs.promises.open(output,'wx',0o600);
  const central = [];
  let cursor = 0;
  async function append(...parts) {
    for (const bytes of parts) {
      for (let index = 0; index < bytes.length;) {
        signal?.throwIfAborted();
        const {bytesWritten} = await destination.write(bytes,index,bytes.length-index,cursor);
        if (!bytesWritten) throw Error('Could not write ZIP');
        cursor += bytesWritten; index += bytesWritten;
      }
    }
  }
  function verify(entry) {
    const info = stat(entry.source,entry.root);
    if (!info || identity(info) !== entry.identity) throw changed();
  }
  try {
    for (const entry of entries) {
      verify(entry);
      const {size,mtime} = entry.info, offset = cursor;
      const huge = size >= uint32Max, far = offset >= uint32Max;
      const name = Buffer.from(entry.name,'utf8');
      const localExtra = zip64Extra(huge ? [size,size] : []);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50,0);
      local.writeUInt16LE(huge ? 45 : 20,4); local.writeUInt16LE(flags,6);
      local.writeUInt16LE(dosDate(mtime),12);
      if (huge) { local.writeUInt32LE(uint32Max,18); local.writeUInt32LE(uint32Max,22); }
      local.writeUInt16LE(name.length,26); local.writeUInt16LE(localExtra.length,28);
      await append(local,name,localExtra);

      let crc = -1, copied = 0;
      const source = await fs.promises.open(path.join(entry.root,entry.source),fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        if (identity(await source.stat()) !== entry.identity) throw changed();
        for await (const bytes of source.createReadStream({autoClose:false, highWaterMark:256*1024})) {
          copied += bytes.length;
          if (copied > size) throw changed();
          crc = updateCrc(crc,bytes);
          await append(bytes);
        }
        if (copied !== size || identity(await source.stat()) !== entry.identity) throw changed();
      } finally { await source.close(); }
      crc = (crc ^ -1) >>> 0;
      const descriptor = Buffer.alloc(huge ? 24 : 16);
      descriptor.writeUInt32LE(0x08074b50,0); descriptor.writeUInt32LE(crc,4);
      if (huge) {
        descriptor.writeBigUInt64LE(BigInt(size),8); descriptor.writeBigUInt64LE(BigInt(size),16);
      } else {
        descriptor.writeUInt32LE(size,8); descriptor.writeUInt32LE(size,12);
      }
      await append(descriptor);

      const extra = zip64Extra([...(huge ? [size,size] : []), ...(far ? [offset] : [])]);
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50,0);
      record.writeUInt16LE(45,4); record.writeUInt16LE(huge || far ? 45 : 20,6); record.writeUInt16LE(flags,8);
      record.writeUInt16LE(dosDate(mtime),14); record.writeUInt32LE(crc,16);
      record.writeUInt32LE(Math.min(size,uint32Max),20); record.writeUInt32LE(Math.min(size,uint32Max),24);
      record.writeUInt16LE(name.length,28); record.writeUInt16LE(extra.length,30);
      record.writeUInt32LE(Math.min(offset,uint32Max),42);
      central.push(Buffer.concat([record,name,extra]));
    }
    const start = cursor, count = entries.length;
    for (const record of central) await append(record);
    const size = cursor-start;
    if (count >= uint16Max || start >= uint32Max || size >= uint32Max) {
      const extension = Buffer.alloc(56), locator = Buffer.alloc(20);
      extension.writeUInt32LE(0x06064b50,0); extension.writeBigUInt64LE(44n,4);
      extension.writeUInt16LE(45,12); extension.writeUInt16LE(45,14);
      extension.writeBigUInt64LE(BigInt(count),24); extension.writeBigUInt64LE(BigInt(count),32);
      extension.writeBigUInt64LE(BigInt(size),40); extension.writeBigUInt64LE(BigInt(start),48);
      locator.writeUInt32LE(0x07064b50,0); locator.writeBigUInt64LE(BigInt(cursor),8); locator.writeUInt32LE(1,16);
      await append(extension,locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50,0);
    end.writeUInt16LE(Math.min(count,uint16Max),8); end.writeUInt16LE(Math.min(count,uint16Max),10);
    end.writeUInt32LE(Math.min(size,uint32Max),12); end.writeUInt32LE(Math.min(start,uint32Max),16);
    await append(end);
    for (const entry of entries) verify(entry);
    return cursor;
  } finally { await destination.close(); }
}

module.exports = { collectDownload, writeSaveZip };
