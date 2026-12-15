const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const originalRead = fs.readFileSync;
let reads = 0;
fs.readFileSync = function (path, ...args) {
  const result = originalRead.call(this, path, ...args);
  if (String(path) === process.env.PJAN251_MANIFEST && ++reads === 2) {
    const replacement = '{"project_id":"race","status":"active","custom":{"id":9007199254740993,"notation":1.2300e+45,"concurrent":"new"}}\n';
    if (process.env.PJAN251_WRITER === 'replace') {
      const next = `${path}.writer`;
      fs.writeFileSync(next, replacement);
      fs.renameSync(next, path);
    } else {
      fs.writeFileSync(path, replacement);
    }
  }
  return result;
};
syncBuiltinESMExports();
