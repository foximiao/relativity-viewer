import fs from 'node:fs';
let m = fs.readFileSync('src/main.js', 'utf8');
m = m.replace(/    if \(this\.locked\) \{[\s\S]*?      return;\n    \}\n\n/, '');
fs.writeFileSync('src/main.js', m, 'utf8');
console.log('locked branch removed:', !m.includes('this.locked'));
