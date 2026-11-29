import fs from 'node:fs';
const s = fs.readFileSync('README.md', 'utf8');
console.log('beaming D2 line:', s.includes('D²'));
console.log('terrell wired:', s.includes('受限世界偏航'));
console.log('old claim removed:', !s.includes('两个开关暂时没有接线'));
console.log('still says 尚未接线:', s.includes('尚未接线'));
