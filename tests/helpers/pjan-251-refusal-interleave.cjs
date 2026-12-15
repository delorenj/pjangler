const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const originalRename = fs.renameSync;
const originalLink = fs.linkSync;
const target = process.env.PJAN251_MANIFEST;
const mode = process.env.PJAN251_WRITER;
const replacement = '{"project_id":"race","status":"active","custom":{"id":9007199254740993,"notation":1.2300e+45,"concurrent":"new"}}\n';
let held;
fs.renameSync = function (from, to) {
  if (String(from) === target && String(to).endsWith('/original')) {
    held = fs.openSync(target, 'r+');
    if (mode === 'move-replace') {
      const next = `${target}.writer`;
      fs.writeFileSync(next, replacement);
      originalRename(next, target);
    }
  }
  return originalRename.apply(this, arguments);
};
fs.linkSync = function (from, to) {
  if (String(from).endsWith('/result') && String(to) === target) {
    if (mode === 'replace') fs.writeFileSync(target, replacement, { flag: 'wx' });
    if (mode === 'inplace') { fs.writeFileSync(held, replacement); fs.ftruncateSync(held, Buffer.byteLength(replacement)); }
    if (mode === 'failure') throw new Error('injected publish failure');
    const ret = originalLink.apply(this, arguments);
    if (mode === 'after-publish') { fs.writeFileSync(held, replacement); fs.ftruncateSync(held, Buffer.byteLength(replacement)); }
    return ret;
  }
  return originalLink.apply(this, arguments);
};
syncBuiltinESMExports();
