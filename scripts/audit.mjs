import fs from 'node:fs';
import { createRequire } from 'node:module';
import { compile, sourcePath } from './compile.mjs';
import remix from '@remix-project/remix-analyzer';
import solhint from 'solhint';
const require = createRequire(import.meta.url);
const baseline = process.argv.includes('--baseline');
const target = baseline ? 'report_handoff/audit-baseline/FreelancerEscrow.baseline.sol' : sourcePath;
const { output } = compile(target);
const runner = new remix.CodeAnalysis();
const modules = runner.modules();
const reports = runner.run(output, modules.map((_, i) => i));
const remixText = JSON.stringify(reports, null, 2);
const rules = Object.fromEntries(['avoid-low-level-calls','avoid-tx-origin','check-send-result','no-unchecked-calls','not-rely-on-time','reentrancy','func-visibility','state-visibility','multiple-sends'].map(key => [key,'warn']));
const lint = solhint.processStr(fs.readFileSync(target,'utf8'), {rules});
const lintText = JSON.stringify(lint.messages, null, 2);
const summary = [
  'Target ' + target,
  'Remix Static Analysis ' + require('@remix-project/remix-analyzer/package.json').version + ' | ' + modules.length + ' modules | ' + reports.flatMap(r => r.report).length + ' observations',
  'Solhint ' + require('solhint/package.json').version + ' | ' + Object.keys(rules).length + ' rules | ' + lint.messages.length + ' observations'
].join('\n');
console.log(summary);
const evidence = summary + '\n\nRemix\n' + remixText + '\n\nSolhint\n' + lintText + '\n';
if (baseline) fs.writeFileSync('report_handoff/audit-baseline/analyzer-before.txt',evidence);
else {
  fs.mkdirSync('audit',{recursive:true});
  fs.writeFileSync('audit/remix-analyzer-output.txt',remixText);
  fs.writeFileSync('audit/solhint-output.txt',lintText);
  fs.writeFileSync('audit/static-analysis-output.txt',evidence);
}
if (reports.some(r => r.report.some(item => item.error)) || lint.errorCount) process.exitCode = 1;
