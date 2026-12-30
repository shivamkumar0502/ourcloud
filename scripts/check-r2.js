// Can we store, read and delete in the R2 bucket?   exit 0 = yes
import { checkR2, r2Settings } from '../shared/r2.js';

let problem;
try {
  const { bucket } = r2Settings();
  problem = bucket ? await checkR2(bucket) : 'The R2_... settings are missing.';
} catch (error) { problem = error.message; }
console.log(problem || 'R2 works.');
process.exit(problem ? 1 : 0);
